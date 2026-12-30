import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MAX_AGENT_MEDIA_PREVIEW_LENGTH,
  redactAgentEvent,
  type AgentEvent,
  type UnifiedSessionRecord,
} from '@partyvibe/shared';
import {
  AgentMediaStore,
  detectMediaMimeFromBytes,
} from '../src/daemon/agent-media.ts';
import {
  HelperBridge,
  buildParentHelpersInstruction,
} from '../src/daemon/helper-bridge.ts';
import { UnifiedSessionStore } from '../src/daemon/session-store.ts';
import {
  parseInlineMarkdown,
  resolveMarkdownMediaTarget,
} from '../src/renderer/src/utils/markdown.ts';

// Minimal valid 1x1 PNG bytes
const VALID_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

// Minimal ISO BMFF (MP4) header + payload
const VALID_MP4 = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom', 'ascii'),
  Buffer.from([0x00, 0x00, 0x02, 0x00]),
  Buffer.from('isomiso2', 'ascii'),
  Buffer.alloc(2048, 0xab),
]);

const VALID_WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]),
  Buffer.alloc(128, 0x22),
]);

test('detectMediaMimeFromBytes identifies PNG, JPEG, GIF, WebP, MP4, MOV, WebM and rejects plain text', () => {
  assert.equal(detectMediaMimeFromBytes(VALID_PNG), 'image/png');
  assert.equal(detectMediaMimeFromBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(detectMediaMimeFromBytes(Buffer.from('GIF89a\x01\x00', 'binary')), 'image/gif');
  assert.equal(detectMediaMimeFromBytes(Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary')), 'image/webp');
  assert.equal(detectMediaMimeFromBytes(VALID_MP4), 'video/mp4');
  assert.equal(
    detectMediaMimeFromBytes(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypqt  \x00\x00\x00\x00', 'binary')])),
    'video/quicktime',
  );
  assert.equal(detectMediaMimeFromBytes(VALID_WEBM), 'video/webm');
  assert.equal(detectMediaMimeFromBytes(Buffer.from('API_KEY=supersecret\n', 'utf8')), null);
});

test('AgentMediaStore saves, persists, chunks, and enforces security boundaries (#134)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pv-agent-media-'));
  const userDataDir = join(dir, 'userdata');
  const worktreeDir = join(dir, 'wt');
  const externalDir = join(dir, 'external');
  mkdirSync(join(worktreeDir, 'shots'), { recursive: true });
  mkdirSync(externalDir, { recursive: true });

  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pngPath = join(worktreeDir, 'shots', 'preview.png');
  const mp4Path = join(externalDir, 'recording.mp4');
  const fakePngPath = join(worktreeDir, 'shots', 'fake.png');
  const envFile = join(worktreeDir, '.env');
  writeFileSync(pngPath, VALID_PNG);
  writeFileSync(mp4Path, VALID_MP4);
  writeFileSync(fakePngPath, 'SECRET_TOKEN=ghp_123456789012345678901234567890123456');
  writeFileSync(envFile, VALID_PNG); // Even if .env has PNG bytes, secret denylist blocks it

  const store = new AgentMediaStore(userDataDir);

  // 1. Save worktree image -> gets previewDataUrl + relPath
  const savedImg = store.saveAgentMedia({
    worktreeId: 'wt-1',
    worktreePath: worktreeDir,
    sessionId: 'sess-1',
    rawPath: 'shots/preview.png',
    caption: 'Скриншот UI',
  });
  assert.equal(savedImg.kind, 'image');
  assert.equal(savedImg.mimeType, 'image/png');
  assert.equal(savedImg.relPath, 'shots/preview.png');
  assert.ok(savedImg.previewDataUrl?.startsWith('data:image/png;base64,'));

  // 2. Save external video -> allowed via pv media send, copied to managed storage
  const savedVid = store.saveAgentMedia({
    worktreeId: 'wt-1',
    worktreePath: worktreeDir,
    sessionId: 'sess-1',
    rawPath: mp4Path,
    caption: 'Демо-видео',
  });
  assert.equal(savedVid.kind, 'video');
  assert.equal(savedVid.mimeType, 'video/mp4');
  assert.equal(savedVid.relPath, undefined);
  assert.equal(savedVid.previewDataUrl, undefined);

  // 3. Reload store from disk -> registered media still resolves
  const reloaded = new AgentMediaStore(userDataDir);
  const resolvedVid = reloaded.resolveRegisteredMedia(savedVid.mediaId, 'wt-1');
  assert.equal(resolvedVid.sizeBytes, VALID_MP4.length);

  // 4. Cross-worktree access is blocked
  assert.throws(
    () => reloaded.resolveRegisteredMedia(savedVid.mediaId, 'wt-other'),
    /другого worktree/,
  );

  // 5. Chunked reading reassembles exact binary payload
  const chunks: Buffer[] = [];
  let offset = 0;
  while (true) {
    const res = reloaded.readMediaChunk(resolvedVid, offset, 512);
    chunks.push(Buffer.from(res.chunkBase64, 'base64'));
    offset += Buffer.from(res.chunkBase64, 'base64').length;
    if (!res.hasMore) break;
  }
  assert.ok(chunks.length > 2);
  assert.deepEqual(Buffer.concat(chunks), VALID_MP4);

  // 6. Disguised non-image file is rejected by magic bytes
  assert.throws(
    () =>
      store.saveAgentMedia({
        worktreeId: 'wt-1',
        worktreePath: worktreeDir,
        sessionId: 'sess-1',
        rawPath: fakePngPath,
      }),
    /не соответствует формату/,
  );

  // 7. Secret files and path traversal are rejected
  assert.throws(
    () =>
      store.saveAgentMedia({
        worktreeId: 'wt-1',
        worktreePath: worktreeDir,
        sessionId: 'sess-1',
        rawPath: envFile,
      }),
    /заблокирован/,
  );
  assert.throws(
    () => store.resolveWorktreeMedia(worktreeDir, '../external/recording.mp4'),
    /Invalid worktree file path/,
  );
  assert.throws(
    () => store.resolveWorktreeMedia(worktreeDir, '.env'),
    /запрещён/,
  );

  // 8. Symlinks are rejected (if platform allows creating symlinks without elevation)
  const linkPath = join(worktreeDir, 'shots', 'link.png');
  let symlinkCreated = false;
  try {
    symlinkSync(pngPath, linkPath);
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow symlink creation
  }
  if (symlinkCreated) {
    assert.throws(
      () => store.resolveWorktreeMedia(worktreeDir, 'shots/link.png'),
      /regular files|символ/i,
    );
  }
});

test('Markdown parser extracts images and resolves only safe worktree media targets (#134)', () => {
  const nodes = parseInlineMarkdown(
    'Вот скрин: ![Главный экран](shots/ui.png "UI") и ![Внешний](https://example.com/a.png) и [ссылка](shots/ui.png)',
  );
  const images = nodes.filter((n) => n.type === 'image');
  assert.equal(images.length, 2);
  assert.deepEqual(images[0], { type: 'image', src: 'shots/ui.png', alt: 'Главный экран' });
  assert.deepEqual(images[1], { type: 'image', src: 'https://example.com/a.png', alt: 'Внешний' });

  const wtRoot = 'C:/repo/worktree';
  assert.deepEqual(resolveMarkdownMediaTarget('shots/ui.png', wtRoot), {
    kind: 'image',
    relPath: 'shots/ui.png',
  });
  assert.deepEqual(resolveMarkdownMediaTarget('./recordings/demo.mp4', wtRoot), {
    kind: 'video',
    relPath: 'recordings/demo.mp4',
  });
  assert.deepEqual(resolveMarkdownMediaTarget('file:///C:/repo/worktree/shots/ui.png', wtRoot), {
    kind: 'image',
    relPath: 'shots/ui.png',
  });
  // External URLs, traversal, outside worktree, and non-media extensions must return null
  assert.equal(resolveMarkdownMediaTarget('https://example.com/a.png', wtRoot), null);
  assert.equal(resolveMarkdownMediaTarget('file:///C:/other/a.png', wtRoot), null);
  assert.equal(resolveMarkdownMediaTarget('../secret.png', wtRoot), null);
  assert.equal(resolveMarkdownMediaTarget('.git/a.png', wtRoot), null);
  assert.equal(resolveMarkdownMediaTarget('README.md', wtRoot), null);
});

test('redactAgentEvent sanitizes agent_media caption secrets and oversized/unsafe previews', () => {
  const ev: Extract<AgentEvent, { type: 'agent_media' }> = {
    id: 'm1',
    ts: Date.now(),
    type: 'agent_media',
    mediaId: 'med_123456',
    kind: 'image',
    name: 'shot.png',
    mimeType: 'image/png',
    sizeBytes: 1024,
    caption: 'Token ghp_123456789012345678901234567890123456 leaked',
    previewDataUrl: `data:image/png;base64,${'A'.repeat(MAX_AGENT_MEDIA_PREVIEW_LENGTH + 100)}`,
  };
  const redacted = redactAgentEvent(ev) as Extract<AgentEvent, { type: 'agent_media' }>;
  assert.ok(!redacted.caption?.includes('ghp_123456'));
  assert.equal(redacted.previewDataUrl, undefined);

  const safeEv: Extract<AgentEvent, { type: 'agent_media' }> = {
    ...ev,
    caption: 'Чистая подпись',
    previewDataUrl: `data:image/png;base64,${VALID_PNG.toString('base64')}`,
  };
  const redactedSafe = redactAgentEvent(safeEv) as Extract<AgentEvent, { type: 'agent_media' }>;
  assert.equal(redactedSafe.caption, 'Чистая подпись');
  assert.equal(redactedSafe.previewDataUrl, safeEv.previewDataUrl);
});

test('HelperBridge exposes POST /v1/media/send and includes pv media send in agent instruction (#134)', async (t) => {
  assert.ok(buildParentHelpersInstruction().includes('pv media send'));

  const dir = mkdtempSync(join(tmpdir(), 'pv-media-bridge-'));
  const store = new UnifiedSessionStore(':memory:');
  const now = Date.now();
  const parent: UnifiedSessionRecord = {
    id: 'sess-media-1',
    worktreeId: 'wt-media-1',
    mode: 'chat',
    title: 'Media Session',
    agentType: 'claude',
    threadId: 'thr-media',
    handoffGroupId: 'sess-media-1',
    createdAt: now,
    updatedAt: now,
  };
  store.upsertSession(parent);

  const sentCalls: Array<{ sessionId: string; worktreeId: string; rawPath: string; caption?: string }> = [];
  const bridge = new HelperBridge(store, {
    resolveWorktreeCwd: async (id) => ({ worktreeId: id, cwd: dir }),
    startHelperTurn: async () => {},
    stopHelperTurn: async () => {},
    emitEventToSession: () => {},
    notifySessionsChanged: () => {},
    wakeParentSession: async () => {},
    sendAgentMedia: async (opts) => {
      sentCalls.push(opts);
      return {
        mediaId: 'med_test123',
        kind: 'image',
        name: 'shot.png',
        mimeType: 'image/png',
        sizeBytes: 123,
        caption: opts.caption,
      };
    },
  });

  t.after(async () => {
    await bridge.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  await bridge.start(dir);

  const res = await fetch(`${bridge.apiUrl}/v1/media/send`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bridge.authToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sessionId: parent.id,
      path: 'shots/demo.png',
      caption: 'Результат теста',
    }),
  });
  assert.equal(res.status, 200);
  const json = (await res.json()) as { ok: boolean; media: { mediaId: string } };
  assert.equal(json.ok, true);
  assert.equal(json.media.mediaId, 'med_test123');
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0]!.worktreeId, 'wt-media-1');
  assert.equal(sentCalls[0]!.rawPath, 'shots/demo.png');
  assert.equal(sentCalls[0]!.caption, 'Результат теста');
});
