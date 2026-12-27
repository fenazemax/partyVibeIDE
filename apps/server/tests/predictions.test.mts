import test from 'node:test';
import assert from 'node:assert/strict';
import type { SpacePredictionState } from '@partyvibe/shared';
import { parseClientMessage } from '../src/messages.js';
import {
  PREDICTION_BAILOUT_AMOUNT,
  PREDICTION_DEFAULT_BALANCE,
  PredictionManager,
} from '../src/predictions.js';

const ALICE = { id: 'u_alice', handle: 'alice#1001', avatarColor: '#e85d2a' };
const BOB = { id: 'u_bob', handle: 'bob#1002', avatarColor: '#38c172' };
const CHARLIE = { id: 'u_charlie', handle: 'charlie#1003', avatarColor: '#3b82f6' };

test('parseClientMessage validates prediction.* messages', () => {
  assert.ok(
    parseClientMessage({
      type: 'prediction.create',
      spaceId: 'sp_1',
      preset: 'no_errors',
      question: 'Без ошибок?',
      optionA: 'Да',
      optionB: 'Нет',
      lockSeconds: 30,
    }),
  );
  assert.equal(
    parseClientMessage({
      type: 'prediction.create',
      spaceId: 'sp_1',
      preset: 'unknown_preset',
      question: 'Q',
      optionA: 'A',
      optionB: 'B',
    }),
    null,
  );
  assert.equal(
    parseClientMessage({
      type: 'prediction.bet',
      spaceId: 'sp_1',
      predictionId: 'pred_1',
      outcome: 'A',
      amount: 0,
    }),
    null,
  );
  assert.ok(
    parseClientMessage({
      type: 'prediction.bet',
      spaceId: 'sp_1',
      predictionId: 'pred_1',
      outcome: 'B',
      amount: 250,
    }),
  );
  assert.ok(
    parseClientMessage({
      type: 'prediction.resolve',
      spaceId: 'sp_1',
      predictionId: 'pred_1',
      winningOutcome: 'A',
    }),
  );
});

test('PredictionManager: pari-mutuel payouts, bailout at 0, and chat summary', () => {
  let latest: SpacePredictionState | null = null;
  const summaries: string[] = [];
  let fakeNow = 1_000_000;

  const mgr = new PredictionManager({
    resultTtlMs: 0,
    now: () => fakeNow,
    onStateChange: (_spaceId, state) => {
      latest = state;
    },
    onSummaryChat: (_spaceId, _actor, text) => {
      summaries.push(text);
    },
  });

  try {
    const created = mgr.create({
      spaceId: 'sp_1',
      creator: ALICE,
      preset: 'custom',
      question: 'Соберётся с первого раза?',
      optionA: 'Да',
      optionB: 'Нет',
      lockSeconds: 30,
    });
    assert.deepEqual(created, { ok: true });
    assert.ok(latest?.prediction);
    const predId = latest!.prediction!.id;

    // Cannot create a second active prediction in the same space
    const dup = mgr.create({
      spaceId: 'sp_1',
      creator: BOB,
      preset: 'custom',
      question: 'Вторая ставка',
      optionA: 'A',
      optionB: 'B',
    });
    assert.equal(dup.ok, false);

    // Alice bets 200 on A, tops up +100 on A (total 300)
    assert.deepEqual(
      mgr.bet({ spaceId: 'sp_1', predictionId: predId, actor: ALICE, outcome: 'A', amount: 200 }),
      { ok: true },
    );
    assert.deepEqual(
      mgr.bet({ spaceId: 'sp_1', predictionId: predId, actor: ALICE, outcome: 'A', amount: 100 }),
      { ok: true },
    );
    // Cannot switch sides
    assert.equal(
      mgr.bet({ spaceId: 'sp_1', predictionId: predId, actor: ALICE, outcome: 'B', amount: 50 }).ok,
      false,
    );

    // Bob goes All-in (1000) on B; Charlie bets 100 on A
    assert.deepEqual(
      mgr.bet({
        spaceId: 'sp_1',
        predictionId: predId,
        actor: BOB,
        outcome: 'B',
        amount: PREDICTION_DEFAULT_BALANCE,
      }),
      { ok: true },
    );
    assert.deepEqual(
      mgr.bet({ spaceId: 'sp_1', predictionId: predId, actor: CHARLIE, outcome: 'A', amount: 100 }),
      { ok: true },
    );

    // Non-manager (Bob) cannot lock or resolve
    assert.equal(
      mgr.lock({ spaceId: 'sp_1', predictionId: predId, actorUserId: BOB.id, spaceOwnerId: ALICE.id }).ok,
      false,
    );
    assert.equal(
      mgr.resolve({
        spaceId: 'sp_1',
        predictionId: predId,
        actorUserId: BOB.id,
        spaceOwnerId: ALICE.id,
        winningOutcome: 'B',
      }).ok,
      false,
    );

    // Alice locks and resolves A as winner:
    // Total pool = 1400; poolA = 400 (Alice 300, Charlie 100), poolB = 1000 (Bob 1000)
    // Alice share = 300/400 * 1400 = 1050 (net +750), final balance = 700 + 1050 = 1750
    // Charlie share = 100/400 * 1400 = 350 (net +250), final balance = 900 + 350 = 1250
    // Bob hit 0 -> automatic bailout (+100)
    assert.deepEqual(
      mgr.lock({ spaceId: 'sp_1', predictionId: predId, actorUserId: ALICE.id, spaceOwnerId: ALICE.id }),
      { ok: true },
    );
    assert.deepEqual(
      mgr.resolve({
        spaceId: 'sp_1',
        predictionId: predId,
        actorUserId: ALICE.id,
        spaceOwnerId: ALICE.id,
        winningOutcome: 'A',
      }),
      { ok: true },
    );

    assert.equal(latest!.prediction!.status, 'resolved');
    assert.equal(latest!.prediction!.refunded, false);
    assert.equal(latest!.balances[ALICE.id], 1750);
    assert.equal(latest!.balances[CHARLIE.id], 1250);
    assert.equal(latest!.balances[BOB.id], PREDICTION_BAILOUT_AMOUNT);
    assert.equal(summaries.length, 1);
    assert.match(summaries[0]!, /alice \(\+750\)/);
  } finally {
    mgr.dispose();
  }
});

test('PredictionManager: one-sided bet refunds all stakes and cancel refunds', () => {
  let latest: SpacePredictionState | null = null;
  const mgr = new PredictionManager({
    resultTtlMs: 0,
    onStateChange: (_spaceId, state) => {
      latest = state;
    },
  });

  try {
    mgr.create({
      spaceId: 'sp_refund',
      creator: ALICE,
      preset: 'custom',
      question: 'Только одна сторона',
      optionA: 'Да',
      optionB: 'Нет',
    });
    const predId = latest!.prediction!.id;
    mgr.bet({ spaceId: 'sp_refund', predictionId: predId, actor: ALICE, outcome: 'A', amount: 400 });
    mgr.resolve({
      spaceId: 'sp_refund',
      predictionId: predId,
      actorUserId: ALICE.id,
      spaceOwnerId: ALICE.id,
      winningOutcome: 'A',
    });
    assert.equal(latest!.prediction!.refunded, true);
    assert.equal(latest!.balances[ALICE.id], PREDICTION_DEFAULT_BALANCE);

    // Cancel also refunds
    mgr.create({
      spaceId: 'sp_refund',
      creator: ALICE,
      preset: 'custom',
      question: 'Отменим',
      optionA: 'Да',
      optionB: 'Нет',
    });
    const pred2 = latest!.prediction!.id;
    mgr.bet({ spaceId: 'sp_refund', predictionId: pred2, actor: BOB, outcome: 'B', amount: 300 });
    mgr.cancel({
      spaceId: 'sp_refund',
      predictionId: pred2,
      actorUserId: ALICE.id,
      spaceOwnerId: ALICE.id,
    });
    assert.equal(latest!.prediction!.status, 'cancelled');
    assert.equal(latest!.balances[BOB.id], PREDICTION_DEFAULT_BALANCE);
  } finally {
    mgr.dispose();
  }
});

test('PredictionManager: auto-hints respect diff_only privacy and filter secret files', () => {
  let latest: SpacePredictionState | null = null;
  let fakeNow = 2_000_000;
  const mgr = new PredictionManager({
    resultTtlMs: 0,
    now: () => fakeNow,
    onStateChange: (_spaceId, state) => {
      latest = state;
    },
  });

  try {
    // 1. diff_only must ignore agent.event hints
    mgr.create({
      spaceId: 'sp_priv',
      creator: ALICE,
      preset: 'no_errors',
      question: 'Без ошибок?',
      optionA: 'Да',
      optionB: 'Нет',
      target: {
        worktreeId: 'wt_1',
        worktreeName: 'main',
        ownerId: BOB.id,
        visibility: 'diff_only',
        initialDiffCount: 0,
      },
    });
    mgr.observeAgentEvent('sp_priv', 'wt_1', 'diff_only', {
      id: 'e1',
      ts: fakeNow,
      type: 'status',
      state: 'error',
    });
    assert.equal(latest!.prediction!.suggestedOutcome, undefined);

    // Cancel and test party visibility + error hint
    mgr.cancel({
      spaceId: 'sp_priv',
      predictionId: latest!.prediction!.id,
      actorUserId: BOB.id,
      spaceOwnerId: ALICE.id,
    });

    mgr.create({
      spaceId: 'sp_priv',
      creator: ALICE,
      preset: 'agent_apologizes',
      question: 'Извинится?',
      optionA: 'Напишет',
      optionB: 'Нет',
      target: {
        worktreeId: 'wt_1',
        worktreeName: 'main',
        ownerId: BOB.id,
        visibility: 'party',
        initialDiffCount: 0,
      },
    });
    mgr.observeAgentEvent('sp_priv', 'wt_1', 'party', {
      id: 'e2',
      ts: fakeNow,
      type: 'assistant_text',
      messageId: 'm1',
      delta: "You're absolutely right, let me fix that!",
    });
    assert.equal(latest!.prediction!.suggestedOutcome, 'A');

    // Cancel and test more_than_5_files ignores secret files
    mgr.cancel({
      spaceId: 'sp_priv',
      predictionId: latest!.prediction!.id,
      actorUserId: ALICE.id,
      spaceOwnerId: ALICE.id,
    });

    mgr.create({
      spaceId: 'sp_priv',
      creator: ALICE,
      preset: 'more_than_5_files',
      question: '> 5 файлов?',
      optionA: '> 5',
      optionB: '<= 5',
      target: {
        worktreeId: 'wt_1',
        worktreeName: 'main',
        ownerId: BOB.id,
        visibility: 'diff_only',
        initialDiffCount: 2,
      },
    });
    assert.equal(latest!.prediction!.suggestedOutcome, 'B');
    mgr.observeDiffUpdate('sp_priv', 'wt_1', [
      { path: 'a.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'b.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'c.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'd.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'e.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '.env', status: 'M', additions: 1, deletions: 0, isSecret: true },
    ]);
    // Still 5 non-secret files -> B
    assert.equal(latest!.prediction!.suggestedOutcome, 'B');

    mgr.observeDiffUpdate('sp_priv', 'wt_1', [
      { path: 'a.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'b.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'c.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'd.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'e.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: 'f.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
    ]);
    assert.equal(latest!.prediction!.suggestedOutcome, 'A');
  } finally {
    mgr.dispose();
  }
});
