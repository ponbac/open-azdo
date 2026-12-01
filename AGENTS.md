# Open-AZDO Reference Assets

- `.reference/opencode`
  Role: primary OpenCode upstream reference for CLI, agent, and runtime behavior that `open-azdo` integrates against.
- `.reference/opencode-azdo-extension`
  Role: workflow reference for Azure DevOps pull-request review automation and a negative security reference for v1 boundaries we intentionally do not copy.
- `.reference/tailcode`
  Role: Bun CLI layout, `ox` formatting conventions, and general Bun + Effect code organization reference.
- `.reference/t3code`
  Role: git workflow/service layering reference and command/process execution reference. Check Effect examples against the pinned stable source below.
- `.reference/effect`
  Role: canonical Effect v4 stable source reference from `Effect-TS/effect`, pinned to `effect@4.1.7` (`a941c311b27b97c58ab30cfa0eb8774f2da1baa8`). Use `Context.Service`, `Schema.TaggedError`, and stable paths such as `effect/http`, `effect/cli`, and `effect/process`.
  Refresh only this ignored clone with `./scripts/pull-ref-repos.sh --effect-only`.

# Project Snapshot

- `apps/open-azdo`
  Role: publishable CLI app. Owns flags, env resolution, runtime composition, stdout behavior, and package docs.
- `packages/core`
  Role: generic Bun + Effect foundations and reusable capabilities such as logging, process execution, git access, OpenCode execution, and shared path helpers.
- `packages/azdo`
  Role: Azure DevOps integration package for schemas, context helpers, and the live client.
- `packages/workflows`
  Role: reusable orchestration package. Review-specific logic lives under `@open-azdo/workflows/review`.

# Common Commands

- `bun install`
- `bun run check`
- `bun run build`
- `bun run test`
- `bun run typecheck`
- `bun run typecheck:tsc`
- `bun run lint`
- `bun run lint:syntax`
- `bun run --cwd apps/open-azdo test`
- `bun run --cwd packages/core typecheck`
- `bun run --cwd packages/core typecheck:tsc`
- `bun run --cwd packages/azdo test`
- `bun run --cwd packages/workflows test`

# Live Validation

- Opt-in real-environment validation is available through `bun run sandbox:capture` and `bun run test:integration` (both load `.env.integration.local`).
- The sandbox app can be used to inspect a real captured review locally on `http://127.0.0.1:4317`.
- Pipeline examples use OpenCode `2.2.3` with `openai/gpt-5.4-mini`.
- `OPEN_AZDO_OPENCODE_BIN=/path/to/opencode bun run --cwd packages/workflows test test/opencode-v2.integration.test.ts` checks V2 protocol compatibility against a real binary and a local mock provider. Run it after changing the OpenCode pin or runtime adapter; the default suite skips it.

# Test Policy

- Every test runs on Vitest, and the workspace `test` scripts start it with `bun --bun` so workers run on Bun. Plain `vitest` or `npx vitest` starts Node workers, where the Bun-only APIs are missing.
- Write Effect tests as `it.effect` from `@effect/vitest`. Use `it.live` only when the test needs the real clock, such as one that spawns a process.
- Assert failures by `_tag` through `Effect.flip` or `Effect.exit`.

# TypeScript Tooling Policy

- Typechecking uses stable TypeScript 7 via `typescript` and `tsc`.
- `typecheck:tsc` remains an alias for callers of the previous fallback lane.
- Root `lint` is TS7-backed Oxlint type-aware linting with the Effect rules (`.oxlintrc.effect.json`, which extends `.oxlintrc.json`). Warnings fail it. `lint:syntax` runs `.oxlintrc.json` alone.
- Every Effect lint rule is listed as `error` or `off`, and no rule is `warn`. Put the reason for an `off`, or for an inline disable, next to it.
- Root `check` relies on TS7-backed linting rather than a separate `tsc` gate.
- `@effect/tsgo` replaces the legacy Effect language-service plugin and native preview compiler. `bun install` patches the workspace TypeScript compiler and Oxlint for Effect support, so keep `@effect/tsgo`, `oxlint` and `oxlint-tsgolint` on versions the `@effect/tsgo` README lists together; VS Code uses `node_modules/typescript/bin`, and Zed uses the Effect TSGo extension.
- Effect diagnostics are enforced: Oxlint fails on every enabled Effect rule, and Effect warnings fail `tsc`. `tsconfig.base.json` turns off the same default-on diagnostics the lint policy turns off, and holds the Effect rule options both read.
- Generated `**/*.js` and `**/*.d.ts` files are intentionally excluded from linting.
- `ts5to6` and related migration helpers were researched but are not needed for the current `tsconfig` shape.

# Task Completion Requirements

- Always run `bun run check` from the repo root before considering a task done.
- If `bun run check` rewrites files, run it again until it finishes cleanly.
- Make sure that only absolutely necessary test cases are written, cover the critical paths only.
- For changed code, add doc comments to non-trivial, non-self-explanatory shared functions, explaining what they do and how they work.
- For changed code, add inline comments inside functions for non-obvious code paths, data-shaping, ranking/merging logic, or other behavior that would otherwise require careful reconstruction by the reader.
- Workspace-local validation is fine during iteration, but final validation is the root `bun run check`.
