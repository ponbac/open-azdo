import { describe, expect, it } from "@effect/vitest"
import { BunServices } from "@effect/platform-bun"
import { Effect, Layer } from "effect"

import { ProcessRunner, ProcessRunnerLive } from "@open-azdo/core/process-runner"

import { withSilentLogs } from "./helpers"

describe("process runner", () => {
  it.live.each(["stdout", "stderr"] as const)("reports the %s byte limit as a recoverable command failure", (stream) =>
    Effect.gen(function* () {
      const runner = yield* ProcessRunner

      const execute = (maxOutputBytes: number) =>
        runner.execute({
          operation: "test.outputLimit",
          command: process.execPath,
          args: ["-e", `process.${stream}.write('éé')`],
          maxOutputBytes,
        })

      const result = yield* execute(4)
      expect(result[stream]).toBe("éé")

      const failure = yield* execute(3).pipe(Effect.flip)
      expect(failure._tag).toBe("@open-azdo/core/CommandExecutionError")
      expect(failure.message).toContain(`${stream} exceeded 3 bytes`)
      expect(failure.detail).toContain(`${stream} exceeded 3 bytes`)
    }).pipe(Effect.provide(ProcessRunnerLive.pipe(Layer.provide(BunServices.layer))), withSilentLogs),
  )
})
