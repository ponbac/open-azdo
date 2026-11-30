import { Schema } from "effect"

export class AzureDevOpsHttpError extends Schema.TaggedError<AzureDevOpsHttpError>()(
  "@open-azdo/azdo/AzureDevOpsHttpError",
  {
    message: Schema.String,
    url: Schema.String,
    status: Schema.Number,
    body: Schema.String,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}

export class AzureDevOpsDecodeError extends Schema.TaggedError<AzureDevOpsDecodeError>()(
  "@open-azdo/azdo/AzureDevOpsDecodeError",
  {
    message: Schema.String,
    url: Schema.String,
    body: Schema.String,
    issues: Schema.Array(Schema.String),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {}
