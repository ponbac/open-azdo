import { Schema } from "effect"

import { ExistingThreadCommentSchema, ExistingThreadSchema, PullRequestWorkItemSchema } from "@open-azdo/azdo/schemas"
import type { ThreadAction } from "@open-azdo/workflows/review"

const LineRangeSchema = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
})

const ReviewFindingSchema = Schema.Struct({
  severity: Schema.Literals(["low", "medium", "high", "critical"]),
  confidence: Schema.Literals(["low", "medium", "high"]),
  title: Schema.String,
  body: Schema.String,
  filePath: Schema.String,
  line: Schema.Int,
  endLine: Schema.optionalKey(Schema.Int),
  suggestion: Schema.optionalKey(Schema.String),
  managedFindingId: Schema.optionalKey(Schema.Int),
})

const ReviewHistoryTokensSchema = Schema.Struct({
  input: Schema.Int,
  output: Schema.Int,
  reasoning: Schema.Int,
  cacheRead: Schema.Int,
  cacheWrite: Schema.Int,
})

const ReviewHistoryEntrySchema = Schema.Struct({
  reviewedCommit: Schema.String,
  reviewedAt: Schema.optionalKey(Schema.String),
  reviewMode: Schema.Literals(["full", "follow-up"]),
  model: Schema.String,
  variant: Schema.optionalKey(Schema.String),
  buildNumber: Schema.optionalKey(Schema.String),
  buildId: Schema.optionalKey(Schema.String),
  buildLink: Schema.optionalKey(Schema.String),
  costUsd: Schema.optionalKey(Schema.Number),
  tokens: Schema.optionalKey(ReviewHistoryTokensSchema),
})

const ManagedReviewStateSchema = Schema.Struct({
  schemaVersion: Schema.Int,
  reviewedCommit: Schema.String,
  pullRequestBaseRef: Schema.String,
  verdict: Schema.Literals(["pass", "concerns", "fail"]),
  severityCounts: Schema.Struct({
    low: Schema.Int,
    medium: Schema.Int,
    high: Schema.Int,
    critical: Schema.Int,
  }),
  findingsCount: Schema.Int,
  inlineFindingsCount: Schema.Int,
  unmappedNotesCount: Schema.Int,
  reviewHistory: Schema.optionalKey(Schema.Array(ReviewHistoryEntrySchema)),
})

const PullRequestMetadataSchema = Schema.Struct({
  pullRequestId: Schema.optionalKey(Schema.Int),
  title: Schema.String,
  description: Schema.String,
  url: Schema.optionalKey(Schema.String),
  sourceRefName: Schema.optionalKey(Schema.String),
  targetRefName: Schema.optionalKey(Schema.String),
  createdByDisplayName: Schema.optionalKey(Schema.String),
  repository: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      name: Schema.optionalKey(Schema.String),
      remoteUrl: Schema.optionalKey(Schema.String),
      webUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  sourceCommitId: Schema.optionalKey(Schema.String),
  workItemRefs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      url: Schema.optionalKey(Schema.String),
    }),
  ),
})

const OpenCodeUsageSchema = Schema.Struct({
  costUsd: Schema.optionalKey(Schema.Number),
  tokens: Schema.optionalKey(
    Schema.Struct({
      input: Schema.Int,
      output: Schema.Int,
      reasoning: Schema.Int,
      cacheRead: Schema.Int,
      cacheWrite: Schema.Int,
    }),
  ),
})

const ReviewSummarySubjectSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["inline-finding", "summary-only-finding", "unmapped-note", "carried-forward-finding"]),
  title: Schema.String,
  body: Schema.optionalKey(Schema.String),
  severity: Schema.optionalKey(Schema.Literals(["low", "medium", "high", "critical"])),
  confidence: Schema.optionalKey(Schema.Literals(["low", "medium", "high"])),
  filePath: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.Int),
  retentionReason: Schema.optionalKey(Schema.Literals(["outside-scope", "unresolved-existing"])),
})

const ReviewSummaryPassOutputSchema = Schema.Struct({
  highlights: Schema.Array(
    Schema.Struct({
      subjectIds: Schema.Array(Schema.String),
      text: Schema.String,
    }),
  ),
})

const OpenCodeResultSchema = Schema.Struct({
  response: Schema.String,
  structured: Schema.optionalKey(Schema.Unknown),
  modelError: Schema.optionalKey(
    Schema.Struct({
      name: Schema.String,
      message: Schema.String,
      retries: Schema.optionalKey(Schema.Int),
    }),
  ),
  sessionId: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(OpenCodeUsageSchema),
})

const NormalizedReviewResultSchema = Schema.Struct({
  verdict: Schema.Literals(["pass", "concerns", "fail"]),
  findings: Schema.Array(ReviewFindingSchema),
  inlineFindings: Schema.Array(ReviewFindingSchema),
  summaryOnlyFindings: Schema.Array(ReviewFindingSchema),
  resolvedManagedFindingIds: Schema.Array(Schema.Int),
  unmappedNotes: Schema.Array(Schema.String),
})

const SandboxPreviewActionSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("upsert-summary"),
    content: Schema.String,
    resolved: Schema.optionalKey(Schema.Boolean),
    existingThreadId: Schema.optionalKey(Schema.Int),
    commentId: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    type: Schema.Literal("upsert-finding"),
    content: Schema.String,
    finding: ReviewFindingSchema,
    existingThreadId: Schema.optionalKey(Schema.Int),
    commentId: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    type: Schema.Literal("close-thread"),
    existingThreadId: Schema.Int,
  }),
])

export type SandboxPreviewAction = Schema.Schema.Type<typeof SandboxPreviewActionSchema>

const SandboxThreadCommentSchema = Schema.Struct({
  ...ExistingThreadCommentSchema.fields,
  id: Schema.Int,
})

/**
 * Serialized thread representation for sandbox captures and local preview projection.
 * Derives all wire fields from `ExistingThreadSchema` and widens only thread/comment IDs
 * to signed integers so local preview projections can allocate synthetic negative IDs (`-1`, `-2`, ...).
 */
export const SandboxThreadSchema = Schema.Struct({
  ...ExistingThreadSchema.fields,
  id: Schema.Int,
  comments: Schema.Array(SandboxThreadCommentSchema),
})

export type SandboxThread = Schema.Schema.Type<typeof SandboxThreadSchema>

export const SandboxCaptureSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  capturedAt: Schema.String,
  workspaceMode: Schema.Literals(["provided", "temporary"]),
  target: Schema.Struct({
    organization: Schema.String,
    project: Schema.String,
    collectionUrl: Schema.String,
    repositoryId: Schema.String,
    pullRequestId: Schema.Int,
  }),
  metadata: PullRequestMetadataSchema,
  workItems: Schema.Array(PullRequestWorkItemSchema),
  baselineThreads: Schema.Array(SandboxThreadSchema),
  diff: Schema.Struct({
    baseRef: Schema.String,
    headRef: Schema.String,
    diffText: Schema.String,
    files: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        patch: Schema.String,
        changedLineRanges: Schema.Array(LineRangeSchema),
      }),
    ),
  }),
  review: Schema.Struct({
    mode: Schema.Literals(["full", "follow-up", "skipped"]),
    prompt: Schema.optionalKey(Schema.String),
    resultSource: Schema.optionalKey(Schema.Literals(["structured", "repaired", "fallback"])),
    openCodeResult: Schema.optionalKey(OpenCodeResultSchema),
    result: Schema.optionalKey(NormalizedReviewResultSchema),
    summaryPass: Schema.Struct({
      prompt: Schema.optionalKey(Schema.String),
      resultSource: Schema.optionalKey(Schema.Literals(["structured", "repaired", "fallback"])),
      openCodeResult: Schema.optionalKey(OpenCodeResultSchema),
      result: Schema.optionalKey(ReviewSummaryPassOutputSchema),
      fallbackUsed: Schema.Boolean,
      subjects: Schema.Array(ReviewSummarySubjectSchema),
    }),
    summaryState: ManagedReviewStateSchema,
    summaryContent: Schema.String,
    actions: Schema.Array(SandboxPreviewActionSchema),
    previewThreads: Schema.Array(SandboxThreadSchema),
  }),
})

export type SandboxCapture = Schema.Schema.Type<typeof SandboxCaptureSchema>

export const decodeSandboxCapture = Schema.decodeUnknownSync(SandboxCaptureSchema)

/** Project live thread actions into the serializable capture action contract. */
export const toSandboxPreviewAction = (action: ThreadAction): SandboxPreviewAction => {
  let preview: SandboxPreviewAction

  switch (action.type) {
    case "upsert-summary":
      preview = {
        type: action.type,
        content: action.content,
        resolved: action.resolved,
      }
      break
    case "upsert-finding":
      preview = {
        type: action.type,
        content: action.content,
        finding: action.finding,
      }
      break
    case "close-thread":
      return {
        type: action.type,
        existingThreadId: action.existingThread.id,
      }
  }

  if (action.existingThread) {
    preview = { ...preview, existingThreadId: action.existingThread.id }
  }

  if (action.commentId !== undefined) {
    preview = { ...preview, commentId: action.commentId }
  }

  return preview
}

const nextPreviewThreadId = (threads: ReadonlyArray<SandboxThread>) =>
  Math.min(0, ...threads.map((thread) => thread.id)) - 1

const appendPreviewComment = (
  comments: SandboxThread["comments"],
  commentId: number,
  content: string,
  publishedDate: string,
): SandboxThread["comments"] => [
  ...comments.filter((comment) => comment.id !== commentId),
  {
    id: commentId,
    content,
    author: {
      displayName: "open-azdo sandbox",
    },
    publishedDate,
    isDeleted: false,
    commentType: 1,
  },
]

/** Update an existing preview thread in place, or allocate a new thread with a synthetic negative ID. */
const upsertPreviewThread = ({
  threads,
  existingThreadId,
  commentId,
  content,
  publishedDate,
  threadContext,
  status = 1,
}: {
  readonly threads: SandboxThread[]
  readonly existingThreadId: number | undefined
  readonly commentId: number | undefined
  readonly content: string
  readonly publishedDate: string
  readonly threadContext?: SandboxThread["threadContext"]
  readonly status?: 1 | 2
}) => {
  if (existingThreadId !== undefined) {
    const index = threads.findIndex((thread) => thread.id === existingThreadId)
    const existing = index >= 0 ? threads[index] : undefined

    if (index >= 0 && existing) {
      threads[index] = {
        ...existing,
        status,
        comments: appendPreviewComment(existing.comments, commentId ?? -1, content, publishedDate),
      }

      return
    }
  }

  const newThread = {
    id: nextPreviewThreadId(threads),
    status,
    comments: appendPreviewComment([], -1, content, publishedDate),
  }

  if (threadContext) {
    threads.push({ ...newThread, threadContext })
  } else {
    threads.push(newThread)
  }
}

/** Projects review actions onto baseline threads for local replay, stamping synthetic comments with `publishedDate`. */
export const projectPreviewThreads = (
  baselineThreads: ReadonlyArray<SandboxThread>,
  actions: ReadonlyArray<SandboxPreviewAction>,
  publishedDate: string,
): SandboxThread[] => {
  const threads: SandboxThread[] = [...baselineThreads]

  for (const action of actions) {
    switch (action.type) {
      case "upsert-summary": {
        upsertPreviewThread({
          threads,
          existingThreadId: action.existingThreadId,
          commentId: action.commentId,
          content: action.content,
          publishedDate,
          status: action.resolved ? 2 : 1,
        })
        break
      }

      case "upsert-finding": {
        upsertPreviewThread({
          threads,
          existingThreadId: action.existingThreadId,
          commentId: action.commentId,
          content: action.content,
          publishedDate,
          threadContext: {
            filePath: `/${action.finding.filePath}`,
            rightFileStart: {
              line: action.finding.line,
              offset: 1,
            },
            rightFileEnd: {
              line: action.finding.endLine ?? action.finding.line,
              offset: 1,
            },
          },
        })
        break
      }

      case "close-thread": {
        const index = threads.findIndex((thread) => thread.id === action.existingThreadId)
        const existing = index >= 0 ? threads[index] : undefined

        if (index >= 0 && existing) {
          threads[index] = {
            ...existing,
            status: 2,
          }
        }

        break
      }
    }
  }

  return threads
}
