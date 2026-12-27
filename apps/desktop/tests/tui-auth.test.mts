import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { AuthError, ChatGptAccounts } from '../src/main/chatgpt-auth.ts';

const issuer = 'https://auth.openai.com';
const endpoint = `${issuer}/api/accounts/oauth/token`;
const revoke = `${issuer}/api/accounts/oauth/revoke`;
const direct = 'chatgpt.tokens.use.direct';
const scope = `openid profile email offline_access resource.invoke ${direct}`;
const key = await generateKeyPair('RS256');
const otherKey = await generateKeyPair('RS256');
const publicKey = { ...await exportJWK(key.publicKey), alg: 'RS256', kid: 'fixture' };
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
type Fields = Record<string, string>;

function pause() {
  let resume!: () => void;
  let notify!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  return { started, resume, wait: () => { notify(); return blocked; } };
}

// Only the ephemeral IPv4 callback uses a real socket. The provider, browser
// and opaque system-keychain handles are local to the test.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'partyvibe-auth-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'private');
  const keychain = new Map<string, string>();
  const opened: URL[] = [];
  const posts: { url: string; form: Fields; init: RequestInit }[] = [];
  const calls: string[] = [];
  const mock = {
    client: 'oaiapp_issued',
    claims: {} as JWTPayload,
    signer: key.privateKey,
    response: {} as Record<string, unknown>,
    before: undefined as undefined | ((params: URLSearchParams) => Promise<void>),
    callback: undefined as Fields | undefined,
    reply: undefined as undefined | ((form: Fields) => Response | undefined | Promise<Response | undefined>),
    lastIdToken: '',
    jwksOffline: false,
    locked: false,
    writeFailure: false,
    decrypts: 0,
  };

  function visit(params: URLSearchParams, fields: Fields, path?: string) {
    const url = new URL(params.get('redirect_uri')!);
    assert.equal(url.protocol, 'http:');
    assert.equal(url.hostname, '127.0.0.1');
    if (path) url.pathname = path;
    url.search = new URLSearchParams(fields).toString();
    return fetch(url, { redirect: 'error' });
  }
  async function open(url: string) {
    const authorization = new URL(url);
    opened.push(authorization);
    const params = authorization.searchParams;
    await mock.before?.(params);
    const client: Fields = params.get('client_id') === 'dynamic_agent_client' ? { client_id: mock.client } : {};
    await visit(params, {
      state: params.get('state')!,
      ...(mock.callback ?? { code: 'test-code', ...client, iss: issuer, scope }),
    });
  }
  const request: typeof fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url) === `${issuer}/.well-known/jwks.json`) {
      if (mock.jwksOffline) throw new Error('key service unavailable');
      return Response.json({ keys: [publicKey] });
    }
    if (![endpoint, revoke].includes(String(url))) throw new Error('unexpected URL');
    const form = Object.fromEntries(init!.body as URLSearchParams);
    const number = posts.push({ url: String(url), form, init: init! });
    const custom = await mock.reply?.(form);
    if (custom) return custom;
    if (String(url) === revoke) return new Response(null, { status: 200 });
    const initial = form.grant_type === 'authorization_code';
    if (initial) {
      mock.lastIdToken = await new SignJWT({
        sub: 'person-id', iss: issuer, aud: form.client_id, email: 'person@example.org',
        exp: Math.floor(Date.now() / 1000) + 3600, nonce: opened.at(-1)!.searchParams.get('nonce'),
        ...mock.claims,
      }).setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuedAt().sign(mock.signer);
    }
    return Response.json({
      access_token: `access-${number}`, refresh_token: `refresh-${number}`,
      ...(initial && { id_token: mock.lastIdToken }), token_type: 'Bearer', expires_in: 3600, scope,
      ...mock.response,
    });
  };
  function restart(loginTimeoutMs = 5_000) {
    return new ChatGptAccounts({
      directory, open, fetch: request, loginTimeoutMs,
      encrypt(text) {
        if (mock.locked || mock.writeFailure) throw new Error(`keychain locked: ${text}`);
        const handle = randomBytes(32);
        keychain.set(handle.toString('hex'), text);
        return handle;
      },
      decrypt(handle) {
        mock.decrypts++;
        const text = keychain.get(handle.toString('hex'));
        if (mock.locked || !text) throw new Error(`cannot decrypt: ${text}`);
        return text;
      },
    });
  }
  return { accounts: restart(), restart, mock, opened, posts, directory, calls, keychain, visit };
}

test('first login is lazy; browser, PKCE and the exchange use the official public-client contract', async t => {
  const { accounts, mock, opened, posts, directory, calls, keychain, restart } = fixture(t);
  assert.deepEqual(accounts.list(), []);
  assert.equal(await accounts.recoverSignOuts(), true);
  assert.equal(existsSync(directory), false);
  assert.equal(mock.decrypts + keychain.size + calls.length, 0);
  let persisted = '';
  mock.before = async () => { persisted = [...keychain.values()][0]; };
  const id = await accounts.login();
  assert.match(id, uuid);
  const url = opened[0];
  assert.equal(`${url.origin}${url.pathname}`, `${issuer}/api/accounts/authorize`);
  const query = Object.fromEntries(url.searchParams);
  assert.equal(query.client_id, 'dynamic_agent_client');
  assert.equal(query.agent_name_hint, 'PartyVibeIDE');
  assert.match(query.ext_agent_host_id.slice('urn:uuid:'.length), uuid);
  assert.equal(query.ext_agent_host_id, JSON.parse(persisted).host);
  assert.match(query.redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  assert.equal(query.response_type, 'code');
  assert.equal(query.scope, scope);
  assert.equal(query.resource, 'https://api.openai.com/v1');
  assert.equal(query.prompt, undefined);
  assert.equal(query.id_token_hint, undefined);
  assert.notEqual(query.nonce, query.state);
  assert.equal(query.code_challenge_method, 'S256');
  const { form, init } = posts[0];
  assert.deepEqual(calls, [endpoint, `${issuer}/.well-known/jwks.json`]);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('content-type'), 'application/x-www-form-urlencoded');
  assert.match(form.code_verifier, /^[\w-]{43,128}$/);
  assert.equal(query.code_challenge, createHash('sha256').update(form.code_verifier).digest('base64url'));
  assert.deepEqual(form, {
    resource: query.resource, grant_type: 'authorization_code', client_id: mock.client, code: 'test-code',
    code_verifier: form.code_verifier, redirect_uri: query.redirect_uri,
  });
  assert.deepEqual(restart().list(), [{ id, label: '#1 person@example.org', status: 'ready' }]);
  assert.equal(await restart().access(id), 'access-1');
  assert.equal(posts.length, 1);
  const files = readdirSync(directory);
  assert.equal(files.length, 1);
  const file = join(directory, files[0]);
  if (process.platform !== 'win32') {
    assert.equal(statSync(directory).mode & 0o777, 0o700);
    assert.equal(statSync(file).mode & 0o777, 0o600);
  }
  const contents = readFileSync(file, 'latin1');
  assert.doesNotMatch(contents, /access-1|refresh-1|person@|oaiapp_|urn:uuid:/);
  assert.ok(!contents.includes(mock.lastIdToken));
});

test('same-identity registrations remain separate; logout drops hints, not host, ID or label', async t => {
  const { accounts, mock, posts, opened, restart } = fixture(t);
  const first = await accounts.login();
  const original = mock.lastIdToken;
  mock.client = 'oaiapp_another';
  const second = await accounts.login();
  const saved = accounts.list();
  assert.notEqual(first, second);
  assert.notEqual(saved[0].label, saved[1].label);
  assert.equal(await accounts.login(first), first);
  const returning = Object.fromEntries(opened[2].searchParams);
  assert.equal(returning.client_id, 'oaiapp_issued');
  assert.equal(returning.id_token_hint, original);
  assert.equal(returning.agent_name_hint, undefined);
  assert.equal(returning.prompt, undefined);
  assert.equal(await accounts.logout(first), true);
  assert.equal(posts[3].url, revoke);
  assert.deepEqual(posts[3].form, {
    token: 'refresh-3', token_type_hint: 'refresh_token', client_id: 'oaiapp_issued',
  });
  await assert.rejects(restart().access(first), /sign in again/i);
  assert.equal(await accounts.access(second), 'access-2');
  assert.equal(restart().list()[0].status, 'signedout');
  assert.equal(await restart().login(first), first);
  assert.equal(opened[3].searchParams.get('client_id'), 'oaiapp_issued');
  assert.equal(opened[3].searchParams.has('id_token_hint'), false);
  assert.deepEqual(accounts.list(), saved);
  for (const name of ['state', 'nonce', 'code_challenge', 'ext_agent_host_id']) {
    const values = new Set(opened.map(url => url.searchParams.get(name)));
    assert.equal(values.size, name === 'ext_agent_host_id' ? 1 : 4);
  }
});

test('unrelated visits cannot consume the callback; denial, missing or mismatched client never exchange', async t => {
  const { accounts, mock, posts, visit } = fixture(t);
  const statuses: number[] = [];
  mock.before = async params => {
    statuses.push((await visit(params, { state: 'wrong', error: 'access_denied' })).status);
    statuses.push((await visit(params, { state: params.get('state')! }, '/callback')).status);
  };
  const id = await accounts.login();
  assert.deepEqual(statuses, [400, 400]);
  mock.before = undefined;
  mock.callback = { error: 'access_denied', code: 'ignored', error_description: 'secret' };
  await assert.rejects(accounts.login(id), /permission declined/);
  mock.callback = { code: 'code' };
  await assert.rejects(accounts.login(), AuthError);
  mock.callback.client_id = 'dynamic_agent_client';
  await assert.rejects(accounts.login(), AuthError);
  mock.callback.client_id = 'oaiapp_other';
  await assert.rejects(accounts.login(id), AuthError);
  mock.callback.iss = 'https://other.invalid';
  await assert.rejects(accounts.login(), AuthError);
  assert.equal(posts.length, 1);
  assert.equal(await accounts.access(id), 'access-1');
});

test('verify signature, expiration, issuer, audience, nonce and subject before replacing credentials', async t => {
  const { accounts, mock, restart } = fixture(t);
  const id = await accounts.login();
  const saved = accounts.list();
  for (const claims of [
    { iss: 'https://example.org' }, { aud: 'another-client' }, { azp: 'another-client' }, { exp: 1 },
    { exp: undefined }, { nonce: 'different' }, { nonce: undefined }, { sub: 'other' }, { sub: undefined },
  ]) {
    mock.claims = claims;
    await assert.rejects(accounts.login(id), AuthError);
  }
  mock.claims = {};
  mock.signer = otherKey.privateKey;
  await assert.rejects(accounts.login(id), /verify/);
  mock.signer = key.privateKey;
  await assert.rejects(accounts.login(), AuthError); // A new login must not overwrite an existing registration.
  assert.deepEqual(restart().list(), saved);
  assert.equal(await restart().access(id), 'access-1');
});

test('only token scopes authorize access; disabled accounts request explicit consent on reauthorization', async t => {
  const { accounts, mock, opened, posts } = fixture(t);
  mock.response.scope = `openid email ${direct}.other`;
  const id = await accounts.login();
  assert.equal(accounts.list()[0].status, 'disabled');
  await assert.rejects(accounts.access(id), /disabled/);
  assert.equal(posts.length, 1);
  mock.response = {};
  await accounts.login(id);
  assert.equal(opened[1].searchParams.get('prompt'), 'consent');
  assert.equal(opened[1].searchParams.get('scope'), scope);
  assert.equal(await accounts.access(id), 'access-2');
});

test('invalid_grant on code exchange starts just one fresh attempt with the issued client', async t => {
  const { accounts, mock, opened, posts } = fixture(t);
  mock.reply = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await assert.rejects(accounts.login(), /expired/);
  assert.equal(posts.length, 2);
  assert.equal(opened[1].searchParams.get('client_id'), mock.client);
  assert.equal(opened[1].searchParams.has('agent_name_hint'), false);
  assert.notEqual(opened[0].searchParams.get('nonce'), opened[1].searchParams.get('nonce'));
  assert.notEqual(posts[0].form.code_verifier, posts[1].form.code_verifier);
  assert.deepEqual(accounts.list(), []);
});

test('refresh is single-flight across callers and serialized across vaults; rotate before returning access', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.response = {};
  const peer = restart();
  assert.deepEqual(await Promise.all([accounts.access(id), accounts.access(id), peer.access(id)]),
    ['access-2', 'access-2', 'access-2']);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].form, {
    resource: 'https://api.openai.com/v1', client_id: mock.client, grant_type: 'refresh_token', refresh_token: 'refresh-1',
  });
  assert.equal(await restart().logout(id), true);
  assert.equal(posts[2].form.token, 'refresh-2');
});

test('a refresh can remove consent; the new refresh token is still used for revocation', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.response = { scope: 'openid email' };
  await assert.rejects(accounts.access(id), /disabled/);
  assert.equal(restart().list()[0].status, 'disabled');
  await accounts.logout(id);
  assert.equal(posts[2].form.token, 'refresh-2');
});

test('a refreshed ID token must match; only the replacement survives for revocation', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.response = {
    id_token: await new SignJWT({ sub: 'not-the-original-person', aud: mock.client, iss: issuer })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setIssuedAt().setExpirationTime('1h').sign(key.privateKey),
  };
  await assert.rejects(accounts.access(id), /identity changed/);
  assert.equal(restart().list()[0].status, 'signedout');
  await assert.rejects(restart().access(id), /sign in again/);
  assert.equal(posts.length, 2);
  assert.equal(await restart().logout(id), true);
  assert.equal(posts[2].url, revoke);
  assert.equal(posts[2].form.token, 'refresh-2');
});

test('JWKS outage after rotation cannot replay the retired refresh token or use an unverified grant', async t => {
  const { accounts, mock, posts, restart, keychain, opened } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.response = { id_token: mock.lastIdToken };
  mock.jwksOffline = true;
  await assert.rejects(accounts.access(id), /verify.*sign in again/);
  const persisted = [...keychain.values()].at(-1)!;
  assert.match(persisted, /refresh-2/);
  assert.doesNotMatch(persisted, /refresh-1|access-[12]|idToken/);
  await assert.rejects(restart().access(id), /sign in again/);
  assert.equal(posts.length, 2);
  assert.equal(await restart().recoverSignOuts(), true);
  assert.equal(posts[2].form.token, 'refresh-2');
  mock.jwksOffline = false;
  mock.response = {};
  assert.equal(await accounts.login(id), id);
  assert.equal(opened[1].searchParams.has('id_token_hint'), false);
  assert.equal(await accounts.access(id), 'access-4');
});

test('a pending refresh never blocks another registration or restores a concurrent logout',
  { timeout: 3_000 }, async t => {
    const { accounts, mock, posts, restart } = fixture(t);
    mock.response.expires_in = 10;
    const first = await accounts.login();
    mock.client = 'oaiapp_other';
    const second = await accounts.login();
    mock.response = {};
    const exchange = pause();
    mock.reply = async form => {
      if (form.refresh_token === 'refresh-1') await exchange.wait();
      return undefined;
    };
    const waiting = assert.rejects(accounts.access(first), /sign in again/);
    await exchange.started;
    try {
      const peer = restart();
      assert.equal(await peer.recoverSignOuts(), true);
      assert.equal(await peer.access(second), 'access-4');
      assert.equal(await peer.logout(first), false); // The outcome of the in-flight rotation is unknown.
      assert.equal(peer.list()[0].status, 'signedout');
    } finally {
      exchange.resume();
    }
    await waiting;
    assert.equal(posts.at(-1)!.url, revoke);
    assert.equal(posts.at(-1)!.form.token, 'refresh-3');
    assert.equal(await accounts.access(second), 'access-4');
    await assert.rejects(accounts.access(first), /sign in again/);
  });

test('missing scopes on a successful refresh never imply plan consent', async t => {
  const { accounts, mock } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.response = { scope: undefined };
  await assert.rejects(accounts.access(id), /disabled/);
  assert.equal(accounts.list()[0].status, 'disabled');
});

test('a truncated successful exchange cannot lead to replay of a possibly rotated token', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.reply = () => new Response('{', { status: 200 });
  await assert.rejects(accounts.access(id), /sign in again/);
  await assert.rejects(restart().access(id), /sign in again/);
  assert.equal(posts.length, 2);
});

test('only terminal refresh errors clear credentials, preserving the registered client', async t => {
  const { accounts, mock, posts, restart, opened } = fixture(t);
  mock.response.expires_in = 10;
  const id = await accounts.login();
  mock.reply = () => Response.json({ error: 'invalid_grant' }, { status: 503 });
  await assert.rejects(accounts.access(id), /later/);
  mock.reply = () => { throw new Error('refresh-1'); };
  await assert.rejects(accounts.access(id), /connection/);
  mock.reply = () => Response.json({ error: 'invalid_client' }, { status: 400 });
  await assert.rejects(accounts.access(id), /configuration/);
  assert.equal(restart().list()[0].status, 'ready');
  mock.reply = () => Response.json({ error: { code: 'refresh_token_reused' } }, { status: 401 });
  await assert.rejects(accounts.access(id), /sign in again/);
  assert.equal(restart().list()[0].status, 'signedout');
  await assert.rejects(accounts.access(id), /sign in again/);
  assert.equal(posts.length, 5);
  mock.reply = undefined;
  assert.equal(await accounts.login(id), id);
  assert.equal(opened[1].searchParams.get('client_id'), mock.client);
  assert.equal(opened[1].searchParams.has('id_token_hint'), false);
});

test('network and server revocation failures retry, then finish locally without claiming success', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  const id = await accounts.login();
  mock.reply = () => {
    if (posts.length === 2) throw new Error('offline');
    return new Response(null, { status: 503 });
  };
  assert.equal(await accounts.logout(id), false);
  assert.equal(posts.length, 4);
  assert.ok(posts.slice(1).every(p => p.url === revoke && p.form.token === 'refresh-1'));
  assert.equal(restart().list()[0].status, 'signedout');
  assert.equal(await restart().recoverSignOuts(), true);
  assert.equal(posts.length, 4);
});

test('sign-out is durable before the POST; recovery after interruption warns when revocation is unconfirmed',
  { timeout: 3_000 }, async t => {
    const { accounts, mock, posts, restart, keychain } = fixture(t);
    const first = await accounts.login();
    mock.client = 'oaiapp_other';
    const second = await accounts.login();
    const network = pause();
    mock.reply = async () => {
      if (posts.length === 3) await network.wait();
      return new Response(null, { status: 400 });
    };
    const interrupted = accounts.logout(first);
    await network.started;
    try {
      const peer = restart();
      assert.equal(peer.list()[0].status, 'signedout');
      const pending = JSON.parse([...keychain.values()].at(-1)!).accounts[0];
      assert.equal(pending.session, undefined);
      assert.deepEqual(pending.pending, { token: 'refresh-1' });
      await assert.rejects(peer.access(first), /sign in again/);
      assert.equal(await peer.access(second), 'access-2');
      assert.equal(await peer.recoverSignOuts(), false);
      assert.equal(posts[3].url, revoke);
      assert.equal(posts[3].form.token, 'refresh-1');
      assert.equal(await restart().recoverSignOuts(), true);
      assert.doesNotMatch([...keychain.values()].at(-1)!, /refresh-1|access-1/);
    } finally {
      network.resume();
    }
    assert.equal(await interrupted, false);
    assert.equal(posts.length, 4);
  });

test('after a failed final write, recovery can confirm revocation and remove the pending token', async t => {
  const { accounts, mock, posts, restart } = fixture(t);
  const id = await accounts.login();
  mock.reply = () => { mock.writeFailure = true; return undefined; };
  await assert.rejects(accounts.logout(id), /keychain/);
  mock.writeFailure = false;
  mock.reply = undefined;
  const peer = restart();
  assert.equal(peer.list()[0].status, 'signedout');
  await assert.rejects(peer.access(id), /sign in again/);
  assert.equal(await peer.recoverSignOuts(), true);
  assert.equal(await restart().recoverSignOuts(), true);
  assert.equal(posts.length, 3);
  assert.deepEqual(posts[1].form, posts[2].form);
});

test('aborting, timeout and browser errors close the listener without surfacing credentials', async t => {
  const { accounts, mock, opened, posts, restart } = fixture(t);
  const id = await accounts.login();
  const cancel = new AbortController();
  mock.before = async () => cancel.abort(new Error('secret'));
  await assert.rejects(accounts.login(id, cancel.signal), /cancelled/);
  mock.before = async () => { throw new Error(opened.at(-1)!.href); };
  await assert.rejects(accounts.login(id), { message: 'Could not open your browser. Check the default browser and try again.' });
  mock.before = () => new Promise(() => {});
  await assert.rejects(restart(100).login(id), /timed out/);
  for (const url of opened) await assert.rejects(fetch(url.searchParams.get('redirect_uri')!));
  assert.equal(posts.length, 1);
  assert.equal(await accounts.access(id), 'access-1');
});

test('keychain failures never fall back to plaintext or overwrite the last committed registration', async t => {
  const { accounts, mock, opened, restart } = fixture(t);
  mock.locked = true;
  await assert.rejects(accounts.login(), /keychain/);
  assert.equal(opened.length, 0);
  assert.deepEqual(accounts.list(), []);
  mock.locked = false;
  const id = await accounts.login();
  mock.writeFailure = true;
  await assert.rejects(accounts.login(id), e => e instanceof AuthError && !e.message.includes('access-'));
  mock.writeFailure = false;
  mock.locked = true;
  assert.throws(() => restart().list(), e => e instanceof AuthError && !e.message.includes('access-'));
  mock.locked = false;
  assert.equal(await restart().access(id), 'access-1');
});

test('a late browser result cannot silently undo sign-out from another desktop', async t => {
  const { accounts, mock, restart } = fixture(t);
  const id = await accounts.login();
  mock.before = async () => { await restart().logout(id); };
  await assert.rejects(accounts.login(id), /registration changed/);
  assert.equal(restart().list()[0].status, 'signedout');
});
