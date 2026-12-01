import { existsSync } from "node:fs"
import { rm } from "node:fs/promises"

import { describe, expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer, Option, Redacted } from "effect"

import { BaseRuntimeLayer } from "@open-azdo/core/base-runtime"
import { GitCommandError } from "@open-azdo/core/errors"
import { GitExec, GitExecLive } from "@open-azdo/core/git"
import { ProcessRunnerLive } from "@open-azdo/core/process-runner"

import { prepareSandboxWorkspace } from "../src/live/Workspace"
import { createFixtureRepo, withTempRepo } from "./helpers"

const makeGitLayer = () => {
  const processRunnerLayer = ProcessRunnerLive.pipe(Layer.provide(BaseRuntimeLayer))

  return GitExecLive.pipe(Layer.provide(processRunnerLayer))
}

describe("sandbox workspace", () => {
  it.live("uses the provided workspace when it already has the required git history", () =>
    Effect.gen(function* () {
      const fixture = yield* withTempRepo(createFixtureRepo)

      const prepared = yield* prepareSandboxWorkspace({
        requestedWorkspace: fixture.repoDir,
        metadata: {
          title: "Feature PR",
          description: "Adds a new export",
          sourceRefName: "refs/heads/feature",
          targetRefName: "refs/heads/main",
          sourceCommitId: fixture.featureSha,
          repository: {
            remoteUrl: fixture.repoDir,
          },
          workItemRefs: [],
        },
        token: Redacted.make("system-token"),
      }).pipe(Effect.provide(makeGitLayer()))

      expect(prepared.mode).toBe("provided")
      expect(prepared.path).toBe(fixture.repoDir)
    }),
  )

  it.live("creates and cleans up a temporary workspace when no checkout is provided", () =>
    Effect.gen(function* () {
      const fixture = yield* withTempRepo(createFixtureRepo)
      let temporaryPath = ""

      const prepared = yield* Effect.scoped(
        prepareSandboxWorkspace({
          requestedWorkspace: undefined,
          metadata: {
            title: "Feature PR",
            description: "Adds a new export",
            sourceRefName: "refs/heads/feature",
            targetRefName: "refs/heads/main",
            sourceCommitId: fixture.featureSha,
            repository: {
              remoteUrl: fixture.repoDir,
            },
            workItemRefs: [],
          },
          token: Redacted.make("system-token"),
        }).pipe(
          Effect.tap((workspace) =>
            Effect.sync(() => {
              temporaryPath = workspace.path
            }),
          ),
        ),
      ).pipe(Effect.provide(makeGitLayer()))

      expect(prepared.mode).toBe("temporary")
      expect(temporaryPath.length).toBeGreaterThan(0)
      expect(existsSync(temporaryPath)).toBe(false)
    }),
  )

  it.effect("falls back to the source commit when the source branch ref is no longer available", () =>
    Effect.gen(function* () {
      const calls: Array<ReadonlyArray<string>> = []

      const gitLayer = Layer.succeed(GitExec, {
        execute: (input) => {
          calls.push(input.args)

          if (input.args[0] === "fetch" && input.args.at(-1) === "refs/heads/feature") {
            return Effect.fail(
              new GitCommandError({
                message: "git fetch failed: fatal: couldn't find remote ref refs/heads/feature",
                operation: input.operation,
                command: `git ${input.args.join(" ")}`,
                cwd: input.cwd,
                detail: "git fetch failed: fatal: couldn't find remote ref refs/heads/feature",
              }),
            )
          }

          return Effect.succeed({
            exitCode: 0,
            stdout: "",
            stderr: "",
          })
        },
      })

      const prepared = yield* prepareSandboxWorkspace({
        requestedWorkspace: undefined,
        metadata: {
          title: "Completed PR",
          description: "Source branch was deleted after merge",
          sourceRefName: "refs/heads/feature",
          targetRefName: "refs/heads/main",
          sourceCommitId: "abc123",
          repository: {
            remoteUrl: "https://example.invalid/repo.git",
          },
          workItemRefs: [],
        },
        token: Redacted.make("system-token"),
      }).pipe(Effect.provide(gitLayer))

      expect(prepared.mode).toBe("temporary")
      expect(calls).toEqual([
        ["init", "--initial-branch=main"],
        ["remote", "add", "origin", "https://example.invalid/repo.git"],
        ["fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main"],
        ["fetch", "--no-tags", "origin", "refs/heads/feature"],
        ["fetch", "--no-tags", "origin", "abc123"],
        ["checkout", "--detach", "abc123"],
      ])
    }),
  )

  it.effect.each(["failure", "interruption"] as const)("cleans up a temporary workspace after setup %s", (mode) =>
    Effect.gen(function* () {
      let temporaryPath = ""

      const gitLayer = Layer.succeed(GitExec, {
        execute: (input) => {
          temporaryPath = input.cwd

          return mode === "interruption"
            ? Effect.interrupt
            : Effect.fail(
                new GitCommandError({
                  message: "setup failed",
                  operation: input.operation,
                  command: "git init",
                  cwd: input.cwd,
                  detail: "setup failed",
                }),
              )
        },
      })

      yield* Effect.addFinalizer(() =>
        temporaryPath ? Effect.promise(() => rm(temporaryPath, { recursive: true, force: true })) : Effect.void,
      )

      const exit = yield* Effect.scoped(
        prepareSandboxWorkspace({
          requestedWorkspace: undefined,
          metadata: {
            title: "Feature PR",
            description: "",
            sourceRefName: "refs/heads/feature",
            targetRefName: "refs/heads/main",
            repository: { remoteUrl: "https://example.invalid/repo.git" },
            workItemRefs: [],
          },
          token: Redacted.make("system-token"),
        }),
      ).pipe(Effect.provide(gitLayer), Effect.exit)

      const failure = Exit.isFailure(exit) ? exit.cause : Cause.empty

      if (mode === "interruption") {
        expect(Cause.hasInterruptsOnly(failure)).toBe(true)
      } else {
        expect(Option.getOrUndefined(Cause.findErrorOption(failure))?._tag).toBe("@open-azdo/core/GitCommandError")
      }

      expect(temporaryPath.length).toBeGreaterThan(0)
      expect(existsSync(temporaryPath)).toBe(false)
    }),
  )
})
