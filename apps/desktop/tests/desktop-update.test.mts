import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DesktopUpdates, updateTarget, verifyArtifact, verifyManifest, type DesktopRelease,
} from '../src/main/desktop-update.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const now = Date.UTC(2026, 0, 1);
const bytes = Buffer.from([0, 1, 2, 255]);
const mac = {
  name: 'PartyVibeIDE-0.9.1-mac-arm64.zip',
  size: bytes.length,
  sha512: createHash('sha512').update(bytes).digest('base64'),
};
const win = { ...mac, name: 'PartyVibeIDE-0.9.1-win-x64-setup.exe' };
const metadata = {
  version: '0.9.1', revision: 'a1'.repeat(20), fingerprint: 'b2'.repeat(32), notes: 'Fixes ✓',
};
const manifest = {
  schema: 1, channel: 'stable', ...metadata, expiresAt: now + 60_000,
  artifacts: { 'mac-arm64': mac, 'win-x64': win },
};
const release: DesktopRelease = { ...metadata, artifact: mac };

function signed(body: unknown, key = privateKey) {
  // Sign the original bytes, including whitespace and non-ASCII notes.
  const raw = Buffer.from(JSON.stringify(body, null, 2));
  return JSON.stringify({
    payload: raw.toString('base64'),
    signature: sign(null, raw, key).toString('base64'),
  });
}

test('only supported packaged, non-portable builds have an update target', () => {
  assert.equal(updateTarget('darwin', 'arm64', true, false), 'mac-arm64');
  assert.equal(updateTarget('win32', 'x64', true, false), 'win-x64');
  assert.equal(updateTarget('darwin', 'arm64', false, false), null);
  assert.equal(updateTarget('win32', 'x64', true, true), null);
  assert.equal(updateTarget('darwin', 'x64', true, false), null);
  assert.equal(updateTarget('win32', 'arm64', true, false), null);
  assert.equal(updateTarget('linux', 'x64', true, false), null);
});

test('a signed manifest selects the requested artifact and preserves release metadata', () => {
  const text = signed(manifest);
  assert.deepEqual(verifyManifest(text, pem, 'mac-arm64', now), release);
  assert.deepEqual(verifyManifest(text, pem, 'win-x64', now), { ...metadata, artifact: win });
});

test('malformed envelopes, untrusted signatures and changes to signed bytes are rejected', () => {
  const envelope = JSON.parse(signed(manifest));
  const changed = JSON.parse(signed({ ...manifest, notes: 'Changed' }));
  for (const text of [
    '{', '{}', JSON.stringify({ payload: envelope.payload, signature: 'invalid' }),
    JSON.stringify({ ...envelope, payload: `${envelope.payload}!` }),
    signed(manifest, generateKeyPairSync('ed25519').privateKey),
    JSON.stringify({ ...envelope, payload: changed.payload }),
  ]) {
    assert.throws(() => verifyManifest(text, pem, 'mac-arm64', now));
  }
});

test('a valid signature does not excuse expired, malformed or mismatched release data', () => {
  for (const invalid of [
    { expiresAt: now - 1 }, { expiresAt: now }, { schema: 2 }, { channel: 'beta' }, { version: 'invalid' },
    { revision: 'abc' }, { revision: 'A'.repeat(40) }, { fingerprint: 'x'.repeat(64) }, { notes: 42 },
    { artifacts: { 'win-x64': win } },
  ]) {
    const text = signed({ ...manifest, ...invalid });
    assert.throws(() => verifyManifest(text, pem, 'mac-arm64', now), JSON.stringify(invalid));
  }
  for (const invalid of [
    { size: 0 }, { size: 1.5 }, { sha512: 'YWJj' }, { name: win.name },
    { name: `../${mac.name}` }, { name: 'PartyVibeIDE-0.9.0-mac-arm64.zip' },
  ]) {
    const artifacts = { ...manifest.artifacts, 'mac-arm64': { ...mac, ...invalid } };
    const text = signed({ ...manifest, artifacts });
    assert.throws(() => verifyManifest(text, pem, 'mac-arm64', now), JSON.stringify(invalid));
  }
  const artifacts = { ...manifest.artifacts, 'win-x64': { ...win, name: 'PartyVibeIDE-0.9.1-win-x64.exe' } };
  assert.throws(() => verifyManifest(signed({ ...manifest, artifacts }), pem, 'win-x64', now));
});

test('artifact verification independently checks file size and SHA-512', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-update-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, mac.name);
  writeFileSync(file, bytes);
  await verifyArtifact(file, mac);
  await assert.rejects(verifyArtifact(file, { ...mac, size: mac.size + 1 }));
  writeFileSync(file, Buffer.alloc(mac.size));
  await assert.rejects(verifyArtifact(file, mac));
});

function controller(currentVersion = '0.9.0') {
  const calls: ('latest' | 'install' | ['download', DesktopRelease] | ['verify', string, DesktopRelease])[] = [];
  const changes: DesktopUpdates['state'][] = [];
  const driver = {
    async latest() {
      calls.push('latest');
      return structuredClone(release);
    },
    async download(candidate: DesktopRelease, progress: (percent: number) => void) {
      calls.push(['download', candidate]);
      progress(37);
      progress(20);
      progress(NaN);
      progress(101);
      return 'cached-update';
    },
    async verify(file: string, candidate: DesktopRelease) {
      calls.push(['verify', file, candidate]);
    },
    blocker(): string | undefined { return undefined; },
    install() { calls.push('install'); },
  };
  const updates = new DesktopUpdates(currentVersion, driver, (state) => changes.push({ ...state }));
  return { updates, driver, calls, changes };
}

test('a missing driver keeps all update actions disabled', async () => {
  const updates = new DesktopUpdates('0.9.0', null, () => {});
  assert.equal(updates.state.phase, 'disabled');
  assert.equal((await updates.check()).phase, 'disabled');
  assert.equal((await updates.download()).phase, 'disabled');
  assert.equal((await updates.install()).phase, 'disabled');
});

test('equal and numerically older releases cannot be downloaded or installed', async () => {
  for (const current of ['0.9.1', '0.10.0']) {
    const { updates, calls } = controller(current);
    assert.equal((await updates.check()).phase, 'idle');
    await updates.download();
    await updates.install();
    assert.deepEqual(calls, ['latest']);
  }
});

test('updates require explicit actions, report progress and deduplicate busy clicks', async () => {
  const { updates, calls, changes } = controller();
  const [available] = await Promise.all([updates.check(), updates.check()]);
  assert.equal(available.phase, 'available');
  assert.equal(available.version, release.version);
  assert.equal(available.notes, release.notes);
  assert.equal(available.size, mac.size);
  assert.deepEqual(calls, ['latest']);

  calls.length = 0;
  const [ready] = await Promise.all([updates.download(), updates.download(), updates.install()]);
  assert.equal(ready.phase, 'ready');
  const progress = changes.filter((state) => state.phase === 'downloading').map((state) => state.percent);
  assert.deepEqual(progress, [0, 37, 100]);
  assert.deepEqual(calls, ['latest', ['download', release], ['verify', 'cached-update', release]]);

  calls.length = 0;
  const [installing] = await Promise.all([updates.install(), updates.install()]);
  assert.equal(installing.phase, 'installing');
  assert.deepEqual(calls, ['latest', ['verify', 'cached-update', release], 'install']);
});

test('a blocker explains why installation is deferred and preserves the ready download', async () => {
  const { updates, driver, calls } = controller();
  await updates.check();
  await updates.download();
  calls.length = 0;
  driver.blocker = () => 'Active terminal';
  const blocked = await updates.install();
  assert.equal(blocked.phase, 'ready');
  assert.match(blocked.message ?? '', /Active terminal/);
  assert.deepEqual(calls, []);
  driver.blocker = () => undefined;
  assert.equal((await updates.install()).phase, 'installing');
  assert.deepEqual(calls, ['latest', ['verify', 'cached-update', release], 'install']);
});

test('a blocker appearing during the final verification still prevents installation', async () => {
  const { updates, driver, calls } = controller();
  await updates.check();
  await updates.download();
  driver.verify = async () => { driver.blocker = () => 'Active task'; };
  const blocked = await updates.install();
  assert.equal(blocked.phase, 'ready');
  assert.equal(blocked.message, 'Active task');
  assert.ok(!calls.includes('install'));
});

test('failed download verification never exposes ready or permits installation', async () => {
  const { updates, driver, calls, changes } = controller();
  await updates.check();
  driver.verify = async () => { throw new Error('Bad digest'); };
  assert.equal((await updates.download()).phase, 'error');
  await updates.install();
  assert.ok(!changes.some((state) => state.phase === 'ready'));
  assert.ok(!calls.includes('install'));
});

for (const reason of ['withdrawn', 'replaced', 'corrupted'] as const) {
  test(`a ${reason} release cannot be installed after reaching ready`, async () => {
    const { updates, driver, calls } = controller();
    await updates.check();
    assert.equal((await updates.download()).phase, 'ready');
    if (reason === 'withdrawn') {
      driver.latest = async () => { throw new Error('Release withdrawn'); };
    } else if (reason === 'replaced') {
      const sha512 = createHash('sha512').update(Buffer.alloc(mac.size)).digest('base64');
      driver.latest = async () => ({ ...release, artifact: { ...mac, sha512 } });
    } else {
      driver.verify = async () => { throw new Error('File changed'); };
    }
    assert.equal((await updates.install()).phase, 'error');
    await updates.install();
    assert.ok(!calls.includes('install'));
  });
}
