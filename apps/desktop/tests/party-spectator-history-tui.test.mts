import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentEvent, RemoteWorktree, SideComment } from '@partyvibe/shared';
import {
  mergeRemoteHistoryEvents,
  mergeSideComments,
  pickBestRemoteCenterMode,
} from '../src/renderer/src/store/adeStore.ts';
import {
  emitRemoteTerminalStreamEvent,
  subscribeRemoteTerminalStream,
  type RemoteTerminalStreamEvent,
} from '../src/renderer/src/utils/remoteTerminal.ts';

test('mergeRemoteHistoryEvents and mergeSideComments preserve earlier history when server sends a shorter tail (#111)', () => {
  const existing: AgentEvent[] = [
    { id: 'u1', ts: 1000, type: 'user_message', text: 'First question' },
    { id: 'a1', ts: 1001, type: 'assistant_text', messageId: 'm1', delta: 'First answer', done: true },
    { id: 'u2', ts: 2000, type: 'user_message', text: 'Second question' },
    { id: 'a2', ts: 2001, type: 'assistant_text', messageId: 'm2', delta: 'Partial', done: false },
  ];
  // Server sends only the tail (e.g. after returning from another project), with completed m2 + new turn u3.
  const incoming: AgentEvent[] = [
    { id: 'u2', ts: 2000, type: 'user_message', text: 'Second question' },
    { id: 'a2', ts: 2005, type: 'assistant_text', messageId: 'm2', delta: 'Partial + rest', done: true },
    { id: 'u3', ts: 3000, type: 'user_message', text: 'Third question' },
  ];

  const merged = mergeRemoteHistoryEvents(existing, incoming);
  assert.equal(merged.length, 5);
  assert.equal(merged[0]?.id, 'u1');
  assert.equal(merged[1]?.id, 'a1');
  assert.equal(merged[3]?.type, 'assistant_text');
  if (merged[3]?.type === 'assistant_text') {
    assert.equal(merged[3].delta, 'Partial + rest');
    assert.equal(merged[3].done, true);
  }
  assert.equal(merged[4]?.id, 'u3');

  const c1: SideComment = {
    id: 'c1',
    worktreeId: 'wt-1',
    anchorType: 'message',
    anchorId: 'm1',
    authorId: 'u-bob',
    authorHandle: 'bob#1',
    authorColor: '#fff',
    text: 'Nice!',
    createdAt: 1010,
  };
  const c2: SideComment = { ...c1, id: 'c2', anchorId: 'm2', text: 'LGTM', createdAt: 2020 };
  const mergedComments = mergeSideComments([c1], [c2]);
  assert.deepEqual(
    mergedComments.map((c) => c.id),
    ['c1', 'c2'],
  );
});

test('pickBestRemoteCenterMode selects entity with most recent activity (#112)', () => {
  const base: RemoteWorktree = {
    id: 'wt-remote',
    localId: 'p1:/wt',
    spaceId: 'sp1',
    projectName: 'demo',
    name: 'wt',
    branch: 'main',
    ownerId: 'owner1',
    ownerHandle: 'alice#1',
    ownerColor: '#e85d2a',
    visibility: 'party',
    isOnline: true,
    agentStatus: 'idle',
    diffSummary: [],
    sharedPorts: [],
    whitelistedScripts: [],
    watchers: [],
    lastSeenAt: 5000,
  };

  assert.equal(
    pickBestRemoteCenterMode({ ...base, lastActivityByMode: { chat: 1000, tui: 3000, pty: 2000 } }),
    'tui',
  );
  assert.equal(
    pickBestRemoteCenterMode({ ...base, lastActivityByMode: { chat: 4000, tui: 3000 } }),
    'chat',
  );
  assert.equal(
    pickBestRemoteCenterMode({ ...base, lastActivityByMode: { pty: 5000 } }),
    'pty',
  );
  assert.equal(
    pickBestRemoteCenterMode({ ...base, visibility: 'diff_only', lastActivityByMode: { tui: 9000 } }),
    'chat',
  );
});

test('remoteTerminal stream isolates tui and pty channels per worktree (#112)', () => {
  const ptyEvents: RemoteTerminalStreamEvent[] = [];
  const tuiEvents: RemoteTerminalStreamEvent[] = [];
  const offPty = subscribeRemoteTerminalStream('wt-1', (ev) => ptyEvents.push(ev), 'pty');
  const offTui = subscribeRemoteTerminalStream('wt-1', (ev) => tuiEvents.push(ev), 'tui');
  try {
    emitRemoteTerminalStreamEvent({
      type: 'output',
      worktreeId: 'wt-1',
      channel: 'tui',
      sessionId: 'tui:1',
      data: 'hello tui',
    });
    emitRemoteTerminalStreamEvent({
      type: 'output',
      worktreeId: 'wt-1',
      channel: 'pty',
      sessionId: 'pty:1',
      data: 'hello pty',
    });
    assert.equal(tuiEvents.length, 1);
    assert.equal(ptyEvents.length, 1);
    assert.equal(tuiEvents[0]?.type === 'output' ? tuiEvents[0].data : '', 'hello tui');
    assert.equal(ptyEvents[0]?.type === 'output' ? ptyEvents[0].data : '', 'hello pty');
  } finally {
    offPty();
    offTui();
  }
});
