import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { MediaReadRpcResult } from '@partyvibe/shared';
import { AgentMediaStore } from '../../desktop/src/daemon/agent-media.js';
import { PartyNetworkClient } from '../../desktop/src/daemon/party-client.js';
import { LocalStateStore } from '../../desktop/src/daemon/store.js';

const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

const VALID_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2', 'ascii'),
  Buffer.alloc(3000, 0x5a),
]);

async function waitFor<T>(description: string, read: () => T | undefined | false) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = read();
    if (result) return result;
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

function initRepo(dir: string) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  mkdirSync(join(dir, 'shots'), { recursive: true });
  writeFileSync(join(dir, 'shots', 'demo.mp4'), VALID_MP4);
  writeFileSync(join(dir, '.env'), 'API_KEY=secret123\n');
  execFileSync('git', ['add', 'shots/demo.mp4'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

test('Party media.read RPC transfers chunked media in party mode and blocks diff_only / private / cross-worktree (#134)', async (t: TestContext) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'pv-media-rpc-')));
  const repoDir = join(dir, 'repo');
  const ownerData = join(dir, 'owner');
  const friendData = join(dir, 'friend');
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(ownerData, { recursive: true });
  mkdirSync(friendData, { recursive: true });
  initRepo(repoDir);

  const clients: PartyNetworkClient[] = [];
  let relay: ChildProcess | undefined;

  t.after(async () => {
    for (const c of clients) c.disconnectWs();
    if (relay && relay.exitCode === null && relay.signalCode === null) {
      const closed = once(relay, 'close');
      relay.kill('SIGTERM');
      await closed;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  relay = spawn(process.execPath, [join(import.meta.dirname, '../dist/index.js')], {
    cwd: dir,
    env: { HOST: '127.0.0.1', PORT: '0', PARTYVIBE_DATA_DIR: join(dir, 'relay') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let out = '';
  relay.stdout?.on('data', (d: Buffer) => {
    out += d.toString();
  });
  const port = await waitFor('relay port', () => out.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)"/)?.[1]);
  const url = `http://127.0.0.1:${port}`;

  const ownerStore = new LocalStateStore(ownerData);
  const friendStore = new LocalStateStore(friendData);
  const ownerClient = new PartyNetworkClient(ownerStore, () => {}, () => {});
  const friendClient = new PartyNetworkClient(friendStore, () => {}, () => {});
  clients.push(ownerClient, friendClient);

  const mediaStore = new AgentMediaStore(ownerData);
  ownerClient.setAgentMediaStore(mediaStore);

  await ownerClient.login(url, 'owner1', 'password123');
  await friendClient.login(url, 'friend1', 'password123');
  await waitFor('owner connected', () => ownerClient.getSnapshot().connected);
  await waitFor('friend connected', () => friendClient.getSnapshot().connected);

  const spaceId = await ownerClient.createSpace('Media Room');
  const space = await waitFor('owner sees created space', () =>
    ownerClient.getSnapshot().spaces.find((s) => s.id === spaceId && s.inviteCode),
  );
  await friendClient.joinSpace(space.inviteCode);

  ownerStore.upsertProject({
    id: 'proj-media',
    name: 'MediaRepo',
    rootPath: repoDir,
    addedAt: Date.now(),
  });
  ownerStore.setWorktreeVisibility(repoDir, 'party');
  await ownerClient.publishAllLocalWorktrees();

  const remoteWt = await waitFor('friend sees published worktree', () =>
    friendClient.getSnapshot().spaces
      .find((s) => s.id === space.id)
      ?.worktrees.find((w) => w.isOnline && w.visibility === 'party'),
  );

  // Register an external screenshot scoped to this exact local worktree ID
  const externalShot = join(dir, 'external-shot.png');
  writeFileSync(externalShot, VALID_PNG);
  const savedShot = mediaStore.saveAgentMedia({
    worktreeId: remoteWt.localId,
    worktreePath: repoDir,
    sessionId: 'sess-1',
    rawPath: externalShot,
    caption: 'External screenshot',
  });
  const otherWtShot = mediaStore.saveAgentMedia({
    worktreeId: 'some-other-worktree',
    sessionId: 'sess-2',
    rawPath: externalShot,
  });

  // 1. Friend reads registered mediaId via media.read RPC
  const imgRes = await friendClient.callRpc<MediaReadRpcResult>(remoteWt.id, 'media.read', {
    mediaId: savedShot.mediaId,
  });
  assert.equal(imgRes.kind, 'image');
  assert.equal(imgRes.mimeType, 'image/png');
  assert.equal(imgRes.hasMore, false);
  assert.deepEqual(Buffer.from(imgRes.chunkBase64, 'base64'), VALID_PNG);

  // 2. Friend reads worktree video in multiple chunks via media.read RPC
  const videoParts: Buffer[] = [];
  let offset = 0;
  while (true) {
    const chunk = await friendClient.callRpc<MediaReadRpcResult>(remoteWt.id, 'media.read', {
      relPath: 'shots/demo.mp4',
      offset,
      length: 1024,
    });
    assert.equal(chunk.kind, 'video');
    assert.equal(chunk.mimeType, 'video/mp4');
    const bytes = Buffer.from(chunk.chunkBase64, 'base64');
    videoParts.push(bytes);
    offset += bytes.length;
    if (!chunk.hasMore) break;
  }
  assert.ok(videoParts.length >= 3);
  assert.deepEqual(Buffer.concat(videoParts), VALID_MP4);

  // 3. Cross-worktree mediaId and secret files are rejected
  await assert.rejects(
    friendClient.callRpc(remoteWt.id, 'media.read', { mediaId: otherWtShot.mediaId }),
  );
  await assert.rejects(
    friendClient.callRpc(remoteWt.id, 'media.read', { relPath: '.env' }),
  );

  // 4. Switching visibility to diff_only blocks media.read on both relay and owner
  ownerStore.setWorktreeVisibility(repoDir, 'diff_only');
  await ownerClient.publishAllLocalWorktrees();
  await waitFor('friend sees diff_only', () =>
    friendClient.getSnapshot().spaces
      .find((s) => s.id === space.id)
      ?.worktrees.find((w) => w.id === remoteWt.id && w.visibility === 'diff_only'),
  );
  await assert.rejects(
    friendClient.callRpc(remoteWt.id, 'media.read', { mediaId: savedShot.mediaId }),
    /недоступен/i,
  );
  await assert.rejects(
    friendClient.callRpc(remoteWt.id, 'media.read', { relPath: 'shots/demo.mp4' }),
    /недоступен/i,
  );

  // 5. Switching visibility to private blocks media.read
  ownerStore.setWorktreeVisibility(repoDir, 'private');
  await ownerClient.publishAllLocalWorktrees();
  await assert.rejects(
    friendClient.callRpc(remoteWt.id, 'media.read', { mediaId: savedShot.mediaId }),
  );
});
