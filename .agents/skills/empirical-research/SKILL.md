---
name: empirical-research
description: "Validate new PartyVibeIDE feature ideas, protocol changes, or performance tweaks against real code, security boundaries, and measurable checks before implementing."
---

# Empirical Research (PartyVibeIDE)

Before implementing a non-trivial feature, protocol extension, agent adapter change, or optimization in `partyVibeIDE`, validate the proposal empirically against `design-principles` and `project-goals`:

1. **Audit boundaries first:** Read `design-principles` and `project-goals`. Check how the proposal affects:
   - Owner-side privacy & secret filtering (`daemon/git-service.ts`, `daemon/party-client.ts`),
   - Spectator / `Diff-only` isolation,
   - Cross-boundary contracts (`packages/shared`, `apps/server`, `preload/index.ts`, `main/index.ts`, `renderer`),
   - Relay load (ensure heavy media/payloads are not pushed through `apps/server`).
2. **Inspect real runtime behavior (never assume):**
   - For CLI agent adapters: inspect `packages/agent-adapters/src/index.ts`, `daemon/agent-manager.ts`, and `daemon/opencode-sessions.ts` against actual CLI output formats.
   - For relay/WS changes: verify exact message flows in `packages/shared/src/index.ts` and test against an isolated relay instance (`PARTYVIBE_DATA_DIR=<tmp> pnpm dev:server`).
   - For UI/Canvas/WebRTC/PTY performance: reproduce and measure actual CPU, memory, listener/track cleanup, or IPC overhead before introducing abstractions.
3. **Challenge scope & report evidence:** Present concrete findings (affected boundaries, risks, test/repro evidence). If an idea violates privacy/local-first principles or adds complexity without a measurable UX/reliability gain, recommend skipping or simplifying it before writing code.
