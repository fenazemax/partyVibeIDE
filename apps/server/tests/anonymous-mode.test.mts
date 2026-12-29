import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatDisplayHandle } from '@partyvibe/shared';
import { generateAnonymousName, PartyServerStore } from '../src/store.js';

test('formatDisplayHandle strips #tag only when hideTag is true (#108)', () => {
  assert.equal(formatDisplayHandle('alice#1234', false), 'alice#1234');
  assert.equal(formatDisplayHandle('alice#1234', true), 'alice');
  assert.equal(formatDisplayHandle('SilentFox', true), 'SilentFox');
  assert.equal(formatDisplayHandle('', true), '');
});

test('PartyServerStore Anonymous Mode masks handles, chat history, side comments, and restores real username on disable (#108)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-anon-108-'));
  try {
    const store = new PartyServerStore(dir);
    const { user: alice } = store.loginOrRegister('alice', 'pass123');
    const { user: bob } = store.loginOrRegister('bob', 'pass123');
    const space = store.createSpace(alice.id, 'stream-room');
    store.joinSpaceByCode(bob.id, space.inviteCode);

    const conn = {};
    store.publishWorktrees(
      alice.id,
      space.id,
      [
        {
          localId: 'p1:/wt',
          projectName: 'demo',
          name: 'wt',
          branch: 'main',
          visibility: 'party',
          agentStatus: 'idle',
          agentType: 'claude',
          diffSummary: [],
          sharedPorts: [],
          whitelistedScripts: [],
        },
      ],
      conn,
    );

    // Messages sent BEFORE enabling Anonymous Mode.
    store.addPartyChatMessage(space.id, alice.id, 'Привет до анонимного режима');
    store.addPartyChatMessage(space.id, bob.id, 'Привет, Алиса!');
    const wt = store.findPublication(alice.id, space.id, 'p1:/wt')!;
    store.addSideComment(alice.id, wt.id, 'message', 'm1', 'Коммент Алисы');

    // Enable Anonymous Mode for Alice.
    const enabled = store.updateProfile(alice.id, { anonymousMode: true });
    assert.equal(enabled.ok, true);

    const online = new Set([alice.id, bob.id]);
    const aliceSnap = store.buildSnapshotForUser(alice.id, online, new Map(), new Map())!;
    const bobSnap = store.buildSnapshotForUser(bob.id, online, new Map(), new Map())!;

    // 1. Alice gets a generated anonymous alias, no tag, and realUsername preserved for self.
    assert.equal(aliceSnap.user?.anonymousMode, true);
    assert.ok(aliceSnap.user?.anonymousName && aliceSnap.user.anonymousName !== 'alice');
    const alias = aliceSnap.user!.anonymousName!;
    assert.equal(aliceSnap.user?.handle, alias);
    assert.equal(aliceSnap.user?.tag, '');
    assert.equal(aliceSnap.user?.realUsername, 'alice');

    // 2. Alice (viewer in Anonymous Mode) sees Bob WITHOUT #tag in members and chat.
    const aliceSpace = aliceSnap.spaces.find((s) => s.id === space.id)!;
    const bobInAliceView = aliceSpace.members.find((m) => m.id === bob.id)!;
    assert.equal(bobInAliceView.tag, '');
    assert.equal(bobInAliceView.handle, 'bob');
    assert.equal(aliceSpace.chatMessages[0]?.authorHandle, alias);
    assert.equal(aliceSpace.chatMessages[1]?.authorHandle, 'bob');

    // 3. Bob (NOT in Anonymous Mode) sees Alice under her anonymous alias WITHOUT #tag
    //    in members, worktrees, past chat messages, and side comments!
    const bobSpace = bobSnap.spaces.find((s) => s.id === space.id)!;
    const aliceInBobView = bobSpace.members.find((m) => m.id === alice.id)!;
    assert.equal(aliceInBobView.username, alias);
    assert.equal(aliceInBobView.tag, '');
    assert.equal(aliceInBobView.handle, alias);
    assert.equal(aliceInBobView.realUsername, undefined);
    assert.equal(bobSpace.worktrees[0]?.ownerHandle, alias);
    assert.equal(bobSpace.chatMessages[0]?.authorHandle, alias);
    assert.equal(bobSpace.chatMessages[1]?.authorHandle, `bob#${bob.tag}`);
    const commentsForBob = store.getSideComments(wt.id, bob.id);
    assert.equal(commentsForBob[0]?.authorHandle, alias);

    // 4. Regenerating anonymous name produces a different alias.
    const regen = store.updateProfile(alice.id, { regenerateAnonymousName: true });
    assert.equal(regen.ok, true);
    const afterRegen = store.buildSnapshotForUser(alice.id, online, new Map(), new Map())!;
    assert.notEqual(afterRegen.user?.anonymousName, alias);

    // 5. Disabling Anonymous Mode restores real username and #tag everywhere.
    const disabled = store.updateProfile(alice.id, { anonymousMode: false });
    assert.equal(disabled.ok, true);
    const aliceRestored = store.buildSnapshotForUser(alice.id, online, new Map(), new Map())!;
    const bobRestored = store.buildSnapshotForUser(bob.id, online, new Map(), new Map())!;
    assert.equal(aliceRestored.user?.anonymousMode, false);
    assert.equal(aliceRestored.user?.handle, `alice#${alice.tag}`);
    const bobSpaceAfter = bobRestored.spaces.find((s) => s.id === space.id)!;
    assert.equal(bobSpaceAfter.chatMessages[0]?.authorHandle, `alice#${alice.tag}`);
    assert.equal(bobSpaceAfter.worktrees[0]?.ownerHandle, `alice#${alice.tag}`);

    // Sanity check generator helper.
    const gen1 = generateAnonymousName();
    const gen2 = generateAnonymousName(gen1);
    assert.notEqual(gen1, gen2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
