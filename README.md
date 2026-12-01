# open-azdo Monorepo

This repository is a Bun workspaces monorepo managed with Turborepo.

## Workspace Layout

- `apps/open-azdo`
  The publishable CLI package. It owns the command surface, config/env resolution, runtime composition, and package-facing docs.
- `packages/core`
  Shared Bun + Effect foundations and generic capabilities such as logging, process execution, git access, and OpenCode execution.
- `packages/azdo`
  Azure DevOps integration, schemas, context helpers, and the live REST client.
- `packages/workflows`
  Reusable use-case orchestration. Review-specific logic currently lives under `@open-azdo/workflows/review`.

## Common Commands

```bash
bun install
bun run check
bun run build
bun run test
bun run typecheck
bun run typecheck:tsc
bun run lint
bun run lint:syntax
bun run publish:dry
bun run publish:npm
```

Focused iteration is fine during development:

```bash
bun run --cwd packages/core typecheck
bun run --cwd packages/core typecheck:tsc
bun run --cwd apps/open-azdo test
bun run --cwd packages/workflows test
bun run sandbox:dev
bun run sandbox:capture
```

## TypeScript Tooling

This repo uses stable TypeScript 7 with the native Effect language service:

- `typescript` supplies the stable native `tsc` compiler.
- `@effect/tsgo` supplies Effect diagnostics, refactors, and editor support, replacing `@effect/language-service` and `@typescript/native-preview`.

Current defaults:

```bash
bun run typecheck      # stable TS7 via tsc across workspaces
bun run lint           # TS7-backed Oxlint type-aware linting with the Effect rules
bun run check          # fmt + TS7-backed lint + test
```

The previous fallback command names remain available as aliases:

```bash
bun run typecheck:tsc
bun run --cwd packages/core typecheck:tsc
```

`bun install` runs `effect-tsgo patch --typescript --oxlint` to add Effect support to the workspace compiler and Oxlint. VS Code uses the native SDK at `node_modules/typescript/bin`; Zed uses the Effect TSGo extension, pinned to the same Effect tooling release. The tsconfig plugin name remains `@effect/language-service` because the native integration reads that configuration key.

Effect diagnostics are enforced. `bun run lint` uses `.oxlintrc.effect.json`, where every Effect rule is `error` or `off` with a reason, and fails on warnings. Effect warnings also fail typechecks. `bun run lint:syntax` is available for syntax-only linting.

Generated `**/*.js` and `**/*.d.ts` files are intentionally excluded from linting so Oxlint's type-aware mode only reports on source TypeScript.

The TS6/TS7 migration helpers `ts5to6` and `ts-fix-baseurl` were researched, but this repo's current `tsconfig` shape does not require them.

To publish the CLI package from the repo root, use Bun's built-in publish command with the app workspace as the working directory:

```bash
bun publish --cwd apps/open-azdo
```

If Bun does not pick up your `~/.npmrc` login for publish auth, export `NPM_CONFIG_TOKEN` first.

For a guarded flow that mirrors the pre-monorepo setup, use:

```bash
bun run publish:dry
bun run publish:npm
```

`bun publish` itself is a Bun CLI command, not a package script alias, so it cannot be redirected to a root `package.json` script.

## CLI Package

Package-facing docs and examples live in [`apps/open-azdo/README.md`](./apps/open-azdo/README.md).

## Live Validation And Sandbox

This repo now includes an opt-in live validation lane for real Azure DevOps pull requests plus a local replay app:

- `bun run sandbox:capture`
  Runs `open-azdo sandbox capture` with `.env.integration.local`, starts the same short-lived local OpenCode server model as production, reads a real AZDO PR, and writes a local capture artifact under `.captures/`.
- `bun run sandbox:dev`
  Starts the local replay app on `http://127.0.0.1:4317`.
- `bun run sandbox:preview`
  Serves the built sandbox app on `http://127.0.0.1:4318`.
- `bun run test:integration`
  Runs the opt-in live integration test for sandbox capture.

Create `.env.integration.local` from [`.env.integration.example`](./.env.integration.example). The live lane stays read-only against Azure DevOps and never publishes comments.

The sandbox app lives in [`apps/sandbox`](./apps/sandbox/README.md). Its expected end-to-end validation path is manual browser smoke with the `playwriter` skill against `127.0.0.1:4317`, not dedicated UI test files.

## Reference Assets

Reference repositories and Effect API material live under `.reference/`. Refresh them with:

```bash
./scripts/pull-ref-repos.sh
```

The ignored Effect source clone lives at `.reference/effect` and is pinned to
`Effect-TS/effect` tag `effect@4.1.7`, commit
`a941c311b27b97c58ab30cfa0eb8774f2da1baa8`, matching the workspace dependencies.
To refresh only Effect without updating the other reference repositories, run:

```bash
./scripts/pull-ref-repos.sh --effect-only
```

This replaces the former `.reference/effect-smol` beta reference. Reference source
files stay outside version control; the refresh script and release pin are tracked.
