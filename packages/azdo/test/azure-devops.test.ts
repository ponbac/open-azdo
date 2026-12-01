import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Predicate, Result, Schema } from "effect"
import { FetchHttpClient } from "effect/http"

import { AzureDevOpsClient, AzureDevOpsClientLive, IdentityId, PullRequestId, WorkItemId } from "@open-azdo/azdo/client"
import { type FetchLike, makeFetchMock, makeAzureContext, systemToken } from "./helpers"

const context = makeAzureContext()
const token = systemToken

const BatchRequestSchema = Schema.Struct({
  ids: Schema.Array(Schema.Int),
  fields: Schema.optionalKey(Schema.Array(Schema.String)),
  $expand: Schema.optionalKey(Schema.String),
  errorPolicy: Schema.String,
})

const parseJsonBody = async (body: BodyInit | null | undefined) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(BatchRequestSchema))(await new Response(body).text())

const isTitleOnlyBatchRequest = (body: { readonly fields?: ReadonlyArray<string> | undefined }) =>
  Array.isArray(body.fields) && body.fields.includes("System.Title") && body.fields.length === 1

const isWorkItemCommentsUrl = (url: string) => {
  const parsed = new URL(url)

  return (
    parsed.pathname === "/acme/project/_apis/wit/workItems/123/comments" &&
    parsed.searchParams.get("$top") === "20" &&
    parsed.searchParams.get("order") === "desc" &&
    parsed.searchParams.get("$expand") === "renderedText" &&
    parsed.searchParams.get("api-version") === "7.1-preview.4"
  )
}

const provideLiveClient =
  (fetchMock: FetchLike) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(FetchHttpClient.Fetch, fetchMock),
      Effect.provide(Layer.fresh(AzureDevOpsClientLive)),
    )

describe("azure devops", () => {
  it.effect("resolves the bearer token identity from collection connection data", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock((url, init) => {
        expect(url).toBe("https://dev.azure.com/acme/_apis/connectionData")
        expect(init?.method).toBe("GET")
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer system-token")

        return Response.json({
          authenticatedUser: { id: "bot-identity-id" },
          authorizedUser: { id: "different-identity-id" },
        })
      })

      const identityId = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getAuthenticatedIdentity({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(identityId).toBe(IdentityId.make("bot-identity-id"))
    }),
  )

  it.effect("rejects missing or blank authenticated identities without trusting authorizedUser", () =>
    Effect.gen(function* () {
      for (const response of [
        { authorizedUser: { id: "different-identity-id" } },
        { authenticatedUser: { id: "  " }, authorizedUser: { id: "different-identity-id" } },
      ]) {
        const { fetchMock } = makeFetchMock(() => Response.json(response))

        const error = yield* Effect.gen(function* () {
          const client = yield* AzureDevOpsClient

          return yield* client.getAuthenticatedIdentity({ context, token })
        }).pipe(provideLiveClient(fetchMock), Effect.flip)

        expect(error._tag).toBe("@open-azdo/azdo/AzureDevOpsDecodeError")
      }
    }),
  )

  it.effect("surfaces identity lookup rejection as a typed HTTP failure", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() => Response.json({ message: "Forbidden" }, { status: 403 }))

      const error = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getAuthenticatedIdentity({ context, token })
      }).pipe(provideLiveClient(fetchMock), Effect.flip)

      expect(error._tag).toBe("@open-azdo/azdo/AzureDevOpsHttpError")

      if (Predicate.isTagged(error, "@open-azdo/azdo/AzureDevOpsHttpError")) {
        expect(error.status).toBe(403)
      }
    }),
  )

  it.effect("decodes pull request metadata from the live client", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() =>
        Response.json({
          pullRequestId: 42,
          title: "Feature PR",
          description: "Adds a new export",
          sourceRefName: "refs/heads/feature",
          targetRefName: "refs/heads/main",
          createdBy: {
            displayName: "Annie Case",
          },
          repository: {
            id: "repo-1",
            name: "open-azdo",
            remoteUrl: "https://dev.azure.com/acme/project/_git/repo-1",
            webUrl: "https://dev.azure.com/acme/project/_git/repo-1",
          },
          lastMergeSourceCommit: {
            commitId: "abc123",
          },
          workItemRefs: [
            {
              id: "123",
              url: "https://dev.azure.com/acme/project/_apis/wit/workItems/123",
            },
          ],
        }),
      )

      const metadata = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestMetadata({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(metadata.title).toBe("Feature PR")
      expect(metadata.pullRequestId).toBe(PullRequestId.make(42))
      expect(metadata.sourceRefName).toBe("refs/heads/feature")
      expect(metadata.targetRefName).toBe("refs/heads/main")
      expect(metadata.createdByDisplayName).toBe("Annie Case")
      expect(metadata.repository?.name).toBe("open-azdo")
      expect(metadata.sourceCommitId).toBe("abc123")
      expect(metadata.workItemRefs).toEqual([
        {
          id: "123",
          url: "https://dev.azure.com/acme/project/_apis/wit/workItems/123",
        },
      ])
    }),
  )

  it.effect("normalizes missing pull request descriptions to an empty string", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() =>
        Response.json({
          title: "Feature PR",
          description: null,
          workItemRefs: [],
        }),
      )

      const metadata = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestMetadata({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(metadata.description).toBe("")
      expect(metadata.workItemRefs).toEqual([])
    }),
  )

  it.effect("falls back to the dedicated pull request work-items endpoint when metadata omits workItemRefs", () =>
    Effect.gen(function* () {
      const requestedUrls: string[] = []

      const { fetchMock } = makeFetchMock((url) => {
        requestedUrls.push(url)

        if (url.includes("/pullRequests/42?")) {
          return Response.json({
            title: "Feature PR",
            description: "Adds a new export",
          })
        }

        if (url.includes("/pullRequests/42/workitems?api-version=7.1-preview.1")) {
          return Response.json([
            {
              id: "123",
              url: "https://dev.azure.com/acme/project/_apis/wit/workItems/123",
            },
          ])
        }

        return Response.json({})
      })

      const metadata = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestMetadata({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(requestedUrls).toEqual([
        "https://dev.azure.com/acme/project/_apis/git/repositories/repo-1/pullRequests/42?includeWorkItemRefs=true&api-version=7.1",
        "https://dev.azure.com/acme/project/_apis/git/repositories/repo-1/pullRequests/42/workitems?api-version=7.1-preview.1",
      ])
      expect(metadata.workItemRefs).toEqual([
        {
          id: "123",
          url: "https://dev.azure.com/acme/project/_apis/wit/workItems/123",
        },
      ])
    }),
  )

  it.effect("fails when the live client receives malformed json", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() => new Response("{not-json", { status: 200 }))

      const error = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.listThreads({ context, token })
      }).pipe(provideLiveClient(fetchMock), Effect.flip)

      expect(error._tag).toBe("@open-azdo/azdo/AzureDevOpsHttpError")

      if (Predicate.isTagged(error, "@open-azdo/azdo/AzureDevOpsHttpError")) {
        expect(error.status).toBe(200)
      }
    }),
  )

  it.effect("fails when the live client receives an unexpected response shape", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() =>
        Response.json({
          value: [
            {
              id: "wrong-type",
            },
          ],
        }),
      )

      const error = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.listThreads({ context, token })
      }).pipe(provideLiveClient(fetchMock), Effect.flip)

      expect(error._tag).toBe("@open-azdo/azdo/AzureDevOpsDecodeError")
    }),
  )

  it.effect("maps non-2xx responses to AzureDevOpsHttpError", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() => Response.json({ message: "Nope" }, { status: 503 }))

      const exit = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.listThreads({ context, token })
      }).pipe(provideLiveClient(fetchMock), Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)

      if (Exit.isFailure(exit)) {
        const found = Cause.findError(exit.cause)
        expect(Result.isFailure(found)).toBe(false)

        if (!Result.isFailure(found)) {
          expect(found.success._tag).toBe("@open-azdo/azdo/AzureDevOpsHttpError")

          if (Predicate.isTagged(found.success, "@open-azdo/azdo/AzureDevOpsHttpError")) {
            expect(found.success.status).toBe(503)
          }
        }
      }
    }),
  )

  it.effect("decodes REST thread payloads with string statuses and nullable fields", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() =>
        Response.json({
          value: [
            {
              id: 123,
              status: "active",
              comments: [
                {
                  id: 456,
                  content: null,
                  publishedDate: "2026-03-22T09:00:00.000Z",
                  isDeleted: false,
                  commentType: 1,
                  author: {
                    id: "bot-identity-id",
                    displayName: "Annie Case",
                  },
                },
              ],
              threadContext: {
                filePath: "/src/example.ts",
                rightFileStart: {
                  line: 10,
                  offset: null,
                },
                rightFileEnd: {
                  line: 12,
                  offset: null,
                },
              },
            },
          ],
        }),
      )

      const threads = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.listThreads({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(threads).toHaveLength(1)
      expect(threads[0]?.status).toBe("active")
      expect(threads[0]?.comments[0]?.content).toBeNull()
      expect(threads[0]?.comments[0]?.author?.id).toBe("bot-identity-id")
      expect(threads[0]?.comments[0]?.author?.displayName).toBe("Annie Case")
      expect(threads[0]?.comments[0]?.publishedDate).toBe("2026-03-22T09:00:00.000Z")
    }),
  )

  it.effect("decodes system threads without status and with null thread context", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(() =>
        Response.json({
          value: [
            {
              id: 42833,
              comments: [
                {
                  id: 1,
                  content: "Policy status has been updated",
                },
              ],
              threadContext: null,
            },
          ],
        }),
      )

      const threads = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.listThreads({ context, token })
      }).pipe(provideLiveClient(fetchMock))

      expect(threads).toHaveLength(1)
      expect(threads[0]?.status).toBeUndefined()
      expect(threads[0]?.threadContext).toBeNull()
    }),
  )

  it.effect("fetches connected work items with related titles and markdown comments", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({
              value: [
                {
                  id: 456,
                  fields: {
                    "System.Title": "Parent title",
                  },
                },
                {
                  id: 789,
                  fields: {
                    "System.Title": "Related title",
                  },
                },
              ],
            })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Fix regression",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                  "Microsoft.VSTS.Common.Priority": 1,
                  "System.AssignedTo": {
                    displayName: "Jane Doe",
                  },
                  "System.Description": '<p>Hello <a href="https://example.com">world</a></p>',
                  "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Do the thing</li></ul>",
                  "Microsoft.VSTS.TCM.ReproSteps": "<p>Step 1</p>",
                  "System.IterationPath": "project\\Sprint 1",
                  "System.AreaPath": "project\\Area",
                  "System.Tags": "one; two",
                },
                relations: [
                  {
                    rel: "System.LinkTypes.Hierarchy-Reverse",
                    url: "https://dev.azure.com/acme/project/_apis/wit/workItems/456",
                  },
                  {
                    rel: "System.LinkTypes.Related",
                    url: "https://dev.azure.com/acme/project/_apis/wit/workItems/789",
                  },
                ],
              },
            ],
          })
        }

        if (isWorkItemCommentsUrl(url)) {
          return Response.json({
            comments: [
              {
                text: "fallback text",
                renderedText: "<p>Rendered comment</p>",
                createdDate: "2026-03-21T10:00:00.000Z",
                isDeleted: false,
                createdBy: {
                  displayName: "Reviewer",
                },
              },
              {
                text: "deleted",
                createdDate: "2026-03-21T09:00:00.000Z",
                isDeleted: true,
                createdBy: {
                  displayName: "Old Reviewer",
                },
              },
            ],
          })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(workItems).toEqual([
        {
          id: WorkItemId.make(123),
          title: "Fix regression",
          workItemType: "Bug",
          state: "Active",
          priority: 1,
          assignedTo: "Jane Doe",
          iterationPath: "project\\Sprint 1",
          areaPath: "project\\Area",
          tags: ["one", "two"],
          descriptionMarkdown: "Hello world",
          acceptanceCriteriaMarkdown: "-   Do the thing",
          reproStepsMarkdown: "Step 1",
          parent: {
            id: WorkItemId.make(456),
            title: "Parent title",
          },
          related: [
            {
              id: WorkItemId.make(789),
              title: "Related title",
            },
          ],
          recentComments: [
            {
              author: "Reviewer",
              createdAt: "2026-03-21T10:00:00.000Z",
              markdown: "Rendered comment",
            },
          ],
        },
      ])
    }),
  )

  it.effect.each([
    { invalidRef: "123invalid", priority: "2" },
    { invalidRef: "0x7c", priority: "2" },
    { invalidRef: "123invalid", priority: "" },
    { invalidRef: "123invalid", priority: "0x10" },
  ] as const)(
    "ignores malformed ref $invalidRef and priority $priority without losing valid work item context",
    ({ invalidRef, priority }) =>
      Effect.gen(function* () {
        const requestedIds: ReadonlyArray<number>[] = []

        const { fetchMock } = makeFetchMock(async (url, init) => {
          if (url.includes("/wit/workitemsbatch?")) {
            const body = await parseJsonBody(init?.body)
            requestedIds.push(body.ids)

            return Response.json({
              value: [
                {
                  id: 123,
                  fields: {
                    "System.Title": 7,
                    "Microsoft.VSTS.Common.Priority": priority,
                    "System.AssignedTo": { displayName: 3 },
                    "System.Description": "<p>Valid description</p>",
                  },
                },
              ],
            })
          }

          return Response.json({ comments: [] })
        })

        const workItems = yield* Effect.gen(function* () {
          const client = yield* AzureDevOpsClient

          return yield* client.getPullRequestWorkItems({
            context,
            token,
            workItemRefs: [{ id: invalidRef }, { id: "123" }],
          })
        }).pipe(provideLiveClient(fetchMock))

        expect(requestedIds).toEqual([[123]])
        expect(workItems).toHaveLength(1)
        expect(workItems[0]).toMatchObject({
          id: 123,
          title: "Work item 123",
          descriptionMarkdown: "Valid description",
        })
        expect(workItems[0]).not.toHaveProperty("assignedTo")

        if (priority === "2") {
          expect(workItems[0]?.priority).toBe(2)
        } else {
          expect(workItems[0]).not.toHaveProperty("priority")
        }
      }),
  )

  it.effect("backfills later work items when earlier refs are omitted from the batch response", () =>
    Effect.gen(function* () {
      const commentIds: number[] = []
      const selectedBatches: ReadonlyArray<number>[] = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({ value: [] })
          }

          selectedBatches.push(body.ids)

          return Response.json({
            // The provider can omit inaccessible items, but cannot return an item before it is requested.
            value: body.ids.flatMap((id) =>
              id === 102
                ? []
                : [
                    {
                      id,
                      fields: {
                        "System.Title": `Work item ${id}`,
                        "System.WorkItemType": "Task",
                        "System.State": "Active",
                      },
                    },
                  ],
            ),
          })
        }

        const commentMatch = url.match(/\/_apis\/wit\/workItems\/(\d+)\/comments\?/)

        if (commentMatch) {
          commentIds.push(Number.parseInt(commentMatch[1] ?? "", 10))

          return Response.json({ comments: [] })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "101" }, { id: "102" }, { id: "103" }, { id: "104" }, { id: "105" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(selectedBatches).toEqual([[101, 102, 103, 104], [105]])
      expect(workItems.map((workItem) => workItem.id)).toEqual([
        WorkItemId.make(101),
        WorkItemId.make(103),
        WorkItemId.make(104),
        WorkItemId.make(105),
      ])
      expect(commentIds).toEqual([101, 103, 104, 105])
    }),
  )

  it.effect("keeps cross-project work item requests on the pull request project endpoint", () =>
    Effect.gen(function* () {
      const batchUrls: string[] = []
      const commentUrls: string[] = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          batchUrls.push(url)
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({
              value: [
                {
                  id: 456,
                  fields: {
                    "System.Title": "Cross-project parent",
                  },
                },
              ],
            })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Cross-project bug",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                },
                relations: [
                  {
                    rel: "System.LinkTypes.Hierarchy-Reverse",
                    url: "https://dev.azure.com/acme/other-project/_apis/wit/workItems/456",
                  },
                ],
              },
            ],
          })
        }

        if (url.includes("/_apis/wit/workItems/123/comments?")) {
          commentUrls.push(url)

          return Response.json({
            comments: [
              {
                text: "Cross-project comment",
                createdDate: "2026-03-21T10:00:00.000Z",
                isDeleted: false,
                createdBy: {
                  displayName: "Reviewer",
                },
              },
            ],
          })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123", url: "https://dev.azure.com/acme/other-project/_apis/wit/workItems/123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(batchUrls).toEqual([
        "https://dev.azure.com/acme/project/_apis/wit/workitemsbatch?api-version=7.1",
        "https://dev.azure.com/acme/project/_apis/wit/workitemsbatch?api-version=7.1",
      ])
      expect(commentUrls).toEqual([
        "https://dev.azure.com/acme/project/_apis/wit/workItems/123/comments?%24top=20&order=desc&%24expand=renderedText&api-version=7.1-preview.4",
      ])
      expect(workItems[0]?.parent).toEqual({
        id: WorkItemId.make(456),
        title: "Cross-project parent",
      })
    }),
  )

  it.effect("only fetches enough linked work items to fill the prompt slots", () =>
    Effect.gen(function* () {
      const selectedBatchRequests: ReadonlyArray<number>[] = []
      const commentIds: number[] = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({ value: [] })
          }

          selectedBatchRequests.push(body.ids)

          return Response.json({
            value: body.ids.map((id: number) => ({
              id,
              fields: {
                "System.Title": `Work item ${id}`,
                "System.WorkItemType": "Task",
                "System.State": "Active",
              },
            })),
          })
        }

        const commentMatch = url.match(/\/_apis\/wit\/workItems\/(\d+)\/comments\?/)

        if (commentMatch) {
          commentIds.push(Number.parseInt(commentMatch[1] ?? "", 10))

          return Response.json({ comments: [] })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: Array.from({ length: 10 }, (_, index) => ({ id: String(index + 1) })),
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(selectedBatchRequests).toEqual([[1, 2, 3, 4]])
      expect(workItems.map((workItem) => workItem.id)).toEqual([
        WorkItemId.make(1),
        WorkItemId.make(2),
        WorkItemId.make(3),
        WorkItemId.make(4),
      ])
      expect(commentIds).toEqual([1, 2, 3, 4])
    }),
  )

  it.effect("preserves markdown-only work item comments when rendered html is unavailable", () =>
    Effect.gen(function* () {
      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({ value: [] })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Fix regression",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                },
              },
            ],
          })
        }

        if (isWorkItemCommentsUrl(url)) {
          return Response.json({
            comments: [
              {
                text: "See [details](https://example.com)\r\n\r\n\r\n- one\r\n- two",
                createdDate: "2026-03-21T10:00:00.000Z",
                isDeleted: false,
                createdBy: {
                  displayName: "Reviewer",
                },
              },
            ],
          })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(workItems[0]?.recentComments).toEqual([
        {
          author: "Reviewer",
          createdAt: "2026-03-21T10:00:00.000Z",
          markdown: "See [details](https://example.com)\n\n- one\n- two",
        },
      ])
    }),
  )

  it.effect("only resolves titles that can reach the prompt and filters irrelevant relation types", () =>
    Effect.gen(function* () {
      const titleBatchRequests: ReadonlyArray<number>[] = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            titleBatchRequests.push(body.ids)

            return Response.json({
              value: body.ids.map((id: number) => ({
                id,
                fields: {
                  "System.Title": `Title ${id}`,
                },
              })),
            })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Fix regression",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                },
                relations: [
                  {
                    rel: "System.LinkTypes.Hierarchy-Reverse",
                    url: "https://dev.azure.com/acme/project/_apis/wit/workItems/999",
                  },
                  {
                    rel: "System.LinkTypes.Related",
                    url: "https://dev.azure.com/acme/project/_apis/wit/workItems/1000",
                  },
                  ...Array.from({ length: 250 }, (_, index) => ({
                    rel: "System.LinkTypes.Dependency-Forward",
                    url: `https://dev.azure.com/acme/project/_apis/wit/workItems/${2_000 + index}`,
                  })),
                  ...Array.from({ length: 205 }, (_, index) => ({
                    rel: "System.LinkTypes.Related",
                    url: `https://dev.azure.com/acme/project/_apis/wit/workItems/${3_000 + index}`,
                  })),
                ],
              },
            ],
          })
        }

        if (isWorkItemCommentsUrl(url)) {
          return Response.json({ comments: [] })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(titleBatchRequests).toEqual([[999, 1000, 3_000, 3_001, 3_002]])
      expect(workItems[0]?.parent).toEqual({
        id: WorkItemId.make(999),
        title: "Title 999",
      })
      expect(workItems[0]?.related).toHaveLength(206)
      expect(workItems[0]?.related.slice(0, 5)).toEqual([
        { id: WorkItemId.make(1000), title: "Title 1000" },
        { id: WorkItemId.make(3_000), title: "Title 3000" },
        { id: WorkItemId.make(3_001), title: "Title 3001" },
        { id: WorkItemId.make(3_002), title: "Title 3002" },
        { id: WorkItemId.make(3_003) },
      ])
    }),
  )

  it.effect("accepts organization-scoped relation urls when extracting relation titles", () =>
    Effect.gen(function* () {
      const titleBatchRequests: ReadonlyArray<number>[] = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)

          if (isTitleOnlyBatchRequest(body)) {
            titleBatchRequests.push(body.ids)

            return Response.json({
              value: [
                {
                  id: 456,
                  fields: {
                    "System.Title": "Parent title",
                  },
                },
              ],
            })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Fix regression",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                },
                relations: [
                  {
                    rel: "System.LinkTypes.Hierarchy-Reverse",
                    url: "https://dev.azure.com/acme/_apis/wit/workItems/456",
                    attributes: {
                      id: 999_999,
                    },
                  },
                ],
              },
            ],
          })
        }

        if (isWorkItemCommentsUrl(url)) {
          return Response.json({ comments: [] })
        }

        return Response.json({})
      })

      const workItems = yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(titleBatchRequests).toEqual([[456]])
      expect(workItems[0]?.parent).toEqual({
        id: WorkItemId.make(456),
        title: "Parent title",
      })
    }),
  )

  it.effect("omits field filters when expanding connected work item relations", () =>
    Effect.gen(function* () {
      const batchBodies: Array<Schema.Schema.Type<typeof BatchRequestSchema>> = []

      const { fetchMock } = makeFetchMock(async (url, init) => {
        if (url.endsWith("/_apis/wit/workitemsbatch?api-version=7.1") && init?.method === "POST") {
          const body = await parseJsonBody(init.body)
          batchBodies.push(body)

          if (isTitleOnlyBatchRequest(body)) {
            return Response.json({ value: [] })
          }

          return Response.json({
            value: [
              {
                id: 123,
                fields: {
                  "System.Title": "Fix regression",
                  "System.WorkItemType": "Bug",
                  "System.State": "Active",
                },
                relations: [
                  {
                    rel: "System.LinkTypes.Hierarchy-Reverse",
                    url: "https://dev.azure.com/acme/project/_apis/wit/workItems/456",
                  },
                ],
              },
            ],
          })
        }

        if (isWorkItemCommentsUrl(url)) {
          return Response.json({ comments: [] })
        }

        return Response.json({})
      })

      yield* Effect.gen(function* () {
        const client = yield* AzureDevOpsClient

        return yield* client.getPullRequestWorkItems({
          context,
          token,
          workItemRefs: [{ id: "123" }],
        })
      }).pipe(provideLiveClient(fetchMock))

      expect(batchBodies).toHaveLength(2)
      expect(batchBodies[0]).toMatchObject({
        ids: [123],
        errorPolicy: "omit",
        $expand: "Relations",
      })
      expect(batchBodies[0]?.fields).toBeUndefined()
      expect(batchBodies[1]).toMatchObject({
        ids: [456],
        fields: ["System.Title"],
        errorPolicy: "omit",
      })
    }),
  )
})
