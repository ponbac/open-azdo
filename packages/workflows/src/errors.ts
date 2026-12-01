import { Schema } from "effect"

export class PromptFileError extends Schema.TaggedError<PromptFileError>()("@open-azdo/workflows/PromptFileError", {
  message: Schema.String,
  path: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

export class ReviewOutputValidationError extends Schema.TaggedError<ReviewOutputValidationError>()(
  "@open-azdo/workflows/ReviewOutputValidationError",
  {
    message: Schema.String,
    issues: Schema.Array(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}
