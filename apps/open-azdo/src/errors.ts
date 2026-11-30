import { Schema } from "effect"

export class ConfigError extends Schema.TaggedError<ConfigError>()("@open-azdo/cli/ConfigError", {
  message: Schema.String,
  issues: Schema.Array(Schema.String),
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class OperationalError extends Schema.TaggedError<OperationalError>()("@open-azdo/cli/OperationalError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}
