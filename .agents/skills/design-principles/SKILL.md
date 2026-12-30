---
name: design-principles
description: "Core architectural, privacy, and UX principles for PartyVibeIDE. Read before making design trade-offs, changing IPC/WS protocols, adding features, or modifying sharing/permissions."
---

# PartyVibeIDE Design Principles

Use these durable principles to resolve trade-offs in `partyVibeIDE`:

1. **Local-first & BYO Agents:** Every participant runs their own local git worktrees and local CLI agents (Claude Code, Codex, Antigravity, OpenCode, Kimi, PTY). Never require shared API accounts, cloud VMs, or VPNs.
2. **Owner-side Privacy & Security by Default:** All visibility checks, file blocking (`.env`, `*.pem`, `*.key`, `id_rsa`), and secret/token redaction MUST happen on the owner's machine *before* sending diffs, file contents, chat, or snapshots (including `daemon/git-service.ts`).
3. **Strict Permission Boundaries:**
   - **Spectator Mode** is strictly read-only for the owner's agent; side-comments and reactions stay invisible to the agent.
   - **Diff-only** shares only changed lines and surrounding context — never agent chat, file browsing, snapshots, or tunnels.
   - Remote execution (e.g. `npm run`) is allowed only via explicit whitelist + owner approval.
4. **Lightweight Relay, P2P Heavy Media:** Keep `apps/server` thin (auth, profiles, rooms, WS state/RPC/tunnel relay, WebRTC signaling). Voice and window streams stay P2P over WebRTC — never route raw video/audio streams through the relay.
5. **Explicit Cross-Boundary Contracts:** Keep contracts synchronized across boundaries:
   - Desktop IPC: `main/index.ts` ↔ `preload/index.ts` (`PartyVibeAPI` + `api`) ↔ `renderer/src/App.tsx` / `store/adeStore.ts`.
   - WebSocket: `packages/shared/src/index.ts` (`PartyWsClientMsg` / `PartyWsServerMsg`) ↔ `apps/server/src/index.ts` ↔ `daemon/party-client.ts`.
   - Always use relay-provided `RemoteWorktree.id` for RPCs (never assume `localWorktreeId` is unique across spaces).
6. **Cross-platform & Clean UX:** Preserve Windows + macOS compatibility (Node 22, `pnpm` 11.24.0, Rust TUI) and avoid visual clutter in the IDE shell. Keep incidental `apps/desktop/tsconfig.*.tsbuildinfo` changes out of patches.
7. **Visual Mockups During UI Grilling:** When discussing or grilling any UI, layout, or visual redesign changes, ALWAYS accompany proposed layout/design options with visual mockups or screenshots before writing code so trade-offs are evaluated visually.
