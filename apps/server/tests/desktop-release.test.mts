import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { prepareBuild, promoteRelease } from '../../../ops/desktop-release.mjs';
import { verifyManifest } from '../../desktop/src/main/update-manifest.ts';

const origin = 'https://127.0.0.1';
const channel = `${origin}/stable.json`;
const version = '0.10.0';
const previous = '0.9.9';
const release = { revision: 'a'.repeat(40), fingerprint: 'b'.repeat(64), notes: 'Desktop fixes ✓' };
const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const settings = { origin, publicKey, publisher: 'CN=Test Publisher' };

function names(v: string) {
  return {
    'mac-arm64': `PartyVibeIDE-${v}-mac-arm64.zip`,
    'win-x64': `PartyVibeIDE-${v}-win-x64-setup.exe`,
    dmg: `PartyVibeIDE-${v}-mac-arm64.dmg`,
    portable: `PartyVibeIDE-${v}-win-x64-portable.exe`,
  };
}
const files = names(version);
const url = (name: string) => `${origin}/v${version}/${name}`;
const bytes = (name: string) => Buffer.concat([Buffer.from([0, 255]), Buffer.from(name)]);

function temporaryDirectory(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('prepareBuild validates settings before writing and configures both signed packages', async t => {
  const dir = temporaryDirectory(t);
  const pkg = { name: 'desktop', version: previous };
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  await assert.rejects(prepareBuild(dir, previous, settings), /version/);
  for (const invalid of [{ origin: 'http://127.0.0.1' }, { publicKey: 'invalid' }, { publisher: ' ' }]) {
    await assert.rejects(prepareBuild(dir, version, { ...settings, ...invalid }));
  }
  assert.deepEqual(readdirSync(dir), ['package.json']);
  assert.deepEqual(read('package.json'), pkg);

  await prepareBuild(dir, version, settings);
  assert.deepEqual(read('package.json'), { ...pkg, version, partyvibeUpdate: settings });
  const builder = read('electron-builder.update.json');
  assert.equal(builder.extends, './electron-builder.yml');
  assert.equal(builder.forceCodeSigning, true);
  assert.deepEqual(builder.publish, { provider: 'generic', url: `${origin}/v${version}/` });
  assert.deepEqual(builder.mac, { target: ['dmg', 'zip'], notarize: true });
  assert.equal(builder.win.signtoolOptions.publisherName, settings.publisher);
});

function fixture(t: TestContext) {
  const directory = temporaryDirectory(t);
  for (const v of [previous, version]) {
    for (const name of Object.values(names(v))) writeFileSync(join(directory, name), bytes(name));
  }
  const options = { directory, origin, publicKey, privateKey, token: 'fixture', renew: false, assertCurrent() {} };
  const objects = new Map<string, ArrayBuffer>();
  const calls: string[] = [];
  const store = { etag: '"stable-1"', failPut: '', corruptGet: '' };
  const request: typeof fetch = async (input, init = {}) => {
    const path = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init.headers);
    const existing = objects.get(path);
    calls.push(`${init.method ?? 'GET'} ${path}`);
    assert.equal(init.redirect, 'error');
    if (!init.method || init.method === 'GET') {
      assert.equal(headers.has('authorization'), false);
      if (!existing) return new Response(null, { status: 404 });
      const body = path === store.corruptGet ? new ArrayBuffer(existing.byteLength) : existing;
      return new Response(body, { headers: { etag: store.etag } });
    }
    // Drain the real file stream even for failed and duplicate PUTs.
    const body = await new Response(init.body).arrayBuffer();
    assert.equal(init.method, 'PUT');
    assert.equal(headers.get('authorization'), 'Bearer fixture');
    const replace = path === channel && existing !== undefined;
    assert.equal(headers.get('if-match'), replace ? store.etag : null);
    assert.equal(headers.get('if-none-match'), replace ? null : '*');
    if (path === store.failPut) return new Response(null, { status: path === channel ? 412 : 503 });
    if (existing && !replace) return new Response(null, { status: 412 });
    objects.set(path, body);
    return new Response(null, { status: 201 });
  };
  const publish = (v = version) => promoteRelease({ ...release, version: v }, options, request);
  return { publish, options, objects, calls, store };
}

test('promotion verifies all public packages before publishing a desktop-readable stable manifest last', async t => {
  const { publish, objects, calls } = fixture(t);
  const manifest = await publish();
  assert.equal(Buffer.from(objects.get(channel)!).toString(), manifest);
  assert.equal(calls[0], `GET ${channel}`);
  assert.deepEqual(calls.slice(-2), [`PUT ${channel}`, `GET ${channel}`]);
  const artifacts = JSON.parse(Buffer.from(JSON.parse(manifest).payload, 'base64').toString()).artifacts;
  for (const [target, name] of Object.entries(files)) {
    const data = bytes(name);
    const artifact = { name, size: data.length, sha512: createHash('sha512').update(data).digest('base64') };
    assert.deepEqual(Buffer.from(objects.get(url(name))!), data);
    assert.ok(calls.slice(1, -2).includes(`GET ${url(name)}`));
    assert.deepEqual(artifacts[target], artifact);
    if (target === 'mac-arm64' || target === 'win-x64') {
      assert.deepEqual(verifyManifest(manifest, publicKey, target, Date.now()), { ...release, version, artifact });
    }
  }
  assert.equal(calls.length, 2 * Object.keys(files).length + 3);
});

test('a missing target or mismatched signing key fails before contacting storage', async t => {
  const { publish, options, calls } = fixture(t);
  options.privateKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  await assert.rejects(publish(), /signature/i);
  options.privateKey = privateKey;
  rmSync(join(options.directory, files['win-x64']));
  await assert.rejects(publish(), { code: 'ENOENT' });
  assert.deepEqual(calls, []);
});

test('a failed Windows upload leaves no channel; retry reuses only identical immutable bytes', async t => {
  const { publish, options, objects, calls, store } = fixture(t);
  const mac = files['mac-arm64'];
  store.failPut = url(files['win-x64']);
  await assert.rejects(publish(), /Upload failed.*win-x64/);
  const first = objects.get(url(mac));
  assert.ok(first);
  assert.equal(objects.has(store.failPut), false);

  store.failPut = '';
  writeFileSync(join(options.directory, mac), Buffer.alloc(first.byteLength));
  await assert.rejects(publish(), /Public read failed.*mac-arm64/);
  assert.ok(!calls.includes(`PUT ${channel}`));
  writeFileSync(join(options.directory, mac), bytes(mac));
  await publish();
  assert.equal(objects.get(url(mac)), first);
  assert.ok(objects.has(channel));
});

test('a changed master after uploads prevents promotion', async t => {
  const { publish, options, calls, objects } = fixture(t);
  let checks = 0;
  options.assertCurrent = () => {
    if (++checks === 2) throw new Error('Master changed');
  };
  await assert.rejects(publish(), /Master changed/);
  assert.equal(objects.size, 4);
  assert.ok(!calls.includes(`PUT ${channel}`));
});

test('corrupt public bytes of the right length block promotion', async t => {
  const { publish, store, calls } = fixture(t);
  store.corruptGet = url(files['win-x64']);
  await assert.rejects(publish(), /Public read failed.*win-x64/);
  assert.ok(!calls.includes(`PUT ${channel}`));
});

test('a corrupt stable read-back reports an uncertain publication without writing twice', async t => {
  const { publish, store, calls } = fixture(t);
  store.corruptGet = channel;
  await assert.rejects(publish(), /read-back failed/);
  assert.equal(calls.filter(call => call === `PUT ${channel}`).length, 1);
});

test('replacing stable requires a strong ETag and never retries a lost conditional write unconditionally', async t => {
  const { publish, store, objects, calls } = fixture(t);
  await publish(previous);
  const original = objects.get(channel);
  calls.length = 0;
  for (const etag of ['', 'W/"weak"']) {
    store.etag = etag;
    await assert.rejects(publish(), /strong stable ETag/);
  }
  assert.deepEqual(calls, [`GET ${channel}`, `GET ${channel}`]);
  store.etag = '"stable-2"';
  store.failPut = channel;
  await assert.rejects(publish(), /Channel changed/);
  assert.equal(objects.get(channel), original);
  assert.equal(calls.filter(call => call === `PUT ${channel}`).length, 1);
  store.failPut = '';
  await publish();
  assert.notEqual(objects.get(channel), original);
});

test('equal and stale versions are rejected before any package writes', async t => {
  const { publish, calls } = fixture(t);
  await publish();
  calls.length = 0;
  await assert.rejects(publish(), /stale/);
  await assert.rejects(publish(previous), /stale/);
  assert.deepEqual(calls, [`GET ${channel}`, `GET ${channel}`]);
});

test('renewal rechecks public bytes, changes only the signed expiry and never replaces an artifact', async t => {
  const { publish, options, calls, store } = fixture(t);
  const body = (text: string) => JSON.parse(Buffer.from(JSON.parse(text).payload, 'base64').toString());
  const first = body(await publish());
  options.renew = true;
  calls.length = 0;
  await assert.rejects(publish(previous), /does not match/);
  store.corruptGet = url(files.portable);
  await assert.rejects(publish(), /Public read failed/);
  assert.ok(!calls.some(call => call.startsWith('PUT ')));
  store.corruptGet = '';
  const renewed = body(await publish());
  assert.deepEqual(calls.filter(call => call.startsWith('PUT ')), [`PUT ${channel}`]);
  assert.deepEqual(renewed, { ...first, expiresAt: renewed.expiresAt });
  assert.ok(renewed.expiresAt >= first.expiresAt);
});
