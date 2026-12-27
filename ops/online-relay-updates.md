# Task: update the relay while desktops are connected

**Status:** The desktop prompt, relay votes, private control socket and graceful shutdown are implemented locally. The updater patch and service override are staging examples. Production has not been changed. Complete the readiness and rollback checks below before installing them.

**Goal:** Every connected desktop must explicitly agree to the same update. After the final vote, users experience a short reconnect and stay signed in. A call, an agent turn or an unconfirmed write can postpone the update indefinitely. Target less than ten seconds between disconnect and authenticated `state.sync` on a healthy deployment. Measure this before enabling automatic activation.

Installing a new desktop version follows the separate [desktop update plan](desktop-updates.md). Approving a relay restart never installs software on a user's machine.

## Why the updater needs a change

The existing five-minute job checks `onlineUsers` before it builds and again before activation. After 30 minutes it can restart a busy relay. A count cannot distinguish an idle connection from a call, and a final health check alone leaves a race with new activity.

`PartyServerStore` keeps a process-local copy of `partyvibe-server.json` and replaces the file on save. Two writers can overwrite each other's changes. The relay also holds voice, stream, terminal, canvas and request routing state in memory. Keep **one production writer** throughout. Running a second copy against isolated test data is safe for preflight. Moving traffic between two independent live copies would split a party.

## Approval and activation

1. The updater prepares and verifies a release before asking. [60-update-vote.conf](60-update-vote.conf) provides a private runtime directory, sets `PARTYVIBE_UPDATE_SOCKET`, and allows a successful planned exit to leave the service stopped. Without that socket the relay accepts no update proposals. Public clients can only vote.
2. The updater calls [request-restart.mjs](request-restart.mjs) with a full revision. The relay checks blockers and asks **every authenticated connection across all spaces**. Two desktops signed in as one user each get a vote. The prompt shows the revision, votes and time remaining. The choices are **Разрешить перезапуск** (allow restart) and **Позже** (later). Enter cannot accept. Voting yes pauses submission of tasks, chat and comments on that desktop. A user can still choose Later until everyone agrees.
3. The vote lasts **up to 60 seconds**. One veto, a connection change, new shared work, a controller disconnect or a missing vote cancels the proposal. An older desktop that cannot vote therefore blocks activation. The helper returns exit code 75 on deferral. The [updater patch](partyvibe-update.patch) waits 15 minutes before asking again automatically. Errors fail closed. There is no forced restart after 30 minutes.
4. On the last yes, or immediately for an empty relay, recheck membership and activity, flush pending saves and pause new requests. The helper returns the process ID and request ID. The updater checks the process, records the previous release and pending revision, then calls the helper again with the revision and request ID. The live relay consumes this permission once and starts shutdown in the same operation. An abandoned approval expires after **10 seconds** and reopens admission. A saved pending marker cannot authorize a later restart.
5. The relay signals WebSocket restart with code `1012`, closes routes and drains connections. The updater waits for a clean stop before backup and release switching. A normal service stop or emergency `SIGTERM`/`SIGINT` still performs graceful shutdown without requiring a vote. Administrative access to the service must remain restricted.

### Production gates still open

- The existing updater's health probe alone cannot prove that saved tokens still work. Test an existing restricted account against a candidate on a private listener, including WebSocket `state.sync` and membership. Keep public traffic away from the candidate until these checks pass. An invalid candidate must never cause clients to discard working logins.
- Make the host controller distinguish an isolated candidate from a release that was already opened to users. If an isolated candidate has no control socket, stop it under supervisor control, verify it is gone, and restore the previous code. For an already public process with no control socket, fail closed and alert an operator. The staging patch by itself can leave a failed revision pending in this case.
- Verify the host service's restart policy, backup timing, permissions, interrupted activation recovery, existing client compatibility and repeated attempts on a staging host. Keep the installed helper and updater root-owned and separate from the fetched source.

## Rollout checklist

- [ ] **Protect the current installation first.** In the separately installed updater, remove the 30-minute override. Build, verify and smoke-test the candidate while the old process serves users. Until both relay and clients support the handshake below, activate only in a verified, operator-controlled idle window. Install the first compatible release that way. Check the host's actual updater against the reviewed copy before changing it.
- [ ] **Prepare one revision.** Keep the deploy lock, fast-forward-only upstream check, relay-input filter, isolated builder and root-owned releases. Verify disk space for the candidate and backup. Check the candidate can read existing data and the previous release can read candidate writes using disposable fixtures. Require a separate maintenance window for incompatible changes.
- [ ] **Ask the live relay for a window.** Use a private, permission-restricted local control socket outside the public HTTP listener. Give each attempt a unique ID, candidate revision, process identity and expiring lease. A lost controller or expired lease cancels preparation. `/health` stays read-only. Never log tokens, drafts, messages or file contents.
- [ ] **Verify approval and postponement.** Exercise the sequence above with two devices, older clients and an unattended desktop. Alert the operator after prolonged deferral.
- [ ] **Drain and confirm.** Keep unsent text locally and verify earlier writes have been accepted before closing admission. Do not count a socket send as a saved message. Test late arrivals, pending HTTP uploads, stalled sockets and missing acknowledgements.
- [ ] **Activate.** Only after that acknowledgement, record the pending revision and previous release. Stop the old process cleanly, verify successful exit and take a consistent, protected snapshot of the database, avatars and signing material. Keep the environment and data directory unchanged. Minimize downtime by compressing the frozen backup later. Atomically switch the release and start the new process. Keep public writes paused until readiness passes.
- [ ] **Verify or roll back.** Verify the expected process and release, data load, health, TURN configuration and an authenticated WebSocket sync with a restricted test account. On success admit traffic and clear the pending marker. On failure stop the candidate before restoring the previous code, repeat readiness checks and hold the failed revision. Preserve the latest data; restoring an old backup requires an explicit recovery decision. If both releases fail, keep writes closed and alert the operator. Recover interrupted activations from the recorded phase on the next run.

### What blocks a restart

Both the relay and the desktop check activity. A desktop reports only readiness, so a private agent run stays private. Block on:

- Voice, screen sharing, a live spectator terminal, unsaved shared canvas state, active agent runs or pending approvals.
- Worktree RPCs, remote executions, tunnel requests, in-flight HTTP writes, queued chat or comment writes, and nonempty outbound buffers.
- New work during the warning, a draft currently being shared, an unhealthy relay, an unknown client capability or an uncertain deployment state.

An open local editor or shell can stay open. Never restart the desktop, submit its draft or replay a command to recover a connection. After reconnect, authenticate again, restore the selected space, republish only permitted worktrees and refresh the active watch and pinned history. Require fresh consent for draft sharing and capture. Never forward an old run into a new room.

## Acceptance tests before production

1. Keep two idle desktops connected through a staged update. Measure disconnect-to-sync time on both. Verify identity, membership, avatars, chat, worktree visibility, watching and pins. Ensure no draft was persisted or replayed.
2. Start a call, a private run, a remote execution and a tunnel request separately during the countdown. Each must prevent activation while active without disconnecting anyone. Repeat with an old client, a second socket for one user, a late join and a missing acknowledgement. Simulate more than 30 minutes online.
3. Request shutdown immediately after a streamed delta arrives. Verify that the accepted delta survives, clients reauthenticate and a stale publisher cannot append output after reconnect.
4. Simulate a failed backup, failed flush, dead controller, bad candidate and interruption at each activation phase. Verify exactly one writer, safe recovery, no acknowledged write loss and no automatic retry of a rejected release.
5. Rehearse on an isolated host, then schedule an attended first cutover with rollback ready. Record timing and failure counts only.
