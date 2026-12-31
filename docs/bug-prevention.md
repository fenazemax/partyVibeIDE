# Bug prevention and regression gates

Agents (and people) tend to verify the newest requirement and forget the old ones. The 2026 studies are consistent: a green test for the new feature says little about earlier behavior, procedural "do TDD" prompts without context can even increase regressions, and tests written by the same agent are often hollow (full coverage, zero killed mutants). The layers below make regressions visible before merge.

## Layers

| Layer | File / command | What it catches |
| --- | --- | --- |
| Bug-fix protocol | `.agents/skills/bug-fix/SKILL.md`, `/fix` command | Patching symptoms, bundled "while I'm here" edits, tests weakened to pass, claiming done without evidence. |
| Feature checklist | `.agents/skills/feature-verification/SKILL.md` | Old user-visible behavior silently broken by a multi-step feature; premature "done". |
| Test impact map | `scripts/test-impact.mjs`, `test_map.txt`, `pnpm test:affected` | Runs the tests that import the changed files (directly or transitively), so a fix is checked against the old behavior it can break. |
| Property-based tests | `apps/desktop/tests/properties.test.mts`, `apps/server/tests/messages-properties.test.mts` (fast-check) | Edge cases and invariants: diff parsing/line splitting/inline spans, diff tree, commit graph lanes, untrusted WebSocket input. |
| Contract tests | `apps/desktop/tests/ipc-contract.test.mts` | Drift between main-process IPC handlers and preload `invoke`/`send`/`on` channels in both directions. |
| Type-aware ESLint | `eslint.config.mjs`, `pnpm lint:ts` | Floating/misused promises, `await` on non-promises, non-exhaustive switches, React hook dependency/order mistakes, cross-layer imports (renderer ↔ main/daemon/server, etc.). |
| Mutation testing | `stryker.config.json`, `pnpm test:mutation` | Surviving mutants in `diffTree.ts` and `commitGraph.ts`: tests that execute code without asserting its behavior. |
| CI | `.github/workflows/quality-gates.yml` | `pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm lint:ts`, `pnpm test:map:check`, full `pnpm test`. |

## Commands

```bash
pnpm test:affected               # tests impacted by the diff vs origin/dev (or --base HEAD for uncommitted)
pnpm test:affected -- --list     # just print the impacted tests and uncovered changed files
pnpm test:map                    # regenerate test_map.txt after adding/removing a test file
pnpm test:map:check              # fail if test_map.txt is stale (CI)
pnpm lint:ts                     # type-aware ESLint over apps/*/src and packages/*/src
pnpm test:mutation               # Stryker mutation run for diffTree + commitGraph (~2 min, not in PR CI)
pnpm typecheck
pnpm test                        # full suite (~43 s)
```

`pnpm ui:hooks` points Git at `.githooks/`: `pre-commit` runs the UI guardrails and `pre-push` checks the test map and runs the tests impacted by the outgoing diff. The hooks are opt-in per clone.

## Bug-fix protocol

The `bug-fix` skill is mandatory for bug fixes and regressions; `/fix` in OpenCode invokes it. In short:

1. Reproduce with a failing test first. No reproduction → report what is missing, do not guess a fix.
2. Root cause with evidence, one hypothesis at a time.
3. One minimal fix. No unrelated refactors, renames or formatting.
4. Never delete, skip, loosen or rewrite tests to make them green. If a test encodes obsolete behavior, say so explicitly.
5. Prove red/green (revert the production change, watch the new test fail, restore) and run `pnpm test:affected`, `pnpm lint:ts`, `pnpm typecheck`; full `pnpm test` for shared/contract changes.
6. After three failed attempts, stop and question the design instead of stacking another patch.

The `review` subagent in `opencode.json` is instructed to flag unrelated scope edits and deleted/weakened tests.

## Test impact map

`scripts/test-impact.mjs` builds a static import graph (zero dependencies) from each test file to every source file it imports directly or transitively, including `@partyvibe/shared` and `@partyvibe/agent-adapters`. This is a lightweight local version of TDAD (arXiv 2603.17973): give the agent the tests at risk instead of only telling it to "run tests".

- `pnpm test:affected` computes changed files vs `origin/dev` (or `--base <ref>`), maps them to tests, adds the always-run tests that have no static imports (the global tests) and runs them with the same `tsx --test` command as `pnpm test`.
- Project-wide config changes (`package.json`, `pnpm-lock.yaml`, `tsconfig*`, `turbo.json`, package manifests, test helper scripts) select the whole suite.
- A changed source file with no mapped test is reported as **uncovered**. Today 59 `src` files have no unit test importing them (most `main/*` files and renderer components; they are covered by `electron-smoke.cjs` / `pnpm test:desktop` and the `design-review` flow). `--strict` turns uncovered files into an error; use it for core modules, not for every UI component.
- Limitations: the graph is static, so dynamic imports, runtime file reads and side-channel paths are not seen; when in doubt run `pnpm test`.

## ESLint

`eslint.config.mjs` uses `typescript-eslint` with type-aware linting over the desktop node/web tsconfigs, the server and both workspace packages:

- `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `await-thenable`, `switch-exhaustiveness-check` (defaults count as exhaustive);
- `react-hooks/rules-of-hooks`, `react-hooks/exhaustive-deps` for the renderer;
- `boundaries/dependencies`: renderer may import renderer/shared/agent-adapters; main may also import preload/daemon; server and preload cannot reach the renderer; packages stay below the apps.

Pre-existing violations are recorded in `eslint-suppressions.json` (33 findings) and do not fail `pnpm lint:ts`. The rule is one-way: **never add a suppression for new code**; fix the violation instead. The largest legacy item is `AgentWorkspace.tsx` (hooks after an early return plus missing effect dependencies), which is a real Rules-of-Hooks issue to fix in a dedicated follow-up; the other suppressed items are one `no-misused-promises` each in `tunnel-proxy.ts`, `soundboard.ts`, `adeStore.ts` and a set of `exhaustive-deps` warnings in components. When a legacy finding is fixed, run `pnpm exec eslint ... --prune-suppressions` to shrink the file.

## Mutation testing

`stryker.config.json` mutates `apps/desktop/src/renderer/src/utils/diffTree.ts` and `commitGraph.ts` using the command runner (`scripts/run-mutation-tests.mjs` runs `diff-tree.test.mts`, `commit-graph.test.mts` and `properties.test.mts`). Latest local run: **79.87% mutation score** (122 killed, 1 timeout, 31 survived; `diffTree.ts` 93.2%, `commitGraph.ts` 71.6%) in ~2 minutes. The score varies between runs because fast-check samples random cases; treat it as a signal, not a fixed KPI (an earlier run scored 88.3%). It is not a CI gate (`thresholds.break: null`): run it when changing these utilities or before a release, and kill surviving mutants with focused tests. The report is written to `reports/mutation/mutation.json` (gitignored). `thresholds` are set to high 90 / low 70 so the report highlights weak files.

## Not in this change (follow-ups)

- **`noUncheckedIndexedAccess` / `exactOptionalPropertyTypes`**: enabling `noUncheckedIndexedAccess` today reports 32 errors across `daemon/branch-health.ts`, `daemon/git-service.ts`, `main/update-manifest.ts`, `packages/shared/src/stream-redaction.ts` and a few others. Worth doing as a dedicated PR (safe guards/`!` after checks; one flag at a time), not mixed with process tooling.
- **Playwright Electron E2E**: `apps/desktop/tests/electron-smoke.cjs` already drives the real Electron app with PTYs (`pnpm test:desktop`, POSIX + display). Extend that smoke or add Playwright's `_electron` when CI has a display (`xvfb-run`).
- **Production context (Sentry MCP / Seer)**: add Sentry (or self-hosted GlitchTip) to Electron main/renderer and the server, then connect the hosted MCP `https://mcp.sentry.dev/mcp` to the agent config so bug fixes start from real stack traces, breadcrumbs and the release that introduced a regression.
- **Regression bug bench**: keep every real regression as a replayable case (commit before the fix + failing test + prompt) and rerun it when changing models, skills or `AGENTS.md`. This is the only way to know whether a new "taste" or "process" skill actually reduces bugs.
- **Small batches and feature flags**: DORA 2024/2025 data links AI adoption to lower delivery stability, with change volume as a main mechanism. Keep PRs single-purpose, put risky agent/network features behind flags, and measure change failure/rework rate rather than lines generated.
