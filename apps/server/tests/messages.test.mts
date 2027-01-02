import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentEvent, PartyWsClientMsg, PublishedWorktreePayload } from '@partyvibe/shared';
import { parseClientMessage } from '../src/messages.js';

const spaceId = 'space';
const localWorktreeId = 'project:/home/user/my project';
const worktreeId = `wt:owner:${spaceId}:${localWorktreeId}`;
const local = { spaceId, localWorktreeId };
const thread = { id: 'chat_A-1', agentType: 'claude' } as const;
const target = { targetWorktreeId: worktreeId };
const reply = { reqId: 'req', requesterUserId: 'user' };
const exec = { execId: 'exec', requesterUserId: 'user', worktreeId };
const file = { path: 'a.ts', status: 'M', additions: 1, deletions: 0, isSecret: false } as const;
const tree: PublishedWorktreePayload = {
  localId: localWorktreeId, projectName: 'demo', name: 'main', branch: 'main',
  visibility: 'party', agentStatus: 'idle', agentType: 'claude', diffSummary: [file],
  sharedPorts: [{ port: 3000, label: 'preview' }], whitelistedScripts: ['test:unit'],
};
const point = { x: 0.5, y: 140 };
const stroke = {
  worktreeId, id: 'stroke', points: [point], width: 2.5, color: '#e85d2a', mode: 'pen' as const, createdAt: 1,
};
const tunnel = { ...target, reqId: 'req', port: 3000, method: 'GET', path: '/?a=1', headers: {} };

test('preserves the client message variants, including optional and opaque fields', () => {
  const examples: { [K in PartyWsClientMsg['type']]: Omit<Extract<PartyWsClientMsg, { type: K }>, 'type'> } = {
    ping: { ts: 1 },
    'relay.restart.vote': { requestId: 'restart_a', agree: false },
    'worktree.publish': { spaceId, worktrees: [tree] },
    'worktree.watch': { worktreeId, activity: 'drawing' },
    'agent.history': { worktreeId },
    'agent.event': { ...local, event: { type: 'assistant_text', id: 'a', ts: 1, messageId: 'm', delta: '', done: true } },
    'agent.draft': { ...local, thread, text: 'typing' },
    'diff.update': { ...local, diffSummary: [file] },
    'pty.state': { ...local, sessionId: 'pty-1', agentType: 'claude', active: true, exitCode: null, cols: 140, rows: 42, seq: 3, data: 'screen' },
    'pty.output': { ...local, sessionId: 'pty-1', seq: 4, data: 'hello' },
    'party.chat': { spaceId, text: 'hello' },
    'side.comment': { worktreeId, anchorType: 'message', anchorId: 'm', text: '', emoji: '👍' },
    'review.sync': {
      ...local,
      reviewId: 'rev-1',
      stale: false,
      comments: [
        {
          id: 'revf-1',
          anchorId: 'a.ts:12',
          text: 'Check error handling',
          reviewMeta: {
            reviewId: 'rev-1',
            file: 'a.ts',
            line: 12,
            severity: 'error',
            suggestion: 'Add try/catch',
            stale: false,
          },
        },
      ],
    },
    'canvas.stroke': { stroke },
    'canvas.cursor': { worktreeId, ...point },
    'canvas.clear': { worktreeId },
    'canvas.pin.add': { worktreeId, id: 'p', ...point, text: 'note' },
    'canvas.pin.delete': { worktreeId, pinId: 'p' },
    'voice.join': { spaceId },
    'voice.leave': { spaceId },
    'voice.mute': { spaceId, muted: false },
    'voice.signal': { spaceId, targetUserId: 'u', signalType: 'offer', payload: { sdp: 'sdp', type: 'offer' } },
    'stream.status': { ...local, streamInfo: { active: true, quality: '1080p60', title: 'IDE', hasAudio: true } },
    'stream.watch': target,
    'stream.unwatch': target,
    'stream.signal': { worktreeId, targetUserId: 'u', signalType: 'ice', payload: { candidate: 'ice' } },
    'tunnel.http.req': tunnel,
    'tunnel.http.res': { ...reply, status: 200, headers: { 'content-type': 'text/plain' }, bodyBase64: 'aGk=' },
    'exec.request': { ...target, scriptName: 'test:unit' },
    'exec.decision': { ...exec, approved: false },
    'exec.output': { ...exec, chunk: '', done: true, exitCode: 0 },
    'rpc.request': { ...target, reqId: 'r', method: 'git.fileDiff', params: { relPath: file.path, status: 'M' } },
    'rpc.response': { ...reply, ok: true, data: [{ name: 'src', children: [] }] },
  };
  for (const [type, fields] of Object.entries(examples)) {
    const message = { type, ...fields };
    assert.deepEqual(parseClientMessage(message), message, type);
  }
});

test('thread and run metadata belong inside agent events, not the envelope or publication', () => {
  const events: AgentEvent[] = [
    { type: 'status', id: 's', ts: 1, state: 'thinking' },
    { type: 'user_message', id: 'u', ts: 2, text: 'hello' },
    { type: 'thinking', id: 't', ts: 3, messageId: 'm', delta: 'checking' },
    { type: 'tool_call', id: 'c', ts: 4, callId: 'c', name: 'read', inputSummary: '', status: 'running' },
    { type: 'tool_result', id: 'r', ts: 5, callId: 'c', outputSnippet: 'ok' },
    { type: 'assistant_text', id: 'a', ts: 6, messageId: 'm', delta: 'hello' },
    { type: 'pty_chunk', id: 'p', ts: 7, data: 'output' },
  ];
  const maxId = 'aB_9-'.repeat(16);
  for (const event of events) {
    const msg = { type: 'agent.event', ...local, event: { ...event, thread: { ...thread, id: maxId }, runId: maxId } };
    assert.deepEqual(parseClientMessage(msg), msg, event.type);
  }
  const legacy = { type: 'agent.event', ...local, event: events[0] };
  assert.deepEqual(parseClientMessage({ ...legacy, thread, runId: 'ignored' }), legacy);
  const runOnly = { ...legacy, event: { ...legacy.event, runId: 'run_1' } };
  assert.deepEqual(parseClientMessage(runOnly), runOnly);
  const publish = { type: 'worktree.publish', spaceId, worktrees: [tree] };
  assert.deepEqual(parseClientMessage({ ...publish, worktrees: [{ ...tree, threads: [thread] }] }), publish);
});

test('bounds draft text, accepts clears and validates thread and run identifiers', () => {
  const draft = { type: 'agent.draft', ...local, thread, text: '' };
  const event = { type: 'user_message', id: 'u', ts: 1, text: 'hello', thread };
  const message = { type: 'agent.event', ...local, event };
  for (const text of ['', 'x'.repeat(4000)]) {
    assert.deepEqual(parseClientMessage({ ...draft, text, worktreeId }), { ...draft, text });
  }
  for (const text of [undefined, 1, 'x'.repeat(4001)]) {
    assert.equal(parseClientMessage({ ...draft, text }), null);
  }
  assert.deepEqual(parseClientMessage(message), message);
  assert.equal(parseClientMessage({ ...draft, thread: undefined }), null);
  const badIds = ['', 'x'.repeat(81), 'chat one', 'project:/path', 'café', 1];
  for (const runId of badIds) {
    assert.equal(parseClientMessage({ ...message, event: { ...event, runId } }), null);
  }
  const badThreads = [null, { id: 'a' }, { ...thread, agentType: 'invalid' }, ...badIds.map((id) => ({ ...thread, id }))];
  for (const invalid of badThreads) {
    assert.equal(parseClientMessage({ ...draft, thread: invalid }), null);
    assert.equal(parseClientMessage({ ...message, event: { ...event, thread: invalid } }), null);
  }
});

test('allows clearing state and strips undeclared sender fields before forwarding', () => {
  for (const msg of [
    { type: 'worktree.publish', spaceId, worktrees: [] },
    { type: 'worktree.watch', worktreeId: null },
    { type: 'stream.status', ...local, streamInfo: null },
    { type: 'rpc.response', ...reply, ok: false, error: 'offline' },
  ]) assert.deepEqual(parseClientMessage({ ...msg, fromUserId: 'ignored' }), msg);
  assert.deepEqual(parseClientMessage({ type: 'canvas.stroke', stroke: { ...stroke, authorId: 'ignored' } }),
    { type: 'canvas.stroke', stroke });
});

test('rejects malformed envelopes, nested values and excessive payloads without throwing', () => {
  for (const input of [
    { type: 'relay.restart.vote', requestId: 'vote', agree: 'yes' },
    { type: 'relay.restart.vote', requestId: '', agree: true },
    { type: 'relay.restart', restart: { phase: 'approved' } },
    null, undefined, [], 'ping', {}, { type: 'pong', ts: 1 }, { type: 'ping', ts: Infinity },
    { type: 'party.chat', spaceId, text: {} },
    { type: 'party.chat', spaceId, text: 'x'.repeat(2001) },
    { type: 'worktree.publish', spaceId, worktrees: [{ ...tree, visibility: 'public' }] },
    { type: 'worktree.publish', spaceId, worktrees: [{ ...tree, sharedPorts: [{ port: 65536, label: '' }] }] },
    { type: 'worktree.watch', worktreeId, activity: 'unknown' },
    { type: 'agent.event', ...local, event: { type: 'status', ts: 1, id: 'a', state: 'invalid' } },
    { type: 'diff.update', ...local, diffSummary: [{ ...file, additions: -1 }] },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: 'yes' },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: false, agentType: 'invalid' },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: false, exitCode: 1.5 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, cols: 1, rows: 24 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, cols: 4097, rows: 24 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, cols: 80.5, rows: 24 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, cols: 80, rows: 0 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, cols: 80, rows: 4097 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, seq: -1 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, seq: 1.5 },
    { type: 'pty.state', ...local, sessionId: 'pty-1', active: true, data: 'x'.repeat(64 * 1024 + 1) },
    { type: 'pty.output', ...local, sessionId: 'pty-1', seq: -1, data: 'x' },
    { type: 'pty.output', ...local, sessionId: 'pty-1', seq: 1.5, data: 'x' },
    { type: 'pty.output', ...local, sessionId: 'pty-1', data: 'x'.repeat(64 * 1024 + 1) },
    { type: 'pty.output', ...local, sessionId: '', data: 'x' },
    { type: 'canvas.stroke', stroke: { ...stroke, points: [null] } },
    { type: 'canvas.stroke', stroke: { ...stroke, points: Array(4097).fill(point) } },
    { type: 'canvas.cursor', worktreeId, x: 2, y: 10 },
    { type: 'voice.mute', spaceId, muted: 'false' },
    { type: 'voice.signal', spaceId, targetUserId: 'u', signalType: 'answer' },
    { type: 'stream.signal', worktreeId, targetUserId: 'u', signalType: 'ice', payload: 'x'.repeat(150_000) },
    { type: 'tunnel.http.req', ...tunnel, port: 1.5 },
    { type: 'tunnel.http.req', ...tunnel, headers: { a: ['b'] } },
    { type: 'tunnel.http.res', ...reply, status: 999, headers: {}, bodyBase64: '' },
    { type: 'exec.output', ...exec, chunk: 'text', done: 1 },
    { type: 'rpc.request', ...target, reqId: 'r', method: 'fs.write', params: {} },
    { type: 'rpc.request', ...target, reqId: 'r', method: 'fs.tree', params: [] },
  ]) assert.equal(parseClientMessage(input), null);
});

test('applies the tunnel body limit to decoded bytes, not just encoded length', () => {
  const post = { ...tunnel, type: 'tunnel.http.req', method: 'POST' };
  const bodyBase64 = Buffer.alloc(1024 * 1024).toString('base64');
  assert.ok(parseClientMessage({ ...post, bodyBase64 }));
  assert.equal(parseClientMessage({ ...post, bodyBase64: bodyBase64.replace(/==$/, 'AA') }), null);
  assert.equal(parseClientMessage({ ...post, bodyBase64: '!!!!' }), null);
});
