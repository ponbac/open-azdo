import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Logger, Redacted } from "effect"
import * as TestConsole from "effect/testing/TestConsole"

import { GitExec, GitExecLive } from "@open-azdo/core/git"
import { formatFailureCause, JsonLoggerLayer, PrettyLoggerLayer, sanitizeForLog } from "@open-azdo/core/logging"
import { ProcessRunner } from "@open-azdo/core/process-runner"

const collectConsoleLines = (jsonLogs: boolean, effect: Effect.Effect<unknown, never>) =>
  Effect.gen(function* () {
    yield* effect

    return {
      logLines: yield* TestConsole.logLines,
      errorLines: yield* TestConsole.errorLines,
    }
  }).pipe(
    Effect.provide(jsonLogs ? JsonLoggerLayer : PrettyLoggerLayer),
    Effect.provide(Layer.succeed(Logger.LogToStderr)(true)),
  )

describe("logging", () => {
  it.effect("pretty mode renders redacted logs", () =>
    Effect.gen(function* () {
      const output = yield* collectConsoleLines(
        false,
        Effect.logInfo("config").pipe(
          Effect.annotateLogs(
            sanitizeForLog({
              systemAccessToken: Redacted.make("super-secret"),
              nested: {
                apiToken: "plain-secret",
              },
            }),
          ),
        ),
      )

      const rendered = [...output.errorLines, ...output.logLines].join("\n")

      expect(rendered).toContain("config")
      expect(rendered).toContain("<redacted>")
      expect(rendered).not.toContain("super-secret")
      expect(rendered).not.toContain("plain-secret")
    }),
  )

  it.effect("json mode writes redacted logs to stderr", () =>
    Effect.gen(function* () {
      const output = yield* collectConsoleLines(
        true,
        Effect.logInfo("git").pipe(
          Effect.annotateLogs(
            sanitizeForLog({
              command:
                "git fetch https://user:very-secret@example.com/repo.git Authorization: Bearer super-secret OPEN_AZDO_LIVE_ACCESS_TOKEN=super-secret",
              error: new Error("Authorization: Bearer error-secret"),
            }),
          ),
        ),
      )

      expect(output.errorLines).toHaveLength(1)
      expect(output.errorLines[0]).toContain('"message":"git"')
      expect(output.errorLines[0]).toContain("<redacted>")
      expect(output.errorLines[0]).not.toContain("very-secret")
      expect(output.errorLines[0]).not.toContain("super-secret")
      expect(output.errorLines[0]).not.toContain("error-secret")
    }),
  )

  it("sanitizes redacted values directly", () => {
    expect(sanitizeForLog(Redacted.make("secret"))).toBe("<redacted>")
  })

  it("preserves reserved field names as own log data", () => {
    const sanitized = sanitizeForLog({ ["__proto__"]: { value: "kept" }, constructor: "ok" })

    expect(JSON.stringify(sanitized)).toBe('{"__proto__":{"value":"kept"},"constructor":"ok"}')
    expect(Object.getPrototypeOf(sanitized)).toBe(Object.prototype)
  })

  it.effect("formats GitExecLive failures with short public messages and suppresses sibling interrupts", () =>
    Effect.gen(function* () {
      const remoteSentinel = `remote-stderr-sentinel-${"x".repeat(2_340)}`

      const gitLayer = GitExecLive.pipe(
        Layer.provide(
          Layer.succeed(ProcessRunner, {
            execute: () =>
              Effect.succeed({
                exitCode: 128,
                stdout: "",
                stderr: `fatal: ${remoteSentinel}`,
              }),
          }),
        ),
      )

      const exit = yield* Effect.gen(function* () {
        const git = yield* GitExec

        return yield* git.execute({
          operation: "SandboxWorkspace.fetch",
          cwd: "/tmp/repo",
          args: ["fetch", "origin", "refs/heads/main"],
        })
      }).pipe(Effect.provide(gitLayer), Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)

      if (Exit.isFailure(exit)) {
        const combinedCause = Cause.fromReasons([...exit.cause.reasons, Cause.makeInterruptReason(1)])
        const formatted = formatFailureCause(combinedCause)

        expect(formatted).toMatch(/^GitCommandError: SandboxWorkspace\.fetch failed \(exit code 128\)\.\n {4}at /)
        expect(formatted).not.toContain("remote-stderr-sentinel")
        expect(formatted).not.toContain("All fibers interrupted")
      }
    }),
  )
})
