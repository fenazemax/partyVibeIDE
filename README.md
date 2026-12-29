<div align="center">

# PartyVibeIDE

**Collaborative Agentic Development Environment (ADE) for party vibecoding with friends.**

[English](./README.md) · [Русский](./README.ru.md) · [中文](./README.zh.md)

[Download Latest Release](https://github.com/fenazemax/partyVibeIDE/releases/latest) · [Self-Host Server](#self-hosting-the-relay-server)

</div>

---

## What is PartyVibeIDE?

**PartyVibeIDE** turns solo AI-agent coding into a live multiplayer session for small parties (2–6 friends).

Every participant keeps **their own local git worktrees** and **their own local CLI agents** (Claude Code, Codex CLI, Antigravity CLI, OpenCode, Kimi CLI, or any shell via PTY). No shared API accounts, no cloud VM bills, and no Hamachi/RadminVPN — a lightweight relay handles party activity, shared content, and WebRTC signaling.

### Core Features

| Area | Capabilities |
| :--- | :--- |
| **Local-First ADE** | Auto `git init` for new folders, isolated `git worktree` per task, live `chokidar` diff viewer (Unified / Split), file tree + quick editor, 1-click open in VS Code / Cursor |
| **BYO Agents & Usage** | Native adapters for **Claude Code**, **Codex CLI**, **Antigravity CLI**, **OpenCode**, **Kimi CLI**, and **Universal PTY**, plus a live **Agent Usage** sidebar widget tracking local tokens & limits |
| **OpenCode v2** | Native chat uses your locally configured OpenCode providers and models. Each worktree resumes its own session. The separate **OpenCode Go** login is optional and only for viewing quota in **Agent Usage**. |
| **PTY terminals** | Agent and shell terminals keep running when you switch panels or worktrees, but not across app restarts. |
| **Party Online & Profiles** | Permanent `nick#1234` handles, custom avatars (`128×128` WebP), statuses, optional password/PIN, friend requests, Spaces with `VIBE-XXXX` invite codes, and 1-click `+ friend` inside rooms |
| **Spectator Mode** | Watch a friend's shared worktree in real time (strictly read-only for their agent), Google Docs-style live watcher avatar stack, cached chat history when owner is offline, side-comments & reactions invisible to the agent |
| **Diff-only** | Shares changed lines and surrounding context only. No agent chat, file browsing, snapshots, or tunnels. |
| **Interactive Chat Canvas** | Draw directly over ChatUI with scroll-anchored strokes, ephemeral laser pointer, live friend cursors, and **Figma-style spatial pin comments** anywhere on the chat (with 1-click delete) |
| **Run & Preview Friend's Code** | Live HTTP tunnel to a friend's `localhost` dev server inside the embedded Chromium (`WebContentsView`), 1-click **"Grab Snapshot"** to run locally, and whitelisted `npm run` scripts with owner approval |
| **WebRTC Window Stream & Voice** | Stream any native window (Godot, games, desktop apps, browsers) P2P via WebRTC (`720p 30fps` / `1080p 60fps` + audio) into a tab, fullscreen, or draggable **PiP mini-window**, plus built-in **WebRTC Mesh Voice Chat** |
| **Local CodeGraph** | Automatic local `.codegraph/` initialization and 1-click code-graph sync when creating or opening any project (no Docker or GCP required) |
| **Privacy by Default** | The owner’s client blocks files such as `.env`, `*.pem`, `*.key`, and `id_rsa` and redacts recognized token patterns in shared file contents, diffs, and agent output. |

---

## Architecture

```mermaid
flowchart LR
    subgraph PC_A["Owner PC (Local-First)"]
        A_UI["Electron + React UI + Canvas"]
        A_GIT["Git Worktrees + FS Watcher"]
        A_AG["Local CLI Agents (BYO)"]
        A_DEV["Local Dev Server / Godot Window"]
    end

    subgraph RELAY["Lightweight Relay Server (Fastify + WS)"]
        R_AUTH["Profiles, Avatars & Friends (nick#1234)"]
        R_WS["Spaces, Chat, Diff & Tunnel Relay"]
        R_SIG["WebRTC Signaling (Voice & Stream)"]
    end

    subgraph PC_B["Friend PC (Spectator)"]
        B_UI["Spectator UI + Canvas + PiP Stream"]
        B_BR["Embedded Chromium (WebContentsView)"]
        B_PRX["Local Tunnel Proxy (127.0.0.1)"]
    end

    PC_A <-->|"WSS"| RELAY
    PC_B <-->|"WSS"| RELAY
    PC_A <-->|"Direct P2P WebRTC (Voice + Window Stream)"| PC_B
```

---

## Quick Start

**Using OpenCode together:** Each person needs OpenCode v2 and their own configured provider on their machine. Open a local worktree, select **OpenCode → Chat**, then choose a model or keep the default. **New chat** starts a separate conversation and leaves the previous one in OpenCode. To run your own agent while a friend is working, select your local worktree. Watching their worktree gives you a read-only view of their agent.

### 1. Download Desktop App

Download the [latest GitHub release](https://github.com/fenazemax/partyVibeIDE/releases/latest). **`v0.9.0` has no update client.** If you’re using it, manually install `v0.9.1` or later to start receiving update notifications.

**Update notifications:** Starting with `v0.9.1`, the packaged builds below check GitHub Releases for newer versions. When one is available, **Update** appears in the header. You can also check from your profile. Clicking **Update** opens the official GitHub release page in your browser. The IDE does not download or run update binaries.

> **Unsigned builds:** Current releases keep the same app ID (`dev.partyvibe.ide`). The separate signed update channel is inactive. Before installing, verify that the release comes from `fenazemax/partyVibeIDE` on GitHub and back up your work and local app data. Keep OS protections enabled.

**Install or update manually:** Download the matching file, quit PartyVibeIDE, then:

- **macOS arm64 (Apple Silicon):** Open the `.dmg` and drag `PartyVibeIDE.app` into **Applications**, replacing the old copy if present.
- **Windows x64 (setup):** Run the `-setup.exe` installer.
- **Windows x64 (portable):** Save the `-portable.exe` file in your preferred folder, replacing the old executable if present.

The **TUI** preview (Milestone 2) remains off by default in packaged builds. Set `PARTYVIBE_TUI=1` before launch to enable it.

### 2. Run from Source (Development)

**Requirements (as in release CI):** Node.js 22, `pnpm` 11.24.0, Git.

Desktop development and builds also require the current stable Rust toolchain with Cargo to compile the native TUI. The packaged app includes the TUI, so users need no extra runtime. Relay-only setups don’t require Rust.

```bash
git clone https://github.com/fenazemax/partyVibeIDE.git
cd partyVibeIDE
pnpm install --frozen-lockfile
# Before first launch, build shared and agent-adapters
pnpm typecheck

# Run the relay, desktop app, and package watchers
pnpm dev

# Or run the apps in separate terminals without package watchers
pnpm dev:server
pnpm dev:desktop
```

**TUI preview (Milestone 2):** The **TUI** tab is on by default for local worktrees in development. Set `PARTYVIBE_TUI=0` before `pnpm dev:desktop` to hide it (the build still needs Rust). In the packaged app, set `PARTYVIBE_TUI=1` before launch to enable it.

- **Local demo.** Each worktree starts with simulated replies. `/demo` starts a new local demo. `Ctrl+P` lists commands, `/help` shows shortcuts, and `/stop` stops a reply. `/themes` offers Lucent Orange (default), Black and White.
- **Connect ChatGPT.** With an eligible ChatGPT plan, enter `/connect` or `/accounts`, choose **Continue with ChatGPT** and complete OAuth in your browser. Use `/models` to pick a model available to that account. Requests count against your plan or credits. `/usage` opens ChatGPT settings to manage usage.
- **Sessions.** `/new` starts an empty session with the same account and model or in the same demo mode. `/sessions` reopens saved sessions. Switching accounts or connecting from a demo with messages starts a separate session.
- **Privacy.** ChatGPT requests send your prompt and recent complete turns from this session to OpenAI. TUI chats aren’t shared through the relay. Your OS’s secure storage protects credentials, but local SQLite history (`userData/tui/sessions.sqlite`) is **unencrypted**. Drafts stay in memory only until the pane closes.
- **File access.** Ordinary questions have no filesystem tools. `/inspect <question>` lets ChatGPT request up to six directory listings or text file reads in this worktree for one turn. A native dialog asks for approval for each path. **Allow once** sends the resulting names or text to ChatGPT. No writes or shell commands.
- **Sign out.** In `/accounts`, highlight the account, press `S` and confirm with `Y`. Local history remains. If revocation is unconfirmed, disconnect in ChatGPT settings.

Run `pnpm test` for the isolated regression suites and `pnpm test:tui` for the native TUI tests. On a POSIX desktop with a graphical session, `pnpm test:desktop` checks the built app with two real shells and the private TUI. The ChatGPT tests simulate sign-in and inference offline and use no plan credits.

Desktop remote debugging (CDP) is off unless you set `PARTYVIBE_CDP_PORT` to a valid port (1–65535) before launch.

### 3. Build Desktop Installers

```bash
pnpm dist:win   # Run on Windows: NSIS installer + portable .exe
pnpm dist:mac   # Run on macOS: .dmg
```

---

## Self-Hosting the Relay Server

**Update the relay and desktop clients together** before relying on Diff-only sharing. If the connection drops, the client marks shared worktrees offline, retries automatically, and resyncs after reconnecting.

The relay can forward redacted file contents and diffs, shared snapshots, and HTTP tunnel payloads. It saves profiles, avatars, spaces, diff summaries, and bounded caches of chat messages and agent events to disk.

Keep `PARTYVIBE_DATA_DIR` persistent (default `./data`, `/data` in Docker). If `PARTYVIBE_SECRET` is unset, the updated relay generates and reuses a local secret there. Users of the old built-in fallback must sign in again once.

### Option A: Docker Compose

```bash
docker compose up -d --build
```

### Option B: Node.js 22 + systemd

```bash
pnpm install --filter @partyvibe/shared... --filter @partyvibe/server...
pnpm --filter @partyvibe/shared build
pnpm --filter @partyvibe/server build

HOST=0.0.0.0 PORT=4780 node apps/server/dist/index.js
```

For local testing, check `GET http://127.0.0.1:4780/health`, then enter `http://127.0.0.1:4780` in the **Party** tab. For a remote relay, use a trusted HTTPS endpoint with WebSocket support and set a password in your profile. Anyone who knows a passwordless account’s handle can sign in as that user.

---

## Monorepo Layout

```text
partyVibeIDE/
├── apps/
│   ├── desktop/              # Electron 35 + Vite + React 19 + Tailwind v4 + local Node daemon
│   ├── server/               # Fastify + WebSocket relay, auth, avatars, WebRTC signaling
│   └── tui/                  # Native Rust terminal interface for the desktop app
├── packages/
│   ├── shared/               # Shared TypeScript types, Zod schemas, secret redaction
│   └── agent-adapters/       # CLI agent detection & NDJSON output normalization
├── docker-compose.yml        # 1-command relay server deployment
```

## License

[PolyForm Small Business License 1.0.0](./LICENSE).

Free for personal use and small businesses with fewer than 100 employees and independent contractors and less than 1,000,000 USD in total revenue in the prior tax year. Larger organizations need a commercial license — see [COMMERCIAL.md](./COMMERCIAL.md).
