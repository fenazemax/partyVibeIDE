# Desktop updates from `master`

## Production: unsigned GitHub Releases

The [release workflow](../.github/workflows/release.yml) builds **unsigned** installers on GitHub Actions. It runs on upstream `master` pushes, explicit `vX.Y.Z` tags and manual runs on `master`. Neither the relay nor the deployment host needs a GitHub write token. Only the final publish job can write a Release. Keep workflow changes under review and protect `master`.

1. [Plan](desktop-unsigned.mjs) compares the tracked desktop inputs with the highest numeric version tag. Unchanged inputs skip packaging. A higher `apps/desktop/package.json` version sets the minimum; otherwise a changed desktop increments the patch number. Concurrent runs are serialized. Each build stamps the chosen version only in its disposable checkout.
2. The test job and native macOS ARM64 and Windows x64 builders run in parallel. Publication requires all three jobs, a commit on `master`, and unchanged desktop inputs on the current upstream head. The publish job creates a single release for the exact source SHA with the DMG, setup EXE, portable EXE and `SHA256SUMS.txt`. Checksums help detect corrupted downloads; these binaries have no publisher signature.
3. Check the [workflow run](https://github.com/fenazemax/partyVibeIDE/actions/workflows/release.yml) and [public release](https://github.com/fenazemax/partyVibeIDE/releases/latest). The [host service](desktop-dispatch.md) reports whether the published desktop matches the current inputs. The relay stays available independently. A relay restart still requires [unanimous consent](online-relay-updates.md).
4. `v0.9.0` and older clients need a manual install of `v0.9.1` or later. Supported packaged clients check GitHub Releases and show **Update** for a newer version. The profile also provides a manual check. The app opens the official GitHub release page on request. Users save work, close the app and install the matching download themselves. Portable users replace their portable EXE.
5. For a failed build, inspect the failed job and rerun it before publishing a new version. Check for an existing draft, tag or completed release before retrying publication. Preserve published tags and assets. To roll back, revert the offending desktop change and release a higher patch version.

## Optional signed channel (inactive)

The remaining sections describe a separate, dispatch-only workflow with protected credentials and a dedicated origin. Ordinary pushes never initiate signing. Keep it disabled until the prerequisites below are met. A signed-feed client must retain its verification policy even when that feed is unavailable.

## Configure a pilot

1. Protect upstream `master` and restrict the three GitHub environments below to that branch. Require reviewers during the pilot. Set repository variables `UPDATE_ORIGIN` (a dedicated HTTPS origin without a trailing slash), `UPDATE_PUBLIC_KEY` (Ed25519 public key, SPKI PEM) and `WINDOWS_PUBLISHER` (the exact full Authenticode certificate subject). The workflow embeds these public values in the packaged app. Use a separate origin and keys for the pilot.
2. Configure `desktop-sign-mac-arm64` and `desktop-sign-win-x64` with their respective `CSC_LINK` and `CSC_KEY_PASSWORD`. The Mac environment also requires `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Configure `desktop-stable` with `UPDATE_PRIVATE_KEY` (Ed25519 private key PEM) and `UPDATE_UPLOAD_TOKEN`. Keep these secrets out of the relay and build checkout.
3. Provide anonymous HTTPS GET and bearer-authenticated PUT on the same origin. Serve `/stable.json` without caching, with a strong ETag and atomic `If-Match` / `If-None-Match: *` semantics. Return 404 before bootstrap. Require create-only writes under `/v<version>/`, returning 412 on collisions. Allow large streamed requests and immediate public reads. Redirects are rejected.
4. Install the [deployment hook](desktop-dispatch.md) in staging. Review the dry run and approve [the signed build](../.github/workflows/desktop-update.yml) for its reserved version and exact SHA. After promotion, verify the public manifest and check the next poll records the published version.
5. **First install:** distribute the verified DMG at `UPDATE_ORIGIN/v<V>/PartyVibeIDE-<V>-mac-arm64.dmg` or the NSIS installer at `UPDATE_ORIGIN/v<V>/PartyVibeIDE-<V>-win-x64-setup.exe`, substituting the configured origin and numeric version. Move the Mac app to Applications. Only signed-feed installations support the native installer handoff. Run the next signed build to test **Update**.
6. **Renewal:** the stable signature expires after 30 days. Before expiry, manually run **Signed desktop update** on `master` with `renew` enabled and the exact published `revision`, `version` and `fingerprint`. This verifies the existing signed release and re-reads all four files, then signs a new expiry under the current ETag. It cannot publish a different build. Monitor expiry independently; there is no scheduled renewal.

## What the user sees

1. The profile shows the installed version and either a manual-install notice or update status. **Проверить обновления** checks the feed without starting a download. When a release is available, a small **Update · 0.9.2** button appears in the header, including when signed out. Its details show the installed and available versions, download size and release notes. The version here is illustrative.
2. Clicking **Update** downloads the correct package over HTTPS while the IDE remains usable. Show progress, then **Verifying…**. An interrupted download offers **Retry**. Never execute an unverified file.
3. When ready, show **Restart & install** and **Later**. Keep the verified package cached. Closing the IDE normally must never silently install a deferred update.
4. Before restarting, check all windows and worktrees again. Block on unsaved files, unsent prompts or messages, active agents, pending approvals, calls, screen sharing, remote commands, tunnels and an ongoing relay vote. Show the specific blockers and how to resolve them. Let people finish, save or explicitly discard work. Never submit a draft to clear a blocker. List open terminals and require the user to close them; the current window-close handler kills local PTYs.
5. After explicit confirmation, the dialog locks editing. The main process blocks new agents, PTYs and remote commands, verifies the release and file again, checks for new blockers and hands off to the native installer. A failed check leaves the existing IDE usable. Post-install success reporting and restoration checks remain pilot tasks.

## Delivery path

### 1. Detect desktop changes on the deployment host

The [optional hook](partyvibe-desktop.patch) extends the existing five-minute, fast-forward-only `master` updater. It runs **after validating the pull and before any relay-only early return**, even when an online relay update is deferred. A separate durable ledger tracks desktop releases.

| Pulled changes | Desktop action | Relay action |
| --- | --- | --- |
| Desktop source, assets, native helpers, packaging or agent adapters | Queue both platforms | Keep serving |
| Shared protocol or shared build inputs | Queue both platforms; check protocol compatibility | Prepare relay if affected; require consent to activate |
| Relay implementation only | None | Existing relay update path |
| Documentation, generated output or tests alone | None | None for docs; retain applicable checks |

Fingerprint the tracked files and executable modes under `apps/desktop`, `apps/tui`, `packages/agent-adapters`, `packages/shared`, plus root build configuration, production dependency inputs, patches and release tooling. Exclude tests, docs, build outputs and `*.tsbuildinfo`. Start conservatively on ambiguous lockfile changes. Detect renames and deletions. Compare with the **last successful publication** so missed polls and failed builds cannot skip changes.

The host releases the deploy lock before builds finish. It bounds retries after a rejected dispatch. Monitor Actions for failed or skipped runs and follow the [reconciliation instructions](desktop-dispatch.md) before retrying. The publisher checks current upstream inputs and the previous signed version before promotion.

### 2. Build the same exact revision on Mac and Windows

The deployment host dispatches one protected workflow with a full commit SHA, fingerprint and one shared version for the Mac and Windows runners. The service records the run ID when returned; operators monitor Actions for failures. Use a repository-scoped dispatch credential and keep the read-only Git checkout key separate. Keep signing keys out of the relay and client.

- [desktop-update.yml](../.github/workflows/desktop-update.yml) checks out the dispatched `master` SHA, verifies the fingerprint, runs checks and signs builds on native runners. The existing [tag workflow](../.github/workflows/release.yml) remains independent. Stable publication currently creates no GitHub tag or Release.
- The host reserves a strictly increasing three-part version under a lock. It considers the desktop package, local ledger, configured signed channel and published GitHub releases. The workflow writes the version only in disposable checkouts. Reuse the original artifacts when resuming a failed upload; reserve a new version for a rebuild.
- Use Node 22.18+ within 22.x, pnpm 11.24.0 and a frozen lockfile. CI checks the unpacked Mac update, DMG and Windows signatures. Test installed binaries and real shells on both platforms before public rollout.

| First supported installation | Distribution files | Required checks |
| --- | --- | --- |
| macOS Apple Silicon (`arm64`) | DMG for first install; ZIP for updates | Developer ID signing, notarization, expected app identity and launch |
| Windows x64 installed via NSIS | Setup EXE for installation and updates | Authenticode signature, expected publisher, install and launch |
| Windows x64 portable | Separate portable EXE | Signed download with explicit manual replacement; never run the installer over a portable copy |

The [release helper](desktop-release.mjs) extends [electron-builder.yml](../apps/desktop/electron-builder.yml) for CI, keeping `dev.partyvibe.ide` and the existing profile location. Intel Mac and Windows ARM builds require their own runners, artifacts and upgrade tests.

### 3. Publish once, then notify desktops

Immutable files live on the configured HTTPS origin. Joining a friend's relay cannot change the software source.

1. Both native jobs must pass. One promotion job computes SHA-512 digests and verifies every uploaded file via public reads.
2. The Ed25519-signed manifest binds the stable channel, version, source revision, input fingerprint, platform filenames, sizes, digests, expiry and latest commit subject. Conditional promotion switches both platforms together.
3. Clients check at startup, on reconnect and approximately every five minutes with jitter, including while signed out. Detection works with old relays; no WebSocket hint is required.
4. Keep the client and relay compatible across rollout. Ship additive protocol changes behind capabilities. If the new desktop genuinely requires a newer relay, stage both builds and wait for a verified compatible relay before promotion. Keep the previous desktop usable while people defer; avoid requiring a new client to approve the relay upgrade that enables it.

### 4. Install from the desktop main process

The [Electron adapter](../apps/desktop/src/main/electron-update.ts) exposes check, download, install and status IPC. Only the main process chooses endpoints and initiates installation. The renderer supplies no URLs, commands or file paths.

The adapter gives `electron-updater` a single file from the verified manifest. It disables differential downloads and installation on normal quit. The controller verifies the cached file again before installation, including a fresh channel check. A new release, an expired manifest or a withdrawn feed stops the handoff. Windows requires a valid matching Authenticode subject; macOS performs its native signature check at handoff.

## Rollout and recovery

- **Bootstrap:** `v0.9.0` predates the updater. Ordinary tag builds lack the stable channel configuration. Publish a signed, updater-enabled baseline and provide a one-time manual install link for existing users. Preserve user data and test migration on both platforms. The next signed build is the first full in-app upgrade. Pilot clients pin their origin and key; switching to a separate production feed requires a production installer.
- **Pilot:** use an isolated preview feed and two successive signed versions. Test Mac and Windows independently on installed copies, then exercise a mixed-version party during a relay restart. Measure time from pull to availability, download completion, successful new-version launch and failures by platform. Exclude prompts, paths and project details from reporting.
- **Recovery:** retain the previous signed installers and compatible data backups. Withdraw a bad release from discovery and block pending installations. Publish the last good code with a **higher** version to recover clients already upgraded. Keep a manual recovery download for a client that cannot launch. Avoid irreversible local-state migrations during rollout.
- **Production prerequisites:** Actions write and Contents read on the repository; Apple and Windows signing identities; notarization access; HTTPS storage and domain; protected release signing key with a rotation plan. Stable promotion writes to the configured origin and needs no GitHub Releases write permission.

## Implementation tasks and acceptance checks

- [x] **Deployment host:** exercise the ledger, duplicate suppression, changed inputs, reverts, reconciliation and retries against local Git fixtures and mock responses.
- [ ] **CI and delivery:** build signed packages for the same SHA/version, stage both, publish from one job. Simulate one failed platform, wrong signer, stale completion and interrupted upload. The stable feed must stay unchanged.
- [x] **Desktop:** test the header, progress, retry, deferral, corrupt files, duplicate clicks and unsent work with an offline Electron fixture and controller tests.
- [ ] **End to end:** install the baseline on a Mac and Windows PC. Merge a desktop change, observe one release, update one machine while the other keeps working, then update the second. Verify both versions, logins, files, chat and terminal launch. Rehearse withdrawal and recovery before turning on automatic stable publication.

References: [electron-builder update targets and signing](https://www.electron.build/auto-update.html), [GitHub workflow dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch), [protected deployment environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/control-deployments).
