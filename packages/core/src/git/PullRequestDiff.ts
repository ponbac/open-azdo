import { Duration, Effect } from "effect"

import { GitCommandError, MissingGitHistoryError } from "../errors"
import { createPatchParser, type LineRangesByFile } from "./PatchParser"
import { GitExec } from "./Services/GitExec"

export type PullRequestDiff = {
  readonly baseRef: string
  readonly headRef: string
  /** Non-deleted paths from Git status metadata, including files without textual hunks. */
  readonly changedFiles: string[]
  /** Whole-file deletions from Git status metadata, including files with no textual hunks. */
  readonly deletedFiles: string[]
  /** Renamed destination to its previous path. */
  readonly renamedFromByFile: ReadonlyMap<string, string>
  readonly changedLinesByFile: LineRangesByFile
  readonly deletedLinesByFile: LineRangesByFile
}

export type ResolvePullRequestRangeInput = {
  readonly workspace: string
  readonly targetBranch: string | undefined
}

export type ResolveDiffRangeInput = {
  readonly workspace: string
  readonly baseRef: string
  readonly headRef: string
}

export type ResolveReviewedSourceCommitInput = {
  readonly workspace: string
  readonly sourceCommitId: string | undefined
}

export type IsAncestorInput = {
  readonly workspace: string
  readonly ancestorRef: string
  readonly headRef: string
}

export type HasTargetMergeCommitInRangeInput = {
  readonly workspace: string
  readonly baseRef: string
  readonly headRef: string
  readonly currentTargetRef: string
}

/**
 * Prefer the fetched remote-tracking ref over local branch names so PR workspaces do not
 * accidentally treat a local `main` branch as the live target tip.
 */
export const buildTargetRefCandidates = (targetBranch: string) => {
  const normalized = targetBranch.replace(/^refs\/heads\//, "")

  return [`refs/remotes/origin/${normalized}`, targetBranch, `refs/heads/${normalized}`, normalized]
}

const runGit = (workspace: string, operation: string, args: ReadonlyArray<string>, allowNonZeroExit = false) =>
  Effect.gen(function* () {
    const git = yield* GitExec

    return yield* git.execute({
      operation,
      cwd: workspace,
      args,
      allowNonZeroExit,
    })
  })

const resolveCommitRef = (workspace: string, operation: string, ref: string) =>
  runGit(workspace, operation, ["rev-parse", "--verify", `${ref}^{commit}`]).pipe(
    Effect.map((result) => result.stdout.trim()),
  )

const resolveHeadReviewedSourceCommitCandidate = (workspace: string) =>
  runGit(workspace, "Git.resolveReviewedSourceCommit.revList", ["rev-list", "--parents", "-n", "1", "HEAD"]).pipe(
    Effect.map((result) => {
      const hashes = result.stdout.trim().split(/\s+/)

      return hashes.length === 3 ? "HEAD^2" : "HEAD"
    }),
  )

export const resolveReviewedSourceCommit = ({ workspace, sourceCommitId }: ResolveReviewedSourceCommitInput) =>
  Effect.gen(function* () {
    const fallbackCandidate = yield* resolveHeadReviewedSourceCommitCandidate(workspace)

    let candidate = fallbackCandidate

    if (sourceCommitId !== undefined) {
      const explicitCandidate = yield* runGit(
        workspace,
        "Git.resolveReviewedSourceCommit.verifyExplicit",
        ["rev-parse", "--verify", `${sourceCommitId}^{commit}`],
        true,
      )

      candidate = explicitCandidate.exitCode === 0 ? sourceCommitId : fallbackCandidate
    }

    const resolved = yield* runGit(workspace, "Git.resolveReviewedSourceCommit.revParse", [
      "rev-parse",
      "--verify",
      candidate,
    ]).pipe(
      Effect.mapError(
        (cause) =>
          new MissingGitHistoryError({
            message: `Could not resolve reviewed source commit ${candidate}.`,
            remediation:
              "Use `checkout: self` with `fetchDepth: 0` so the pull request source commit is available locally.",
            cause,
          }),
      ),
    )

    return resolved.stdout.trim()
  })

export const isAncestor = ({ workspace, ancestorRef, headRef }: IsAncestorInput) =>
  Effect.gen(function* () {
    const result = yield* runGit(
      workspace,
      "Git.isAncestor",
      ["merge-base", "--is-ancestor", ancestorRef, headRef],
      true,
    )

    if (result.exitCode === 0) {
      return true
    }

    if (result.exitCode === 1) {
      return false
    }

    return yield* new MissingGitHistoryError({
      message: `Could not determine whether ${ancestorRef} is an ancestor of ${headRef}.`,
      remediation: "Use `checkout: self` with `fetchDepth: 0` so the relevant commit history is available locally.",
    })
  })

/**
 * Detect whether a first-parent follow-up range includes a merge that pulled target-branch
 * history into the PR branch, which would contaminate a direct source-commit diff with
 * target-only changes that Azure DevOps would not consider part of the PR scope.
 */
export const hasTargetMergeCommitInRange = ({
  workspace,
  baseRef,
  headRef,
  currentTargetRef,
}: HasTargetMergeCommitInRangeInput) =>
  Effect.gen(function* () {
    const history = yield* runGit(workspace, "Git.hasTargetMergeCommitInRange.revList", [
      "rev-list",
      "--first-parent",
      "--parents",
      `${baseRef}..${headRef}`,
    ])

    for (const line of history.stdout
      .split("\n")
      .map((entry) => entry.trim())
      .filter(Boolean)) {
      const [, , ...mergedParents] = line.split(/\s+/)

      if (mergedParents.length === 0) {
        continue
      }

      // Any non-first parent that is already on the current PR base indicates the source branch
      // merged target history between reviews, so a commit-to-commit follow-up diff is no longer safe.
      for (const mergedParent of mergedParents) {
        if (
          yield* isAncestor({
            workspace,
            ancestorRef: mergedParent,
            headRef: currentTargetRef,
          })
        ) {
          return true
        }
      }
    }

    return false
  })

/** Decodes Git's NUL status records once; renames consume two exact path fields. */
const parseDiffStatus = Effect.fn("Git.parseDiffStatus")(function* (output: string, workspace: string) {
  const fields = output.split("\0")
  const changedFiles: string[] = []
  const deletedFiles: string[] = []
  const renamedFromByFile = new Map<string, string>()

  const invalidMetadata = new GitCommandError({
    message: "Git.resolveDiffRange.fileStatus returned malformed file-status metadata.",
    operation: "Git.resolveDiffRange.fileStatus",
    command: "git diff --name-status -z --find-renames",
    cwd: workspace,
    detail: "Git returned malformed NUL-delimited file-status metadata.",
  })

  if (fields.pop() !== "") {
    return yield* invalidMetadata
  }

  let index = 0

  while (index < fields.length) {
    const status = fields[index]
    const sourcePath = fields[index + 1]

    if (
      status === undefined ||
      !/^(?:[ADMTUXB]|[RM]\d{1,3})$/.test(status) ||
      sourcePath === undefined ||
      sourcePath === ""
    ) {
      return yield* invalidMetadata
    }

    index += 2

    if (status.startsWith("R")) {
      const destinationPath = fields[index]

      if (destinationPath === undefined || destinationPath === "") {
        return yield* invalidMetadata
      }

      index += 1
      changedFiles.push(destinationPath)

      renamedFromByFile.set(destinationPath, sourcePath)
    } else if (status === "D") {
      deletedFiles.push(sourcePath)
    } else {
      changedFiles.push(sourcePath)
    }
  }

  return { changedFiles, deletedFiles, renamedFromByFile }
})

const MAX_BUFFERED_DIFF_BYTES = 64 * 1024 * 1024

/** Force the framing and prefixes consumed by the parser, regardless of checkout preferences. */
const patchCommand = ({ workspace, baseRef, headRef }: ResolveDiffRangeInput) => ({
  cwd: workspace,
  operation: "Git.resolveDiffRange.diff",
  timeout: Duration.minutes(2),
  args: [
    "-c",
    "core.quotePath=false",
    "-c",
    "diff.suppressBlankEmpty=false",
    "diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--no-ext-diff",
    "--no-textconv",
    "--unified=3",
    "--find-renames",
    "--no-color",
    baseRef,
    headRef,
  ],
})

/** Stream the selected patch for comment placement; status also covers paths without textual hunks. */
export const resolveDiffRange = Effect.fn("Git.resolveDiffRange")(function* (input: ResolveDiffRangeInput) {
  const git = yield* GitExec
  const { workspace, baseRef, headRef } = input

  const fileStatus = yield* git.execute({
    operation: "Git.resolveDiffRange.fileStatus",
    cwd: workspace,
    timeout: Duration.minutes(2),
    maxOutputBytes: MAX_BUFFERED_DIFF_BYTES,
    args: ["diff", "--name-status", "-z", "--find-renames", baseRef, headRef],
  })

  const inventory = yield* parseDiffStatus(fileStatus.stdout, workspace)
  const parser = createPatchParser(workspace)
  yield* git.execute({ ...patchCommand(input), onStdout: parser.write })
  const { changedLinesByFile, deletedLinesByFile } = yield* parser.finish()

  return { baseRef, headRef, ...inventory, changedLinesByFile, deletedLinesByFile } satisfies PullRequestDiff
})

/** Only sandbox captures persist the full PR and individual right-side patches for the preview. */
export const captureDiff = Effect.fn("Git.captureDiff")(function* (input: ResolveDiffRangeInput) {
  const git = yield* GitExec
  const { stdout: diffText } = yield* git.execute({ ...patchCommand(input), maxOutputBytes: MAX_BUFFERED_DIFF_BYTES })
  const files = []
  // LF is the only Git record delimiter. Multiline ^ also matches CR and Unicode inside source text.

  for (const patch of diffText.split(/(?<=\n)(?=diff --git )/)) {
    const parser = createPatchParser(input.workspace)
    parser.write(patch)
    const { rightPath, changedLinesByFile } = yield* parser.finish()

    if (rightPath !== undefined) {
      files.push({ path: rightPath, patch, changedLineRanges: changedLinesByFile.get(rightPath) ?? [] })
    }
  }

  return { baseRef: input.baseRef, headRef: input.headRef, diffText, files }
})

export const resolveTargetRef = ({ workspace, targetBranch }: ResolvePullRequestRangeInput) =>
  Effect.gen(function* () {
    if (!targetBranch) {
      return yield* new MissingGitHistoryError({
        message: "The checkout is missing PR target branch metadata.",
        remediation: "Use `checkout: self` with `fetchDepth: 0` in Azure Pipelines.",
      })
    }

    const candidates = buildTargetRefCandidates(targetBranch)

    for (const candidate of candidates) {
      const result = yield* runGit(
        workspace,
        "Git.resolveTargetRef",
        ["rev-parse", "--verify", "--quiet", candidate],
        true,
      )

      if (result.exitCode === 0) {
        return candidate
      }
    }

    return yield* new MissingGitHistoryError({
      message: `Could not resolve a local target ref for ${targetBranch}.`,
      remediation: "Use `checkout: self` with `fetchDepth: 0` so the target branch history is available locally.",
    })
  })

/**
 * Resolve the current pull-request diff against the commit that actually backs the target branch.
 * This covers both synthetic Azure Pipelines merge checkouts and source-branch merge commits that
 * have already merged the target branch locally.
 */
export const resolvePullRequestRange = (input: ResolvePullRequestRangeInput) =>
  Effect.gen(function* () {
    const targetRef = yield* resolveTargetRef(input)
    const targetCommit = yield* resolveCommitRef(input.workspace, "Git.resolvePullRequestRange.targetCommit", targetRef)

    const parents = yield* runGit(input.workspace, "Git.resolvePullRequestRange.revList", [
      "rev-list",
      "--parents",
      "-n",
      "1",
      "HEAD",
    ])

    // Hold both SHAs stable across model inspection and the later sandbox capture.
    const [headRef, ...parentRefs] = parents.stdout.trim().split(/\s+/)

    if (!headRef) {
      return yield* new MissingGitHistoryError({
        message: "Could not resolve the checked-out commit.",
        remediation: "Check out the pull request before running the review.",
      })
    }

    let baseRef = ""
    const matchingTargetParent = parentRefs.find((hash) => hash === targetCommit)

    if (matchingTargetParent) {
      // The current HEAD is a merge commit. Match the target tip to the correct parent instead of
      // assuming HEAD^1 is always the synthetic merge base.
      baseRef = matchingTargetParent
    } else {
      const mergeBase = yield* runGit(input.workspace, "Git.resolvePullRequestRange.mergeBase", [
        "merge-base",
        targetCommit,
        headRef,
      ])

      baseRef = mergeBase.stdout.trim()
    }

    return { baseRef, headRef }
  })
