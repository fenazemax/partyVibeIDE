# PartyVibeIDE

## Run and verify from the repo root

- Match release CI: Node 22, pnpm 11.24.0, `pnpm install --frozen-lockfile`. Run `pnpm typecheck` before first launch to build `shared` then `agent-adapters`; both packages export `dist/`.
- `pnpm dev` starts both apps and package watchers concurrently. `pnpm dev:desktop` and `pnpm dev:server` skip the watchers, so rebuild edited packages before restarting either app.
- Check one app and build its dependencies with `pnpm exec turbo run typecheck --filter=@partyvibe/desktop` (or `@partyvibe/server`). Desktop checks Node and renderer separately. Keep incidental changes to the tracked `apps/desktop/tsconfig.*.tsbuildinfo` out of patches.
- `pnpm build` bundles the desktop without typechecking it. `pnpm test` builds the relay and runs the isolated regression suites. `pnpm test:desktop` builds the desktop and checks the UI with real PTYs on POSIX with a graphical session. Pushing a `v*` tag publishes installers; their filenames use the version in `apps/desktop/package.json`.
- Isolated relay smoke check (POSIX): `HOST=127.0.0.1 PARTYVIBE_DATA_DIR="$(mktemp -d)" pnpm dev:server`, then `curl -fsS http://127.0.0.1:4780/health` in another shell. Defaults are `0.0.0.0` and `data/` under the process working directory.

## Changes that cross boundaries

- Desktop IPC (`apps/desktop/src`): pair handlers in `main/index.ts` with both `PartyVibeAPI` and `api` in `preload/index.ts`. In `renderer/src`, `App.tsx` subscribes via `window.partyvibe` and forwards events to `store/adeStore.ts`.
- CLI prompts use `REGISTERED_AGENTS` and `parseAgentOutputLine` in `packages/agent-adapters/src/index.ts`. `daemon/agent-manager.ts` owns child processes per worktree. Native OpenCode chats use `daemon/opencode-sessions.ts`. Interactive PTYs run separately in `main/index.ts`.
- For WebSocket changes, update `PartyWsClientMsg` / `PartyWsServerMsg` in `packages/shared/src/index.ts` alongside `apps/server/src/index.ts` and desktop `daemon/party-client.ts`. The client handles `state.sync`, RPC and tunnel messages before forwarding other events to the renderer.
- Use the relay-provided `RemoteWorktree.id` for RPCs. The same local worktree can have different IDs in different spaces. The relay forwards `localWorktreeId` to the owner. Keep visibility checks and secret filtering on the owner's machine before sending content. Snapshot export also filters files in `daemon/git-service.ts`.

## UI work (desktop renderer)

- Read `DESIGN.md` before changing anything in `apps/desktop/src/renderer/src`. It is the source of truth for color, type, spacing, radius, motion, components and icon rules; live CSS variables are in `apps/desktop/src/renderer/src/index.css`.
- Product UI is strict: tokens only, `lucide-react` icons only, no emoji, gradients, glow/neon, glass panels, raw Tailwind palette classes or card-in-card. Party zones (Bingo, Challenge Wheel, predictions, soundboard, quick reactions) are the only emoji/palette exception and are allowlisted per file in `scripts/ui-guardrails.config.json`.
- Run `pnpm ui:check` before calling UI work done. Fix new findings; never widen `.ui-guardrails-baseline.json` or the allowlist to silence new code. A deliberate new exception needs a `DESIGN.md` rule and a config entry in the same change.
- Use the `product-ui` skill for direction and the `design-review` skill (real screenshots at 1440×900 and 980×700) for the final pass. Landing-page skills such as `gemini-frontend-design` are for marketing/web pages, not for product chrome. Details: `docs/ui-guardrails.md`.

## Multi-agent workflow

Use `/team <task>` in OpenCode or explicitly request delegation. The primary agent coordinates the four subagents defined in `opencode.json`. Give each agent the task, expected behavior, and files it owns. Keep parallel edits in separate files.

1. `code` implements the change and reports the changed paths and cases to verify.
2. `tests` adds focused regression coverage, edits only test files, and runs the relevant checks above. Report the commands, results, and any gaps.
3. `docs` runs alongside `tests` when README updates are requested. Keep `README.md`, `README.ru.md`, and `README.zh.md` aligned with verified behavior.
4. `review` inspects the combined changes without editing files. Report regressions by severity with file and line references, especially across IPC, worktrees, and relay permissions.

The primary agent sends confirmed issues back to the responsible agent, reruns affected checks, and summarizes the changes and remaining gaps.
