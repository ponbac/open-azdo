import { Effect, Schema } from "effect"

import { ThreadId } from "@open-azdo/azdo/schemas"
import { touchesLines, type LineRangesByFile } from "@open-azdo/core/git"
import { resolveRepositoryPath } from "@open-azdo/core/paths"

import { ReviewOutputValidationError } from "../errors"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

export const ReviewResultJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "findings", "resolvedManagedFindingIds", "unmappedNotes"],
  properties: {
    verdict: {
      type: "string",
      enum: ["pass", "concerns", "fail"],
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "confidence", "title", "body", "filePath", "line"],
        properties: {
          severity: {
            type: "string",
            enum: ["low", "medium", "high", "critical"],
          },
          confidence: {
            type: "string",
            enum: ["low", "medium", "high"],
          },
          title: {
            type: "string",
            minLength: 1,
          },
          body: {
            type: "string",
            minLength: 1,
          },
          filePath: {
            type: "string",
            minLength: 1,
          },
          line: {
            type: "integer",
            minimum: 1,
          },
          endLine: {
            type: "integer",
            minimum: 1,
          },
          suggestion: {
            type: "string",
            minLength: 1,
          },
          managedFindingId: {
            type: "integer",
            minimum: 1,
          },
        },
      },
    },
    resolvedManagedFindingIds: {
      type: "array",
      items: {
        type: "integer",
        minimum: 1,
      },
    },
    unmappedNotes: {
      type: "array",
      items: {
        type: "string",
      },
    },
  },
} as const

export const ReviewSeveritySchema = Schema.Literals(["low", "medium", "high", "critical"])

export type ReviewSeverity = Schema.Schema.Type<typeof ReviewSeveritySchema>

export const ReviewConfidenceSchema = Schema.Literals(["low", "medium", "high"])

export type ReviewConfidence = Schema.Schema.Type<typeof ReviewConfidenceSchema>

export const ReviewFindingSchema = Schema.Struct({
  severity: ReviewSeveritySchema,
  confidence: ReviewConfidenceSchema,
  title: NonEmptyString,
  body: NonEmptyString,
  filePath: NonEmptyString,
  line: PositiveInt,
  endLine: Schema.optionalKey(PositiveInt),
  suggestion: Schema.optionalKey(NonEmptyString),
  managedFindingId: Schema.optionalKey(ThreadId),
})

export type ReviewFinding = Schema.Schema.Type<typeof ReviewFindingSchema>

export const ReviewResultSchema = Schema.Struct({
  verdict: Schema.Literals(["pass", "concerns", "fail"]),
  findings: Schema.Array(ReviewFindingSchema),
  resolvedManagedFindingIds: Schema.Array(ThreadId),
  unmappedNotes: Schema.Array(Schema.String),
})

export type ReviewResult = Schema.Schema.Type<typeof ReviewResultSchema>

export type NormalizedReviewResult = ReviewResult & {
  readonly inlineFindings: ReviewFinding[]
  readonly summaryOnlyFindings: ReviewFinding[]
}

/** Validates model JSON against the review contract, then limits reconciliation to known candidates. */
export const decodeReviewResult = (
  payload: Schema.Json,
  changedLinesByFile: LineRangesByFile,
  managedFindingCandidateIds: ReadonlySet<ThreadId> = new Set<ThreadId>(),
) =>
  Schema.decodeUnknownEffect(ReviewResultSchema)(payload).pipe(
    Effect.mapBoth({
      onFailure: (error) =>
        new ReviewOutputValidationError({
          message: "Model output did not match the ReviewResult schema.",
          issues: [String(error)],
          cause: error,
        }),
      onSuccess: (decoded) => normalizeReviewResult(decoded, changedLinesByFile, managedFindingCandidateIds),
    }),
  )

/**
 * Keeps reviewer-selected reconciliation ids conservative by dropping unknown candidates, keeping
 * only the first live link to each prior thread, and refusing to resolve any thread that a finding
 * already linked in the same run.
 */
const normalizeManagedFindingReconciliation = (
  reviewResult: ReviewResult,
  managedFindingCandidateIds: ReadonlySet<ThreadId>,
) => {
  const linkedManagedFindingIds = new Set<ThreadId>()

  const findings = reviewResult.findings.map((finding) => {
    const managedFindingId = finding.managedFindingId

    if (
      managedFindingId === undefined ||
      !managedFindingCandidateIds.has(managedFindingId) ||
      linkedManagedFindingIds.has(managedFindingId)
    ) {
      // Strip invalid or duplicate links instead of rejecting the whole model payload.
      const { managedFindingId: _managedFindingId, ...rest } = finding

      return rest
    }

    linkedManagedFindingIds.add(managedFindingId)

    return finding
  })

  const resolvedManagedFindingIds: ThreadId[] = []
  const seenResolvedManagedFindingIds = new Set<ThreadId>()

  for (const managedFindingId of reviewResult.resolvedManagedFindingIds) {
    if (!managedFindingCandidateIds.has(managedFindingId)) {
      continue
    }

    // A live link always wins over a simultaneous resolution for the same prior thread.
    if (linkedManagedFindingIds.has(managedFindingId) || seenResolvedManagedFindingIds.has(managedFindingId)) {
      continue
    }

    seenResolvedManagedFindingIds.add(managedFindingId)
    resolvedManagedFindingIds.push(managedFindingId)
  }

  return {
    ...reviewResult,
    findings,
    resolvedManagedFindingIds,
  } satisfies ReviewResult
}

/** Resolves Git paths and chooses placement by changed lines and confidence without discarding evidence. */
export const normalizeReviewResult = (
  reviewResult: ReviewResult,
  changedLinesByFile: LineRangesByFile,
  managedFindingCandidateIds: ReadonlySet<ThreadId> = new Set<ThreadId>(),
): NormalizedReviewResult => {
  const normalizedReviewResult = normalizeManagedFindingReconciliation(reviewResult, managedFindingCandidateIds)
  const inlineFindings: ReviewFinding[] = []
  const summaryOnlyFindings: ReviewFinding[] = []

  // Resolve once against Git's keys and carry that identity through markers and publication.
  const findings = normalizedReviewResult.findings.map((finding) => ({
    ...finding,
    filePath: resolveRepositoryPath(finding.filePath, changedLinesByFile),
  }))

  for (const finding of findings) {
    const changedLines = changedLinesByFile.get(finding.filePath)
    const isChangedLine = touchesLines(changedLines, finding.line)

    if (!isChangedLine || finding.confidence === "low") {
      summaryOnlyFindings.push(finding)
      continue
    }

    inlineFindings.push(finding)
  }

  return {
    ...normalizedReviewResult,
    findings,
    inlineFindings,
    summaryOnlyFindings,
    unmappedNotes: uniqueNotes(normalizedReviewResult.unmappedNotes),
  }
}

export const countBySeverity = (findings: ReadonlyArray<ReviewFinding>) => {
  const counts: Record<ReviewSeverity, number> = {
    low: 0,
    medium: 0,
    high: 0,
    critical: 0,
  }

  for (const finding of findings) {
    counts[finding.severity] += 1
  }

  return counts
}

export const getFindingEndLine = (finding: ReviewFinding) => finding.endLine ?? finding.line

/**
 * Trims, de-duplicates, and drops blank notes so summary-only text is always safe to publish.
 */
export const uniqueNotes = (notes: ReadonlyArray<string>) => [
  ...new Set(
    notes.flatMap((note) => {
      const trimmed = note.trim()

      return trimmed.length > 0 ? [trimmed] : []
    }),
  ),
]
