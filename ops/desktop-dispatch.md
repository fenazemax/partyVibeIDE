# Desktop build dispatch on the deployment host

This **opt-in host step** requests a Windows and macOS build via
`.github/workflows/desktop-update.yml`. It records publication separately once
the signed release appears on the public channel.

## Install and integrate

1. Protect upstream `master` and review the workflow before enabling it. Install a
   reviewed, root-owned copy of `ops/desktop-dispatch.mjs` and
   `apps/desktop/src/main/update-manifest.ts` under `/opt/partyvibe-deploy/desktop/`,
   preserving their relative paths. Update these copies when the build input
   rules or signed format change. Keep deployment credentials away from freshly pulled code.
2. Use Node 22.18 or later in the 22.x line, Git and a dedicated **non-root** service account with read access
   to the validated checkout. Pre-create a persistent private directory (0700)
   outside it, set `PARTYVIBE_DESKTOP_STATE_DIR` to its absolute path, and back up
   `desktop-dispatch.json`. Use one ledger across all polls and releases, never
   the active relay revision or an ephemeral release directory.
3. The updater must fetch and validate a fast-forward-only pull from
   `fenazemax/partyVibeIDE` first. Run from the checkout under the existing deploy
   lock **every poll**, before skipping unchanged/relay-unrelated changes or asking
   for a relay restart. The helper checks the official GitHub HTTPS or Git SSH
   origin and requires local `master` HEAD to equal `refs/remotes/origin/master`.
   The helper returns after dispatch and leaves the relay running.
4. The optional [service](partyvibe-desktop.service) runs as `partyvibe-desktop`
   in `/opt/partyvibe-deploy/source`. Give it read-only access to the checkout
   and allow that specific root-owned Git directory in its trusted Git configuration.
   Set `GH_TOKEN`, `UPDATE_ORIGIN` and `UPDATE_PUBLIC_KEY` (multiline quoted PEM)
   in root-only `/etc/partyvibe-desktop.env`. The public settings must match CI.
   After testing the dry run, install the service under `/etc/systemd/system/`
   and apply [the hook](partyvibe-desktop.patch) to the external updater. The
   hook runs on automatic polls only. A dispatch failure is logged independently.

```sh
export PARTYVIBE_DESKTOP_STATE_DIR=/var/lib/partyvibe-desktop
node /opt/partyvibe-deploy/desktop/ops/desktop-dispatch.mjs --dry-run
```

Dry run only reads Git and the ledger; it prints the local plan, SHA, fingerprint,
package version and reservations. It does not query GitHub or allocate a version.
An empty ledger plans a **bootstrap build**. With both public settings configured,
dispatch first verifies the public `stable.json`, its source revision and inputs.
It records newer signed releases before comparing against the checkout, including
when a change was published and reverted between polls. Expired versions stay
reserved. Use a single host for version allocation.

To enable dispatch, inject `GH_TOKEN` only into this helper's environment (official
repository only, Actions write and Contents read). Keep it out of the checkout,
relay, build environment, logs and command line. Use a separate read-only Git
credential. Call the following as the unprivileged account; alert on failure but
continue the independent relay decision:

```sh
if ! node /opt/partyvibe-deploy/desktop/ops/desktop-dispatch.mjs --dispatch; then
  echo 'Desktop dispatch needs attention' >&2
fi
```

## Contract and recovery

- `desktopFingerprint(checkoutPath, revision)` is a synchronous named export for
  CI, including detached checkouts. Pass a full lowercase 40-hex commit SHA. It
  returns lowercase SHA-256 over the selected raw NUL-terminated `git ls-tree`
  records (mode, type, object ID and path). Desktop, shared, agent adapters,
  workspace dependency/configuration files, patches, release helpers and workflows
  count. Test and documentation paths, generated outputs and `*.tsbuildinfo` do
  not. Tracked desktop build resources count. The entire lockfile counts
  conservatively. Local file edits do not affect the result.
- Only the official repository on `api.github.com` receives the GitHub token.
  The optional HTTPS manifest check is anonymous and rejects redirects.
  The helper scans paginated non-draft releases with `vX.Y.Z` or `X.Y.Z` tags,
  then increments the highest of those versions, the committed desktop package
  version and all local reservations (patch first, carrying at 65535). It saves
  the reservation **before** dispatch on `ref: master` with three string inputs:
  `revision`, `version` (no `v`) and `fingerprint`. CI must validate the revision,
  check out that exact commit and verify the fingerprint before building.
- An accepted dispatch stays pending (with run ID when returned). Unchanged
  inputs, including relay-only pulls, do not queue it again. Changed inputs
  supersede it; reverting to the published fingerprint clears outstanding work
  without freeing a version. This does **not** cancel a running workflow. Enforce
  stale-build rejection and monotonic promotion separately at the publisher.
- Without both public settings, omit both variables and acknowledge releases
  manually. Independently verify the signed public `/stable.json` and both
  platforms' artifacts under `/v<version>/` before acknowledging the exact
  pending version and revision shown by `--dry-run`.

```sh
node /opt/partyvibe-deploy/desktop/ops/desktop-dispatch.mjs --ack-published "$version" "$revision"
```

Release lookup failures are retried on the next poll. Explicit HTTP rejections
(400/401/403/404/422/429) get at most three automatic attempts in total. A lost
response, interrupted send or ambiguous server error requires review. The host does
not poll run status. Monitor Actions, including skipped runs and failed promotion
when `master` advances mid-build. If a run failed or was never created,
**first** check Actions and publication by version,
SHA and fingerprint. Never retry a running or published job. Then use:

```sh
node /opt/partyvibe-deploy/desktop/ops/desktop-dispatch.mjs --retry "$version" "$revision"
```

To resume a partial upload, rerun only the failed promotion job with the original
signed artifacts. Rebuilding uses a fresh higher version because signing can
change file bytes. A definitive dispatch rejection before CI starts allows
reuse of the reservation for the same SHA.
An occupied version blocks reuse; reconcile releases before proceeding. Serialize
operator commands with pulls too. A second writer fails on `desktop-dispatch.lock`;
after a crash, verify no writer is alive before removing that empty directory.
Inspect `--dry-run` before resuming. Restore damaged or missing state from backup
rather than resetting the version history.
