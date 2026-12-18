export { touchesLines, type LineRange, type LineRangesByFile } from "./git/PatchParser"

export { GitExec, type ExecuteGitInput, type ExecuteGitResult } from "./git/Services/GitExec"

export {
  buildTargetRefCandidates,
  captureDiff,
  hasTargetMergeCommitInRange,
  isAncestor,
  resolveDiffRange,
  resolvePullRequestRange,
  resolveReviewedSourceCommit,
  resolveTargetRef,
  type HasTargetMergeCommitInRangeInput,
  type IsAncestorInput,
  type PullRequestDiff,
  type ResolveDiffRangeInput,
  type ResolvePullRequestRangeInput,
  type ResolveReviewedSourceCommitInput,
} from "./git/PullRequestDiff"

export { GitExecLive } from "./git/Layers/GitExec"
