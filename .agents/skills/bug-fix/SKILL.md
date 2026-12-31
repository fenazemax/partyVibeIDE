---
name: bug-fix
description: "Use for every bug fix, regression or failing test in PartyVibeIDE. Reproduce first with a failing test, find the root cause, make one minimal fix, verify red/green and the affected checks before claiming done."
---

# Bug Fix

Stacking another patch on a symptom is how one fix turns into five new bugs. This skill is the default workflow for any bug, regression or failing test.

## Hard rules

1. **Reproduce before you patch.** There must be a failing test (or an exact failing command/screenshot for UI-only bugs) that demonstrates the bug. If you cannot reproduce, stop and report what is missing; do not guess a fix.
2. **Root cause before fix.** Explain the cause and the call path with evidence (test failure, logs, code, git history). One hypothesis at a time.
3. **One minimal change.** Fix only the bug. No bundled refactors, renames, formatting or "while I'm here" improvements. Keep the diff as small as the root cause allows.
4. **Never touch tests to make them pass.** Do not delete, skip, loosen assertions or rewrite expectations except to add or strengthen coverage. If an existing test encodes obsolete behavior, say so explicitly and change it deliberately.
5. **Three strikes.** If three fix attempts fail or each fix reveals a new problem in another place, stop coding and question the design/assumptions. Return to root-cause investigation or report a blocker.
6. **Evidence, not claims.** Run the checks yourself and paste the observed results. A test you wrote without seeing it fail first is not evidence.

## Phase 0 — Protect the baseline

```bash
pnpm test:affected        # tests mapped to the current diff; shows uncovered files too
```

Know which checks are already red before you change anything. Do not bundle an unrelated baseline failure into your fix; report it separately.

## Phase 1 — Reproduce (RED)

- Write or locate the smallest regression test in the matching test file (`apps/desktop/tests/*.test.mts` or `apps/server/tests/*.test.mts`).
- Run it and watch it fail **for the expected reason**, not because of an import error or typo.
- For UI/Electron bugs with no unit seam: capture exact reproduction steps, a screenshot or the existing `electron-smoke.cjs` failure, then add an integration/unit seam where possible.
- No reproduction → no code change.

## Phase 2 — Root cause

- Read the failing path end to end: input → transformation → side effect → output.
- Check callers and contracts across boundaries: IPC (`main` ↔ `preload` ↔ `renderer`), WebSocket (`packages/shared` ↔ `apps/server` ↔ `daemon/party-client.ts`), worktrees (`RemoteWorktree.id`), file/secret redaction.
- Use git log/blame (`git log -S`, `git blame`) when the bug is a regression to find the change that introduced it.
- State the cause in one sentence. If you cannot, you are not ready to edit.

## Phase 3 — Minimal fix (GREEN)

- Change the smallest code needed to satisfy the root cause. Prefer an early guard or explicit branch over a broad restructure.
- If the fix touches shared logic, check every consumer through `pnpm test:affected` (the impact map includes transitive imports).
- If a contract changed, update both sides and their tests in the same change (characterization/contract tests).
- Do not add dependencies or change public APIs without an explicit reason.

## Phase 4 — Verify (red/green proof + gates)

1. Run the new test: it passes.
2. **Prove the test catches the bug:** temporarily revert the production change (not the test), confirm the test fails, restore the fix, confirm it passes again.
3. Run the gates:

```bash
pnpm test:affected        # or: node scripts/test-impact.mjs affected --base origin/dev
pnpm lint:ts
pnpm typecheck
```

4. Run the full `pnpm test` when the change touches `packages/shared`, `packages/agent-adapters`, IPC/WS contracts or anything cross-boundary. Run `pnpm test:desktop` when a desktop display is available and Electron/PTY behavior changed.
5. If you added/removed a test file: `pnpm test:map` and commit the updated `test_map.txt`.
6. Report: changed files, root cause, the red/green evidence, commands with results, and anything not verified.

## Red flags — stop and return to Phase 1

- "Let me just try changing this and see." — guessing without a root cause.
- Adding a second condition to hide a symptom.
- Editing or deleting a test so the suite goes green.
- A fix that now needs changes in several unrelated files.
- "Tests pass, probably fine" without running them after the last edit.

## Output format

```md
Root cause: <one sentence + evidence>
Reproduction: <test name / command, failed before the fix>
Fix: <files changed + why minimal>
Verification: <red/green proof, pnpm test:affected, pnpm lint:ts, pnpm typecheck; full test if run; gaps>
```
