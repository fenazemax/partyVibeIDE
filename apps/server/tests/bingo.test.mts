import test from 'node:test';
import assert from 'node:assert/strict';
import type { PartyBingoCard } from '@partyvibe/shared';
import { parseClientMessage } from '../src/messages.js';
import { BingoManager } from '../src/bingo.js';

const ALICE = { id: 'u_alice', handle: 'alice#1001', avatarColor: '#e85d2a' };
const BOB = { id: 'u_bob', handle: 'bob#1002', avatarColor: '#38c172' };

test('parseClientMessage validates bingo.* messages', () => {
  assert.ok(parseClientMessage({ type: 'bingo.new', spaceId: 'sp_1' }));
  assert.ok(
    parseClientMessage({ type: 'bingo.toggle', spaceId: 'sp_1', cardId: 'bingo_1', cellIndex: 4 }),
  );
  assert.equal(
    parseClientMessage({ type: 'bingo.toggle', spaceId: 'sp_1', cardId: 'bingo_1', cellIndex: 9 }),
    null,
  );
  assert.ok(
    parseClientMessage({
      type: 'bingo.edit',
      spaceId: 'sp_1',
      cardId: 'bingo_1',
      cellIndex: 0,
      text: 'Свой мем про деплой',
    }),
  );
  assert.equal(
    parseClientMessage({
      type: 'bingo.edit',
      spaceId: 'sp_1',
      cardId: 'bingo_1',
      cellIndex: 0,
      text: '   ',
    }),
    null,
  );
});

test('BingoManager: generates 3x3 card, detects lines & full-house, posts chat summary only on BINGO', () => {
  let latest: PartyBingoCard | null = null;
  const summaries: string[] = [];

  const mgr = new BingoManager({
    random: () => 0.1,
    onStateChange: (_spaceId, card) => {
      latest = card;
    },
    onSummaryChat: (_spaceId, _actor, text) => {
      summaries.push(text);
    },
  });

  assert.deepEqual(mgr.createNew('sp_1', ALICE.handle), { ok: true });
  assert.ok(latest);
  assert.equal(latest!.cells.length, 9);
  assert.ok(latest!.cells.some((c) => c.detector !== undefined));

  const cardId = latest!.id;

  // Marking 2 cells in top row -> no BINGO yet, no chat spam
  assert.deepEqual(mgr.toggleCell({ spaceId: 'sp_1', cardId, cellIndex: 0, actor: ALICE }), { ok: true });
  assert.deepEqual(mgr.toggleCell({ spaceId: 'sp_1', cardId, cellIndex: 1, actor: BOB }), { ok: true });
  assert.equal(latest!.completedLines.length, 0);
  assert.equal(summaries.length, 0);

  // Marking 3rd cell in top row -> BINGO!
  assert.deepEqual(mgr.toggleCell({ spaceId: 'sp_1', cardId, cellIndex: 2, actor: ALICE }), { ok: true });
  assert.equal(latest!.completedLines.length, 1);
  assert.deepEqual(latest!.completedLines[0], [0, 1, 2]);
  assert.equal(summaries.length, 1);
  assert.match(summaries[0]!, /БИНГО!/);

  // Cannot edit a checked cell
  assert.equal(
    mgr.editCell({ spaceId: 'sp_1', cardId, cellIndex: 0, text: 'Новое' }).ok,
    false,
  );

  // Can edit an unchecked cell (clears detector)
  assert.deepEqual(
    mgr.editCell({ spaceId: 'sp_1', cardId, cellIndex: 4, text: 'Кастомный текст' }),
    { ok: true },
  );
  assert.equal(latest!.cells[4]!.text, 'Кастомный текст');
  assert.equal(latest!.cells[4]!.detector, undefined);

  // Fill remaining cells -> Full-House!
  for (const idx of [3, 4, 5, 6, 7, 8]) {
    assert.deepEqual(mgr.toggleCell({ spaceId: 'sp_1', cardId, cellIndex: idx, actor: BOB }), { ok: true });
  }
  assert.equal(latest!.fullHouse, true);
  assert.equal(latest!.completedLines.length, 8);
  assert.match(summaries[summaries.length - 1]!, /ФУЛЛ-ХАУС 9\/9/);
});

test('BingoManager: auto-hints respect diff_only privacy and filter secret files', () => {
  let latest: PartyBingoCard | null = null;
  let fakeNow = 5_000_000;

  // Deterministic random sequence to include detectors cleanly
  let step = 0;
  const mgr = new BingoManager({
    now: () => fakeNow,
    random: () => ((step++ * 17) % 100) / 100,
    onStateChange: (_spaceId, card) => {
      latest = card;
    },
  });

  mgr.createNew('sp_hint', ALICE.handle);
  assert.ok(latest);

  // Force known detectors onto indices 0..3 for deterministic testing
  // Instead of mutating private state, inspect which detectors were picked and verify privacy
  const errorCell = latest!.cells.find((c) => c.detector === 'agent_error');
  const apologyCell = latest!.cells.find((c) => c.detector === 'agent_apology');
  const diff5Cell = latest!.cells.find((c) => c.detector === 'diff_over_5');

  // diff_only must NOT trigger agent.event hints
  mgr.observeAgentEvent('sp_hint', 'wt_1', 'diff_only', {
    id: 'e1',
    ts: fakeNow,
    type: 'status',
    state: 'error',
  });
  mgr.observeAgentEvent('sp_hint', 'wt_1', 'diff_only', {
    id: 'e2',
    ts: fakeNow,
    type: 'assistant_text',
    messageId: 'm1',
    delta: "You're absolutely right!",
  });
  assert.equal(latest!.cells.some((c) => c.hinted), false);

  // party visibility triggers agent.event hints
  mgr.observeAgentEvent('sp_hint', 'wt_1', 'party', {
    id: 'e3',
    ts: fakeNow,
    type: 'status',
    state: 'error',
  });
  if (errorCell) {
    assert.equal(latest!.cells[errorCell.index]!.hinted, true);
  }

  mgr.observeAgentEvent('sp_hint', 'wt_1', 'party', {
    id: 'e4',
    ts: fakeNow,
    type: 'assistant_text',
    messageId: 'm2',
    delta: "I apologize for the mistake.",
  });
  if (apologyCell) {
    assert.equal(latest!.cells[apologyCell.index]!.hinted, true);
  }

  // diff.update ignores secret files
  if (diff5Cell) {
    mgr.observeDiffUpdate('sp_hint', [
      { path: '1.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '2.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '3.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '4.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '5.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '.env', status: 'M', additions: 1, deletions: 0, isSecret: true },
    ]);
    assert.equal(latest!.cells[diff5Cell.index]!.hinted, undefined);

    mgr.observeDiffUpdate('sp_hint', [
      { path: '1.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '2.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '3.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '4.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '5.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
      { path: '6.ts', status: 'M', additions: 1, deletions: 0, isSecret: false },
    ]);
    assert.equal(latest!.cells[diff5Cell.index]!.hinted, true);
  }
});
