# Desktop build dispatch on the deployment host

Production builds are [unsigned GitHub Releases](desktop-updates.md). A push to
`master` triggers the build in Actions. The deployment host independently checks
`/releases/latest` on the official repository after each validated pull. The
installed `--watch-unsigned` service needs no credentials or feed settings. It
never reserves a signed version or dispatches a signing job. If it reports a
pending release, inspect the [Actions run](https://github.com/fenazemax/partyVibeIDE/actions/workflows/release.yml).

## Install and integrate

1. Protect upstream `master` and review the workflow before enabling it. Install a
   reviewed, root-owned copy of `ops/desktop-dispatch.mjs` and
   `apps/desktop/src/main/update-manifest.ts` under `/opt/partyvibe-deploy/desktop/`,
   preserving their relative paths. Update these copies when the build input
   rules or signed format change. Keep deployment credentials away from freshly pulled code.
2. Use Node 22.18+ in the 22.x line and Git. Create a `partyvibe-desktop`
   system user and group with no login shell. Keep `/opt/partyvibe-deploy/source`
   private to the relay updater. Create `/opt/partyvibe-deploy/desktop` and its
   `source` directory as `root:partyvibe-desktop` mode `2750` so new directories
   inherit the group. Give that group read access to the reviewed files. In
   `desktop/.gitconfig`, owned by root, set `safe.directory` to exactly
   `/opt/partyvibe-deploy/desktop/source`.
3. Install [partyvibe-desktop-sync](partyvibe-desktop-sync) as a root-owned
   executable in `/opt/partyvibe-deploy/bin/`. After the fast-forward pull, under
   `update.lock`, pass it the validated SHA. It checks the deployment source's SSH
   origin and both master refs, then updates a separate local Git mirror without
   checking out files. The service reads commit objects from the mirror. It never
   needs the relay's Git credential or write access to either repository.
4. Install [the unit](partyvibe-desktop.service) in `/etc/systemd/system/`
   and run `systemctl daemon-reload`. Unsigned checks require no ledger.
   Test `systemctl start partyvibe-desktop.service` on
   the synchronized mirror. A successful oneshot returns to
   `inactive`; check `journalctl -u partyvibe-desktop.service` for the result.
5. Back up `bin/partyvibe-voted-update` and apply [the hook](partyvibe-desktop.patch)
   to a copy. Check the diff and `bash -n`, then replace it atomically under the
   existing deploy lock. The five-minute relay timer invokes the hook **every
   automatic poll**, even on unchanged pulls and before any restart vote. Keep
   the outer `partyvibe-update` wrapper and restart approval checks intact. Sync
   and dispatch failures are logged independently of relay activation.

## Optional signed dispatch (inactive)

To switch channels, coordinate the version sequence and disable automatic
unsigned publication first. After [signing and hosting](desktop-updates.md) are
ready, change the service argument to `--service` and add
`EnvironmentFile=/etc/partyvibe-desktop.env`, `StateDirectory=partyvibe-desktop`,
`StateDirectoryMode=0700` and `Environment=PARTYVIBE_DESKTOP_STATE_DIR=/var/lib/partyvibe-desktop`
in a reviewed unit override.
Set `GH_TOKEN`, `UPDATE_ORIGIN` and `UPDATE_PUBLIC_KEY` (multiline quoted PEM)
in that root-only file. The two public settings must match CI. Back up the
`desktop-dispatch.json` ledger across releases. `--service` reports the missing
names and a local plan until all three settings are present. The next configured
poll can request a signed build. `node ops/desktop-release.mjs preflight` checks
the public CI settings locally without allocating a version or contacting storage.

To inspect a synchronized mirror after the first service start:

```sh
sudo -H -u partyvibe-desktop env -C /opt/partyvibe-deploy/desktop/source \
  PARTYVIBE_DESKTOP_STATE_DIR=/var/lib/partyvibe-desktop \
  /usr/bin/node /opt/partyvibe-deploy/desktop/ops/desktop-dispatch.mjs --dry-run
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
credential. The following recovery commands assume the service account, mirror
working directory and ledger environment. Serialize them with the deployment lock.

## Contract and recovery

- `desktopFingerprint(checkoutPath, revision)` is a synchronous named export for
  CI, including detached checkouts. Pass a full lowercase 40-hex commit SHA. It
  returns lowercase SHA-256 over the selected raw NUL-terminated `git ls-tree`
  records (mode, type, object ID and path). Desktop, Rust TUI, shared, agent adapters,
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
- Only an operator invoking `--dispatch` directly can omit both public settings
  and acknowledge releases manually. Independently verify `/stable.json` and both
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
