import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import * as Duration from "effect/Duration"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"
import type { EventSubscribeOutput as Event, SessionMessageAssistant, SessionMessageIdle } from "@opencode/client"

import { JsonLoggerLayer } from "@open-azdo/core/logging"
import { OpenCodeRunner, buildOpenCodeConfig } from "@open-azdo/core/opencode"

import { makeOpenCodeLiveLayer, makeOpenCodeRunRequest, makeOpenCodeSdkRuntime, withSilentLogs } from "./helpers"
import {
  decodePromptResult,
  initialOpenCodeProgressState,
  reduceOpenCodeProgressBatch,
  runOpenCodeProgressLogger,
  subscribeToOpenCodeEvents,
  withOpenCodeProgressSubscription,
} from "../src/opencode/internal/Layers/OpenCodeSdkRuntime"
import {
  OPEN_CODE_STRUCTURED_OUTPUT_TOOL,
  type OpenCodeSdkPromptRequest,
} from "../src/opencode/internal/Services/OpenCodeSdkRuntime"

const runOpenCode = (
  request = makeOpenCodeRunRequest(),
  sdkRuntime = makeOpenCodeSdkRuntime(() => Effect.die("sdk runtime not configured")),
) =>
  Effect.gen(function* () {
    const service = yield* OpenCodeRunner

    return yield* service.run(request)
  }).pipe(Effect.provide(makeOpenCodeLiveLayer(sdkRuntime)), withSilentLogs)

type TestOpenCodeEventClient = Parameters<typeof subscribeToOpenCodeEvents>[0]["client"]

type TestSubscribe = TestOpenCodeEventClient["event"]["subscribe"]

const makeEventClient = (subscribe: TestSubscribe): TestOpenCodeEventClient => ({ event: { subscribe } })

const connectedEvent = { id: "evt-connected", type: "server.connected", data: {} } satisfies Event

const makeEventStream = (
  events: ReadonlyArray<Event>,
  options?: { readonly failWith?: unknown },
): AsyncIterable<Event> => ({
  async *[Symbol.asyncIterator]() {
    for (const event of events) {
      yield event
    }

    if (options?.failWith !== undefined) {
      throw options.failWith
    }
  },
})

const sessionEventMetadata = <Version extends 1 | 2>(sessionID: string, version: Version) => ({
  id: `evt-${sessionID}`,
  created: 1_000,
  durable: { aggregateID: sessionID, seq: 1, version },
})

const executionStarted = (sessionID: string): Extract<Event, { type: "session.execution.started" }> => ({
  ...sessionEventMetadata(sessionID, 1),
  type: "session.execution.started",
  data: { sessionID },
})

const toolStarted = (
  sessionID: string,
  id: string,
  name: string,
): Extract<Event, { type: "session.tool.input.started" }> => ({
  ...sessionEventMetadata(sessionID, 1),
  type: "session.tool.input.started",
  data: { sessionID, assistantMessageID: "msg", id, name },
})

const toolCalled = (
  sessionID: string,
  id: string,
  input: Schema.JsonObject,
): Extract<Event, { type: "session.tool.called" }> => ({
  ...sessionEventMetadata(sessionID, 1),
  type: "session.tool.called",
  data: { sessionID, assistantMessageID: "msg", id, input, executed: true },
})

const toolFailed = (
  sessionID: string,
  id: string,
  message: string,
): Extract<Event, { type: "session.tool.failed" }> => ({
  ...sessionEventMetadata(sessionID, 2),
  type: "session.tool.failed",
  data: { sessionID, assistantMessageID: "msg", id, error: { type: "tool.execution", message }, executed: true },
})

const retryScheduled = (sessionID: string, attempt: number): Extract<Event, { type: "session.retry.scheduled" }> => ({
  ...sessionEventMetadata(sessionID, 1),
  type: "session.retry.scheduled",
  data: {
    sessionID,
    assistantMessageID: "msg",
    attempt,
    at: 1_500,
    error: { type: "provider.rate-limit", message: "Rate limited" },
  },
})

const executionFailed = (
  sessionID: string,
  type: string,
  message: string,
): Extract<Event, { type: "session.execution.failed" }> => ({
  ...sessionEventMetadata(sessionID, 1),
  type: "session.execution.failed",
  data: { sessionID, error: { type, message } },
})

const assistantMessage = (overrides: Partial<SessionMessageAssistant>): SessionMessageAssistant => ({
  id: "msg_123",
  time: { created: 1, completed: 2 },
  type: "assistant",
  agent: "azdo-review",
  model: { id: "gpt-5.4", providerID: "openai" },
  content: [],
  ...overrides,
})

const idleMessage = (overrides: Partial<SessionMessageIdle> = {}): SessionMessageIdle => ({
  id: "msg_idle",
  time: { created: 3 },
  type: "idle",
  outcome: "succeeded",
  ...overrides,
})

const usage = {
  costUsd: 0.12,
  tokens: { input: 100, output: 20, reasoning: 5, cacheRead: 10, cacheWrite: 2 },
}

const collectProgressLogs = (events: AsyncIterable<Event>, sessionId = "ses_target") =>
  Effect.gen(function* () {
    yield* runOpenCodeProgressLogger({
      events,
      sessionId,
    })

    const errorLines = yield* TestConsole.errorLines

    const decodeLog = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          message: Schema.String,
          annotations: Schema.optionalKey(Schema.Struct({ detail: Schema.optionalKey(Schema.String) })),
        }),
      ),
    )

    return errorLines.map((line) => decodeLog(String(line)))
  }).pipe(Effect.provide(JsonLoggerLayer))

const collectEffectConsole = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const value = yield* effect

    return {
      value,
      errorLines: yield* TestConsole.errorLines,
      logLines: yield* TestConsole.logLines,
    }
  }).pipe(Effect.provide(JsonLoggerLayer), Effect.provide(Layer.succeed(Logger.LogToStderr)(true)))

const reduceProgressLogs = (events: ReadonlyArray<Event>) =>
  reduceOpenCodeProgressBatch(initialOpenCodeProgressState, events).logs

describe("opencode", () => {
  it.effect("passes parsed model, prompt, config, format, and variant to the sdk runtime", () =>
    Effect.gen(function* () {
      let receivedRequest: OpenCodeSdkPromptRequest | undefined

      const sdkRuntime = makeOpenCodeSdkRuntime((request) => {
        receivedRequest = request

        return Effect.succeed({
          response: '{"summary":"Summary","verdict":"pass","findings":[],"unmappedNotes":[]}',
        })
      })

      const request = makeOpenCodeRunRequest({
        workspace: process.cwd(),
        model: "azure/deployments/gpt-5.4-mini",
        variant: "high",
        timeout: Duration.seconds(450),
        format: {
          type: "json_schema",
          schema: {
            type: "object",
          },
        },
      })

      const result = yield* runOpenCode(request, sdkRuntime)

      expect(result.response).toContain('"summary":"Summary"')
      expect(receivedRequest).toEqual({
        workspace: process.cwd(),
        model: {
          providerID: "azure",
          modelID: "deployments/gpt-5.4-mini",
        },
        agent: request.agent,
        variant: "high",
        timeout: request.timeout,
        prompt: request.prompt,
        inheritedEnv: {},
        format: request.format,
        config: buildOpenCodeConfig(request.agent),
      })
    }),
  )

  it.effect("passes through native openai gpt-5.4-mini models without provider overrides", () =>
    Effect.gen(function* () {
      let receivedRequest: OpenCodeSdkPromptRequest | undefined

      const sdkRuntime = makeOpenCodeSdkRuntime((request) => {
        receivedRequest = request

        return Effect.succeed({
          response: '{"summary":"Summary","verdict":"pass","findings":[],"unmappedNotes":[]}',
        })
      })

      const request = makeOpenCodeRunRequest({
        workspace: process.cwd(),
        model: "openai/gpt-5.4-mini",
      })

      yield* runOpenCode(request, sdkRuntime)

      expect(receivedRequest?.model).toEqual({
        providerID: "openai",
        modelID: "gpt-5.4-mini",
      })
      expect(receivedRequest?.config).toEqual(buildOpenCodeConfig(request.agent))
    }),
  )

  it("denies by default and allows inspection plus unrestricted shell verification", () => {
    const config = buildOpenCodeConfig("azdo-review")
    const permissions = config.agents["azdo-review"]?.permissions ?? []

    // V2 asks on unmatched requests, which would hang a headless run, and the last match wins.
    expect(permissions[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
    expect(permissions.slice(1).every((rule) => rule.effect === "allow")).toBe(true)
    expect(new Set(permissions.slice(1).map((rule) => rule.action))).toEqual(
      new Set(["read", "glob", "grep", "shell", "external_directory", "skill", OPEN_CODE_STRUCTURED_OUTPUT_TOOL]),
    )
    expect(permissions.find((rule) => rule.action === "shell")).toEqual({
      action: "shell",
      resource: "*",
      effect: "allow",
    })
  })

  it.effect("returns structured output and model error metadata from the sdk runtime", () =>
    Effect.gen(function* () {
      const result = yield* runOpenCode(
        makeOpenCodeRunRequest(),
        makeOpenCodeSdkRuntime(() =>
          Effect.succeed({
            response: '{"summary":"Summary"}',
            structured: {
              summary: "Summary",
              verdict: "pass",
              findings: [],
              unmappedNotes: [],
            },
            sessionId: "ses_123",
            usage: {
              costUsd: 0.12,
              tokens: {
                input: 100,
                output: 20,
                reasoning: 5,
                cacheRead: 10,
                cacheWrite: 2,
              },
            },
            modelError: {
              name: "provider.invalid-request",
              message: "schema mismatch",
            },
          }),
        ),
      )

      expect(result).toEqual({
        response: '{"summary":"Summary"}',
        structured: {
          summary: "Summary",
          verdict: "pass",
          findings: [],
          unmappedNotes: [],
        },
        sessionId: "ses_123",
        usage: {
          costUsd: 0.12,
          tokens: {
            input: 100,
            output: 20,
            reasoning: 5,
            cacheRead: 10,
            cacheWrite: 2,
          },
        },
        modelError: {
          name: "provider.invalid-request",
          message: "schema mismatch",
        },
      })
    }),
  )

  it.effect.each(["gpt-5.4", "/gpt-5.4", "openai/"])("rejects malformed model %s before invoking the SDK", (model) =>
    Effect.gen(function* () {
      let prompts = 0

      const sdkRuntime = makeOpenCodeSdkRuntime(() => {
        prompts += 1

        return Effect.succeed({ response: "usable response" })
      })

      const failure = yield* runOpenCode(makeOpenCodeRunRequest({ model }), sdkRuntime).pipe(Effect.flip)

      expect(failure._tag).toBe("@open-azdo/core/OpenCodeOutputError")
      expect(failure).toMatchObject({ output: model })
      expect(prompts).toBe(0)
    }),
  )

  it.effect("salvages partial text for assistant output errors", () =>
    Effect.gen(function* () {
      const response = '{"verdict":"concerns","findings":[],"unmappedNotes":[]}'

      const result = yield* decodePromptResult({
        sessionId: "ses_123",
        latest: assistantMessage({
          content: [{ type: "text", text: response }],
          error: { type: "provider.output-length", message: "Output limit reached" },
        }),
        structured: undefined,
        idle: idleMessage({ outcome: "failed" }),
        usage,
      })

      expect(result).toEqual({
        response,
        sessionId: "ses_123",
        usage,
        modelError: {
          name: "provider.output-length",
          message: "Output limit reached",
        },
      })
    }),
  )

  it.effect("keeps a submitted result when a later model call fails", () =>
    Effect.gen(function* () {
      const structured = { verdict: "pass", findings: [], unmappedNotes: [] }
      const error = { type: "provider.invalid-request", message: "Context too long" }

      const result = yield* decodePromptResult({
        sessionId: "ses_456",
        latest: assistantMessage({ error }),
        structured,
        idle: idleMessage({ outcome: "failed", error }),
        usage,
      })

      expect(result).toEqual({
        response: "",
        structured,
        sessionId: "ses_456",
        usage,
        modelError: { name: error.type, message: error.message },
      })
    }),
  )

  it.effect("fails turns that end without a usable payload", () =>
    Effect.gen(function* () {
      const error = {
        type: "provider.auth",
        message: "Provider request failed.",
        response: { body: "echoed-request-secret" },
      }

      const failure = yield* decodePromptResult({
        sessionId: "ses_789",
        latest: undefined,
        structured: undefined,
        idle: idleMessage({ outcome: "failed", error }),
        usage,
      }).pipe(Effect.flip)

      expect(failure._tag).toBe("@open-azdo/core/OpenCodeOutputError")
      expect(JSON.stringify(failure)).toContain("Provider request failed.")
      expect(JSON.stringify(failure)).not.toContain("echoed-request-secret")
    }),
  )

  it.effect("fails interrupted turns that end without a usable payload", () =>
    Effect.gen(function* () {
      const failure = yield* decodePromptResult({
        sessionId: "ses_789",
        latest: undefined,
        structured: undefined,
        idle: idleMessage({ outcome: "interrupted" }),
        usage,
      }).pipe(Effect.flip)

      expect(failure._tag).toBe("@open-azdo/core/OpenCodeInvocationError")
    }),
  )

  it.effect("aborts the event subscription when acquisition is interrupted", () =>
    Effect.gen(function* () {
      let capturedSignal: AbortSignal | undefined

      const fiber = yield* subscribeToOpenCodeEvents({
        client: makeEventClient((options) => {
          capturedSignal = options?.signal

          return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }
        }),
        lifetime: new AbortController().signal,
      }).pipe(Effect.forkChild)

      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)

      expect(capturedSignal?.aborted).toBe(true)
    }),
  )

  it.effect("continues without progress when the event stream never connects", () =>
    Effect.gen(function* () {
      let capturedSignal: AbortSignal | undefined
      const subscribed = yield* Deferred.make<void>()

      const fiber = yield* withOpenCodeProgressSubscription(
        {
          client: makeEventClient((options) => {
            capturedSignal = options?.signal
            Deferred.doneUnsafe(subscribed, Exit.void)

            return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => undefined) }) }
          }),
          sessionId: "ses_target",
        },
        Effect.succeed("prompted"),
      ).pipe(Effect.forkChild)

      yield* Deferred.await(subscribed)
      yield* Effect.yieldNow
      yield* TestClock.adjust("5 seconds")

      const output = yield* Fiber.join(fiber)

      expect(output).toBe("prompted")
      expect(capturedSignal?.aborted).toBe(true)
    }).pipe(withSilentLogs),
  )

  it.effect("cleans up the progress subscription without logging abort warnings", () =>
    Effect.gen(function* () {
      let capturedSignal: AbortSignal | undefined
      let streamClosed = false
      const streamStarted = Promise.withResolvers<void>()
      const streamSettled = Promise.withResolvers<void>()

      const output = yield* collectEffectConsole(
        withOpenCodeProgressSubscription(
          {
            client: makeEventClient((options) => {
              capturedSignal = options?.signal

              return {
                async *[Symbol.asyncIterator]() {
                  yield connectedEvent

                  try {
                    streamStarted.resolve()

                    await new Promise((_, reject) => {
                      options?.signal?.addEventListener(
                        "abort",
                        () => {
                          const error = new Error("stream aborted")
                          error.name = "AbortError"
                          reject(error)
                        },
                        { once: true },
                      )
                    })
                  } finally {
                    streamClosed = true
                    streamSettled.resolve()
                  }
                },
              }
            }),
            sessionId: "ses_target",
          },
          Effect.tryPromise(() => streamStarted.promise).pipe(Effect.as("done")),
        ),
      )

      yield* Effect.promise(() => streamSettled.promise)

      expect(output.value).toBe("done")
      expect(capturedSignal?.aborted).toBe(true)
      expect(streamClosed).toBe(true)
      expect(
        output.errorLines.some((line) =>
          String(line).includes("OpenCode event stream failed. Continuing without live progress updates."),
        ),
      ).toBe(false)
    }),
  )

  it.effect("filters progress events to the active session", () =>
    Effect.gen(function* () {
      const logs = yield* collectProgressLogs(
        makeEventStream([
          executionStarted("ses_other"),
          executionStarted("ses_target"),
          toolStarted("ses_other", "call_other", "shell"),
          toolCalled("ses_other", "call_other", { command: "echo ignored" }),
        ]),
      )

      expect(logs.map((log) => log.message)).toEqual(["OpenCode assistant is working."])
    }),
  )

  it("dedupes repeated retry attempts", () => {
    const logs = reduceProgressLogs([
      retryScheduled("ses_target", 1),
      retryScheduled("ses_target", 1),
      retryScheduled("ses_target", 2),
    ])

    expect(logs).toEqual([
      {
        level: "info",
        message: "OpenCode is retrying the assistant response.",
        fields: { attempt: 1, nextDelayMs: 500, retryMessage: "Rate limited" },
      },
      {
        level: "info",
        message: "OpenCode is retrying the assistant response.",
        fields: { attempt: 2, nextDelayMs: 500, retryMessage: "Rate limited" },
      },
    ])
  })

  it("summarizes tool progress without raw tool output", () => {
    const logs = reduceProgressLogs([
      toolStarted("ses_target", "call_1", "shell"),
      toolCalled("ses_target", "call_1", { command: "git diff HEAD~1 HEAD" }),
      toolStarted("ses_target", "call_2", "glob"),
      toolCalled("ses_target", "call_2", { pattern: "src/**/*.ts" }),
      toolFailed("ses_target", "call_2", "x".repeat(300)),
    ])

    expect(logs.map((log) => log.message)).toEqual(["🔧 git diff HEAD~1 HEAD", "✱ src/**/*.ts", "⚠️ glob: src/**/*.ts"])
    expect(logs[2]?.level).toBe("warning")
    expect(String(logs[2]?.fields?.error).length).toBeLessThan(300)
  })

  it("summarizes session errors", () => {
    const logs = reduceProgressLogs([executionFailed("ses_target", "provider.auth", "Invalid API key")])

    expect(logs).toEqual([
      {
        level: "warning",
        message: "OpenCode reported a session error.",
        fields: { name: "provider.auth", errorMessage: "Invalid API key" },
      },
    ])
  })

  it.effect("downgrades event stream failures to a warning", () =>
    Effect.gen(function* () {
      const logs = yield* collectProgressLogs(
        makeEventStream([], {
          failWith: new Error("stream broke"),
        }),
      )

      expect(logs.map((entry) => entry.message)).toEqual([
        "OpenCode event stream failed. Continuing without live progress updates.",
      ])
      expect(logs[0]?.annotations?.detail).toEqual(expect.stringContaining("stream broke"))
    }),
  )
})
