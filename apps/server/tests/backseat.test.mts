import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage } from '../src/messages.js';
import { BackseatManager } from '../src/backseat.js';

const OWNER = { id: 'u_owner', handle: 'owner#1000', avatarColor: '#e85d2a' };
const ALICE = { id: 'u_alice', handle: 'alice#1001', avatarColor: '#38c172' };
const BOB = { id: 'u_bob', handle: 'bob#1002', avatarColor: '#3b82f6' };

test('parseClientMessage validates backseat prompt.suggest and question.vote messages', () => {
  assert.ok(
    parseClientMessage({
      type: 'prompt.suggest',
      worktreeId: 'wt_1',
      text: 'Попробуй добавить кеш',
    }),
  );
  assert.equal(
    parseClientMessage({
      type: 'prompt.suggest',
      worktreeId: 'wt_1',
      text: '   ',
    }),
    null,
  );
  assert.ok(
    parseClientMessage({
      type: 'prompt.suggest.dismiss',
      worktreeId: 'wt_1',
      suggestionId: 'sug_1',
    }),
  );
  assert.ok(
    parseClientMessage({
      type: 'question.vote',
      worktreeId: 'wt_1',
      requestId: 'req_1',
      fieldKey: 'answer',
      optionValue: 'Option A',
      multiple: false,
    }),
  );
});

test('BackseatManager: anti-spam 1 suggestion per spectator, dismiss permissions, diff_only privacy', () => {
  const mgr = new BackseatManager();

  // Blocked in diff_only
  const denied = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'diff_only',
    author: ALICE,
    text: 'Привет',
  });
  assert.equal(denied.ok, false);

  // Alice suggests once, then updates her suggestion (replaces previous)
  const first = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: ALICE,
    text: 'Первая идея',
  });
  assert.equal(first.ok, true);
  assert.equal(first.data.length, 1);

  const second = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: ALICE,
    text: 'Обновлённая идея',
  });
  assert.equal(second.ok, true);
  assert.equal(second.data.length, 1);
  assert.equal(second.data[0]!.text, 'Обновлённая идея');

  // Bob also suggests -> 2 total
  const withBob = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: BOB,
    text: 'Идея Боба',
  });
  assert.equal(withBob.ok, true);
  assert.equal(withBob.data.length, 2);

  // Bob cannot dismiss Alice's suggestion
  const aliceSugId = withBob.data.find((s) => s.authorId === ALICE.id)!.id;
  const badDismiss = mgr.dismiss({
    worktreeId: 'wt_1',
    suggestionId: aliceSugId,
    actorUserId: BOB.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(badDismiss.ok, false);

  // Owner can dismiss Alice's suggestion
  const ownerDismiss = mgr.dismiss({
    worktreeId: 'wt_1',
    suggestionId: aliceSugId,
    actorUserId: OWNER.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(ownerDismiss.ok, true);
  assert.equal(ownerDismiss.data.length, 1);
  assert.equal(ownerDismiss.data[0]!.authorId, BOB.id);
});

test('BackseatManager: question option votes support single-select switch, toggle-off, multiselect, and diff_only block', () => {
  const mgr = new BackseatManager();

  // Blocked in diff_only
  assert.equal(
    mgr.vote({
      worktreeId: 'wt_1',
      visibility: 'diff_only',
      requestId: 'q1',
      fieldKey: 'answer',
      optionValue: 'A',
      actor: ALICE,
    }).ok,
    false,
  );

  // Single-select: Alice votes A, then switches to B
  const v1 = mgr.vote({
    worktreeId: 'wt_1',
    visibility: 'party',
    requestId: 'q1',
    fieldKey: 'answer',
    optionValue: 'A',
    multiple: false,
    actor: ALICE,
  });
  assert.equal(v1.ok, true);
  assert.equal(v1.data.length, 1);
  assert.equal(v1.data[0]!.optionValue, 'A');

  const v2 = mgr.vote({
    worktreeId: 'wt_1',
    visibility: 'party',
    requestId: 'q1',
    fieldKey: 'answer',
    optionValue: 'B',
    multiple: false,
    actor: ALICE,
  });
  assert.equal(v2.ok, true);
  assert.equal(v2.data.length, 1);
  assert.equal(v2.data[0]!.optionValue, 'B');

  // Clicking B again toggles Alice's vote off
  const v3 = mgr.vote({
    worktreeId: 'wt_1',
    visibility: 'party',
    requestId: 'q1',
    fieldKey: 'answer',
    optionValue: 'B',
    multiple: false,
    actor: ALICE,
  });
  assert.equal(v3.ok, true);
  assert.equal(v3.data.length, 0);

  // Multiselect: Bob votes X and Y simultaneously
  mgr.vote({
    worktreeId: 'wt_1',
    visibility: 'party',
    requestId: 'q2',
    fieldKey: 'multi',
    optionValue: 'X',
    multiple: true,
    actor: BOB,
  });
  const m2 = mgr.vote({
    worktreeId: 'wt_1',
    visibility: 'party',
    requestId: 'q2',
    fieldKey: 'multi',
    optionValue: 'Y',
    multiple: true,
    actor: BOB,
  });
  assert.equal(m2.ok, true);
  assert.equal(m2.data.length, 2);

  // Clearing resolved question removes votes
  assert.equal(mgr.clearQuestionVotes('wt_1', 'q2'), true);
  assert.equal(mgr.getQuestionVotes('wt_1', 'q2').length, 0);
});

test('parseClientMessage validates pause and challenge wheel messages', () => {
  assert.ok(parseClientMessage({ type: 'prompt.suggest.pause', worktreeId: 'wt_1', paused: true }));
  assert.ok(parseClientMessage({ type: 'challenge.optin', worktreeId: 'wt_1', enabled: true }));
  assert.ok(parseClientMessage({ type: 'challenge.spin', spaceId: 'sp_1', worktreeId: 'wt_1' }));
  assert.ok(
    parseClientMessage({
      type: 'challenge.respond',
      spaceId: 'sp_1',
      worktreeId: 'wt_1',
      challengeId: 'ach_1',
      action: 'accept',
    }),
  );
  assert.ok(
    parseClientMessage({
      type: 'challenge.item.add',
      spaceId: 'sp_1',
      text: 'Только эмодзи',
    }),
  );
  assert.equal(
    parseClientMessage({
      type: 'challenge.item.add',
      spaceId: 'sp_1',
      text: '   ',
    }),
    null,
  );
  assert.ok(
    parseClientMessage({
      type: 'challenge.item.remove',
      spaceId: 'sp_1',
      itemId: 'ch_emoji',
    }),
  );
});

test('BackseatManager: server-synced pause blocks new suggestions and preserves queue', () => {
  const mgr = new BackseatManager();

  // Alice adds a suggestion before pause
  const first = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: ALICE,
    text: 'Первая идея',
  });
  assert.equal(first.ok, true);

  // Spectator cannot pause
  const badPause = mgr.setSuggestionsPaused({
    worktreeId: 'wt_1',
    paused: true,
    actorUserId: ALICE.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(badPause.ok, false);

  // Owner pauses
  const paused = mgr.setSuggestionsPaused({
    worktreeId: 'wt_1',
    paused: true,
    actorUserId: OWNER.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(paused.ok, true);
  assert.equal(mgr.isSuggestionsPaused('wt_1'), true);

  // Queue is preserved, but Bob's new suggestion is rejected
  assert.equal(mgr.getSuggestions('wt_1').length, 1);
  const blocked = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: BOB,
    text: 'Идея во время паузы',
  });
  assert.equal(blocked.ok, false);

  // Owner resumes -> Bob can suggest
  const resumed = mgr.setSuggestionsPaused({
    worktreeId: 'wt_1',
    paused: false,
    actorUserId: OWNER.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(resumed.ok, true);
  assert.equal(mgr.isSuggestionsPaused('wt_1'), false);
  const afterResume = mgr.suggest({
    worktreeId: 'wt_1',
    visibility: 'party',
    author: BOB,
    text: 'Идея после паузы',
  });
  assert.equal(afterResume.ok, true);
  assert.equal(afterResume.data.length, 2);
});

test('BackseatManager: Challenge Wheel opt-in, spin, cooldown, accept/skip/complete, and diff_only privacy', () => {
  let now = 1_000_000;
  const chatLogs: string[] = [];
  const mgr = new BackseatManager({
    now: () => now,
    random: () => 0, // always picks index 0
    cooldownMs: 300_000,
    onSummaryChat: (_spaceId, _actorId, text) => {
      chatLogs.push(text);
    },
  });

  // Cannot spin before opt-in
  assert.equal(
    mgr.spinChallenge({
      spaceId: 'sp_1',
      worktreeId: 'wt_1',
      worktreeName: 'main',
      worktreeOwnerId: OWNER.id,
      visibility: 'party',
      actor: ALICE,
    }).ok,
    false,
  );

  // Spectator cannot enable opt-in
  assert.equal(
    mgr.setChallengeOptIn({
      spaceId: 'sp_1',
      worktreeId: 'wt_1',
      visibility: 'party',
      enabled: true,
      actorUserId: ALICE.id,
      worktreeOwnerId: OWNER.id,
    }).ok,
    false,
  );

  // Owner cannot enable opt-in in diff_only
  assert.equal(
    mgr.setChallengeOptIn({
      spaceId: 'sp_1',
      worktreeId: 'wt_1',
      visibility: 'diff_only',
      enabled: true,
      actorUserId: OWNER.id,
      worktreeOwnerId: OWNER.id,
    }).ok,
    false,
  );

  // Owner enables opt-in in party mode
  const optIn = mgr.setChallengeOptIn({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    visibility: 'party',
    enabled: true,
    actorUserId: OWNER.id,
    worktreeOwnerId: OWNER.id,
  });
  assert.equal(optIn.ok, true);
  assert.deepEqual(optIn.data.enabledWorktreeIds, ['wt_1']);

  // Alice spins for owner's worktree
  const spun = mgr.spinChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    worktreeName: 'main',
    worktreeOwnerId: OWNER.id,
    visibility: 'party',
    actor: ALICE,
  });
  assert.equal(spun.ok, true);
  const active = spun.data.activeByWorktree['wt_1'];
  assert.ok(active);
  assert.equal(active.status, 'pending');
  assert.equal(active.winnerIndex, 0);

  // Spectator cannot accept/skip owner's challenge
  assert.equal(
    mgr.respondChallenge({
      spaceId: 'sp_1',
      worktreeId: 'wt_1',
      challengeId: active.id,
      action: 'accept',
      actorUserId: ALICE.id,
      actorHandle: ALICE.handle,
    }).ok,
    false,
  );

  // Owner skips -> challenge removed, cooldown still active!
  const skipped = mgr.respondChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    challengeId: active.id,
    action: 'skip',
    actorUserId: OWNER.id,
    actorHandle: OWNER.handle,
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.data.activeByWorktree['wt_1'], undefined);

  // Immediate re-spin blocked by 5-minute cooldown
  const duringCooldown = mgr.spinChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    worktreeName: 'main',
    worktreeOwnerId: OWNER.id,
    visibility: 'party',
    actor: BOB,
  });
  assert.equal(duringCooldown.ok, false);

  // Advance past cooldown -> Bob spins, owner accepts then completes
  now += 300_001;
  const spun2 = mgr.spinChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    worktreeName: 'main',
    worktreeOwnerId: OWNER.id,
    visibility: 'party',
    actor: BOB,
  });
  assert.equal(spun2.ok, true);
  const active2 = spun2.data.activeByWorktree['wt_1']!;

  const accepted = mgr.respondChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    challengeId: active2.id,
    action: 'accept',
    actorUserId: OWNER.id,
    actorHandle: OWNER.handle,
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.data.activeByWorktree['wt_1']?.status, 'accepted');
  assert.equal(chatLogs.length, 1);

  const completed = mgr.respondChallenge({
    spaceId: 'sp_1',
    worktreeId: 'wt_1',
    challengeId: active2.id,
    action: 'complete',
    actorUserId: OWNER.id,
    actorHandle: OWNER.handle,
  });
  assert.equal(completed.ok, true);
  assert.equal(completed.data.activeByWorktree['wt_1'], undefined);
  assert.equal(chatLogs.length, 2);

  // Switching visibility to diff_only via pruneTrackedWorktrees disables opt-in
  mgr.pruneTrackedWorktrees(() => ({ published: true, party: false }));
  assert.deepEqual(mgr.getWheelState('sp_1').enabledWorktreeIds, []);
});

test('BackseatManager: custom challenge items enforce min/max limits', () => {
  const mgr = new BackseatManager();
  const added = mgr.addChallengeItem({ spaceId: 'sp_1', text: 'Говорить стихами' });
  assert.equal(added.ok, true);
  const customItem = added.data.items.find((i) => i.text === 'Говорить стихами');
  assert.ok(customItem?.custom);

  const removed = mgr.removeChallengeItem({ spaceId: 'sp_1', itemId: customItem.id });
  assert.equal(removed.ok, true);
  assert.equal(
    removed.data.items.some((i) => i.id === customItem.id),
    false,
  );

  // Remove down to 2 items -> further removal fails
  while (mgr.getWheelState('sp_1').items.length > 2) {
    const firstId = mgr.getWheelState('sp_1').items[0]!.id;
    assert.equal(mgr.removeChallengeItem({ spaceId: 'sp_1', itemId: firstId }).ok, true);
  }
  const tooFew = mgr.removeChallengeItem({
    spaceId: 'sp_1',
    itemId: mgr.getWheelState('sp_1').items[0]!.id,
  });
  assert.equal(tooFew.ok, false);
});
