import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PartyServerStore } from '../src/store.js';

function createStore(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'pv-review-server-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return new PartyServerStore(dir);
}

test('PartyServerStore review comments: replace, persist for reconnect, redact secrets, and enforce diff_only/private privacy', (t) => {
  const store = createStore(t);
  const ownerLogin = store.loginOrRegister('owner');
  const friendLogin = store.loginOrRegister('friend');
  assert.equal(ownerLogin.ok, true);
  assert.equal(friendLogin.ok, true);
  if (!ownerLogin.ok || !friendLogin.ok) return;

  const space = store.createSpace(ownerLogin.user.id, 'Review Room');
  store.joinSpaceByCode(friendLogin.user.id, space.inviteCode);

  const conn = {};
  const localId = 'proj1:/repo/wt';
  store.publishWorktrees(
    ownerLogin.user.id,
    space.id,
    [
      {
        localId,
        projectName: 'demo',
        name: 'main',
        branch: 'main',
        visibility: 'party',
        agentStatus: 'idle',
        diffSummary: [{ path: 'src/app.ts', status: 'M', additions: 5, deletions: 1, isSecret: false }],
        sharedPorts: [],
        whitelistedScripts: [],
      },
    ],
    conn,
  );

  const wt = store.findPublication(ownerLogin.user.id, space.id, localId);
  assert.ok(wt);

  // Add a manual side comment on a chat message
  const manualComment = store.addSideComment(
    friendLogin.user.id,
    wt.id,
    'message',
    'msg-1',
    'Nice catch in chat!',
  );
  assert.ok(manualComment);

  // Non-owner cannot replace review comments
  const rejected = store.replaceReviewComments(friendLogin.user.id, wt.id, [
    {
      id: 'revf-bad',
      anchorId: 'src/app.ts:10',
      text: 'Should not be accepted',
      reviewMeta: {
        reviewId: 'rev-1',
        file: 'src/app.ts',
        line: 10,
        severity: 'error',
      },
    },
  ]);
  assert.equal(rejected, null);

  // Owner publishes review comments: secret file dropped, secret token redacted
  const created = store.replaceReviewComments(ownerLogin.user.id, wt.id, [
    {
      id: 'revf-1',
      anchorId: 'src/app.ts:10',
      text: 'Leaked key sk-1234567890abcdefghijklmnop',
      reviewMeta: {
        reviewId: 'rev-1',
        file: 'src/app.ts',
        line: 10,
        severity: 'error',
        suggestion: 'Remove token=mysecretvalue123',
      },
    },
    {
      id: 'revf-secret',
      anchorId: '.env:1',
      text: 'Should be filtered out',
      reviewMeta: {
        reviewId: 'rev-1',
        file: '.env',
        line: 1,
        severity: 'error',
      },
    },
  ]);
  assert.ok(created);
  assert.equal(created.length, 1);
  assert.doesNotMatch(created[0]!.text, /sk-1234567890/);
  assert.doesNotMatch(created[0]!.reviewMeta?.suggestion ?? '', /mysecretvalue123/);

  // Reconnecting friend sees both manual comment and review comment
  const historyParty = store.getSideComments(wt.id, friendLogin.user.id);
  assert.equal(historyParty.length, 2);
  assert.ok(historyParty.some((c) => c.id === manualComment.id));
  assert.ok(historyParty.some((c) => c.id === 'revf-1' && c.reviewMeta?.severity === 'error'));

  // Second review replaces old review comments while preserving manual comment
  const replaced = store.replaceReviewComments(ownerLogin.user.id, wt.id, [
    {
      id: 'revf-2',
      anchorId: 'src/app.ts:20',
      text: 'Updated finding',
      reviewMeta: {
        reviewId: 'rev-2',
        file: 'src/app.ts',
        line: 20,
        severity: 'warning',
      },
    },
  ]);
  assert.equal(replaced?.length, 1);
  const afterReplace = store.getSideComments(wt.id, friendLogin.user.id);
  assert.equal(afterReplace.length, 2);
  assert.equal(afterReplace.some((c) => c.id === 'revf-1'), false);
  assert.equal(afterReplace.some((c) => c.id === 'revf-2'), true);

  // Switching to diff_only hides message comments but keeps diff_line review comments
  store.publishWorktrees(
    ownerLogin.user.id,
    space.id,
    [
      {
        localId,
        projectName: 'demo',
        name: 'main',
        branch: 'main',
        visibility: 'diff_only',
        agentStatus: 'idle',
        diffSummary: [{ path: 'src/app.ts', status: 'M', additions: 5, deletions: 1, isSecret: false }],
        sharedPorts: [],
        whitelistedScripts: [],
      },
    ],
    conn,
  );
  const historyDiffOnly = store.getSideComments(wt.id, friendLogin.user.id);
  assert.equal(historyDiffOnly.length, 1);
  assert.equal(historyDiffOnly[0]?.id, 'revf-2');
  // Adding a chat message side comment in diff_only mode is rejected
  assert.equal(
    store.addSideComment(friendLogin.user.id, wt.id, 'message', 'msg-2', 'nope'),
    null,
  );

  // Switching worktree to private removes it and its comments from relay
  store.publishWorktrees(ownerLogin.user.id, space.id, [], conn);
  assert.deepEqual(store.getSideComments(wt.id, friendLogin.user.id), []);
});
