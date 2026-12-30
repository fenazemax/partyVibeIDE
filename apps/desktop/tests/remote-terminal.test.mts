import assert from 'node:assert/strict';
import { test } from 'node:test';
import xtermHeadless from '@xterm/headless';
import { REMOTE_TERMINAL_BUFFER_LIMIT } from '@partyvibe/shared';
import {
  SharedTerminalMirror,
  sanitizeTerminalContextText,
} from '../src/daemon/shared-terminal.ts';
import {
  REMOTE_TERMINAL_MIN_SCALE,
  RemoteTerminalPlayer,
  computeRemoteTerminalLayout,
  subscribeRemoteTerminalStream,
  type RemoteTerminalStreamEvent,
  type TerminalTarget,
} from '../src/renderer/src/utils/remoteTerminal.ts';

const { Terminal: HeadlessTerminal } = xtermHeadless;

function readScreenLines(term: InstanceType<typeof HeadlessTerminal>): string[] {
  const active = term.buffer.active;
  const lines: string[] = [];
  for (let y = 0; y < term.rows; y++) {
    lines.push(active.getLine(active.viewportY + y)?.translateToString(true) ?? '');
  }
  return lines;
}

function flushTerminal(term: InstanceType<typeof HeadlessTerminal>): Promise<void> {
  return new Promise((resolve) => term.write('', resolve));
}

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    setItem: (key: string, value: string) => storage.set(key, value),
    getItem: (key: string) => storage.get(key) ?? null,
  },
});

const { useAdeStore } = await import('../src/renderer/src/store/adeStore.ts');

test('stores remote terminal snapshots, output chunks, exit state and clears', () => {
  const state = useAdeStore.getState();
  const worktreeId = 'wt:owner:space:project:/work';
  state.handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
  });
  state.handlePartyEvent({
    type: 'pty.output', worktreeId, sessionId: 's1', data: 'hello ',
  });
  state.handlePartyEvent({
    type: 'pty.output', worktreeId, sessionId: 's1', data: 'world',
  });
  let terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data, 'hello world');
  assert.equal(terminal?.active, true);
  assert.equal(terminal?.agentType, 'claude');

  // Output larger than the buffer stays bounded and keeps the tail.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.output',
    worktreeId,
    sessionId: 's1',
    data: 'x'.repeat(REMOTE_TERMINAL_BUFFER_LIMIT + 10) + 'END',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);
  assert.ok(terminal?.data.endsWith('END'));

  // A stale exit from an older session is ignored; the active session exits cleanly.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 'old', active: false, exitCode: 1,
  });
  assert.equal(useAdeStore.getState().remoteTerminalByWorktree[worktreeId]?.active, true);
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 's1', active: false, exitCode: 0,
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.active, false);
  assert.equal(terminal?.exitCode, 0);
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);

  // A new session starts from a clean buffer.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state', worktreeId, sessionId: 's2', agentType: 'agy', active: true, exitCode: null,
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's2');
  assert.equal(terminal?.data, '');
  assert.equal(terminal?.agentType, 'agy');

  // Re-announcing the same session with a snapshot replaces the buffer without duplicating it.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's2',
    agentType: 'agy',
    active: true,
    exitCode: null,
    data: 'agy-line-1\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's2');
  assert.equal(terminal?.data, 'agy-line-1\n');

  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's2',
    agentType: 'agy',
    active: true,
    exitCode: null,
    data: 'agy-line-1\nagy-line-2\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data, 'agy-line-1\nagy-line-2\n');

  // Switching back to another live agent terminal replaces the screen with its snapshot.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
    data: 'claude-bg-output\n',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.sessionId, 's1');
  assert.equal(terminal?.agentType, 'claude');
  assert.equal(terminal?.active, true);
  assert.equal(terminal?.data, 'claude-bg-output\n');

  // Snapshot data larger than the buffer limit keeps the tail.
  useAdeStore.getState().handlePartyEvent({
    type: 'pty.state',
    worktreeId,
    sessionId: 's1',
    agentType: 'claude',
    active: true,
    exitCode: null,
    data: 'y'.repeat(REMOTE_TERMINAL_BUFFER_LIMIT + 5) + 'TAIL',
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data.length, REMOTE_TERMINAL_BUFFER_LIMIT);
  assert.ok(terminal?.data.endsWith('TAIL'));

  // History replaces or clears the buffered terminal.
  useAdeStore.getState().handlePartyEvent({
    type: 'worktree.history',
    worktreeId,
    events: [],
    comments: [],
    strokes: [],
    pins: [],
    terminal: { sessionId: 's3', agentType: 'codex', active: true, exitCode: null, cols: 132, rows: 40, seq: 9, data: 'late' },
  });
  terminal = useAdeStore.getState().remoteTerminalByWorktree[worktreeId];
  assert.equal(terminal?.data, 'late');
  assert.equal(terminal?.cols, 132);
  assert.equal(terminal?.rows, 40);
  assert.equal(terminal?.seq, 9);
  useAdeStore.getState().handlePartyEvent({ type: 'pty.clear', worktreeId });
  assert.equal(useAdeStore.getState().remoteTerminalByWorktree[worktreeId], undefined);
});

test('SharedTerminalMirror preserves alternate screen buffer and static TUI content after >64 KiB of spinner diffs', async () => {
  const owner = new SharedTerminalMirror(120, 30);
  // Enter alternate screen buffer like OpenCode / agy TUI, draw static chat on the left and sidebar on the right.
  owner.write('\x1b[?1049h\x1b[2J');
  owner.write('\x1b[2;3HCHAT: Hello from OpenCode main pane');
  owner.write('\x1b[2;90H| SIDEBAR: session');
  owner.write('\x1b[29;3HStatus: esc to cancel · model-v1');

  // Flood > 80 KiB of incremental spinner updates on row 28 (would completely evict a raw 64 KiB ring buffer).
  const spinnerFrame = '\x1b[28;3H\x1b[33m⠋ Working...\x1b[0m' + ' '.repeat(60);
  for (let i = 0; i < 1200; i++) {
    owner.write(spinnerFrame);
    owner.advanceSeq();
  }

  const snap = await owner.snapshot();
  assert.equal(snap.cols, 120);
  assert.equal(snap.rows, 30);
  assert.equal(snap.seq, 1200);
  assert.ok(snap.data.length <= REMOTE_TERMINAL_BUFFER_LIMIT);
  assert.ok(snap.data.includes('\x1b[?1049h'), 'snapshot must preserve alternate screen buffer');

  // A late-joining spectator with a smaller default terminal (80x24) replays the snapshot.
  const spectatorTerm = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true });
  const player = new RemoteTerminalPlayer(spectatorTerm);
  player.applySnapshot({
    sessionId: 'tui-1',
    agentType: 'opencode',
    active: true,
    exitCode: null,
    cols: snap.cols,
    rows: snap.rows,
    seq: snap.seq,
    data: snap.data,
  });
  await flushTerminal(spectatorTerm);

  assert.equal(spectatorTerm.cols, 120);
  assert.equal(spectatorTerm.rows, 30);
  assert.equal(spectatorTerm.buffer.active.type, 'alternate');
  const screen = readScreenLines(spectatorTerm).join('\n');
  assert.ok(screen.includes('CHAT: Hello from OpenCode main pane'));
  assert.ok(screen.includes('| SIDEBAR: session'));
  assert.ok(screen.includes('Status: esc to cancel · model-v1'));

  owner.dispose();
  spectatorTerm.dispose();
});

test('SharedTerminalMirror redacts secrets in snapshots without breaking ANSI sequences and handles resize', async () => {
  const owner = new SharedTerminalMirror(100, 24);
  owner.write('\x1b[32mAPI_KEY=sk-123456789012345678901234567890\x1b[0m\r\n');
  const snap1 = await owner.snapshot();
  assert.ok(snap1.data.includes('[REDACTED_SECRET]'));
  assert.ok(!snap1.data.includes('sk-123456789012345678901234567890'));
  assert.ok(snap1.data.includes('\x1b[32m'));

  assert.equal(owner.resize(140, 42), true);
  assert.equal(owner.resize(140, 42), false);
  const snap2 = await owner.snapshot();
  assert.equal(snap2.cols, 140);
  assert.equal(snap2.rows, 42);
  owner.dispose();
});

test('RemoteTerminalPlayer streams >64 KiB and >8 KiB chunks incrementally without term.reset or duplicated status lines', async () => {
  const spectatorTerm = new HeadlessTerminal({ cols: 80, rows: 24, allowProposedApi: true });
  let resetCount = 0;
  const wrapped: TerminalTarget = {
    get cols() { return spectatorTerm.cols; },
    get rows() { return spectatorTerm.rows; },
    reset() { resetCount += 1; spectatorTerm.reset(); },
    resize(c, r) { spectatorTerm.resize(c, r); },
    write(d) { spectatorTerm.write(d); },
  };
  const player = new RemoteTerminalPlayer(wrapped);

  // Initial empty active state with owner dimensions.
  player.applySnapshot({
    sessionId: 'agy-1',
    agentType: 'agy',
    active: true,
    exitCode: null,
    cols: 120,
    rows: 30,
    seq: 0,
    data: '',
  });
  assert.equal(resetCount, 1);
  assert.equal(spectatorTerm.cols, 120);
  assert.equal(spectatorTerm.rows, 30);

  // Send 8 chunks of 12 KiB each (> 8 KiB per chunk, > 96 KiB total) plus status line redraws.
  let seq = 0;
  for (let i = 0; i < 8; i++) {
    seq += 1;
    const bigChunk = `\x1b[1;1HFrame ${i} ` + 'A'.repeat(12 * 1024) + '\x1b[30;1H\x1b[2Kesc to cancel · Gemini';
    player.applyOutput('agy-1', bigChunk, seq);
  }
  await flushTerminal(spectatorTerm);
  assert.equal(resetCount, 1, 'live chunks must not trigger term.reset()');

  // Periodic snapshot at the same seq and dimensions is a no-op (no flicker/reset).
  const applied = player.applyState(
    {
      sessionId: 'agy-1',
      agentType: 'agy',
      active: true,
      exitCode: null,
      cols: 120,
      rows: 30,
      seq,
      data: 'stale-snapshot',
    },
    true,
  );
  assert.equal(applied, false);
  assert.equal(resetCount, 1);

  const lines = readScreenLines(spectatorTerm);
  const statusMatches = lines.filter((l) => l.includes('esc to cancel · Gemini'));
  assert.equal(statusMatches.length, 1, 'status line must not be duplicated');

  // Owner resizes -> player resets, resizes to new dimensions, and applies snapshot.
  const resized = player.applyState(
    {
      sessionId: 'agy-1',
      agentType: 'agy',
      active: true,
      exitCode: null,
      cols: 150,
      rows: 40,
      seq,
      data: '\x1b[1;1HResized cleanly',
    },
    true,
  );
  await flushTerminal(spectatorTerm);
  assert.equal(resized, true);
  assert.equal(resetCount, 2);
  assert.equal(spectatorTerm.cols, 150);
  assert.equal(spectatorTerm.rows, 40);
  assert.ok(readScreenLines(spectatorTerm)[0].includes('Resized cleanly'));

  spectatorTerm.dispose();
});

test('adeStore emits incremental stream events for remote terminal subscribers', () => {
  const worktreeId = 'wt:stream-test';
  const received: RemoteTerminalStreamEvent[] = [];
  const off = subscribeRemoteTerminalStream(worktreeId, (ev) => received.push(ev));
  try {
    const store = useAdeStore.getState();
    store.handlePartyEvent({
      type: 'pty.state', worktreeId, sessionId: 's-stream', active: true, cols: 120, rows: 35, seq: 0, data: '',
    });
    store.handlePartyEvent({
      type: 'pty.output', worktreeId, sessionId: 's-stream', seq: 1, data: 'chunk-1',
    });
    store.handlePartyEvent({ type: 'pty.clear', worktreeId });
    assert.equal(received.length, 3);
    assert.equal(received[0].type, 'state');
    assert.equal(received[1].type, 'output');
    assert.equal(received[2].type, 'clear');
  } finally {
    off();
  }
});

test('computeRemoteTerminalLayout keeps 1:1 when fitting, scales proportionally, and clamps with scroll', () => {
  // Fits comfortably -> scale 1, no scroll.
  const fits = computeRemoteTerminalLayout(900, 600, 1100, 800);
  assert.equal(fits.scale, 1);
  assert.equal(fits.scaledWidth, 900);
  assert.equal(fits.scaledHeight, 600);
  assert.equal(fits.needsScroll, false);

  // Wider owner terminal -> scales down proportionally to fit container.
  const scaled = computeRemoteTerminalLayout(1200, 600, 900, 600);
  assert.equal(scaled.scale, 0.75);
  assert.equal(scaled.scaledWidth, 900);
  assert.equal(scaled.scaledHeight, 450);
  assert.equal(scaled.needsScroll, false);

  // Very narrow spectator container -> clamps at REMOTE_TERMINAL_MIN_SCALE and enables scrolling.
  const clamped = computeRemoteTerminalLayout(2000, 1000, 600, 400);
  assert.equal(clamped.scale, REMOTE_TERMINAL_MIN_SCALE);
  assert.equal(clamped.needsScroll, true);
});

test('SharedTerminalMirror.readCleanText preserves cursor-right spaces, joins wrapped lines, and strips TUI chrome (#133)', async () => {
  const mirror = new SharedTerminalMirror(40, 12);
  try {
    // Simulate a TUI agent that uses CSI 1 C (cursor right) instead of literal spaces,
    // Nerd Font PUA glyphs (\uE0B0, \uF001), Braille spinners (\u280B), and box borders.
    mirror.write('┌──────────────────────────────────────┐\r\n');
    mirror.write('│ \uE0B0\uF001 \u280B Thinking...                     │\r\n');
    mirror.write('├──────────────────────────────────────┤\r\n');
    mirror.write('Давай\x1b[1Cзаведем\x1b[1Cissue\x1b[1Cпо\x1b[1Cтерминалу\r\n');
    // Carriage-return overwrite (spinner/progress) should keep only the final rendered text.
    mirror.write('Loading 10%\rLoading 50%\rГотово: 42 теста прошли\r\n');
    // Long line that wraps across 40 columns should be rejoined cleanly.
    mirror.write('Длинная строка контекста которая переносится на следующую строку терминала\r\n');
    // Secret must still be redacted.
    mirror.write('OPENAI_API_KEY=sk-proj-supersecret1234567890abcdef\r\n');

    const cleaned = await mirror.readCleanText();
    assert.ok(cleaned.includes('Давай заведем issue по терминалу'), `expected spaced words, got:\n${cleaned}`);
    assert.ok(cleaned.includes('Готово: 42 теста прошли'));
    assert.ok(!cleaned.includes('Loading 10%'));
    assert.ok(
      cleaned.includes('Длинная строка контекста которая переносится на следующую строку терминала'),
      `expected wrapped line rejoined, got:\n${cleaned}`,
    );
    assert.ok(!/[\uE000-\uF8FF\u2500-\u259F\u2800-\u28FF]/.test(cleaned), 'no PUA/box/Braille glyphs should remain');
    assert.ok(!cleaned.includes('sk-proj-supersecret1234567890abcdef'), 'secrets must be redacted');
  } finally {
    mirror.dispose();
  }
});

test('sanitizeTerminalContextText deduplicates spinner/status lines and trims on line boundaries (#133)', () => {
  const input = [
    '──────────────',
    '⠋ Working...',
    '⠙ Working...',
    '⠹ Working...',
    'Result line 1',
    'Result line 2',
  ].join('\n');
  const out = sanitizeTerminalContextText(input, 20, 4000);
  assert.equal(out, 'Working...\nResult line 1\nResult line 2');

  const bounded = sanitizeTerminalContextText('first line\nsecond line\nthird line', 20, 22);
  assert.equal(bounded, 'second line\nthird line');
});
