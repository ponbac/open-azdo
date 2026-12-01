import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { normalizeWorkItemMarkdown, renderWorkItemMarkdown } from "../src/WorkItemMarkdown"

describe("work item markdown", () => {
  it.effect("converts paragraphs and lists into readable markdown", () =>
    Effect.gen(function* () {
      const markdown = yield* renderWorkItemMarkdown("<p>Hello</p><ul><li>One</li><li>Two</li></ul>")

      expect(markdown).toContain("Hello")
      expect(markdown).toContain("-   One")
      expect(markdown).toContain("-   Two")
    }),
  )

  it.effect("keeps anchor text and drops link urls", () =>
    Effect.gen(function* () {
      const markdown = yield* renderWorkItemMarkdown('<p>See <a href="https://example.com/path">details</a></p>')

      expect(markdown).toContain("details")
      expect(markdown).not.toContain("https://example.com/path")
    }),
  )

  it.effect("removes noisy media and normalizes whitespace", () =>
    Effect.gen(function* () {
      const markdown = yield* renderWorkItemMarkdown(
        '<p>Hello&nbsp;world</p><img src="x" /><div>\r\n\r\n</div><p>Next</p>',
      )

      expect(markdown).toBe("Hello world\n\nNext")
    }),
  )

  it.effect("returns undefined for empty input", () =>
    Effect.gen(function* () {
      const markdown = yield* renderWorkItemMarkdown("   ")

      expect(markdown).toBeUndefined()
    }),
  )

  it.effect("preserves plain markdown while normalizing whitespace", () =>
    Effect.gen(function* () {
      const markdown = yield* normalizeWorkItemMarkdown("See **details**\r\n\r\n\r\n- one\r\n- two\r\n")

      expect(markdown).toBe("See **details**\n\n- one\n- two")
    }),
  )

  it.effect("preserves leading indentation in plain markdown", () =>
    Effect.gen(function* () {
      const markdown = yield* normalizeWorkItemMarkdown("    bun test\r\n\r\n  nested")

      expect(markdown).toBe("    bun test\n\n  nested")
    }),
  )

  it.effect("returns undefined for empty plain markdown input", () =>
    Effect.gen(function* () {
      const markdown = yield* normalizeWorkItemMarkdown("  \r\n ")

      expect(markdown).toBeUndefined()
    }),
  )
})
