import { Array as EffectArray, Cause, Effect, Layer, Predicate, Redacted, type Schema } from "effect"
import * as Logger from "effect/Logger"

const REDACTED = "<redacted>"
const DEFAULT_PREVIEW_LENGTH = 400
const OPEN_AZDO_ERROR_PREFIX = "@open-azdo/"

const SECRET_STRING_PATTERNS = [
  /authorization:\s*(?:basic|bearer)\s+[^\s"']+/gi,
  /https?:\/\/[^/\s:@]+:[^@\s]+@/gi,
  /open_azdo_live_access_token=[^\s"']+/gi,
] as const

const sanitizeKey = (key: string) => {
  const normalized = key.toLowerCase()

  return normalized.includes("token") || normalized.includes("secret") || normalized.includes("password")
}

const sanitizeString = (value: string) =>
  SECRET_STRING_PATTERNS.reduce((current, pattern) => current.replace(pattern, REDACTED), value)

/** Values supported by structured operational logs; arbitrary SDK/runtime objects must be projected first. */
export type LogValue =
  | string
  | number
  | boolean
  | bigint
  | null
  | undefined
  | Error
  | Redacted.Redacted<string>
  | ReadonlyArray<LogValue>
  | LogFields

/** Named operational fields, recursively restricted to printable values with explicit error/redaction support. */
export interface LogFields {
  readonly [key: string]: LogValue
}

/** Redacts supported log values into JSON, omitting absent object fields and preserving array positions. */
export function sanitizeForLog(value: LogFields): Schema.JsonObject
export function sanitizeForLog(value: ReadonlyArray<LogValue>): Schema.JsonArray
export function sanitizeForLog(value: LogValue): Schema.Json | undefined
export function sanitizeForLog(value: LogValue): Schema.Json | undefined {
  if (Redacted.isRedacted(value)) {
    return REDACTED
  }

  if (value instanceof Error) {
    return {
      name: sanitizeString(value.name),
      message: sanitizeString(value.message),
    }
  }

  if (EffectArray.isArray<LogValue>(value)) {
    return value.map((nested) => sanitizeForLog(nested) ?? null)
  }

  if (Predicate.isString(value)) {
    return sanitizeString(value)
  }

  if (Predicate.isBigInt(value)) {
    return String(value)
  }

  if (value === null || value === undefined || Predicate.isBoolean(value) || Predicate.isNumber(value)) {
    return value
  }

  const sanitized: Array<[string, Schema.Json]> = []

  for (const [key, nested] of Object.entries(value)) {
    const next = sanitizeKey(key) ? REDACTED : sanitizeForLog(nested)

    if (next !== undefined) {
      sanitized.push([key, next])
    }
  }

  // Preserve reserved names such as __proto__ as data instead of invoking object setters.
  return Object.fromEntries(sanitized)
}

/** Bounds diagnostic previews while retaining the omitted character count. */
export const truncateForLog = (value: string, maxLength = DEFAULT_PREVIEW_LENGTH) => {
  if (value.length <= maxLength) {
    return value
  }

  return `${value.slice(0, maxLength)}... [truncated ${value.length - maxLength} chars]`
}

/**
 * Formats an Effect failure cause for CLI and workflow stderr logs.
 * Projects namespaced `@open-azdo/*` tagged errors back to their short public
 * name and message so retained `Schema.Defect` causes stay available internally
 * without leaking nested upstream error details into pipeline output.
 */
export const formatFailureCause = <E>(cause: Cause.Cause<E>): string => {
  // Match Effect's Cause.pretty behavior: preserve whole-cause formatting for interrupt-only causes,
  // and suppress sibling Interrupt reasons when a real failure or defect is present.
  if (!Cause.hasFails(cause) && !Cause.hasDies(cause)) {
    return Cause.pretty(cause)
  }

  const activeReasons = cause.reasons.filter((reason) => !Cause.isInterruptReason(reason))

  return activeReasons
    .map((reason) => {
      if (
        Cause.isFailReason(reason) &&
        Predicate.isObject(reason.error) &&
        Predicate.hasProperty(reason.error, "_tag") &&
        Predicate.isString(reason.error._tag) &&
        reason.error._tag.startsWith(OPEN_AZDO_ERROR_PREFIX)
      ) {
        const shortTag = reason.error._tag.slice(reason.error._tag.lastIndexOf("/") + 1)

        const message =
          Predicate.hasProperty(reason.error, "message") && Predicate.isString(reason.error.message)
            ? reason.error.message
            : ""

        return message.length > 0 ? `${shortTag}: ${message}` : shortTag
      }

      return Cause.pretty(Cause.fromReasons([reason]))
    })
    .join("\n")
}

/** Emits colorized human-readable operational logs on stderr, leaving stdout for command results. */
export const PrettyLoggerLayer = Logger.layer([Logger.consolePretty({ colors: true, mode: "tty" })]).pipe(
  Layer.provideMerge(Layer.succeed(Logger.LogToStderr)(true)),
)

/** Emits structured JSON operational logs on stderr, leaving stdout for command results. */
export const JsonLoggerLayer = Logger.layer([Logger.withConsoleError(Logger.formatJson)]).pipe(
  Layer.provideMerge(Layer.succeed(Logger.LogToStderr)(true)),
)

const withSanitizedAnnotations = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  fields?: LogFields,
): Effect.Effect<A, E, R> => {
  if (!fields || Object.keys(fields).length === 0) {
    return effect
  }

  return effect.pipe(Effect.annotateLogs(sanitizeForLog(fields)))
}

/** Attach safe, recursively redacted operational fields to an effect's log context. */
export const withLogAnnotations =
  (fields?: LogFields) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    withSanitizedAnnotations(effect, fields)

/** Emit an informational message with safe operational fields. */
export const logInfo = (message: string, fields?: LogFields) =>
  withSanitizedAnnotations(Effect.logInfo(message), fields)

/** Emit an error message with safe operational fields. */
export const logError = (message: string, fields?: LogFields) =>
  withSanitizedAnnotations(Effect.logError(message), fields)

/** Emit a warning message with safe operational fields. */
export const logWarning = (message: string, fields?: LogFields) =>
  withSanitizedAnnotations(Effect.logWarning(message), fields)

/** Emit a debug message with safe operational fields. */
export const logDebug = (message: string, fields?: LogFields) =>
  withSanitizedAnnotations(Effect.logDebug(message), fields)
