import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import { describe, expect, it } from "@effect/vitest"
import { Duration, Effect, Layer } from "effect"

import { createPatchParser } from "../src/git/PatchParser"
import { ProcessRunner, type ExecuteCommandInput } from "@open-azdo/core/process-runner"

import {
  GitExec,
  GitExecLive,
  captureDiff,
  hasTargetMergeCommitInRange,
  isAncestor,
  resolveDiffRange,
  resolvePullRequestRange,
  resolveReviewedSourceCommit,
  type ExecuteGitInput,
} from "@open-azdo/core/git"
import {
  createDeletedFileFollowUpRepo,
  createDeletionFollowUpRepo,
  createFixtureRepo,
  createSyntheticMergeRepo,
  createTargetMergeFollowUpRepo,
  RealGitExecLayer,
  runGit,
  withSilentLogs,
} from "./helpers"

const withTempRepo = <T extends { readonly repoDir: string }>(create: () => Promise<T>) =>
  Effect.acquireRelease(Effect.promise(create), (repo) =>
    Effect.promise(() => rm(repo.repoDir, { recursive: true, force: true })),
  )

describe("git", () => {
  it.effect("rejects a patch ending inside a hunk instead of returning partial ranges", () =>
    Effect.gen(function* () {
      const parser = createPatchParser("/tmp")
      parser.write("--- a/file\n+++ b/file\n@@ -1 +1,2 @@\n-old\n+added\n")
      const error = yield* parser.finish().pipe(Effect.flip)
      expect(error._tag).toBe("@open-azdo/core/GitCommandError")
    }),
  )

  it.live("resolves synthetic merge commits against HEAD^1", () =>
    Effect.gen(function* () {
      const { repoDir, mainSha, mergeSha } = yield* withTempRepo(createSyntheticMergeRepo)

      const diff = yield* resolvePullRequestRange({
        workspace: repoDir,
        targetBranch: "refs/heads/main",
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.baseRef).toBe(mainSha)
      expect(diff.headRef).toBe(mergeSha)
    }),
  )

  it.live("resolves source-branch merges against the parent that matches the target branch", () =>
    Effect.gen(function* () {
      const { repoDir, targetSha, headSha } = yield* withTempRepo(createTargetMergeFollowUpRepo)

      const diff = yield* resolvePullRequestRange({
        workspace: repoDir,
        targetBranch: "refs/heads/main",
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.baseRef).toBe(targetSha)
      expect(diff.headRef).toBe(headSha)
    }),
  )

  it.live("resolves the reviewed source commit from HEAD for non-merge checkouts", () =>
    Effect.gen(function* () {
      const { repoDir, featureSha } = yield* withTempRepo(createFixtureRepo)

      const reviewedSourceCommit = yield* resolveReviewedSourceCommit({
        workspace: repoDir,
        sourceCommitId: undefined,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(reviewedSourceCommit).toBe(featureSha)
    }),
  )

  it.live("resolves the reviewed source commit from HEAD^2 for synthetic merge checkouts", () =>
    Effect.gen(function* () {
      const { repoDir, featureSha } = yield* withTempRepo(createSyntheticMergeRepo)

      const reviewedSourceCommit = yield* resolveReviewedSourceCommit({
        workspace: repoDir,
        sourceCommitId: undefined,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(reviewedSourceCommit).toBe(featureSha)
    }),
  )

  it.live("prefers the explicit source commit id when provided", () =>
    Effect.gen(function* () {
      const { repoDir, mainSha } = yield* withTempRepo(createFixtureRepo)

      const reviewedSourceCommit = yield* resolveReviewedSourceCommit({
        workspace: repoDir,
        sourceCommitId: mainSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(reviewedSourceCommit).toBe(mainSha)
    }),
  )

  it.live("falls back to HEAD^2 when the explicit source commit id is not available locally", () =>
    Effect.gen(function* () {
      const { repoDir, featureSha } = yield* withTempRepo(createSyntheticMergeRepo)

      const reviewedSourceCommit = yield* resolveReviewedSourceCommit({
        workspace: repoDir,
        sourceCommitId: "1111111111111111111111111111111111111111",
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(reviewedSourceCommit).toBe(featureSha)
    }),
  )

  it.live("resolves explicit diff ranges", () =>
    Effect.gen(function* () {
      const { repoDir, mainSha, featureSha } = yield* withTempRepo(createFixtureRepo)

      const diff = yield* resolveDiffRange({
        workspace: repoDir,
        baseRef: mainSha,
        headRef: featureSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.baseRef).toBe(mainSha)
      expect(diff.headRef).toBe(featureSha)
      expect(diff.changedFiles).toEqual(["src/example.ts"])
      expect(diff.deletedLinesByFile).toEqual(new Map([["src/example.ts", [{ start: 1, end: 1 }]]]))

      const empty = yield* resolveDiffRange({ workspace: repoDir, baseRef: featureSha, headRef: featureSha }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(empty.changedFiles).toEqual([])
      expect(empty.deletedFiles).toEqual([])
      expect(empty.renamedFromByFile).toEqual(new Map())
    }),
  )

  it.live("streams a multi-megabyte patch into one interval per side", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)
      const lines = 8192
      const calls: ExecuteGitInput[] = []

      yield* Effect.promise(async () => {
        await writeFile(join(repoDir, "src/large.txt"), "old ".repeat(31).concat("\n").repeat(lines))
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "large-base"])
      })

      const baseRef = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

      yield* Effect.promise(async () => {
        await writeFile(join(repoDir, "src/large.txt"), "new ".repeat(31).concat("\n").repeat(lines))
        runGit(repoDir, ["commit", "-am", "large-head"])
      })

      const diff = yield* Effect.gen(function* () {
        const live = yield* GitExec

        return yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
          Effect.provideService(
            GitExec,
            GitExec.of({
              execute: (input) => {
                calls.push(input)

                return live.execute(input)
              },
            }),
          ),
        )
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.changedLinesByFile.get("src/large.txt")).toEqual([{ start: 1, end: lines }])
      expect(diff.deletedLinesByFile.get("src/large.txt")).toEqual([{ start: 1, end: lines }])
      expect(calls.filter((call) => call.onStdout)).toHaveLength(1)
      expect(calls.find((call) => call.onStdout)?.timeout).toEqual(Duration.minutes(2))
    }),
  )

  it.live("inventories every changed path including changes without right-side text hunks", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)
      const pureSource = Array.from({ length: 30 }, (_, i) => `pure line ${i}`).join("\n")
      const editedSource = Array.from({ length: 30 }, (_, i) => `edited line ${i}`)

      const baseRef = yield* Effect.promise(async () => {
        await writeFile(join(repoDir, ".gitattributes"), "suppressed.txt -diff\n")
        await writeFile(join(repoDir, "ordinary.txt"), "before\n")
        await writeFile(join(repoDir, "modified.bin"), new Uint8Array([0, 1, 2]))
        await writeFile(join(repoDir, "suppressed.txt"), "before\n")
        await writeFile(join(repoDir, "mode-only.sh"), "echo unchanged\n")
        await writeFile(join(repoDir, "pure-old.ts"), pureSource)
        await writeFile(join(repoDir, "edited-old.ts"), `${editedSource.join("\n")}\n`)
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "inventory-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        await writeFile(join(repoDir, "ordinary.txt"), "after\n")
        await writeFile(join(repoDir, "added.bin"), new Uint8Array([0, 9, 10]))
        await writeFile(join(repoDir, "modified.bin"), new Uint8Array([0, 3, 4]))
        await writeFile(join(repoDir, "empty.txt"), "")
        await writeFile(join(repoDir, "suppressed.txt"), "after\n")
        await chmod(join(repoDir, "mode-only.sh"), 0o755)
        await rename(join(repoDir, "pure-old.ts"), join(repoDir, "pure-new.ts"))
        await rename(join(repoDir, "edited-old.ts"), join(repoDir, "edited-new.ts"))
        await writeFile(join(repoDir, "edited-new.ts"), `${editedSource.with(7, "updated").join("\n")}\n`)
        runGit(repoDir, ["add", "-A"])
        runGit(repoDir, ["commit", "-m", "inventory-head"])
        runGit(repoDir, ["config", "diff.renames", "false"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(new Set(diff.changedFiles)).toEqual(
        new Set([
          "ordinary.txt",
          "added.bin",
          "modified.bin",
          "empty.txt",
          "suppressed.txt",
          "mode-only.sh",
          "pure-new.ts",
          "edited-new.ts",
        ]),
      )
      expect(diff.deletedFiles).toEqual([])
      expect(diff.renamedFromByFile).toEqual(
        new Map([
          ["pure-new.ts", "pure-old.ts"],
          ["edited-new.ts", "edited-old.ts"],
        ]),
      )
      expect(diff.changedLinesByFile.has("added.bin")).toBe(false)
      expect(diff.changedLinesByFile.has("modified.bin")).toBe(false)
      expect(diff.changedLinesByFile.has("empty.txt")).toBe(false)
      expect(diff.changedLinesByFile.has("suppressed.txt")).toBe(false)
      expect(diff.changedLinesByFile.has("mode-only.sh")).toBe(false)
      expect(diff.changedLinesByFile.has("pure-new.ts")).toBe(false)
    }),
  )

  it.live("inventories text, empty and binary deletions using exact Git path identities", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)
      const unusualPath = "src/deleted åäö\tfile\nname.txt "
      const paths = [unusualPath, "src/empty.txt", "src/deleted.bin"]

      const baseRef = yield* Effect.promise(async () => {
        await writeFile(join(repoDir, unusualPath), "removed\n")
        await writeFile(join(repoDir, "src/empty.txt"), "")
        await writeFile(join(repoDir, "src/deleted.bin"), new Uint8Array([0, 1, 2]))
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "deletion-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        for (const path of paths) {
          await rm(join(repoDir, path))
        }

        runGit(repoDir, ["commit", "-am", "deletion-head"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(diff.changedFiles).toEqual([])
      expect(new Set(diff.deletedFiles)).toEqual(new Set(paths))
      expect(diff.renamedFromByFile).toEqual(new Map())
      expect(diff.deletedLinesByFile).toEqual(new Map([[unusualPath, [{ start: 1, end: 1 }]]]))
    }),
  )

  it.live("preserves quoted Unicode and whitespace paths in real Git patches and file lists", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)

      const paths = [
        "src/åäö.ts",
        "docs/my file.md",
        "docs/trailing.md ",
        'src/tab\tquote"line\nname.ts',
        "src/back\\slash.ts",
      ]

      const baseRef = yield* Effect.promise(async () => {
        for (const path of paths) {
          await mkdir(dirname(join(repoDir, path)), { recursive: true })
          await writeFile(join(repoDir, path), "first\nsecond\nthird\n")
        }

        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "path-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        for (const path of paths) {
          await writeFile(join(repoDir, path), "first\nupdated\nthird\n")
        }

        runGit(repoDir, ["commit", "-am", "path-head"])
        runGit(repoDir, ["config", "diff.noprefix", "true"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      // Also cover Git's default octal UTF-8 quoting independently of the adapter's quotePath setting.
      const quotedPatch = runGit(repoDir, [
        "-c",
        "core.quotePath=true",
        "diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--no-color",
        baseRef,
        "HEAD",
      ])

      expect(new Set(diff.changedFiles)).toEqual(new Set(paths))

      const expectedLines = new Map(paths.map((path) => [path, [{ start: 2, end: 2 }]] as const))
      expect(diff.changedLinesByFile).toEqual(expectedLines)
      expect(diff.deletedLinesByFile).toEqual(expectedLines)
      const parser = createPatchParser(repoDir)

      for (const char of quotedPatch) parser.write(char)
      expect((yield* parser.finish()).changedLinesByFile).toEqual(expectedLines)
    }),
  )

  it.live("counts real hunk content without treating header-like lines or newline markers as headers", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)

      const baseRef = yield* Effect.promise(async () => {
        await writeFile(join(repoDir, "src/headers.txt"), "first\n-- a/old.ts\n---\nlast\n")
        await writeFile(join(repoDir, "src/no-newline.txt"), "first\n\nthird")
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "hunk-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        await writeFile(join(repoDir, "src/headers.txt"), "first\n++ b/evil.ts\n+++\nlast\n")
        await writeFile(join(repoDir, "src/no-newline.txt"), "first\n\nupdated")
        await writeFile(join(repoDir, "src/added.txt"), "++ b/other.ts\nadded\n")
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "hunk-head"])
        runGit(repoDir, ["config", "diff.suppressBlankEmpty", "true"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(diff.changedLinesByFile).toEqual(
        new Map([
          ["src/added.txt", [{ start: 1, end: 2 }]],
          ["src/headers.txt", [{ start: 2, end: 3 }]],
          ["src/no-newline.txt", [{ start: 3, end: 3 }]],
        ]),
      )
      expect(diff.deletedLinesByFile).toEqual(
        new Map([
          ["src/headers.txt", [{ start: 2, end: 3 }]],
          ["src/no-newline.txt", [{ start: 3, end: 3 }]],
        ]),
      )
    }),
  )

  it.live("keeps carriage returns and Unicode separators inside source lines", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)
      const separators = ["\r", "\u2028", "\u2029"]
      const paths = separators.map((_, index) => `src/separator-${index}.txt`)

      const baseRef = yield* Effect.promise(async () => {
        for (const [index, separator] of separators.entries()) {
          await writeFile(
            join(repoDir, `src/separator-${index}.txt`),
            `first\nprefix${separator}diff --git a/fake b/fake\nmiddle\nfourth\nlast\n`,
          )
        }

        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "separators-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        for (const [index, separator] of separators.entries()) {
          await writeFile(
            join(repoDir, `src/separator-${index}.txt`),
            `first\nprefix${separator}diff --git a/fake b/fake\n++ b/evil.ts\nfourth\nupdated\n`,
          )
        }

        runGit(repoDir, ["commit", "-am", "separators-head"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(diff.changedLinesByFile).toEqual(
        new Map(
          paths.map(
            (path) =>
              [
                path,
                [
                  { start: 3, end: 3 },
                  { start: 5, end: 5 },
                ],
              ] as const,
          ),
        ),
      )
    }),
  )

  it.live("keeps edited rename additions on the new path and deletions on the old path", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)
      const oldPath = "src/rename source.ts"
      const newPath = "src/renamed åäö.ts"
      const original = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)

      const baseRef = yield* Effect.promise(async () => {
        await writeFile(join(repoDir, oldPath), `${original.join("\n")}\n`)
        runGit(repoDir, ["add", "."])
        runGit(repoDir, ["commit", "-m", "rename-base"])
        const ref = runGit(repoDir, ["rev-parse", "HEAD"]).trim()

        await rename(join(repoDir, oldPath), join(repoDir, newPath))
        const updated = original.with(7, "changed")
        await writeFile(join(repoDir, newPath), `${updated.join("\n")}\n`)
        runGit(repoDir, ["add", "-A"])
        runGit(repoDir, ["commit", "-m", "rename-head"])

        return ref
      })

      const diff = yield* resolveDiffRange({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      const captured = yield* captureDiff({ workspace: repoDir, baseRef, headRef: "HEAD" }).pipe(
        Effect.provide(RealGitExecLayer),
        withSilentLogs,
      )

      expect(captured.diffText).toContain("rename from")
      expect(captured.files).toEqual([
        { path: newPath, patch: captured.diffText, changedLineRanges: [{ start: 8, end: 8 }] },
      ])
      expect(diff.changedFiles).toEqual([newPath])
      expect(diff.deletedFiles).toEqual([])
      expect(diff.renamedFromByFile).toEqual(new Map([[newPath, oldPath]]))
      expect(diff.changedLinesByFile).toEqual(new Map([[newPath, [{ start: 8, end: 8 }]]]))
      expect(diff.deletedLinesByFile).toEqual(new Map([[oldPath, [{ start: 8, end: 8 }]]]))
    }),
  )

  it.live("tracks deletion-only follow-up lines separately from reviewable changed lines", () =>
    Effect.gen(function* () {
      const { repoDir, reviewedSha, headSha } = yield* withTempRepo(createDeletionFollowUpRepo)

      const diff = yield* resolveDiffRange({
        workspace: repoDir,
        baseRef: reviewedSha,
        headRef: headSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.changedFiles).toEqual(["src/example.ts"])
      expect(diff.changedLinesByFile.has("src/example.ts")).toBe(false)
      expect(diff.deletedFiles).toEqual([])
      expect(diff.deletedLinesByFile).toEqual(new Map([["src/example.ts", [{ start: 2, end: 2 }]]]))
    }),
  )

  it.live("tracks removed lines when a whole file is deleted", () =>
    Effect.gen(function* () {
      const { repoDir, reviewedSha, headSha } = yield* withTempRepo(createDeletedFileFollowUpRepo)

      const diff = yield* resolveDiffRange({
        workspace: repoDir,
        baseRef: reviewedSha,
        headRef: headSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(diff.changedFiles).toEqual([])
      expect(diff.deletedFiles).toEqual(["src/obsolete.ts"])
      expect(diff.changedLinesByFile).toEqual(new Map())
      expect(diff.deletedLinesByFile).toEqual(new Map([["src/obsolete.ts", [{ start: 1, end: 1 }]]]))
    }),
  )

  it.live("checks ancestor relationships across commits", () =>
    Effect.gen(function* () {
      const { repoDir, mainSha, featureSha } = yield* withTempRepo(createFixtureRepo)

      const mainIsAncestor = yield* isAncestor({
        workspace: repoDir,
        ancestorRef: mainSha,
        headRef: featureSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      const featureIsAncestor = yield* isAncestor({
        workspace: repoDir,
        ancestorRef: featureSha,
        headRef: mainSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(mainIsAncestor).toBe(true)
      expect(featureIsAncestor).toBe(false)
    }),
  )

  it.live("detects target merges on a first-parent follow-up range", () =>
    Effect.gen(function* () {
      const { repoDir, reviewedSha, headSha, targetSha } = yield* withTempRepo(createTargetMergeFollowUpRepo)

      const containsTargetMerge = yield* hasTargetMergeCommitInRange({
        workspace: repoDir,
        baseRef: reviewedSha,
        headRef: headSha,
        currentTargetRef: targetSha,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs)

      expect(containsTargetMerge).toBe(true)
    }),
  )

  it.live("reports missing target branch metadata with checkout remediation", () =>
    Effect.gen(function* () {
      const { repoDir } = yield* withTempRepo(createFixtureRepo)

      const failure = yield* resolvePullRequestRange({
        workspace: repoDir,
        targetBranch: undefined,
      }).pipe(Effect.provide(RealGitExecLayer), withSilentLogs, Effect.flip)

      expect(failure._tag).toBe("@open-azdo/core/MissingGitHistoryError")
      expect(failure).toMatchObject({
        message: expect.stringContaining("target branch metadata"),
        remediation: expect.stringContaining("fetchDepth: 0"),
      })
    }),
  )

  it.effect("passes the Git executable and literal arguments to ProcessRunner", () =>
    Effect.gen(function* () {
      const calls: ExecuteCommandInput[] = []
      const args = ["show", "HEAD:src/file with spaces;$(echo literal).ts"]

      const runner = ProcessRunner.of({
        execute: (input) =>
          Effect.sync(() => {
            calls.push(input)

            return { exitCode: 0, stdout: "", stderr: "" }
          }),
      })

      yield* Effect.gen(function* () {
        const git = yield* GitExec
        yield* git.execute({
          operation: "Git.test",
          cwd: "/tmp",
          args,
        })
      }).pipe(Effect.provide(GitExecLive.pipe(Layer.provide(Layer.succeed(ProcessRunner, runner)))))

      expect(calls).toEqual([
        {
          operation: "Git.test",
          command: "git",
          cwd: "/tmp",
          args,
          allowNonZeroExit: true,
        },
      ])
    }),
  )
})
