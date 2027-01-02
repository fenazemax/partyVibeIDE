import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import sharp from 'sharp';
import { PARTY_EMOJI_MAX_PER_SPACE, PARTY_EMOJI_MAX_SOURCE_BYTES } from '@partyvibe/shared';
import {
  convertEmojiToWebp,
  detectImageFormatByMagicBytes,
  isApngBuffer,
  makePartyEmojiId,
  PartyEmojiStore,
} from '../src/emojis.js';
import { PartyServerStore } from '../src/store.js';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'partyvibe-emojis-'));
}

async function makeAnimatedGif(width = 200, height = 100): Promise<Buffer> {
  const f1 = Buffer.alloc(width * height * 4);
  const f2 = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    f1[i * 4] = 232;
    f1[i * 4 + 1] = 93;
    f1[i * 4 + 2] = 42;
    f1[i * 4 + 3] = 255;
    f2[i * 4] = 56;
    f2[i * 4 + 1] = 193;
    f2[i * 4 + 2] = 114;
    f2[i * 4 + 3] = 255;
  }
  return sharp(Buffer.concat([f1, f2]), {
    raw: { width, height: height * 2, channels: 4, pageHeight: height },
  })
    .gif({ delay: [100, 140], loop: 0 })
    .toBuffer();
}

async function makeAnimatedWebp(width = 180, height = 180): Promise<Buffer> {
  const f1 = Buffer.alloc(width * height * 4, 200);
  const f2 = Buffer.alloc(width * height * 4, 80);
  return sharp(Buffer.concat([f1, f2]), {
    raw: { width, height: height * 2, channels: 4, pageHeight: height },
  })
    .webp({ delay: [90, 90], loop: 0 })
    .toBuffer();
}

async function makeStaticPng(width = 256, height = 256): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 232, g: 93, b: 42, alpha: 1 } },
  })
    .png()
    .toBuffer();
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function extractIdat(png: Buffer): { ihdr: Buffer; idat: Buffer } {
  let offset = 8;
  let ihdr: Buffer | null = null;
  const idats: Buffer[] = [];
  while (offset + 12 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    const data = png.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') ihdr = Buffer.from(data);
    if (type === 'IDAT') idats.push(Buffer.from(data));
    offset += 12 + len;
    if (type === 'IEND') break;
  }
  assert.ok(ihdr);
  return { ihdr, idat: Buffer.concat(idats) };
}

async function makeAnimatedApng(width = 160, height = 160): Promise<Buffer> {
  const png1 = await sharp({
    create: { width, height, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const png2 = await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } },
  })
    .png()
    .toBuffer();
  const { ihdr, idat: idat1 } = extractIdat(png1);
  const { idat: idat2 } = extractIdat(png2);

  const actl = Buffer.alloc(8);
  actl.writeUInt32BE(2, 0); // 2 frames
  actl.writeUInt32BE(0, 4); // infinite loop

  const makeFctl = (seq: number, delayNum: number): Buffer => {
    const b = Buffer.alloc(26);
    b.writeUInt32BE(seq, 0);
    b.writeUInt32BE(width, 4);
    b.writeUInt32BE(height, 8);
    b.writeUInt32BE(0, 12);
    b.writeUInt32BE(0, 16);
    b.writeUInt16BE(delayNum, 20);
    b.writeUInt16BE(100, 22);
    b.writeUInt8(0, 24);
    b.writeUInt8(0, 25);
    return b;
  };

  const fdatPayload = Buffer.allocUnsafe(4 + idat2.length);
  fdatPayload.writeUInt32BE(2, 0);
  idat2.copy(fdatPayload, 4);

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('acTL', actl),
    pngChunk('fcTL', makeFctl(0, 10)),
    pngChunk('IDAT', idat1),
    pngChunk('fcTL', makeFctl(1, 15)),
    pngChunk('fdAT', fdatPayload),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to get free port')));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

test('detectImageFormatByMagicBytes validates real magic bytes and rejects SVG/spoofed files', async () => {
  const gif = await makeAnimatedGif(32, 32);
  const png = await makeStaticPng(32, 32);
  const webp = await makeAnimatedWebp(32, 32);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>');
  const xmlSvg = Buffer.from('<?xml version="1.0"?><svg></svg>');
  const fakeGif = Buffer.from('not really a gif');

  assert.equal(detectImageFormatByMagicBytes(gif), 'gif');
  assert.equal(detectImageFormatByMagicBytes(png), 'png');
  assert.equal(detectImageFormatByMagicBytes(webp), 'webp');
  assert.equal(detectImageFormatByMagicBytes(svg), 'svg');
  assert.equal(detectImageFormatByMagicBytes(xmlSvg), 'svg');
  assert.equal(detectImageFormatByMagicBytes(fakeGif), null);
});

test('convertEmojiToWebp converts GIF, PNG, WebP, and APNG to <=128x128 WebP preserving animation', async () => {
  // Animated GIF -> animated WebP
  const gif = await makeAnimatedGif(200, 100);
  const gifRes = await convertEmojiToWebp(gif);
  assert.equal(gifRes.ok, true);
  if (gifRes.ok) {
    assert.equal(gifRes.animated, true);
    assert.equal(gifRes.width, 128);
    assert.equal(gifRes.height, 64);
    assert.ok(gifRes.sizeBytes <= 256 * 1024);
    const meta = await sharp(gifRes.buffer, { animated: true }).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.pages, 2);
  }

  // Animated WebP -> animated WebP
  const webp = await makeAnimatedWebp(180, 180);
  const webpRes = await convertEmojiToWebp(webp);
  assert.equal(webpRes.ok, true);
  if (webpRes.ok) {
    assert.equal(webpRes.animated, true);
    assert.equal(webpRes.width, 128);
    assert.equal(webpRes.height, 128);
  }

  // Static PNG -> static WebP
  const png = await makeStaticPng(256, 256);
  const pngRes = await convertEmojiToWebp(png);
  assert.equal(pngRes.ok, true);
  if (pngRes.ok) {
    assert.equal(pngRes.animated, false);
    assert.equal(pngRes.width, 128);
    assert.equal(pngRes.height, 128);
  }

  // Animated APNG -> animated WebP
  const apng = await makeAnimatedApng(160, 160);
  assert.equal(isApngBuffer(apng), true);
  const apngRes = await convertEmojiToWebp(apng);
  assert.equal(apngRes.ok, true);
  if (apngRes.ok) {
    assert.equal(apngRes.animated, true);
    assert.equal(apngRes.width, 128);
    assert.equal(apngRes.height, 128);
    const meta = await sharp(apngRes.buffer, { animated: true }).metadata();
    assert.equal(meta.pages, 2);
  }

  // Reject SVG
  const svgRes = await convertEmojiToWebp(
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"></svg>'),
  );
  assert.equal(svgRes.ok, false);
  if (!svgRes.ok) {
    assert.equal(svgRes.status, 400);
    assert.match(svgRes.error, /SVG/i);
  }

  // Reject > 1 MB
  const tooBigRes = await convertEmojiToWebp(Buffer.alloc(PARTY_EMOJI_MAX_SOURCE_BYTES + 1, 0x41));
  assert.equal(tooBigRes.ok, false);
  if (!tooBigRes.ok) {
    assert.equal(tooBigRes.status, 413);
  }
});

test('PartyServerStore enforces emoji names, uniqueness, 50-emoji limit, permissions, and persistence', () => {
  const dir = makeTempDir();
  try {
    const store = new PartyServerStore(dir);
    const hostLogin = store.loginOrRegister('host');
    const memberALogin = store.loginOrRegister('alice');
    const memberBLogin = store.loginOrRegister('bob');
    const outsiderLogin = store.loginOrRegister('eve');
    assert.ok(hostLogin.ok && memberALogin.ok && memberBLogin.ok && outsiderLogin.ok);

    const space = store.createSpace(hostLogin.user.id, 'Emoji Party');
    assert.equal(store.joinSpaceByCode(memberALogin.user.id, space.inviteCode).ok, true);
    assert.equal(store.joinSpaceByCode(memberBLogin.user.id, space.inviteCode).ok, true);

    // Invalid names rejected
    assert.equal(store.validateNewPartyEmoji(space.id, hostLogin.user.id, 'a').ok, false);
    assert.equal(store.validateNewPartyEmoji(space.id, hostLogin.user.id, 'a'.repeat(33)).ok, false);
    assert.equal(store.validateNewPartyEmoji(space.id, hostLogin.user.id, 'привет').ok, false);
    assert.equal(store.validateNewPartyEmoji(space.id, hostLogin.user.id, 'bad-name').ok, false);

    // Non-member rejected
    const outsiderAdd = store.validateNewPartyEmoji(space.id, outsiderLogin.user.id, 'valid_name');
    assert.equal(outsiderAdd.ok, false);
    if (!outsiderAdd.ok) assert.equal(outsiderAdd.status, 403);

    // Member A adds emoji
    const added = store.addPartyEmoji(space.id, memberALogin.user.id, {
      id: makePartyEmojiId(),
      name: 'Party_Parrot',
      animated: true,
      width: 128,
      height: 128,
      sizeBytes: 1024,
    });
    assert.equal(added.ok, true);
    if (!added.ok) return;

    // Case-insensitive duplicate rejected
    const dup = store.validateNewPartyEmoji(space.id, memberBLogin.user.id, 'party_parrot');
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.status, 409);

    // Member B cannot delete Member A's emoji
    const forbiddenDel = store.deletePartyEmoji(space.id, added.emoji.id, memberBLogin.user.id);
    assert.equal(forbiddenDel.ok, false);
    if (!forbiddenDel.ok) assert.equal(forbiddenDel.status, 403);

    // Host CAN delete Member A's emoji
    const hostDel = store.deletePartyEmoji(space.id, added.emoji.id, hostLogin.user.id);
    assert.equal(hostDel.ok, true);

    // Limit 50 per space
    for (let i = 0; i < PARTY_EMOJI_MAX_PER_SPACE; i++) {
      const res = store.addPartyEmoji(space.id, memberALogin.user.id, {
        id: makePartyEmojiId(),
        name: `em_${i}`,
        animated: false,
        width: 64,
        height: 64,
        sizeBytes: 256,
      });
      assert.equal(res.ok, true);
    }
    const overflow = store.validateNewPartyEmoji(space.id, hostLogin.user.id, 'em_overflow');
    assert.equal(overflow.ok, false);
    if (!overflow.ok) assert.equal(overflow.status, 409);

    // Reloading store preserves all emojis (no TTL)
    const reloaded = new PartyServerStore(dir);
    assert.equal(reloaded.listPartyEmojis(space.id).length, PARTY_EMOJI_MAX_PER_SPACE);

    // PartyEmojiStore file persistence
    const files = new PartyEmojiStore(dir);
    const id = makePartyEmojiId();
    const payload = Buffer.from('RIFF\x00\x00\x00\x00WEBP');
    assert.equal(files.saveEmojiFile(space.id, id, payload), true);
    assert.deepEqual(files.readEmojiFile(space.id, id), payload);
    files.deleteEmojiFile(space.id, id);
    assert.equal(files.readEmojiFile(space.id, id), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Relay HTTP + WS endpoints broadcast animated emoji upload/delete and enforce permissions', async () => {
  const dir = makeTempDir();
  const port = await getFreePort();
  const serverEntry = fileURLToPath(new URL('../dist/index.js', import.meta.url));

  const child = spawn(process.execPath, [serverEntry], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      PARTYVIBE_DATA_DIR: dir,
    },
    stdio: 'ignore',
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  const waitHealthy = async () => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`${baseUrl}/health`);
        if (res.ok) return;
      } catch {
        // retry
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('Relay server did not start in time');
  };

  const api = async (path: string, token: string, init?: RequestInit) => {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    return res;
  };

  const openWs = (token: string): Promise<{ ws: WebSocket; messages: unknown[] }> =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
      const messages: unknown[] = [];
      ws.addEventListener('message', (ev) => {
        try {
          messages.push(JSON.parse(String(ev.data)));
        } catch {
          // ignore
        }
      });
      ws.addEventListener('open', () => resolve({ ws, messages }), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });

  const waitForMsg = async <T extends { type: string }>(
    messages: unknown[],
    predicate: (m: T) => boolean,
    timeoutMs = 5000,
  ): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = messages.find((m) => predicate(m as T)) as T | undefined;
      if (found) return found;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('Timed out waiting for WS message');
  };

  let wsHost: WebSocket | null = null;
  let wsMember: WebSocket | null = null;

  try {
    await waitHealthy();

    const login = async (username: string) => {
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      });
      assert.equal(res.status, 200);
      return (await res.json()) as { token: string; snapshot: { spaces: Array<{ id: string; inviteCode: string }> } };
    };

    const host = await login('host_user');
    const member = await login('member_user');
    const other = await login('other_member');
    const outsider = await login('outsider_user');

    const spaceId = host.snapshot.spaces[0]!.id;
    const inviteCode = host.snapshot.spaces[0]!.inviteCode;

    assert.equal((await api('/spaces/join', member.token, { method: 'POST', body: JSON.stringify({ inviteCode }) })).status, 200);
    assert.equal((await api('/spaces/join', other.token, { method: 'POST', body: JSON.stringify({ inviteCode }) })).status, 200);

    const hostConn = await openWs(host.token);
    const memberConn = await openWs(member.token);
    wsHost = hostConn.ws;
    wsMember = memberConn.ws;

    // Member uploads animated GIF
    const gif = await makeAnimatedGif(200, 200);
    const uploadRes = await api(`/spaces/${spaceId}/emojis`, member.token, {
      method: 'POST',
      body: JSON.stringify({ name: 'party_gif', imageBase64: gif.toString('base64') }),
    });
    assert.equal(uploadRes.status, 200);
    const uploaded = (await uploadRes.json()) as { ok: boolean; emoji: { id: string; name: string; animated: boolean } };
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.emoji.animated, true);

    // Host receives real-time WS event
    const addedEvt = await waitForMsg<{ type: string; spaceId: string; emoji: { id: string; name: string } }>(
      hostConn.messages,
      (m) => m.type === 'party.emoji.added' && m.emoji?.id === uploaded.emoji.id,
    );
    assert.equal(addedEvt.emoji.name, 'party_gif');

    // Host fetches binary WebP
    const fetchRes = await api(`/spaces/${spaceId}/emojis/${uploaded.emoji.id}`, host.token);
    assert.equal(fetchRes.status, 200);
    assert.equal(fetchRes.headers.get('content-type'), 'image/webp');
    const webpBuf = Buffer.from(await fetchRes.arrayBuffer());
    const webpMeta = await sharp(webpBuf, { animated: true }).metadata();
    assert.equal(webpMeta.format, 'webp');
    assert.equal(webpMeta.pages, 2);

    // Outsider cannot read or upload
    assert.equal((await api(`/spaces/${spaceId}/emojis/${uploaded.emoji.id}`, outsider.token)).status, 403);
    assert.equal((await api(`/spaces/${spaceId}/emojis`, outsider.token)).status, 403);

    // SVG rejected
    const svgRes = await api(`/spaces/${spaceId}/emojis`, member.token, {
      method: 'POST',
      body: JSON.stringify({
        name: 'bad_svg',
        imageBase64: Buffer.from('<svg></svg>').toString('base64'),
      }),
    });
    assert.equal(svgRes.status, 400);

    // Duplicate name rejected
    const dupRes = await api(`/spaces/${spaceId}/emojis`, host.token, {
      method: 'POST',
      body: JSON.stringify({ name: 'PARTY_GIF', imageBase64: gif.toString('base64') }),
    });
    assert.equal(dupRes.status, 409);

    // Other regular member cannot delete member's emoji
    const otherDel = await api(`/spaces/${spaceId}/emojis/${uploaded.emoji.id}`, other.token, {
      method: 'DELETE',
    });
    assert.equal(otherDel.status, 403);

    // Host CAN delete member's emoji -> member receives WS event
    const hostDel = await api(`/spaces/${spaceId}/emojis/${uploaded.emoji.id}`, host.token, {
      method: 'DELETE',
    });
    assert.equal(hostDel.status, 200);
    await waitForMsg<{ type: string; emojiId: string }>(
      memberConn.messages,
      (m) => m.type === 'party.emoji.deleted' && m.emojiId === uploaded.emoji.id,
    );
  } finally {
    wsHost?.close();
    wsMember?.close();
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    rmSync(dir, { recursive: true, force: true });
  }
});
