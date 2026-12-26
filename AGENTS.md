# PartyVibeIDE

## Run and verify from the repo root

- Match release CI: Node 22, pnpm 11.24.0, `pnpm install --frozen-lockfile`. Run `pnpm typecheck` before first launch to build `shared` then `agent-adapters`; both packages export `dist/`.
- `pnpm dev` starts both apps and package watchers concurrently. `pnpm dev:desktop` and `pnpm dev:server` skip the watchers, so rebuild edited packages before restarting either app.
- Check one app and build its dependencies with `pnpm exec turbo run typecheck --filter=@partyvibe/desktop` (or `@partyvibe/server`). Desktop checks Node and renderer separately. Keep incidental changes to the tracked `apps/desktop/tsconfig.*.tsbuildinfo` out of patches.
- `pnpm build` bundles the desktop without typechecking it. There are no test or lint scripts. Pushing a `v*` tag publishes installers; their filenames use the version in `apps/desktop/package.json`.
- Isolated relay smoke check (POSIX): `HOST=127.0.0.1 PARTYVIBE_DATA_DIR="$(mktemp -d)" pnpm dev:server`, then `curl -fsS http://127.0.0.1:4780/health` in another shell. Defaults are `0.0.0.0` and `data/` under the process working directory.

## Changes that cross boundaries

- Desktop IPC (`apps/desktop/src`): pair handlers in `main/index.ts` with both `PartyVibeAPI` and `api` in `preload/index.ts`. In `renderer/src`, `App.tsx` subscribes via `window.partyvibe` and forwards events to `store/adeStore.ts`.
- CLI prompts use `REGISTERED_AGENTS` and `parseAgentOutputLine` in `packages/agent-adapters/src/index.ts`. `daemon/agent-manager.ts` owns child processes per worktree. Interactive PTYs run separately in `main/index.ts`.
- For WebSocket changes, update `PartyWsClientMsg` / `PartyWsServerMsg` in `packages/shared/src/index.ts` alongside `apps/server/src/index.ts` and desktop `daemon/party-client.ts`. The client handles `state.sync`, RPC and tunnel messages before forwarding other events to the renderer.
- Remote RPC targets `wt:<ownerId>:<localId>`; the relay forwards `localWorktreeId` to the owner. Keep visibility checks and secret filtering on the owner's machine before sending content. Snapshot export also filters files in `daemon/git-service.ts`.

Use `/team <task>` for the opt-in OpenCode workflow defined in `opencode.json`: implementation, verification, optional README updates, then review.
