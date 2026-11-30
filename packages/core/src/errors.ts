import { Schema } from "effect"

export class CommandExecutionError extends Schema.TaggedError<CommandExecutionError>()(
  "@open-azdo/core/CommandExecutionError",
  {
    message: Schema.String,
    operation: Schema.String,
    command: Schema.Array(Schema.String),
    cwd: Schema.String,
    detail: Schema.String,
    stderr: Schema.String,
    exitCode: Schema.Number,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export class GitCommandError extends Schema.TaggedError<GitCommandError>()("@open-azdo/core/GitCommandError", {
  message: Schema.String,
  operation: Schema.String,
  command: Schema.String,
  cwd: Schema.String,
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class MissingGitHistoryError extends Schema.TaggedError<MissingGitHistoryError>()(
  "@open-azdo/core/MissingGitHistoryError",
  {
    message: Schema.String,
    remediation: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export class OpenCodeInvocationError extends Schema.TaggedError<OpenCodeInvocationError>()(
  "@open-azdo/core/OpenCodeInvocationError",
  {
    message: Schema.String,
    stderr: Schema.String,
    exitCode: Schema.Number,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export class OpenCodeOutputError extends Schema.TaggedError<OpenCodeOutputError>()(
  "@open-azdo/core/OpenCodeOutputError",
  {
    message: Schema.String,
    output: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}
