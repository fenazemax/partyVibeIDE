import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { desktopFingerprint } from '../../../ops/desktop-dispatch.mjs';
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

function releaseCli(t: TestContext) {
  const home = temporaryDirectory(t);
  const root = join(import.meta.dirname, '../../..');
  const cwd = join(home, 'source');
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  // Only local Git objects, no working files, remote requests or inherited release settings.
  execFileSync('git', ['clone', '--quiet', '--local', '--shared', '--no-checkout', root, cwd], { env });
  const git = (...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  const revision = git('rev-parse', 'HEAD');
  const fingerprint = desktopFingerprint(cwd, revision);
  const pkg = JSON.parse(git('show', 'HEAD:apps/desktop/package.json'));
  const run = (command: string, variables: Record<string, string>) =>
    spawnSync(process.execPath, [join(root, 'ops/desktop-release.mjs'), command], {
      cwd, encoding: 'utf8', env: { ...env, ...variables },
    });
  return { home, cwd, revision, fingerprint, packageVersion: pkg.version, run };
}

const publicVariables = { UPDATE_ORIGIN: origin, UPDATE_PUBLIC_KEY: publicKey, WINDOWS_PUBLISHER: settings.publisher };
const invalidVariables = {
  UPDATE_ORIGIN: 'not-a-url-redaction-marker', UPDATE_PUBLIC_KEY: privateKey, WINDOWS_PUBLISHER: 'redaction-marker',
};

function assertPublicIssues(output: string) {
  for (const name of Object.keys(publicVariables)) assert.ok(output.includes(name), name);
  assert.doesNotMatch(output, /redaction-marker|BEGIN PRIVATE KEY/);
  assert.ok(!output.includes(privateKey.split('\n')[1]));
}

test('preflight reports tracked inputs and redacted configuration issues without a dispatch or checkout', t => {
  const { home, cwd, revision, fingerprint, packageVersion, run } = releaseCli(t);
  const missing = run('preflight', {});
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /Signed release blocked/);
  assertPublicIssues(missing.stdout);

  const summary = join(home, 'summary.md');
  writeFileSync(summary, 'Prior step\n');
  const blocked = run('preflight', { ...invalidVariables, GITHUB_STEP_SUMMARY: summary });
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.match(blocked.stdout, /Signed release blocked/);
  assertPublicIssues(blocked.stdout + blocked.stderr);
  for (const value of [revision, fingerprint, packageVersion]) assert.ok(blocked.stdout.includes(`\`${value}\``));
  assert.equal(readFileSync(summary, 'utf8').trimEnd(), `Prior step\n${blocked.stdout.trimEnd()}`);

  const ready = run('preflight', publicVariables);
  assert.equal(ready.status, 0, ready.stderr);
  assert.match(ready.stdout, /passed local format checks/);
  assert.doesNotMatch(ready.stdout, /Signed release blocked/);
  assert.deepEqual(readdirSync(cwd), ['.git']);
});

test('signed checks require a dispatch and reject invalid public settings without echoing them', t => {
  const { revision, fingerprint, run } = releaseCli(t);
  const dispatch = {
    GITHUB_REPOSITORY: 'fenazemax/partyVibeIDE', GITHUB_REF: 'refs/heads/master',
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_SHA: revision,
    REVISION: revision, FINGERPRINT: fingerprint, VERSION: '65535.65535.65535',
  };
  const push = run('check', { ...dispatch, ...publicVariables, GITHUB_EVENT_NAME: 'push' });
  assert.equal(push.status, 1);
  assert.match(push.stderr, /workflow dispatch/);
  const invalid = run('check', { ...dispatch, ...invalidVariables });
  assert.equal(invalid.status, 1);
  assertPublicIssues(invalid.stdout + invalid.stderr);
  const valid = run('check', { ...dispatch, ...publicVariables });
  assert.equal(valid.status, 0, valid.stderr);
  const unsigned = run('prepare', { ...dispatch, ...publicVariables });
  assert.equal(unsigned.status, 1);
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    assert.match(unsigned.stderr, /CSC_LINK.*CSC_KEY_PASSWORD.*APPLE_ID.*APPLE_APP_SPECIFIC_PASSWORD.*APPLE_TEAM_ID/);
  } else if (process.platform === 'win32' && process.arch === 'x64') {
    assert.match(unsigned.stderr, /CSC_LINK.*CSC_KEY_PASSWORD/);
    assert.doesNotMatch(unsigned.stderr, /APPLE_ID/);
  } else {
    assert.match(unsigned.stderr, /native mac-arm64 or win-x64/);
  }
});

test('prepareBuild validates settings before writing and configures both signed packages', async t => {
  const dir = temporaryDirectory(t);
  const pkg = { name: 'desktop', version: previous };
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  await assert.rejects(prepareBuild(dir, previous, settings), /version/);
  for (const [invalid, issue] of [
    [{ origin: 'http://127.0.0.1' }, /UPDATE_ORIGIN/],
    [{ publicKey: 'invalid' }, /UPDATE_PUBLIC_KEY/],
    [{ publicKey: privateKey }, /UPDATE_PUBLIC_KEY/],
    [{ publicKey: publicKey + privateKey }, /UPDATE_PUBLIC_KEY/],
    [{ publicKey: publicKey.replaceAll('\n', '\\n') }, /UPDATE_PUBLIC_KEY/],
    [{ publisher: ' ' }, /WINDOWS_PUBLISHER/],
    [{ publisher: 'Test Publisher' }, /WINDOWS_PUBLISHER/],
    [{ publisher: 'CN=Test\nPublisher' }, /WINDOWS_PUBLISHER/],
  ] as const) {
    await assert.rejects(prepareBuild(dir, version, { ...settings, ...invalid }), issue);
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
  assert.equal(builder.dmg.sign, true);
  assert.equal(builder.win.signtoolOptions.publisherName, settings.publisher);
  assert.deepEqual(builder.win.signtoolOptions.signingHashAlgorithms, ['sha256']);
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
      return new Response(body, { headers: store.etag ? { etag: store.etag } : {} });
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

test('invalid promotion secrets are reported by name before contacting storage, including renewal', async t => {
  const { publish, options, calls } = fixture(t);
  options.privateKey = ' ';
  options.token = 'invalid redaction-marker';
  await assert.rejects(publish(), (error: Error) => {
    assert.match(error.message, /UPDATE_PRIVATE_KEY.*UPDATE_UPLOAD_TOKEN/);
    assert.doesNotMatch(error.message, /redaction-marker/);
    return true;
  });
  options.token = 'fixture';
  options.privateKey = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  for (const renew of [false, true]) {
    options.renew = renew;
    await assert.rejects(publish(), /UPDATE_PRIVATE_KEY.*matching UPDATE_PUBLIC_KEY/);
  }
  assert.deepEqual(calls, []);
});

test('a missing target fails before contacting storage', async t => {
  const { publish, options, calls } = fixture(t);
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

test('even a byte-identical stable read-back needs a strong ETag before declaring success', async t => {
  for (const etag of ['', 'W/"weak"']) {
    const { publish, store, calls } = fixture(t);
    store.etag = etag;
    await assert.rejects(publish(), /read-back failed.*strong stable ETag.*reconcile/);
    assert.deepEqual(calls.slice(-2), [`PUT ${channel}`, `GET ${channel}`]);
    assert.equal(calls.filter(call => call === `PUT ${channel}`).length, 1);
  }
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
