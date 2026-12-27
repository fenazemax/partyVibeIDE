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
