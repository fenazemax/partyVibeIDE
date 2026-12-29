import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PtyAttentionDetector,
  parsePtyAttentionSignal,
  type PtyAttentionEvent,
} from '../src/daemon/pty-attention.ts';
import {
  buildAgentDoneNotification,
  isViewingNotificationTarget,
  shouldShowSystemNotification,
} from '../src/renderer/src/utils/agentNotifications.ts';

test('parsePtyAttentionSignal detects BEL, OSC 9, OSC 777, OSC 99 and ignores OSC 0 window titles (#116)', () => {
  assert.deepEqual(parsePtyAttentionSignal('done\x07'), {});
  assert.deepEqual(parsePtyAttentionSignal('\x1b]9;Claude finished\x07'), {
    body: 'Claude finished',
  });
  assert.deepEqual(parsePtyAttentionSignal('\x1b]777;notify;Codex;Task done\x1b\\'), {
    title: 'Codex',
    body: 'Task done',
  });
  assert.deepEqual(parsePtyAttentionSignal('\x1b]99;i=1;Ready for input\x07'), {
    body: 'Ready for input',
  });
  // OSC 0 window title terminated by BEL must NOT trigger a false BEL alert.
  assert.equal(parsePtyAttentionSignal('\x1b]0;~/repo - claude\x07normal output'), null);
  assert.equal(parsePtyAttentionSignal('plain output line\r\n'), null);
});

test('PtyAttentionDetector debounces signals, triggers idle fallback after substantial output, and cancels on user input (#116)', async () => {
  let clock = 10_000;
  const events: PtyAttentionEvent[] = [];
  const detector = new PtyAttentionDetector({
    debounceMs: 4_000,
    idleDelayMs: 30,
    minOutputBytesForIdle: 32,
    now: () => clock,
    onAttention: (ev) => events.push(ev),
  });

  try {
    // Immediate signal fires once; second signal within debounce window is suppressed.
    detector.feed('\x1b]9;Ready\x07');
    clock += 1_000;
    detector.feed('\x07');
    assert.equal(events.length, 1);
    assert.equal(events[0]?.reason, 'signal');
    assert.equal(events[0]?.body, 'Ready');

    // After debounce window, substantial output + silence fires idle notification.
    clock += 5_000;
    detector.feed('x'.repeat(40));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(events.length, 2);
    assert.equal(events[1]?.reason, 'idle');

    // User input cancels pending idle timer.
    clock += 5_000;
    detector.feed('y'.repeat(40));
    detector.markUserInput();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(events.length, 2);

    // Exit notifies immediately.
    detector.notifyExit(1);
    assert.equal(events.length, 3);
    assert.equal(events[2]?.reason, 'exit');
    assert.equal(events[2]?.exitCode, 1);
  } finally {
    detector.dispose();
  }
});

test('agentNotifications supports tui and pty visibility checks and notification payloads (#116)', () => {
  const ctx = {
    projects: [{ id: 'p1', name: 'PartyVibe' }],
    worktreesByProject: {
      p1: [{ id: 'p1:/wt', projectId: 'p1', name: 'feat-1', branch: 'feat/1' }],
    },
    sessionsByWorktree: {
      'p1:/wt': [{ id: 's1', title: 'Fix bug' }],
    },
  };

  // Focused on the same worktree & same mode -> suppress notification.
  assert.equal(
    isViewingNotificationTarget(
      { windowFocused: true, activeWorktreeId: 'p1:/wt', activeChatId: 's1', centerMode: 'tui' },
      'p1:/wt',
      's1',
      'tui',
    ),
    true,
  );
  // Focused on same worktree but different mode (chat vs tui) -> show notification.
  assert.equal(
    shouldShowSystemNotification(
      { windowFocused: true, activeWorktreeId: 'p1:/wt', activeChatId: 's1', centerMode: 'chat' },
      'p1:/wt',
      's1',
      'tui',
    ),
    true,
  );
  // Unfocused window -> show notification.
  assert.equal(
    shouldShowSystemNotification(
      { windowFocused: false, activeWorktreeId: 'p1:/wt', activeChatId: 's1', centerMode: 'pty' },
      'p1:/wt',
      's1',
      'pty',
    ),
    true,
  );

  const tuiNotif = buildAgentDoneNotification({
    worktreeId: 'p1:/wt',
    chatId: 's1',
    eventId: 'ev1',
    state: 'idle',
    mode: 'tui',
    context: ctx,
  });
  assert.equal(tuiNotif.mode, 'tui');
  assert.match(tuiNotif.title, /^TUI · Агент завершил работу/);

  const ptyNotif = buildAgentDoneNotification({
    worktreeId: 'p1:/wt',
    chatId: 's1',
    eventId: 'ev2',
    state: 'error',
    mode: 'pty',
    detail: 'Build failed',
    context: ctx,
  });
  assert.equal(ptyNotif.mode, 'pty');
  assert.match(ptyNotif.title, /^Терминал · Агент завершился с ошибкой/);
  assert.match(ptyNotif.body, /Build failed/);
});
