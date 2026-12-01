import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"

import { Effect, Exit, Schema } from "effect"

import { BaseRuntimeLayer, JsonBaseRuntimeLayer } from "@open-azdo/core/base-runtime"
import { formatFailureCause, logError } from "@open-azdo/core/logging"
import { withoutAzureDevOpsCredentials } from "@open-azdo/core/opencode"
import { runReviewWorkflow } from "@open-azdo/workflows/review"

import { AppConfig, ReviewCommandInput, type ReviewCliInput } from "./AppConfig"
import { OperationalError } from "./errors"
import { executeSandboxCapture } from "./SandboxCapture"
import { SandboxCaptureCommandInput, type SandboxCaptureCliInput } from "./SandboxCaptureConfig"
import { ReviewRuntimeLayer, SandboxCaptureRuntimeLayer } from "./Runtime"

const PositiveIntSchema = Schema.Int.check(Schema.isGreaterThan(0))

const withCliLogger = <A, E, R>(effect: Effect.Effect<A, E, R>, jsonLogs: boolean) =>
  effect.pipe(Effect.provide(jsonLogs ? JsonBaseRuntimeLayer : BaseRuntimeLayer))

export const executeReview = Effect.gen(function* () {
  const config = yield* AppConfig

  return yield* runReviewWorkflow({
    ...config,
    inheritedEnv: withoutAzureDevOpsCredentials(process.env),
  })
})

export const executeReviewWithInput = (input: ReviewCliInput) =>
  executeReview.pipe(Effect.provide(ReviewRuntimeLayer), Effect.provideService(ReviewCommandInput, input))

export const executeSandboxCaptureWithInput = (input: SandboxCaptureCliInput) =>
  executeSandboxCapture.pipe(
    Effect.provide(SandboxCaptureRuntimeLayer),
    Effect.provideService(SandboxCaptureCommandInput, input),
  )

const runReviewCommand = (input: ReviewCliInput) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(executeReviewWithInput(input))

    if (!Exit.isSuccess(exit)) {
      const failureReason = formatFailureCause(exit.cause)
      yield* withCliLogger(
        logError("open-azdo failed during startup.", {
          cause: failureReason,
        }),
        input.json,
      )

      return yield* new OperationalError({
        message: "open-azdo failed during startup.",
        cause: exit.cause,
      })
    }

    if (exit.value === 0) {
      return
    }

    return yield* new OperationalError({
      message: "open-azdo exited with a non-zero status.",
    })
  })

const runSandboxCaptureCommand = (input: SandboxCaptureCliInput) =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(executeSandboxCaptureWithInput(input))

    if (!Exit.isSuccess(exit)) {
      const failureReason = formatFailureCause(exit.cause)
      yield* withCliLogger(
        logError("open-azdo failed during sandbox capture.", {
          cause: failureReason,
        }),
        input.json,
      )

      return yield* new OperationalError({
        message: "open-azdo failed during sandbox capture.",
        cause: exit.cause,
      })
    }

    if (exit.value === 0) {
      return
    }

    return yield* new OperationalError({
      message: "open-azdo sandbox capture exited with a non-zero status.",
    })
  })

const reviewCommandConfig = {
  model: Flag.String("model").pipe(Flag.optional, Flag.withDescription("Model id, for example openai/gpt-5.4.")),
  opencodeVariant: Flag.String("opencode-variant").pipe(
    Flag.optional,
    Flag.withDescription("Provider-specific variant or reasoning level."),
  ),
  opencodeTimeout: Flag.String("opencode-timeout").pipe(
    Flag.optional,
    Flag.withDescription('OpenCode timeout, for example "5 minutes" or "1 hour".'),
  ),
  workspace: Flag.String("workspace").pipe(Flag.optional, Flag.withDescription("Workspace path.")),
  organization: Flag.String("organization").pipe(Flag.optional, Flag.withDescription("Azure DevOps organization.")),
  project: Flag.String("project").pipe(Flag.optional, Flag.withDescription("Azure DevOps project.")),
  repositoryId: Flag.String("repository-id").pipe(Flag.optional, Flag.withDescription("Azure DevOps repository id.")),
  pullRequestId: Flag.Int("pull-request-id").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.optional,
    Flag.withDescription("Azure DevOps pull request id."),
  ),
  collectionUrl: Flag.String("collection-url").pipe(
    Flag.optional,
    Flag.withDescription("Azure DevOps collection url."),
  ),
  agent: Flag.String("agent").pipe(Flag.optional, Flag.withDescription("OpenCode agent name.")),
  promptFile: Flag.String("prompt-file").pipe(
    Flag.optional,
    Flag.withDescription("Path to an additional prompt file."),
  ),
  dryRun: Flag.Boolean("dry-run").pipe(Flag.withDefault(false), Flag.withDescription("Do not publish comments.")),
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Emit machine-readable JSON.")),
} as const

export const reviewCommand = Command.make("review", reviewCommandConfig).pipe(
  Command.withDescription("Review an Azure DevOps pull request with OpenCode."),
  Command.withHandler((input) => runReviewCommand(input)),
)

const sandboxCaptureCommandConfig = {
  model: Flag.String("model").pipe(Flag.optional, Flag.withDescription("Model id, for example openai/gpt-5.4.")),
  opencodeVariant: Flag.String("opencode-variant").pipe(
    Flag.optional,
    Flag.withDescription("Provider-specific variant or reasoning level."),
  ),
  opencodeTimeout: Flag.String("opencode-timeout").pipe(
    Flag.optional,
    Flag.withDescription('OpenCode timeout, for example "5 minutes" or "1 hour".'),
  ),
  workspace: Flag.String("workspace").pipe(Flag.optional, Flag.withDescription("Workspace path.")),
  organization: Flag.String("organization").pipe(Flag.optional, Flag.withDescription("Azure DevOps organization.")),
  project: Flag.String("project").pipe(Flag.optional, Flag.withDescription("Azure DevOps project.")),
  repositoryId: Flag.String("repository-id").pipe(Flag.optional, Flag.withDescription("Azure DevOps repository id.")),
  pullRequestId: Flag.Int("pull-request-id").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.optional,
    Flag.withDescription("Azure DevOps pull request id."),
  ),
  collectionUrl: Flag.String("collection-url").pipe(
    Flag.optional,
    Flag.withDescription("Azure DevOps collection url."),
  ),
  output: Flag.String("output").pipe(Flag.optional, Flag.withDescription("Output path for the sandbox capture JSON.")),
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Emit machine-readable JSON.")),
} as const

export const sandboxCaptureCommand = Command.make("capture", sandboxCaptureCommandConfig).pipe(
  Command.withDescription("Capture a real Azure DevOps PR review run into a local sandbox artifact."),
  Command.withHandler((input) => runSandboxCaptureCommand(input)),
)

export const sandboxCommand = Command.make("sandbox").pipe(
  Command.withDescription("Sandbox tooling for live capture and local preview."),
  Command.withSubcommands([sandboxCaptureCommand]),
)

export const openAzdoCli = Command.make("open-azdo").pipe(
  Command.withDescription("Secure Azure DevOps pull-request review CLI powered by OpenCode."),
  Command.withSubcommands([reviewCommand, sandboxCommand]),
)
