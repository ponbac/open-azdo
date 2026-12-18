import * as ChildProcess from "effect/process/ChildProcess"
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner"

import { Effect, Layer, Schema, Stream } from "effect"
import * as Duration from "effect/Duration"
import type { PlatformError } from "effect/PlatformError"

import { CommandExecutionError } from "../../errors"
import { formatUnknownDetail } from "../../format-unknown"
import { logDebug, logError, truncateForLog } from "../../Logging"
import { ProcessRunner, type CommandExecutionResult, type ExecuteCommandInput } from "../Services/ProcessRunner"

const DEFAULT_TIMEOUT = Duration.seconds(30)
const DEFAULT_MAX_OUTPUT_BYTES = 1_000_000

const summarizeArg = (arg: string) => {
  if (arg.includes("\n") || arg.length > 160) {
    return `[${arg.length} chars omitted]`
  }

  return truncateForLog(arg, 160)
}

const summarizeArgs = (args: ReadonlyArray<string>) => args.map(summarizeArg)

const commandLabel = (input: Pick<ExecuteCommandInput, "command" | "args">) =>
  [input.command, ...summarizeArgs(input.args)].join(" ")

const timeoutFields = (timeout: Duration.Duration) => ({
  timeout: Duration.format(timeout),
  timeoutMs: Duration.toMillis(timeout),
})

const commandLogFields = (input: ExecuteCommandInput, timeout: Duration.Duration, maxOutputBytes: number) => ({
  operation: input.operation,
  command: input.command,
  args: summarizeArgs(input.args),
  cwd: input.cwd ?? "",
  ...timeoutFields(timeout),
  maxOutputBytes,
  allowNonZeroExit: input.allowNonZeroExit ?? false,
  stdinBytes: input.stdin?.length ?? 0,
})

const commandResultLogFields = (
  input: ExecuteCommandInput,
  timeout: Duration.Duration,
  maxOutputBytes: number,
  result: CommandExecutionResult,
) => ({
  ...commandLogFields(input, timeout, maxOutputBytes),
  exitCode: result.exitCode,
  stdoutBytes: input.onStdout ? undefined : result.stdout.length,
  stderrBytes: result.stderr.length,
})

const isCommandExecutionError = Schema.is(CommandExecutionError)

const toCommandExecutionError = (
  input: ExecuteCommandInput,
  message: string,
  detail: string,
  stderr = "",
  exitCode = -1,
  cause?: unknown,
) => {
  const base = {
    message,
    operation: input.operation,
    command: [input.command, ...summarizeArgs(input.args)],
    cwd: input.cwd ?? "",
    detail,
    stderr,
    exitCode,
  }

  return cause !== undefined ? new CommandExecutionError({ ...base, cause }) : new CommandExecutionError(base)
}

/** Streams opted-in stdout directly to its consumer. All collected output, including stderr, remains bounded. */
const collectOutput = Effect.fn("ProcessRunner.collectOutput")(function* (
  input: ExecuteCommandInput,
  stream: Stream.Stream<Uint8Array, PlatformError>,
  streamName: "stdout" | "stderr",
  maxOutputBytes: number,
) {
  const decoder = new TextDecoder()
  const consume = streamName === "stdout" ? input.onStdout : undefined
  let bytes = 0
  let text = ""

  const write =
    consume ??
    ((chunk: string) => {
      text += chunk
    })

  yield* Stream.runForEach(stream, (chunk) =>
    Effect.gen(function* () {
      bytes += chunk.byteLength

      if (!consume && bytes > maxOutputBytes) {
        return yield* toCommandExecutionError(
          input,
          `${input.operation} ${streamName} exceeded ${maxOutputBytes} bytes.`,
          `${commandLabel(input)} ${streamName} exceeded ${maxOutputBytes} bytes.`,
          streamName === "stderr" ? text : "",
        )
      }

      write(decoder.decode(chunk, { stream: true }))
    }),
  ).pipe(
    Effect.mapError((error) =>
      isCommandExecutionError(error)
        ? error
        : toCommandExecutionError(
            input,
            `${input.operation} failed while collecting ${streamName}.`,
            `Failed while collecting ${streamName}.`,
            streamName === "stderr" ? text : "",
            -1,
            error,
          ),
    ),
  )

  write(decoder.decode())

  return text
})

const makeProcessRunner = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner

  const execute = Effect.fn("ProcessRunner.execute")(function* (input: ExecuteCommandInput) {
    const timeout = input.timeout ?? DEFAULT_TIMEOUT
    const maxOutputBytes = input.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES

    const encodedStdin =
      input.stdin === undefined ? "ignore" : Stream.fromIterable([new TextEncoder().encode(input.stdin)])

    yield* logDebug("Starting command.", commandLogFields(input, timeout, maxOutputBytes))

    let commandOptions: ChildProcess.CommandOptions = {
      stdin: encodedStdin,
      stdout: "pipe",
      stderr: "pipe",
    }

    if (input.cwd) {
      commandOptions = { ...commandOptions, cwd: input.cwd }
    }

    if (input.env) {
      commandOptions = { ...commandOptions, env: input.env, extendEnv: false }
    }

    const command = ChildProcess.make(input.command, [...input.args], commandOptions)

    return yield* Effect.gen(function* () {
      const handle = yield* spawner
        .spawn(command)
        .pipe(
          Effect.mapError((error) =>
            toCommandExecutionError(
              input,
              `${input.operation} failed to start.`,
              `Failed to start ${commandLabel(input)}: ${formatUnknownDetail(error)}`,
              "",
              -1,
              error,
            ),
          ),
        )

      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          collectOutput(input, handle.stdout, "stdout", maxOutputBytes),
          collectOutput(input, handle.stderr, "stderr", maxOutputBytes),
          handle.exitCode.pipe(
            Effect.mapBoth({
              onFailure: (error) =>
                toCommandExecutionError(
                  input,
                  `${input.operation} failed to read exit code.`,
                  `Failed to read exit code for ${commandLabel(input)}.`,
                  "",
                  -1,
                  error,
                ),
              onSuccess: (value) => Number(value),
            }),
          ),
        ],
        { concurrency: "unbounded" },
      )

      if (exitCode !== 0 && !input.allowNonZeroExit) {
        return yield* toCommandExecutionError(
          input,
          `${input.operation} failed (exit code ${exitCode}).`,
          stderr.trim().length > 0
            ? `${commandLabel(input)} failed: ${truncateForLog(stderr.trim())}`
            : `${commandLabel(input)} failed.`,
          stderr,
          exitCode,
        )
      }

      return {
        exitCode,
        stdout,
        stderr,
      } satisfies CommandExecutionResult
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(timeout),
      Effect.flatMap((maybeResult) =>
        Effect.fromOption(maybeResult, () =>
          toCommandExecutionError(
            input,
            `${input.operation} timed out after ${Duration.format(timeout)}.`,
            `${commandLabel(input)} timed out after ${Duration.format(timeout)}.`,
          ),
        ),
      ),
      Effect.tap((result) =>
        logDebug("Command completed.", commandResultLogFields(input, timeout, maxOutputBytes, result)),
      ),
      Effect.tapError((error) =>
        logError("Command failed.", {
          ...commandLogFields(input, timeout, maxOutputBytes),
          detail: error.detail,
          exitCode: error.exitCode,
          stderrPreview: truncateForLog(error.stderr || error.detail),
        }),
      ),
      Effect.withLogSpan(input.operation),
    )
  })

  return ProcessRunner.of({
    execute,
  })
})

export const ProcessRunnerLive = Layer.effect(ProcessRunner, makeProcessRunner)
