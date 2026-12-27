import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { desktopFingerprint, runDesktopDispatch } from '../../../ops/desktop-dispatch.mjs';

const origin = 'https://github.com/fenazemax/partyVibeIDE.git';
const api = 'https://api.github.com/repos/fenazemax/partyVibeIDE';
const token = 'fake-token-for-local-tests';
const source = 'apps/desktop/src/main/index.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'desktop dispatch '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const checkoutPath = join(root, 'source');
  const stateDir = join(root, 'state');
  const ledger = join(stateDir, 'desktop-dispatch.json');
  mkdirSync(checkoutPath);
  mkdirSync(stateDir, { mode: 0o700 });
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: checkoutPath, encoding: 'utf8', stdio: 'pipe',
    env: {
      PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  }).trim();
  git('init', '-b', 'master');
  // No fetch/push: manufacture the remote tracking ref locally.
  git('remote', 'add', 'origin', origin);
  function write(path: string, content: string) {
    const file = join(checkoutPath, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  function commit(files?: Record<string, string>) {
    if (files) {
      for (const [path, content] of Object.entries(files)) write(path, content);
      git('add', '-Af', '.');
    }
    git('commit', '-m', 'fixture');
    git('update-ref', 'refs/remotes/origin/master', 'HEAD');
    return git('rev-parse', 'HEAD');
  }
  const initial = commit({ 'apps/desktop/package.json': '{"version":"0.9.9"}', [source]: 'one' });
  const calls: { url: string, init: RequestInit }[] = [];
  const responses: (Response | Error | (() => Response))[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const response = responses.shift();
    if (!response) throw new Error('Unexpected network request');
    if (response instanceof Error) throw response;
    return typeof response === 'function' ? response() : response;
  };
  const options = { checkoutPath, stateDir, token, fetchImpl };
  return {
    ...options, initial, ledger, git, write, commit, calls, responses,
    read: () => JSON.parse(readFileSync(ledger, 'utf8')),
    run: (...argv: string[]) => runDesktopDispatch({ ...options, argv }),
    hash: (revision: string) => desktopFingerprint(checkoutPath, revision),
    accept: () => responses.push(Response.json([]), new Response(null, { status: 204 })),
  };
}

test('fingerprint uses committed paths, modes and objects, including packaging, patches and shared inputs', t => {
  const f = fixture(t);
  const initial = f.hash(f.initial);
  assert.match(initial, /^[a-f0-9]{64}$/);
  f.write(source, 'uncommitted');
  assert.equal(f.hash(f.initial), initial);
  f.write(source, 'one');
  let head = f.commit({
    'README.md': '', 'apps/server/src/index.ts': '', 'apps/desktop/tests/smoke.cjs': '',
    'apps/desktop/tsconfig.web.tsbuildinfo': '', 'apps/desktop/out/index.js': '',
    'apps/desktop/docs/usage.html': '', 'packages/shared/src/index.spec.ts': '',
    'packages/agent-adapters/src/__tests__/fixture.ts': '', 'packages/shared/dist/main.js': '',
    'apps/tui/target/debug/partyvibe-tui': '', 'apps/tui/tests/render.rs': '', 'apps/tui/src/tests.rs': '',
  });
  assert.equal(f.hash(head), initial);
  for (const path of [
    'packages/shared/src/index.ts', 'packages/agent-adapters/src/index.ts', 'pnpm-lock.yaml',
    'pnpm-workspace.yaml', 'patches/pty.patch', 'package.json', 'tsconfig.base.json',
    'apps/desktop/electron-builder.yml', 'apps/desktop/build/icon.icns',
    'apps/tui/src/main.rs', 'apps/tui/Cargo.toml', 'apps/tui/Cargo.lock',
    'ops/desktop-release.mjs', '.github/workflows/desktop-update.yml', '.github/workflows/release.yml',
  ]) {
    const next = f.commit({ [path]: 'new' });
    assert.notEqual(f.hash(next), f.hash(head), path);
    head = next;
  }
  f.git('update-index', '--chmod=+x', source);
  const executable = f.commit();
  assert.notEqual(f.hash(executable), f.hash(head));
  renameSync(join(f.checkoutPath, source), join(f.checkoutPath, 'apps/desktop/src/main/new name.ts'));
  const renamed = f.commit({});
  assert.notEqual(f.hash(renamed), f.hash(head));
  f.git('rm', 'apps/desktop/src/main/new name.ts');
  const deleted = f.commit();
  assert.notEqual(f.hash(deleted), f.hash(renamed));
  f.git('checkout', '--detach', f.initial);
  assert.equal(f.hash(f.initial), initial);
  assert.throws(() => f.hash('HEAD'), /full commit SHA/);
});

test('no implicit opt-in, network or state changes on dry run, invalid checkout or missing credentials', async t => {
  const f = fixture(t);
  await assert.rejects(f.run(), /--dispatch/);
  const dry = await f.run('--dry-run');
  assert.equal(dry.plan, 'dispatch');
  assert.equal(dry.revision, f.initial);
  assert.equal(dry.fingerprint, f.hash(f.initial));
  const argv = ['--dispatch'];
  await assert.rejects(runDesktopDispatch({ ...f, argv, token: '' }), /GH_TOKEN/);
  await assert.rejects(runDesktopDispatch({ ...f, argv, stateDir: f.checkoutPath }), /outside/);
  f.git('checkout', '-b', 'other');
  await assert.rejects(f.run('--dispatch'), /master/);
  f.git('checkout', '--detach');
  await assert.rejects(f.run('--dispatch'));
  f.git('checkout', 'master');
  f.git('remote', 'set-url', 'origin', 'https://example.invalid/fork');
  await assert.rejects(f.run('--dispatch'), /official/);
  f.git('remote', 'set-url', 'origin', origin);
  f.commit({ [source]: 'two' });
  f.git('update-ref', 'refs/remotes/origin/master', f.initial);
  await assert.rejects(f.run('--dispatch'), /origin\/master/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(readdirSync(f.stateDir), []);
});

test('deployment sync mirrors only validated refs without checking out or executing desktop code',
  { skip: process.platform === 'win32' }, async t => {
    const f = fixture(t);
    const root = dirname(f.checkoutPath);
    const checkoutPath = join(root, 'desktop/source');
    mkdirSync(checkoutPath, { recursive: true });
    const syncScript = readFileSync(new URL('../../../ops/partyvibe-desktop-sync', import.meta.url), 'utf8')
      .replace('base=/opt/partyvibe-deploy', 'base="$PWD"');
    assert.ok(!syncScript.includes('/opt/partyvibe-deploy'));
    const sync = (revision: string) => execFileSync('bash', ['-s', '--', revision], {
      cwd: root, input: syncScript, stdio: 'pipe', env: { HOME: root, GIT_CONFIG_NOSYSTEM: '1' },
    });
    const inspect = () => runDesktopDispatch({ ...f, checkoutPath, argv: ['--dry-run'] });
    assert.throws(() => sync(f.initial)); // Wrong deployment origin.
    f.git('remote', 'set-url', 'origin', 'git@github.com:fenazemax/partyVibeIDE.git');
    sync(f.initial);
    sync(f.initial);
    assert.equal((await inspect()).fingerprint, f.hash(f.initial));
    assert.deepEqual(readdirSync(checkoutPath), ['.git']);
    const next = f.commit({ [source]: 'two' });
    assert.throws(() => sync(f.initial));
    assert.equal((await inspect()).revision, f.initial);
    sync(next);
    assert.equal((await inspect()).fingerprint, f.hash(next));
    assert.deepEqual(readdirSync(checkoutPath), ['.git']);
    assert.equal(f.calls.length, 0);
  });

test('unsigned production watcher checks all platform assets and source without credentials or reservations', async t => {
  const f = fixture(t);
  const assets = ['mac-arm64.dmg', 'win-x64-setup.exe', 'win-x64-portable.exe']
    .map(suffix => ({ name: `PartyVibeIDE-0.9.9-${suffix}`, state: 'uploaded', size: 123 }));
  const release = { tag_name: 'v0.9.9', draft: false, prerelease: false, target_commitish: f.initial,
    assets: [...assets, { name: 'SHA256SUMS.txt', state: 'uploaded', size: 512 }] };
  async function watch(body = release) {
    f.responses.push(Response.json(body));
    return runDesktopDispatch({ ...f, stateDir: undefined, argv: ['--watch-unsigned'] });
  }
  assert.equal((await watch()).status, 'published');
  assert.equal((await watch({ ...release, target_commitish: 'master' })).reason, 'no release commit SHA');
  assert.equal((await watch({ ...release, assets: assets.slice(1) })).reason, 'incomplete production assets');
  f.commit({ 'README.md': 'documentation only' });
  assert.equal((await watch()).status, 'published');
  f.commit({ [source]: 'changed' });
  assert.equal((await watch()).reason, 'desktop inputs changed');
  for (const { url, init } of f.calls) {
    assert.equal(url, `${api}/releases/latest`);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).has('authorization'), false);
  }
  assert.deepEqual(readdirSync(f.stateDir), []);
});

test('unconfigured service reports a local plan from a no-checkout mirror without reserving or contacting either origin', async t => {
  const f = fixture(t);
  // The read-only mirror has Git objects and refs, not a checked-out package or index.
  rmSync(join(f.checkoutPath, 'apps'), { recursive: true });
  rmSync(join(f.checkoutPath, '.git/index'));
  const argv = ['--service'];
  const origin = 'https://updates.example.org';
  const publicKey = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString();
  for (const [credentials, missing] of [
    [{ token: undefined }, ['GH_TOKEN', 'UPDATE_ORIGIN', 'UPDATE_PUBLIC_KEY']],
    [{ token: ' ', channel: { origin, publicKey } }, ['GH_TOKEN']],
    [{ token }, ['UPDATE_ORIGIN', 'UPDATE_PUBLIC_KEY']],
    [{ token, channel: { origin: '', publicKey } }, ['UPDATE_ORIGIN']],
    [{ token, channel: { origin, publicKey: '\n' } }, ['UPDATE_PUBLIC_KEY']],
  ] as const) {
    const result = await runDesktopDispatch({ ...f, argv, ...credentials });
    assert.equal(result.status, 'configuration required');
    assert.deepEqual(result.missing, missing);
    assert.equal(result.action, 'dry-run');
    assert.equal(result.plan, 'dispatch');
    assert.equal(result.revision, f.initial);
    assert.equal(result.fingerprint, f.hash(f.initial));
    assert.ok(!JSON.stringify(result).includes(token));
  }
  assert.equal(f.calls.length, 0);
  assert.deepEqual(readdirSync(f.stateDir), []);
});

test('service checks channel configuration before bootstrap and polls pending builds without sending ledger fields', async t => {
  const f = fixture(t);
  const channel = {
    origin: 'https://updates.example.org',
    publicKey: generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString(),
  };
  const poll = (settings = channel) => runDesktopDispatch({ ...f, argv: ['--service'], channel: settings });
  await assert.rejects(poll({ ...channel, publicKey: 'invalid' }), /Ed25519/);
  await assert.rejects(poll({ ...channel, origin: 'http://updates.example.org' }), /HTTPS/);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(readdirSync(f.stateDir), []);

  f.responses.push(new Response(null, { status: 404 }), Response.json([]), Response.json({ workflow_run_id: 123 }));
  assert.equal((await poll()).action, 'dispatched');
  assert.equal(f.calls[0].url, `${channel.origin}/stable.json`);
  assert.equal(new Headers(f.calls[0].init.headers).has('authorization'), false);
  assert.deepEqual(JSON.parse(String(f.calls[2].init.body)), {
    ref: 'master', inputs: { revision: f.initial, fingerprint: f.hash(f.initial), version: '0.9.10' },
  });
  const reserved = f.read();
  assert.equal(reserved.pending.runId, 123);
  assert.equal(reserved.pending.status, 'dispatched');
  f.responses.push(new Response(null, { status: 404 }));
  assert.equal((await poll()).action, 'pending');
  assert.equal(f.calls.length, 4);
  assert.equal(f.calls[3].url, `${channel.origin}/stable.json`);
  assert.equal((await f.run('--service')).plan, 'pending');
  assert.equal(f.calls.length, 4);
  f.responses.push(Response.json({ payload: 'e30=', signature: Buffer.alloc(64).toString('base64') }));
  await assert.rejects(poll(), /signature/);
  assert.equal(f.calls.length, 5);
  assert.deepEqual(f.read(), reserved);
});

test('paginated release maximum, write-ahead reservation, exact dispatch and publication acknowledgement', async t => {
  const f = fixture(t);
  const inputs = { revision: f.initial, version: '0.10.11', fingerprint: f.hash(f.initial) };
  let beforePost: ReturnType<typeof f.read>;
  f.responses.push(
    Response.json(Array(100).fill({ tag_name: 'v0.9.99', draft: false })),
    Response.json([{ tag_name: 'v1.0.0', draft: true }, { tag_name: 'v0.10.10', draft: false }]),
    () => {
      beforePost = f.read();
      return Response.json({ workflow_run_id: 123 });
    },
  );
  const first = f.run('--dispatch');
  await assert.rejects(f.run('--dispatch'), /EEXIST/);
  await first;
  assert.equal(beforePost.pending.status, 'sending');
  assert.equal(beforePost.highWater, inputs.version);
  assert.deepEqual(f.calls.map(c => c.url), [
    `${api}/releases?per_page=100&page=1`, `${api}/releases?per_page=100&page=2`,
    `${api}/actions/workflows/desktop-update.yml/dispatches`,
  ]);
  for (const { init } of f.calls) {
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('Authorization'), `Bearer ${token}`);
  }
  assert.equal(f.calls[2].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(f.calls[2].init.body)), { ref: 'master', inputs });
  assert.equal(f.read().published, null);
  assert.equal(f.read().pending.runId, 123);
  assert.ok(!readFileSync(f.ledger, 'utf8').includes(token));
  const newer = f.commit({ 'apps/server/src/index.ts': 'relay only' });
  assert.equal((await f.run('--dispatch')).action, 'pending');
  await assert.rejects(f.run('--ack-published', inputs.version, newer), /current pending/);
  await assert.rejects(f.run('--ack-published', '1.1.1', f.initial), /current pending/);
  await f.run('--ack-published', inputs.version, f.initial);
  await f.run('--ack-published', inputs.version, f.initial);
  assert.deepEqual(f.read().published, { ...inputs, runId: 123 });
  assert.equal(f.read().pending, null);
  assert.equal((await f.run('--dispatch')).action, 'unchanged');
  assert.equal(f.calls.length, 3);
});

test('missed pulls, newer candidates and a revert invalidate older acknowledgements without version reuse', async t => {
  const f = fixture(t);
  f.accept();
  await f.run('--dispatch');
  await f.run('--ack-published', '0.9.10', f.initial);
  const older = f.commit({ [source]: 'two' });
  f.accept();
  await f.run('--dispatch');
  f.commit({ [source]: 'three' });
  const latest = f.commit({ 'apps/server/src/index.ts': 'relay vetoed' });
  f.accept();
  await f.run('--dispatch');
  assert.equal(f.read().pending.revision, latest);
  assert.equal(f.read().pending.version, '0.9.12');
  await assert.rejects(f.run('--ack-published', '0.9.11', older), /current pending/);
  await assert.rejects(f.run('--retry', '0.9.11', older), /current pending/);
  f.commit({ [source]: 'one' });
  assert.equal((await f.run('--dispatch')).action, 'unchanged');
  assert.equal(f.read().pending, null);
  await assert.rejects(f.run('--ack-published', '0.9.12', latest), /current pending/);
  f.commit({ [source]: 'two' });
  f.accept();
  await f.run('--dispatch');
  assert.equal(f.read().pending.version, '0.9.13');
  assert.equal(f.read().published.revision, f.initial);
  assert.equal(f.calls.length, 8);
});

test('rejections retry a bounded number of times; lost responses require explicit reconciliation', async t => {
  const f = fixture(t);
  f.responses.push(new Response(null, { status: 503 }));
  await assert.rejects(f.run('--dispatch'), /release lookup/);
  assert.deepEqual(readdirSync(f.stateDir), []);
  for (let i = 1; i <= 3; i++) {
    f.responses.push(Response.json([]), new Response(token, { status: 422 }));
    await assert.rejects(f.run('--dispatch'), /HTTP 422/);
    assert.equal(f.read().pending.version, '0.9.10');
    assert.equal(f.read().pending.attempts, i);
    assert.equal(f.read().published, null);
  }
  await assert.rejects(f.run('--dispatch'), /explicit/);
  assert.equal(f.calls.length, 7);
  f.responses.push(Response.json([]), new Error(token));
  await assert.rejects(f.run('--retry', '0.9.10', f.initial), /Unconfirmed/);
  assert.equal(f.read().pending.status, 'unknown');
  assert.ok(!readFileSync(f.ledger, 'utf8').includes(token));
  await assert.rejects(f.run('--dispatch'), /explicit/);
  assert.equal(f.calls.length, 9);
  f.accept();
  await f.run('--retry', '0.9.10', f.initial);
  assert.equal(f.read().pending.status, 'dispatched');
  assert.equal(f.read().pending.version, '0.9.11');
  f.accept();
  await f.run('--retry', '0.9.11', f.initial);
  assert.equal(f.read().pending.version, '0.9.12');
  f.responses.push(Response.json([{ tag_name: 'v0.9.12', draft: false }]));
  await assert.rejects(f.run('--retry', '0.9.12', f.initial), /reconcile/);
  await f.run('--ack-published', '0.9.12', f.initial);
  assert.equal(f.read().published.version, '0.9.12');
});

test('an explicit retry after a docs-only pull pins current master and retires the previous version', async t => {
  const f = fixture(t);
  f.responses.push(Response.json([{ tag_name: 'v0.10.65535', draft: false }]), new Response(null, { status: 204 }));
  await f.run('--dispatch');
  assert.equal(f.read().pending.version, '0.11.0');
  const latest = f.commit({ 'README.md': 'changed' });
  assert.equal((await f.run('--dispatch')).action, 'pending');
  assert.equal(f.calls.length, 2);
  f.accept();
  await f.run('--retry', '0.11.0', f.initial);
  assert.equal(f.read().pending.revision, latest);
  assert.equal(f.read().pending.version, '0.11.1');
  await assert.rejects(f.run('--ack-published', '0.11.0', f.initial), /current pending/);
});

test('corrupt state or a moving upstream fails closed before posting', async t => {
  const f = fixture(t);
  writeFileSync(f.ledger, '{}');
  await assert.rejects(f.run('--dispatch'), /Invalid desktop ledger/);
  assert.equal(readFileSync(f.ledger, 'utf8'), '{}');
  rmSync(f.ledger);
  f.responses.push(() => {
    f.commit({ [source]: 'moved' });
    return Response.json([]);
  });
  await assert.rejects(f.run('--dispatch'), /master moved/);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(readdirSync(f.stateDir), []);
});

test('a signed public channel reconciles a missed publication before handling a revert', async t => {
  const f = fixture(t);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const channel = { origin: 'https://updates.example.org', publicKey: publicKey.export({ format: 'pem', type: 'spki' }).toString() };
  const poll = () => runDesktopDispatch({ ...f, argv: ['--dispatch'], channel });
  const current = () => {
    const { version, fingerprint, revision } = f.read().pending;
    const file = { size: 10, sha512: Buffer.alloc(64).toString('base64') };
    const payload = Buffer.from(JSON.stringify({
      schema: 1, channel: 'stable', version, fingerprint, revision, notes: '', expiresAt: Date.now() + 60_000,
      artifacts: {
        'mac-arm64': { ...file, name: `PartyVibeIDE-${version}-mac-arm64.zip` },
        'win-x64': { ...file, name: `PartyVibeIDE-${version}-win-x64-setup.exe` },
      },
    }));
    return Response.json({ payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') });
  };
  f.responses.push(new Response(null, { status: 404 }));
  f.accept();
  await poll();
  assert.equal(f.calls[0].url, `${channel.origin}/stable.json`);
  assert.equal(new Headers(f.calls[0].init.headers).has('authorization'), false);
  assert.equal(f.calls[0].init.redirect, 'error');
  const first = current();
  f.responses.push(first.clone());
  assert.equal((await poll()).action, 'unchanged');
  assert.equal(f.read().published.version, '0.9.10');
  f.commit({ [source]: 'two' });
  f.responses.push(first.clone());
  f.accept();
  await poll();
  const second = current();
  f.commit({ [source]: 'one' });
  f.responses.push(second);
  f.accept();
  await poll();
  assert.equal(f.read().published.version, '0.9.11');
  assert.equal(f.read().pending.version, '0.9.12');
  f.responses.push(first);
  await assert.rejects(poll(), /regressed/);
  assert.equal(f.read().pending.version, '0.9.12');
});
