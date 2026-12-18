import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { ThreadId } from "@open-azdo/azdo/schemas"

import { decodeReviewResult } from "../src/review/ReviewOutput"

describe("review output", () => {
  it.effect.each([
    { filePath: "back\\slash.ts", line: 2, expectedPath: "back\\slash.ts" },
    { filePath: "back/slash.ts", line: 3, expectedPath: "back/slash.ts" },
    { filePath: ".\\ordinary\\file.ts", line: 4, expectedPath: "ordinary/file.ts" },
  ] as const)(
    "maps $filePath to its exact Git path before trying separator aliases",
    ({ filePath, line, expectedPath }) =>
      Effect.gen(function* () {
        const result = yield* decodeReviewResult(
          {
            verdict: "concerns",
            findings: [{ severity: "high", confidence: "high", title: "Finding", body: "Body", filePath, line }],
            resolvedManagedFindingIds: [],
            unmappedNotes: [],
          },
          new Map([
            ["back\\slash.ts", [{ start: 2, end: 2 }]],
            ["back/slash.ts", [{ start: 3, end: 3 }]],
            ["ordinary/file.ts", [{ start: 4, end: 4 }]],
          ]),
        )

        expect(result.inlineFindings.map((finding) => finding.filePath)).toEqual([expectedPath])
        expect(result.findings.map((finding) => finding.filePath)).toEqual([expectedPath])
        expect(result.summaryOnlyFindings).toEqual([])
      }),
  )

  it.effect("rejects invalid severities", () =>
    Effect.gen(function* () {
      const failure = yield* decodeReviewResult(
        {
          verdict: "concerns",
          findings: [
            {
              severity: "urgent",
              confidence: "high",
              title: "Bad",
              body: "Bad",
              filePath: "src/example.ts",
              line: 2,
            },
          ],
          resolvedManagedFindingIds: [],
          unmappedNotes: [],
        },
        new Map([["src/example.ts", [{ start: 2, end: 2 }]]]),
      ).pipe(Effect.flip)

      expect(failure._tag).toBe("@open-azdo/workflows/ReviewOutputValidationError")
    }),
  )

  it.effect("keeps low-confidence findings in the summary only", () =>
    Effect.gen(function* () {
      const result = yield* decodeReviewResult(
        {
          verdict: "concerns",
          findings: [
            {
              severity: "medium",
              confidence: "low",
              title: "Low confidence",
              body: "Body",
              filePath: "src/example.ts",
              line: 2,
            },
          ],
          resolvedManagedFindingIds: [],
          unmappedNotes: [],
        },
        new Map([["src/example.ts", [{ start: 2, end: 2 }]]]),
      )

      expect(result.inlineFindings).toHaveLength(0)
      expect(result.summaryOnlyFindings).toHaveLength(1)
    }),
  )

  it.effect("keeps follow-up findings outside the scoped diff out of inline comments", () =>
    Effect.gen(function* () {
      const result = yield* decodeReviewResult(
        {
          verdict: "concerns",
          findings: [
            {
              severity: "high",
              confidence: "high",
              title: "Old line",
              body: "Body",
              filePath: "src/example.ts",
              line: 2,
            },
          ],
          resolvedManagedFindingIds: [],
          unmappedNotes: [],
        },
        new Map([["src/example.ts", [{ start: 10, end: 10 }]]]),
      )

      expect(result.inlineFindings).toHaveLength(0)
      expect(result.summaryOnlyFindings).toHaveLength(1)
      expect(result.unmappedNotes).toEqual([])
      expect(result.summaryOnlyFindings[0]?.body).toBe("Body")
    }),
  )

  it.effect("trims and drops blank unmapped notes during normalization", () =>
    Effect.gen(function* () {
      const result = yield* decodeReviewResult(
        {
          verdict: "concerns",
          findings: [],
          resolvedManagedFindingIds: [],
          unmappedNotes: ["  Needs follow-up  ", " ", ""],
        },
        new Map(),
      )

      expect(result.unmappedNotes).toEqual(["Needs follow-up"])
    }),
  )

  it.effect("drops unknown, duplicate, and conflicting reconciliation ids conservatively", () =>
    Effect.gen(function* () {
      const result = yield* decodeReviewResult(
        {
          verdict: "concerns",
          findings: [
            {
              severity: "high",
              confidence: "high",
              title: "Linked finding",
              body: "Body",
              filePath: "src/example.ts",
              line: 2,
              managedFindingId: 7,
            },
            {
              severity: "medium",
              confidence: "high",
              title: "Duplicate link",
              body: "Body",
              filePath: "src/example.ts",
              line: 3,
              managedFindingId: 7,
            },
            {
              severity: "medium",
              confidence: "high",
              title: "Unknown link",
              body: "Body",
              filePath: "src/example.ts",
              line: 4,
              managedFindingId: 99,
            },
          ],
          resolvedManagedFindingIds: [99, 7, 8, 8],
          unmappedNotes: [],
        },
        new Map([["src/example.ts", [{ start: 2, end: 4 }]]]),
        new Set([ThreadId.make(7), ThreadId.make(8)]),
      )

      expect(result.findings[0]?.managedFindingId).toBe(ThreadId.make(7))
      expect(result.findings[1]?.managedFindingId).toBeUndefined()
      expect(result.findings[2]?.managedFindingId).toBeUndefined()
      expect(result.resolvedManagedFindingIds).toEqual([ThreadId.make(8)])
    }),
  )
})
