# Desktop updates from `master`

**Status: proposed.** The server coordinates a build for both platforms whenever it pulls a change that affects the desktop. After both builds pass verification, each installed client shows **Update** in the top bar. Each person decides when their own IDE can restart. [Relay restart voting](online-relay-updates.md) is a separate decision.

## What the user sees

1. A small **Update · 0.9.2** button appears beside the profile in `App.tsx`, including when the user is signed out. Its details show the installed and available versions, download size and release notes. The version here is illustrative.
2. Clicking **Update** downloads the correct package over HTTPS while the IDE remains usable. Show progress, then **Verifying…**. An interrupted download offers **Retry**. Never execute an unverified file.
3. When ready, show **Restart & install** and **Later**. Keep the verified package cached. Closing the IDE normally must never silently install a deferred update.
4. Before restarting, check all windows and worktrees again. Block on unsaved files, unsent prompts or messages, active agents, pending approvals, calls, screen sharing, remote commands, tunnels and an ongoing relay vote. Show the specific blockers and how to resolve them. Let people finish, save or explicitly discard work. Never submit a draft to clear a blocker. List open terminals and require the user to close them; the current window-close handler kills local PTYs.
5. After explicit confirmation, briefly prevent new work, flush local state, install, relaunch and restore the selected project, worktree, conversation and login. Never replay commands, restart agents or re-enable capture. Confirm the running version and show a short success message. A failed check leaves the existing IDE usable.

## Delivery path

### 1. Detect desktop changes on the deployment host

Extend the existing five-minute, fast-forward-only `master` updater. Run desktop detection **after validating the pull and before any relay-only early return**, even when an online relay update was vetoed. Keep a separate durable record of the last published desktop revision, input fingerprint, pending revision, assigned version, build ID and last failure. Never use the active relay revision as the desktop baseline.

| Pulled changes | Desktop action | Relay action |
| --- | --- | --- |
| Desktop source, assets, native helpers, packaging or agent adapters | Queue both platforms | Keep serving |
| Shared protocol or shared build inputs | Queue both platforms; check protocol compatibility | Prepare relay if affected; require consent to activate |
| Relay implementation only | None | Existing relay update path |
| Documentation, generated output or tests alone | None | None for docs; retain applicable checks |

Fingerprint the tracked files and executable modes under `apps/desktop`, `packages/agent-adapters`, `packages/shared`, plus root build configuration, production dependency inputs, patches and release tooling. Exclude tests, docs, build outputs and `*.tsbuildinfo`. Start conservatively on ambiguous lockfile changes. Detect renames and deletions. Compare with the **last successful publication** so missed polls and failed builds cannot skip changes.

The host records a job and returns without holding the relay deployment lock during builds. Coalesce rapid pulls to the newest pending input. Reconcile by fingerprint before retrying a lost response. If an older build finishes after a newer candidate is queued, it cannot replace the current feed. Track failures with bounded retries and an operator alert; the last working release stays available.

### 2. Build the same exact revision on Mac and Windows

Use the deployment host as the coordinator and the existing GitHub Actions Mac and Windows runners as builders. The host dispatches a protected workflow with a full commit SHA, fingerprint, release ID and one shared version. A repository-scoped GitHub App credential for dispatch and status checks stays in the deployment service. Keep the read-only Git checkout key separate. Keep signing keys out of the relay and client.

- Refactor [release.yml](../.github/workflows/release.yml) into a common build workflow and a single publishing job. Today two jobs upload directly to a release and a manual `tag` input names the release without pinning the checkout. Require the workflow to validate the requested revision against protected upstream `master`, check it out explicitly and verify the fingerprint. Manual/tag releases must use the same version ledger and promotion checks.
- Reserve a strictly increasing three-part version once per candidate under a lock. Start above both `apps/desktop/package.json` (currently `0.9.0`) and the highest published version. Reuse the reservation on retries. Write the version into each disposable build checkout before packaging. Verify the installed version, filenames, update metadata and Git tag `v<version>` all match; tag the exact SHA. Avoid committing version changes that trigger another build.
- Use Node 22, pnpm 11.24.0 and a frozen lockfile. Run typecheck, regression tests, build, packaging and native launch tests. Verify a real shell starts from the packaged app, including the macOS `node-pty` helper. Restrict signing and publishing to trusted jobs and protected environments.

| First supported installation | Distribution files | Required checks |
| --- | --- | --- |
| macOS Apple Silicon (`arm64`) | DMG for first install; ZIP for updates; `latest-mac.yml` and referenced blockmaps | Developer ID signing, notarization, expected app identity and launch |
| Windows x64 installed via NSIS | Setup EXE, `latest.yml` and referenced blockmaps | Authenticode signature, expected publisher, install and launch |
| Windows x64 portable | Separate portable EXE | Signed download with explicit manual replacement; never run the installer over a portable copy |

Keep `dev.partyvibe.ide` and the existing profile location. Configure the Mac architecture explicitly and add ZIP output in [electron-builder.yml](../apps/desktop/electron-builder.yml). Never offer a package for another architecture. Intel Mac and Windows ARM builds require their own runners, artifacts and upgrade tests before enabling them.

### 3. Publish once, then notify desktops

Stage immutable, versioned files on a dedicated HTTPS download origin, backed by object storage. Keep GitHub Releases for human downloads and recovery. Use a fixed production origin in the signed client so joining a friend's relay cannot change where software comes from.

1. Collect both platform jobs. Verify signatures, filenames, version, SHA, sizes, SHA-512 digests and all files referenced by the updater metadata. Test the uploaded files from the public read path. If either job fails, publish neither platform to the update feed.
2. Sign a small release manifest containing channel, version, source revision, minimum relay protocol, platform/architecture, installer type, artifact and metadata digests, expiry and release notes. Bundle the verification public key with the app. Store immutable files under versioned paths, then atomically promote the signed `stable` manifest last. Require conditional promotion against the current published version. Never overwrite an existing release.
3. After promotion, the deployment host verifies the published manifest, updates its ledger and asks the relay to send an optional `desktop.update.available` hint with only the version. The hint triggers a fresh check. Clients also check at startup, after reconnect and periodically with jitter, so signed-out clients, old relays and missed broadcasts work. No channel credentials or permanent download tokens are shipped to clients.
4. Keep the client and relay compatible across rollout. Ship additive protocol changes behind capabilities. If the new desktop genuinely requires a newer relay, stage both builds and wait for a verified compatible relay before promotion. Keep the previous desktop usable while people defer; avoid requiring a new client to approve the relay upgrade that enables it.

### 4. Install from the desktop main process

Add an update service in `apps/desktop/src/main`, with narrowly typed check, download, install and status IPC in `main/index.ts` and `preload/index.ts`. Expose progress to the renderer. Only the main process chooses endpoints, validates metadata and initiates installation. Accept no renderer-supplied URL, shell command or file path. Disable installation in development and unsupported packages.

Use `electron-updater` with manual download and explicit installation. Bind the updater to the verified version-specific feed. Validate metadata and the chosen package against the signed manifest, permitted origin, version, OS, architecture, digest and expected platform signer. Verify again before installation, including a fresh check for a withdrawn release. Reject downgrades, expired manifests and unexpected redirects. Rate-limit hints; keep update failures separate from party login and chat.

## Rollout and recovery

- **Bootstrap:** current builds are documented as unsigned and contain no update client. Publish a signed, updater-enabled baseline and provide a one-time manual install link for existing users. Preserve user data and test migration on both platforms. The next signed build is the first full in-app upgrade.
- **Pilot:** use an isolated preview feed and two successive signed versions. Test Mac and Windows independently on installed copies, then exercise a mixed-version party during a relay restart. Measure time from pull to availability, download completion, successful new-version launch and failures by platform. Exclude prompts, paths and project details from reporting.
- **Recovery:** retain the previous signed installers and compatible data backups. Withdraw a bad release from discovery and block pending installations. Publish the last good code with a **higher** version to recover clients already upgraded. Keep a manual recovery download for a client that cannot launch. Avoid irreversible local-state migrations during rollout.
- **Production prerequisites:** repository permission for workflow dispatch and releases; Apple and Windows signing identities; notarization access; HTTPS storage and domain; protected release signing key with a rotation plan. Until they are available, test the full flow in staging and keep production installation disabled.

## Implementation tasks and acceptance checks

- [ ] **Deployment host:** persist the desktop ledger and enqueue once per changed input. Test unchanged, desktop-only, shared, relay-only, deleted and reverted files, missed polls, a vetoed relay update and duplicate dispatches.
- [ ] **CI and delivery:** build signed packages for the same SHA/version, stage both, publish from one job. Simulate one failed platform, wrong signer, stale completion and interrupted upload. The stable feed must stay unchanged.
- [ ] **Desktop:** add the header button, progress, retry, deferral and explicit restart safeguards. Test corrupt files, insufficient space, offline recovery, alternate relays, portable mode, duplicate clicks and unsent work.
- [ ] **End to end:** install the baseline on a Mac and Windows PC. Merge a desktop change, observe one release, update one machine while the other keeps working, then update the second. Verify both versions, logins, files, chat and terminal launch. Rehearse withdrawal and recovery before turning on automatic stable publication.

References: [electron-builder update targets and signing](https://www.electron.build/auto-update.html), [GitHub workflow dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch), [protected deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments).
