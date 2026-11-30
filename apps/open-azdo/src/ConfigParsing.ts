import { Effect, Option, Schema } from "effect"
import * as Duration from "effect/Duration"

import { CollectionUrlFromString } from "@open-azdo/azdo/schemas"

import { ConfigError } from "./errors"

const DEFAULT_OPENCODE_TIMEOUT = Duration.minutes(10)
const BARE_DURATION_REGEXP = /^-?\d+(?:\.\d+)?$/
const WHOLE_DECIMAL_DIGITS_REGEXP = /^\d+$/

const decodeWholeDecimalEnv = Schema.decodeUnknownOption(
  Schema.Trim.check(Schema.isPattern(WHOLE_DECIMAL_DIGITS_REGEXP)).pipe(Schema.decodeTo(Schema.NumberFromString)),
)

/** Parses a whole-string decimal integer from environment input, rejecting partial prefixes before schema branding. */
export const parsePullRequestIdEnv = (value: string | undefined): number | undefined =>
  Option.getOrUndefined(decodeWholeDecimalEnv(value))

const invalidOpenCodeTimeout = (value: string, issue: string, cause?: unknown) => {
  const base = {
    message: "Invalid OpenCode timeout.",
    issues: [`${issue} Received ${JSON.stringify(value)}.`, 'Use values like "300 seconds" or "5 minutes".'],
  }

  return cause !== undefined ? new ConfigError({ ...base, cause }) : new ConfigError(base)
}

/** Parse the shared finite, positive timeout policy, defaulting only when absent. */
export const resolveOpenCodeTimeout = Effect.fn("ConfigParsing.resolveOpenCodeTimeout")(function* (
  value: string | undefined,
) {
  if (value === undefined) {
    return DEFAULT_OPENCODE_TIMEOUT
  }

  const trimmed = value.trim()

  if (trimmed.length === 0) {
    return yield* invalidOpenCodeTimeout(value, "Timeout cannot be empty.")
  }

  if (BARE_DURATION_REGEXP.test(trimmed)) {
    return yield* invalidOpenCodeTimeout(value, "Timeout must include an explicit unit.")
  }

  const duration = yield* Schema.decodeUnknownEffect(Schema.DurationFromString)(trimmed).pipe(
    Effect.mapError((cause) =>
      invalidOpenCodeTimeout(value, "Timeout must use Effect duration syntax with an explicit unit.", cause),
    ),
  )

  if (!Duration.isFinite(duration)) {
    return yield* invalidOpenCodeTimeout(value, "Timeout must be finite.")
  }

  if (!Duration.isPositive(duration)) {
    return yield* invalidOpenCodeTimeout(value, "Timeout must be greater than zero.")
  }

  return duration
})

/** Reject malformed collection URLs and protocols unsupported by the Azure HTTP client, returning a normalized URL. */
export const validateCollectionUrl = Effect.fn("ConfigParsing.validateCollectionUrl")(function* (
  collectionUrl: string,
) {
  return yield* Schema.decodeUnknownEffect(CollectionUrlFromString)(collectionUrl).pipe(
    Effect.mapError(
      (error) =>
        new ConfigError({
          message: "Invalid Azure DevOps collection URL.",
          issues: [String(error)],
          cause: error,
        }),
    ),
  )
})
