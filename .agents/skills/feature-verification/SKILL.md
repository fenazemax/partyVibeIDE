---
name: feature-verification
description: "Use for multi-step features and larger changes in PartyVibeIDE. Keep an explicit checklist of old and new user-visible behavior, verify the baseline before starting, implement one slice at a time and only flip a check after end-to-end evidence."
---

# Feature Verification

Longer changes fail in two predictable ways: old behavior quietly breaks, and the agent marks work complete because the newest test is green. This skill keeps "what must stay working" explicit.

## 1. Write the behavior checklist first

Before editing code, list the user-visible requirements of the feature **and the existing behavior it can disturb** — navigation between tabs, selected worktree/session, PTY stays alive, relay permissions, secret redaction, theme, sound/voice, etc. Keep it as a Markdown checklist in the plan or PR description, not as a new committed file unless the feature warrants it.

Each item must be checkable by evidence, for example:

- `[ ] switching worktrees keeps the active terminal attached`
- `[ ] spectator mode cannot trigger Run or read chat/files`
- `[ ] secret-looking values are still masked in party events`

## 2. Verify the baseline before changing anything

```bash
pnpm test:affected --base origin/dev
pnpm typecheck
```

For UI-only flows capture the current screenshots (`design-review` skill / Playwright or Chrome DevTools MCP) or run `pnpm test:desktop` when a display is available. If the baseline is already broken, say so and stop: do not stack a feature on a red state.

## 3. One vertical slice at a time

- Implement one checklist item per pass with its test(s), not the whole feature in one edit.
- After each slice run `pnpm test:affected`, `pnpm lint:ts`, `pnpm typecheck`; run the full `pnpm test` before declaring the feature done or whenever `packages/shared`, contracts or cross-boundary code changed.
- Never flip a checkbox on the strength of "looks done" or a single happy-path unit test. It needs executed evidence: test output, screenshot, smoke run, or an explicit manual step.

## 4. End-to-end pass before handoff

- Re-read the checklist from the top: every old item still checked, every new item verified.
- For renderer/Electron changes: run the `design-review` skill on the affected screens at 1440×900 and 980×700, or run `pnpm test:desktop` when available.
- For IPC/WS/contract changes: run the full `pnpm test` and confirm the contract tests (`ipc-contract.test.mts`, `messages.test.mts`, `messages-properties.test.mts`) pass.
- If you added tests, run `pnpm test:map` and commit `test_map.txt`.
- Report unchecked items and unverified behavior explicitly; a known gap is better than a false "done".

## Stop rules

- Three failed attempts at one item → stop and question the design, as in `bug-fix`.
- A new failure in an old behavior is a regression: fix it before continuing the feature, or roll back the slice and re-plan.
- If the implementation needs a contract change, update both sides, add a characterization test first, and note the change in the checklist.
