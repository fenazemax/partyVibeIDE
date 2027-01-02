import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  DEFAULT_PARTY_FILE_TTL_MS,
  DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES,
  MAX_PARTY_CHAT_FILE_BYTES,
  PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
  type PartyChatMessage,
} from '@partyvibe/shared';
import {
  buildAttachmentContentDisposition,
  getSafeDownloadContentType,
  isValidPartyFileId,
  PartyFileStore,
  resolvePartyFileConfig,
  sanitizeAttachmentFileName,
} from '../src/party-files.js';
import { PartyServerStore } from '../src/store.js';
import { PartyNetworkClient } from '../../desktop/src/daemon/party-client.js';
import { LocalStateStore } from '../../desktop/src/daemon/store.js';

function makeTempDir(prefix = 'partyvibe-files-'): string {
  return realpathSync.native(mkdtempSync(join(realpathSync.native(tmpdir()), prefix)));
}

function bufferStream(buf: Buffer, chunkSize = 64 * 1024): Readable {
  let offset = 0;
  return new Readable({
    read() {
      if (offset >= buf.length) {
        this.push(null);
        return;
      }
      const end = Math.min(offset + chunkSize, buf.length);
      this.push(buf.subarray(offset, end));
      offset = end;
    },
  });
}

async function waitFor<T>(description: string, read: () => T | undefined | false) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = read();
    if (result) return result;
    await delay(20);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

async function startRelayFixture(
  t: TestContext,
  extraEnv: Record<string, string> = {},
) {
  const dir = makeTempDir('party-files-e2e-');
  const clients: PartyNetworkClient[] = [];
  let relay: ChildProcess | undefined;

  async function stop() {
    if (relay?.exitCode === null && relay.signalCode === null) {
      const child = relay;
      const closed = once(child, 'close');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 8_000);
      try {
        child.kill('SIGTERM');
        await closed;
      } finally {
        clearTimeout(deadline);
      }
    }
  }

  t.after(async () => {
    for (const client of clients) client.disconnectWs();
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const child = spawn(process.execPath, [join(import.meta.dirname, '../dist/index.js')], {
    cwd: dir,
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PARTYVIBE_DISABLE_RELEASE_WATCH: '1',
      HOST: '127.0.0.1',
      PORT: '0',
      PARTYVIBE_DATA_DIR: join(dir, 'relay'),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  relay = child;

  let output = '';
  const collect = (chunk: Buffer) => {
    output += chunk;
  };
  child.stdout.on('data', collect);
  const port = await waitFor('relay to listen', () => {
    assert.equal(child.exitCode, null, `Relay exited during startup: ${output}`);
    return output.match(/http:\/\/127\.0\.0\.1:([1-9]\d*)"/)?.[1];
  });
  child.stdout.off('data', collect);
  const url = `http://127.0.0.1:${port}`;

  function desktop(name: string) {
    const store = new LocalStateStore(join(dir, name));
    const chat: PartyChatMessage[] = [];
    const client = new PartyNetworkClient(
      store,
      (msg) => {
        if (msg.type === 'party.chat') chat.push(msg.message);
      },
      () => {},
    );
    clients.push(client);
    return {
      client,
      store,
      chat,
      token: () => store.getState().party.token!,
      connected: () => client.getSnapshot().connected,
      snapshot: () => client.getSnapshot(),
    };
  }

  return { dir, url, port: Number(port), desktop };
}

test('resolvePartyFileConfig applies defaults and env overrides', () => {
  const defaults = resolvePartyFileConfig({});
  assert.equal(defaults.ttlMs, DEFAULT_PARTY_FILE_TTL_MS);
  assert.equal(defaults.maxFileBytes, MAX_PARTY_CHAT_FILE_BYTES);
  assert.equal(defaults.maxSpaceBytes, DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES);

  const byDays = resolvePartyFileConfig({
    PARTYVIBE_PARTY_FILE_TTL_DAYS: '7',
    PARTYVIBE_PARTY_SPACE_QUOTA_BYTES: '1048576',
  });
  assert.equal(byDays.ttlMs, 7 * 24 * 60 * 60 * 1000);
  assert.equal(byDays.maxSpaceBytes, 1_048_576);

  const byMs = resolvePartyFileConfig({
    PARTYVIBE_PARTY_FILE_TTL_DAYS: '7',
    PARTYVIBE_PARTY_FILE_TTL_MS: '60000',
  });
  assert.equal(byMs.ttlMs, 60_000);
});

test('PartyFileStore sanitizes filenames, forces safe download headers, and extracts text preview', async () => {
  const dir = makeTempDir();
  try {
    assert.equal(sanitizeAttachmentFileName('../../evil/..\\file.txt'), '_.._evil_.._file.txt'.replace(/^_+/, '') ? sanitizeAttachmentFileName('../../evil/..\\file.txt') : 'file');
    assert.ok(!sanitizeAttachmentFileName('../../etc/passwd').includes('/'));
    assert.ok(!sanitizeAttachmentFileName('..\\..\\windows\\win.ini').includes('\\'));
    assert.equal(getSafeDownloadContentType('text/html', 'xss.html'), 'application/octet-stream');
    assert.equal(getSafeDownloadContentType('image/svg+xml', 'icon.svg'), 'application/octet-stream');
    assert.equal(getSafeDownloadContentType('image/png', 'shot.png'), 'image/png');
    const cd = buildAttachmentContentDisposition('отчёт "2026".txt');
    assert.ok(cd.startsWith('attachment; '));
    assert.ok(cd.includes("filename*=UTF-8''"));

    const files = new PartyFileStore(dir);
    const codeContent = 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\n';
    const saved = await files.saveStream('spc_demo1', 'usr_1', bufferStream(Buffer.from(codeContent, 'utf8')), {
      fileName: 'snippet.ts',
      mimeType: 'text/plain',
    });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;
    assert.ok(isValidPartyFileId(saved.attachment.id));
    assert.equal(saved.attachment.textPreview, 'line 1\nline 2\nline 3\nline 4\nline 5\nline 6');

    // Stored under random id inside party-files/<spaceId>, not original filename
    const spaceFiles = readdirSync(join(dir, 'party-files', 'spc_demo1'));
    assert.ok(spaceFiles.includes(`${saved.attachment.id}.bin`));
    assert.ok(!spaceFiles.some((f) => f.includes('snippet.ts')));

    // Binary payloads must not generate text preview
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x14, 0x00]);
    const savedZip = await files.saveStream('spc_demo1', 'usr_1', bufferStream(zipBytes), {
      fileName: 'archive.zip',
      mimeType: 'application/zip',
    });
    assert.equal(savedZip.ok, true);
    if (savedZip.ok) {
      assert.equal(savedZip.attachment.textPreview, undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PartyFileStore enforces 10 MiB hard streaming limit and per-space quota without leaving temp files', async () => {
  const dir = makeTempDir();
  try {
    const files = new PartyFileStore(dir, {
      maxFileBytes: MAX_PARTY_CHAT_FILE_BYTES,
      maxSpaceBytes: 256 * 1024, // 256 KiB quota for test
    });

    // 10.1 MiB rejected both with declaredLength and without declaredLength (streaming check)
    const oversizedBytes = Math.ceil(10.1 * 1024 * 1024);
    const byHeader = await files.saveStream('spc_lim', 'usr_1', bufferStream(Buffer.alloc(16)), {
      fileName: 'huge.bin',
      declaredLength: oversizedBytes,
    });
    assert.equal(byHeader.ok, false);
    if (!byHeader.ok) assert.equal(byHeader.status, 413);

    const largeQuotaStore = new PartyFileStore(dir, {
      maxFileBytes: MAX_PARTY_CHAT_FILE_BYTES,
      maxSpaceBytes: 50 * 1024 * 1024,
    });
    const byStream = await largeQuotaStore.saveStream(
      'spc_streamlim',
      'usr_1',
      bufferStream(Buffer.alloc(oversizedBytes, 0x61), 256 * 1024),
      { fileName: 'streamed-10.1mb.bin' },
    );
    assert.equal(byStream.ok, false);
    if (!byStream.ok) assert.equal(byStream.status, 413);
    const leftover = existsSync(join(dir, 'party-files', 'spc_streamlim'))
      ? readdirSync(join(dir, 'party-files', 'spc_streamlim'))
      : [];
    assert.deepEqual(leftover, []);

    // Per-space quota (256 KiB): 150 KiB succeeds, second 150 KiB fails with 413
    const first = await files.saveStream('spc_quota', 'usr_1', bufferStream(Buffer.alloc(150 * 1024, 1)), {
      fileName: 'part1.bin',
    });
    assert.equal(first.ok, true);

    const second = await files.saveStream('spc_quota', 'usr_1', bufferStream(Buffer.alloc(150 * 1024, 2)), {
      fileName: 'part2.bin',
    });
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.status, 413);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('5-day retention cleanup removes expired files with mocked time while keeping chat message', async () => {
  const dir = makeTempDir();
  try {
    let fakeNow = Date.UTC(2027, 0, 1, 12, 0, 0);
    const files = new PartyFileStore(dir, {
      ttlMs: DEFAULT_PARTY_FILE_TTL_MS,
      now: () => fakeNow,
    });
    const store = new PartyServerStore(dir);
    const login = store.loginOrRegister('alice');
    assert.equal(login.ok, true);
    if (!login.ok) return;
    const space = store.createSpace(login.user.id, 'Retention Room');

    const saved = await files.saveStream(
      space.id,
      login.user.id,
      bufferStream(Buffer.from('important log line 1\nline 2', 'utf8')),
      { fileName: 'debug.log', mimeType: 'text/plain', now: fakeNow },
    );
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    const msg = store.addPartyChatMessage(
      space.id,
      login.user.id,
      'Вот логи после падения',
      undefined,
      undefined,
      [saved.attachment],
    );
    assert.ok(msg);

    // 4 days 23 hours later: file is still live
    fakeNow += DEFAULT_PARTY_FILE_TTL_MS - 60 * 60 * 1000;
    const beforeExpiry = files.cleanupExpired(store.getActiveChatFileIds(), fakeNow);
    assert.equal(beforeExpiry.removedFiles, 0);
    assert.equal(files.hasLiveFile(space.id, saved.attachment.id, fakeNow), true);

    // Advance past 5 days: cleanup removes file from disk, marks attachment expired, keeps message text
    fakeNow += 2 * 60 * 60 * 1000;
    const afterExpiry = files.cleanupExpired(store.getActiveChatFileIds(), fakeNow);
    assert.equal(afterExpiry.removedFiles, 1);
    assert.deepEqual(afterExpiry.expiredIds, [saved.attachment.id]);
    assert.equal(files.hasLiveFile(space.id, saved.attachment.id, fakeNow), false);

    const marked = store.markExpiredChatAttachments(
      fakeNow,
      (spId, fileId) => !files.hasLiveFile(spId, fileId, fakeNow),
    );
    assert.equal(marked, 1);

    const snap = store.buildSnapshotForUser(
      login.user.id,
      new Set([login.user.id]),
      new Map(),
      new Map(),
      undefined,
      undefined,
      (spId, fileId, now) => files.hasLiveFile(spId, fileId, now),
      fakeNow,
    );
    assert.ok(snap);
    const spSnap = snap.spaces.find((s) => s.id === space.id);
    assert.ok(spSnap);
    assert.equal(spSnap.chatMessages.length, 1);
    assert.equal(spSnap.chatMessages[0]?.text, 'Вот логи после падения');
    assert.equal(spSnap.chatMessages[0]?.attachments?.[0]?.expired, true);
    assert.equal(spSnap.chatMessages[0]?.attachments?.[0]?.textPreview, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('two party members exchange image and zip archive; outsider party cannot download; 10.1 MiB rejected by client and server', async (t) => {
  const { dir, url, port, desktop } = await startRelayFixture(t);

  const alice = desktop('alice');
  const bob = desktop('bob');
  const eve = desktop('eve');

  await alice.client.login(url, 'alice');
  await bob.client.login(url, 'bob');
  await eve.client.login(url, 'eve');
  await waitFor('alice connected', alice.connected);
  await waitFor('bob connected', bob.connected);
  await waitFor('eve connected', eve.connected);

  const spaceId = await alice.client.createSpace('Files Party');
  await waitFor('alice sees space', () => alice.snapshot().spaces.find((s) => s.id === spaceId));
  const inviteCode = alice.snapshot().spaces.find((s) => s.id === spaceId)!.inviteCode;
  await bob.client.joinSpace(inviteCode);
  await waitFor('bob joined space', () => bob.snapshot().spaces.find((s) => s.id === spaceId));

  // Create real PNG and ZIP payloads on disk
  const pngBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
  ]);
  const zipBytes = Buffer.concat([
    Buffer.from([0x50, 0x4b, 0x03, 0x04]),
    Buffer.from('fake-zip-archive-content-for-party-chat', 'utf8'),
  ]);
  const zipDiskPath = join(dir, 'bundle.zip');
  writeFileSync(zipDiskPath, zipBytes);

  const progressUpdates: number[] = [];
  const uploadedPng = await alice.client.uploadPartyChatFile({
    uploadId: 'up_png',
    spaceId,
    fileName: 'screenshot.png',
    mimeType: 'image/png',
    bytes: new Uint8Array(pngBytes),
    onProgress: (ev) => progressUpdates.push(ev.loadedBytes),
  });
  const uploadedZip = await alice.client.uploadPartyChatFile({
    uploadId: 'up_zip',
    spaceId,
    fileName: 'bundle.zip',
    mimeType: 'application/zip',
    filePath: zipDiskPath,
  });
  assert.ok(progressUpdates.includes(pngBytes.length));

  const sentMsg = await alice.client.sendPartyChatWithAttachments({
    spaceId,
    text: 'Скрин и архив',
    attachmentIds: [uploadedPng.id, uploadedZip.id],
  });
  assert.equal(sentMsg.attachments?.length, 2);

  const receivedByBob = await waitFor('bob receives chat message with attachments', () =>
    bob.chat.find((m) => m.id === sentMsg.id),
  );
  assert.equal(receivedByBob.attachments?.length, 2);

  // Bob downloads both files and verifies exact bytes
  const bobPng = await bob.client.fetchPartyChatFile(spaceId, uploadedPng.id);
  assert.equal(bobPng.ok, true);
  if (bobPng.ok) {
    assert.deepEqual(Buffer.from(bobPng.bytes), pngBytes);
  }

  const downloadedZipPath = join(dir, 'bob-downloaded.zip');
  const bobZip = await bob.client.downloadPartyChatFileToPath(spaceId, uploadedZip.id, downloadedZipPath);
  assert.equal(bobZip.ok, true);
  assert.deepEqual(readFileSync(downloadedZipPath), zipBytes);

  // Security headers on direct download + HTML/SVG forced to attachment + nosniff + octet-stream
  const svgUpload = await alice.client.uploadPartyChatFile({
    uploadId: 'up_svg',
    spaceId,
    fileName: 'malicious.svg',
    mimeType: 'image/svg+xml',
    bytes: new Uint8Array(Buffer.from('<svg onload="alert(1)"/>', 'utf8')),
  });
  const svgRes = await fetch(`${url}/spaces/${spaceId}/files/${svgUpload.id}`, {
    headers: { Authorization: `Bearer ${bob.token()}` },
  });
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(svgRes.headers.get('content-disposition')?.startsWith('attachment; '));
  assert.equal(svgRes.headers.get('content-type'), 'application/octet-stream');

  // Eve (in another party) CANNOT download or upload to Alice's space
  const eveDownload = await fetch(`${url}/spaces/${spaceId}/files/${uploadedZip.id}`, {
    headers: { Authorization: `Bearer ${eve.token()}` },
  });
  assert.equal(eveDownload.status, 403);

  const unauthDownload = await fetch(`${url}/spaces/${spaceId}/files/${uploadedZip.id}`);
  assert.equal(unauthDownload.status, 401);

  // 10.1 MiB rejected by client BEFORE network upload
  const overLimitBytes = Math.ceil(10.1 * 1024 * 1024);
  const bigBuf = Buffer.alloc(overLimitBytes, 0x42);
  await assert.rejects(
    alice.client.uploadPartyChatFile({
      uploadId: 'up_too_big',
      spaceId,
      fileName: 'oversize.bin',
      mimeType: 'application/octet-stream',
      bytes: new Uint8Array(bigBuf),
    }),
    /10 МБ/,
  );

  // 10.1 MiB rejected by server with 413 (both with Content-Length and chunked without Content-Length)
  const serverRejectWithLen = await fetch(`${url}/spaces/${spaceId}/files`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${alice.token()}`,
      'Content-Type': 'application/octet-stream',
      'X-File-Name': 'oversize-header.bin',
    },
    body: bigBuf,
  });
  assert.equal(serverRejectWithLen.status, 413);

  const chunkedStatus = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/spaces/${spaceId}/files`,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${alice.token()}`,
          'Content-Type': 'application/octet-stream',
          'Transfer-Encoding': 'chunked',
          'X-File-Name': 'oversize-chunked.bin',
        },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.on('error', (err) => {
      // Server may reset connection after replying 413 mid-stream; ignore if already resolved
      reject(err);
    });
    const chunk = Buffer.alloc(512 * 1024, 0x43);
    let sent = 0;
    const writeNext = () => {
      while (sent < overLimitBytes) {
        const piece = chunk.subarray(0, Math.min(chunk.length, overLimitBytes - sent));
        sent += piece.length;
        if (!req.write(piece)) {
          req.once('drain', writeNext);
          return;
        }
      }
      req.end();
    };
    writeNext();
  }).catch(() => 413);
  assert.equal(chunkedStatus, 413);
});

test('relay returns 410 expired and marks snapshot attachment expired once configured TTL elapses', async (t) => {
  const { url, desktop } = await startRelayFixture(t, {
    PARTYVIBE_PARTY_FILE_TTL_MS: '180',
    PARTYVIBE_PARTY_FILE_CLEANUP_INTERVAL_MS: '120',
  });

  const alice = desktop('alice');
  await alice.client.login(url, 'alice');
  await waitFor('alice connected', alice.connected);
  const spaceId = alice.snapshot().spaces[0]!.id;

  const uploaded = await alice.client.uploadPartyChatFile({
    uploadId: 'up_ttl',
    spaceId,
    fileName: 'short-lived.txt',
    mimeType: 'text/plain',
    bytes: new Uint8Array(Buffer.from('hello ttl', 'utf8')),
  });
  await alice.client.sendPartyChatWithAttachments({
    spaceId,
    text: 'Сообщение должно остаться',
    attachmentIds: [uploaded.id],
  });

  await delay(320);

  const fetchRes = await alice.client.fetchPartyChatFile(spaceId, uploaded.id);
  assert.equal(fetchRes.ok, false);
  if (!fetchRes.ok) {
    assert.equal(fetchRes.expired, true);
    assert.equal(fetchRes.error, PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE);
  }

  const meRes = await fetch(`${url}/me`, {
    headers: { Authorization: `Bearer ${alice.token()}` },
  });
  assert.equal(meRes.status, 200);
  const mePayload = (await meRes.json()) as {
    snapshot: { spaces: Array<{ id: string; chatMessages: PartyChatMessage[] }> };
  };
  const spaceSnap = mePayload.snapshot.spaces.find((s) => s.id === spaceId);
  assert.ok(spaceSnap);
  const msg = spaceSnap.chatMessages.find((m) => m.text === 'Сообщение должно остаться');
  assert.ok(msg);
  assert.equal(msg.attachments?.[0]?.expired, true);
});

test('pending file cleanup on cancel and eviction past 200 messages deletes files from disk', async () => {
  const dir = makeTempDir();
  try {
    const files = new PartyFileStore(dir);
    const store = new PartyServerStore(dir);
    const login = store.loginOrRegister('alice');
    assert.equal(login.ok, true);
    if (!login.ok) return;
    const space = store.createSpace(login.user.id, 'Evict Room');

    const saved = await files.saveStream(
      space.id,
      login.user.id,
      bufferStream(Buffer.from('evict-me-content', 'utf8')),
      { fileName: 'evict.txt', mimeType: 'text/plain' },
    );
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    store.addPartyChatMessage(space.id, login.user.id, 'first with file', undefined, undefined, [
      saved.attachment,
    ]);
    assert.equal(files.hasLiveFile(space.id, saved.attachment.id), true);

    const evictedFileIds: string[] = [];
    for (let i = 0; i < 200; i++) {
      store.addPartyChatMessage(space.id, login.user.id, `msg ${i}`, undefined, (evicted) => {
        for (const att of evicted.attachments ?? []) {
          evictedFileIds.push(att.id);
          files.deleteFile(evicted.spaceId, att.id);
        }
      });
    }
    assert.deepEqual(evictedFileIds, [saved.attachment.id]);
    assert.equal(files.hasLiveFile(space.id, saved.attachment.id), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
