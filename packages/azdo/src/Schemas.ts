import { Effect, Match, Option, Schema, SchemaGetter } from "effect"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

const isHttpCollectionUrl = (value: string): boolean => {
  if (value.includes("?") || value.includes("#")) {
    return false
  }

  try {
    const url = new URL(value)

    return (url.protocol === "http:" || url.protocol === "https:") && url.search === "" && url.hash === ""
  } catch {
    return false
  }
}

/** Non-empty Azure DevOps organization name. */
export const OrganizationName = NonEmptyString.pipe(Schema.brand("OrganizationName"))

export type OrganizationName = typeof OrganizationName.Type

/** Non-empty Azure DevOps project name. */
export const ProjectName = NonEmptyString.pipe(Schema.brand("ProjectName"))

export type ProjectName = typeof ProjectName.Type

/** Validated HTTP(S) Azure DevOps collection base URL without surrounding whitespace, trailing slashes, queries, or fragments. */
export const CollectionUrl = NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.makeFilter(isHttpCollectionUrl, {
    identifier: "HttpCollectionUrl",
    expected: "an http or https URL without query parameters or fragments",
  }),
  Schema.makeFilter((value) => !value.endsWith("/"), {
    identifier: "NormalizedCollectionUrl",
    expected: "a collection URL without trailing slashes",
  }),
).pipe(Schema.brand("CollectionUrl"))

export type CollectionUrl = typeof CollectionUrl.Type

/** Trims surrounding whitespace, strips trailing slashes, and validates an HTTP(S) Azure DevOps collection URL. */
export const CollectionUrlFromString = Schema.String.pipe(
  Schema.decodeTo(CollectionUrl, {
    decode: SchemaGetter.transform((value) => value.trim().replace(/\/+$/, "")),
    encode: SchemaGetter.passthrough(),
  }),
)

/** Non-empty Azure DevOps Git repository identifier. */
export const RepositoryId = NonEmptyString.pipe(Schema.brand("RepositoryId"))

export type RepositoryId = typeof RepositoryId.Type

/** Positive integer Azure DevOps pull-request identifier. */
export const PullRequestId = PositiveInt.pipe(Schema.brand("PullRequestId"))

export type PullRequestId = typeof PullRequestId.Type

/** Positive integer Azure DevOps pull-request discussion thread identifier. */
export const ThreadId = PositiveInt.pipe(Schema.brand("ThreadId"))

export type ThreadId = typeof ThreadId.Type

/** Positive integer Azure DevOps pull-request thread comment identifier. */
export const CommentId = PositiveInt.pipe(Schema.brand("CommentId"))

export type CommentId = typeof CommentId.Type

/** Positive integer Azure DevOps work-item identifier. */
export const WorkItemId = PositiveInt.pipe(Schema.brand("WorkItemId"))

export type WorkItemId = typeof WorkItemId.Type

/** Trimmed, non-empty Azure DevOps authenticated user identity identifier. */
export const IdentityId = Schema.String.check(Schema.isTrimmed(), Schema.isNonEmpty()).pipe(Schema.brand("IdentityId"))

export type IdentityId = typeof IdentityId.Type

/** Token-authoritative connection data; missing or blank authenticated identities cannot establish ownership. */
export const ConnectionDataResponseSchema = Schema.Struct({
  authenticatedUser: Schema.Struct({
    id: Schema.Trim.pipe(Schema.decodeTo(IdentityId)),
  }),
})

export const PullRequestWorkItemRefSchema = Schema.Struct({
  id: Schema.String,
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export type PullRequestWorkItemRef = {
  readonly id: string
  readonly url?: string | undefined
}

const IdentityRefSchema = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const PullRequestRepositorySchema = Schema.Struct({
  id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  remoteUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  webUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const PullRequestCommitRefSchema = Schema.Struct({
  commitId: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const PullRequestMetadataResponseSchema = Schema.Struct({
  pullRequestId: Schema.optionalKey(Schema.NullOr(PullRequestId)),
  title: Schema.String,
  description: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  sourceRefName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  targetRefName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdBy: Schema.optionalKey(Schema.NullOr(IdentityRefSchema)),
  repository: Schema.optionalKey(Schema.NullOr(PullRequestRepositorySchema)),
  lastMergeSourceCommit: Schema.optionalKey(Schema.NullOr(PullRequestCommitRefSchema)),
  workItemRefs: Schema.optionalKey(Schema.Array(PullRequestWorkItemRefSchema)),
})

export const PullRequestWorkItemsResponseSchema = Schema.Array(PullRequestWorkItemRefSchema)

export type PullRequestMetadata = {
  readonly pullRequestId?: PullRequestId | undefined
  readonly title: string
  readonly description: string
  readonly url?: string | undefined
  readonly sourceRefName?: string | undefined
  readonly targetRefName?: string | undefined
  readonly createdByDisplayName?: string | undefined
  readonly repository?: {
    readonly id?: RepositoryId | undefined
    readonly name?: string | undefined
    readonly remoteUrl?: string | undefined
    readonly webUrl?: string | undefined
  }
  readonly sourceCommitId?: string | undefined
  readonly workItemRefs: ReadonlyArray<PullRequestWorkItemRef>
}

const ExistingThreadStatusSchema = Schema.Union([
  Schema.Int,
  Schema.Literal("active"),
  Schema.Literal("fixed"),
  Schema.Literal("wontFix"),
  Schema.Literal("closed"),
  Schema.Literal("byDesign"),
  Schema.Literal("pending"),
])

const ThreadCommentTypeSchema = Schema.Union([
  Schema.Int,
  Schema.Literal("text"),
  Schema.Literal("codeChange"),
  Schema.Literal("system"),
])

const NullableIntSchema = Schema.NullOr(Schema.Int)

export const ExistingThreadCommentSchema = Schema.Struct({
  id: CommentId,
  content: Schema.optionalKey(Schema.NullOr(Schema.String)),
  publishedDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
  isDeleted: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  commentType: Schema.optionalKey(Schema.NullOr(ThreadCommentTypeSchema)),
  author: Schema.optionalKey(Schema.NullOr(IdentityRefSchema)),
})

export const ExistingThreadSchema = Schema.Struct({
  id: ThreadId,
  isDeleted: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  status: Schema.optionalKey(Schema.NullOr(ExistingThreadStatusSchema)),
  comments: Schema.Array(ExistingThreadCommentSchema),
  threadContext: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        filePath: Schema.optionalKey(Schema.String),
        rightFileStart: Schema.optionalKey(
          Schema.Struct({
            line: Schema.optionalKey(NullableIntSchema),
            offset: Schema.optionalKey(NullableIntSchema),
          }),
        ),
        rightFileEnd: Schema.optionalKey(
          Schema.Struct({
            line: Schema.optionalKey(NullableIntSchema),
            offset: Schema.optionalKey(NullableIntSchema),
          }),
        ),
      }),
    ),
  ),
})

export type ExistingThread = Schema.Schema.Type<typeof ExistingThreadSchema>

export const ExistingThreadsResponseSchema = Schema.Struct({
  value: Schema.optionalKey(Schema.Array(ExistingThreadSchema)),
})

export type ExistingThreadsResponse = Schema.Schema.Type<typeof ExistingThreadsResponseSchema>

const WorkItemAssignedToSchema = Schema.Union([
  Schema.String,
  Schema.Struct({
    displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.Null,
])

// Work item custom fields are sparse and heterogeneous. Ignore malformed optional
// enrichment fields at the response boundary while keeping required IDs strict.
const OptionalTextField = Schema.optionalKey(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.none())),
)

/** Accept complete decimal integers, never blank strings, hexadecimal values, or numeric prefixes. */
export const WorkItemIntegerSchema = Schema.Union([
  Schema.Int,
  Schema.String.check(Schema.isPattern(/^\s*[+-]?\d+\s*$/)).pipe(
    Schema.decodeTo(Schema.NumberFromString),
    Schema.decodeTo(Schema.Int),
  ),
])

const OptionalIntegerField = Schema.optionalKey(WorkItemIntegerSchema).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.none())),
)

const WorkItemFieldsSchema = Schema.Struct({
  "System.Title": OptionalTextField,
  "System.WorkItemType": OptionalTextField,
  "System.State": OptionalTextField,
  "Microsoft.VSTS.Common.Priority": OptionalIntegerField,
  "System.AssignedTo": Schema.optionalKey(WorkItemAssignedToSchema).pipe(
    Schema.catchDecoding(() => Effect.succeed(Option.none())),
  ),
  "System.Description": OptionalTextField,
  "Microsoft.VSTS.Common.AcceptanceCriteria": OptionalTextField,
  "Microsoft.VSTS.TCM.ReproSteps": OptionalTextField,
  "System.IterationPath": OptionalTextField,
  "System.AreaPath": OptionalTextField,
  "System.Tags": OptionalTextField,
})

const WorkItemRelationSchema = Schema.Struct({
  rel: Schema.optionalKey(Schema.NullOr(Schema.String)),
  url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  attributes: Schema.optionalKey(Schema.NullOr(Schema.Struct({ id: OptionalIntegerField }))),
})

export const WorkItemBatchItemSchema = Schema.Struct({
  id: WorkItemId,
  fields: Schema.optionalKey(WorkItemFieldsSchema),
  relations: Schema.optionalKey(Schema.NullOr(Schema.Array(WorkItemRelationSchema))),
})

export type WorkItemBatchItem = Schema.Schema.Type<typeof WorkItemBatchItemSchema>

export const WorkItemsBatchResponseSchema = Schema.Struct({
  value: Schema.optionalKey(Schema.Array(WorkItemBatchItemSchema)),
})

export type WorkItemsBatchResponse = Schema.Schema.Type<typeof WorkItemsBatchResponseSchema>

const WorkItemIdentitySchema = Schema.Struct({
  displayName: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

export const WorkItemCommentSchema = Schema.Struct({
  text: Schema.optionalKey(Schema.NullOr(Schema.String)),
  renderedText: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdDate: Schema.optionalKey(Schema.NullOr(Schema.String)),
  isDeleted: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  createdBy: Schema.optionalKey(Schema.NullOr(WorkItemIdentitySchema)),
})

export type WorkItemComment = Schema.Schema.Type<typeof WorkItemCommentSchema>

export const WorkItemCommentsResponseSchema = Schema.Struct({
  comments: Schema.optionalKey(Schema.Array(WorkItemCommentSchema)),
})

export type WorkItemCommentsResponse = Schema.Schema.Type<typeof WorkItemCommentsResponseSchema>

export const PullRequestWorkItemCommentSchema = Schema.Struct({
  author: Schema.String,
  createdAt: Schema.String,
  markdown: Schema.String,
})

export const PullRequestWorkItemRelationSchema = Schema.Struct({
  id: WorkItemId,
  title: Schema.optionalKey(Schema.String),
})

export const PullRequestWorkItemSchema = Schema.Struct({
  id: WorkItemId,
  title: Schema.String,
  workItemType: Schema.String,
  state: Schema.String,
  priority: Schema.optionalKey(Schema.Int),
  assignedTo: Schema.optionalKey(Schema.String),
  iterationPath: Schema.optionalKey(Schema.String),
  areaPath: Schema.optionalKey(Schema.String),
  tags: Schema.Array(Schema.String),
  descriptionMarkdown: Schema.optionalKey(Schema.String),
  acceptanceCriteriaMarkdown: Schema.optionalKey(Schema.String),
  reproStepsMarkdown: Schema.optionalKey(Schema.String),
  parent: Schema.optionalKey(
    Schema.Struct({
      id: WorkItemId,
      title: Schema.optionalKey(Schema.String),
    }),
  ),
  related: Schema.Array(PullRequestWorkItemRelationSchema),
  recentComments: Schema.Array(PullRequestWorkItemCommentSchema),
})

export type PullRequestWorkItem = {
  readonly id: WorkItemId
  readonly title: string
  readonly workItemType: string
  readonly state: string
  readonly priority?: number | undefined
  readonly assignedTo?: string | undefined
  readonly iterationPath?: string | undefined
  readonly areaPath?: string | undefined
  readonly tags: ReadonlyArray<string>
  readonly descriptionMarkdown?: string | undefined
  readonly acceptanceCriteriaMarkdown?: string | undefined
  readonly reproStepsMarkdown?: string | undefined
  readonly parent?: {
    readonly id: WorkItemId
    readonly title?: string | undefined
  }
  readonly related: ReadonlyArray<{
    readonly id: WorkItemId
    readonly title?: string | undefined
  }>
  readonly recentComments: ReadonlyArray<{
    readonly author: string
    readonly createdAt: string
    readonly markdown: string
  }>
}

/** Extracts a display name from an already decoded Azure DevOps assignee field. */
export const readAssignedToDisplayName = (
  value: Schema.Schema.Type<typeof WorkItemAssignedToSchema> | undefined,
): string | undefined =>
  Match.value(value).pipe(
    Match.when(Match.string, (name) => name.trim() || undefined),
    Match.when({ displayName: Match.string }, ({ displayName }) => displayName.trim() || undefined),
    Match.orElse(() => undefined),
  )

export const WorkItemAssignedToFieldSchema = WorkItemAssignedToSchema
