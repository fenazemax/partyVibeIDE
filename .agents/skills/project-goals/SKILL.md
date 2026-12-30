---
name: project-goals
description: "Measurable success criteria and verification gates for PartyVibeIDE subsystems (security/privacy, relay/realtime, WebRTC, PTY/worktrees, TUI, and desktop packaging)."
---

# PartyVibeIDE Project Goals & Metrics

Measure changes against these concrete goals before declaring work complete:

## 1. Security & Isolation (`daemon/git-service.ts`, `daemon/party-client.ts`, `apps/server`)
- **Zero secret leaks:** Blocked files (`.env`, `*.pem`, `*.key`, `id_rsa`) and recognized token patterns never leave the owner's machine in diffs, file reads, agent output, or snapshots.
- **Zero permission bypasses:** Spectator mode remains strictly read-only; `Diff-only` never leaks chat/files/tunnels; RPCs always validate `RemoteWorktree.id` and room permissions.

## 2. Type Safety, Build & Regression Gates
- **Typecheck:** `pnpm typecheck` (builds `packages/shared` and `packages/agent-adapters` first, checks desktop Node & renderer separately).
- **Server & Desktop regression tests:** `pnpm test` passes cleanly.
- **Rust TUI tests:** `pnpm test:tui` (`cargo test --locked --manifest-path apps/tui/Cargo.toml`) passes when `apps/tui` is touched.
- **Desktop smoke / bundle:** `pnpm build` succeeds; on POSIX with display, `pnpm test:desktop` passes.
- **Relay health:** Isolated relay starts cleanly and serves `GET /health` (`200 OK`).

## 3. Realtime, WebRTC & Local Resource Stability
- **PTY & Worktree resilience:** Switching panels/worktrees keeps active terminals and agent processes alive without orphaned child processes or `chokidar` CPU spikes.
- **WebRTC & Canvas smoothness:** Window streaming (`720p30` / `1080p60`), PiP, voice chat, and scroll-anchored canvas strokes clean up tracks/listeners on disconnect or window close without memory leaks.
- **Docs alignment:** When user-facing behavior changes and docs are updated, keep `README.md`, `README.ru.md`, and `README.zh.md` consistent.
