// Test-only wrappers around the built main and utility processes. No OAuth
// registration, OS keychain, user profile or real inference in smoke tests.
const assert = require('node:assert/strict');

if (process.type === 'utility') {
  global.fetch = async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init.headers.Authorization, 'Bearer offline-fixture');
    const { model, input, store, stream } = JSON.parse(init.body);
    assert.equal(model, 'fixture-model');
    assert.deepEqual(input[0], { role: 'user', content: 'Hello model' });
    assert.equal(store, false);
    assert.equal(stream, true);
    const listing = input.length > 1;
    if (listing) {
      assert.deepEqual(input[1], { role: 'assistant', content: 'Private stream complete.' });
      assert.deepEqual(input[2], { role: 'user', content: 'read the change' });
    }
    const events = input.length === 3 ? [
      { type: 'response.completed', response: { output: [
        { type: 'function_call', name: 'read', namespace: 'worktree', call_id: 'f1', arguments: '{"path":"change.txt"}' },
      ] } },
    ] : [
      { type: 'response.output_text.delta', delta: 'Private stream ' },
      { type: 'response.output_text.delta', delta: listing ? 'inspected.' : 'complete.' },
      { type: 'response.completed', response: { output: [] } },
    ];
    if (input.length > 3) {
      assert.equal(input.at(-1).type, 'function_call_output');
      assert.equal(input.at(-1).call_id, 'f1');
      assert.equal(JSON.parse(input.at(-1).output).text, 'Не потерять');
    }
    return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
  };
  require(process.argv.pop());
} else {
  const { utilityProcess, safeStorage, shell, dialog } = require('electron');
  const { SignJWT, generateKeyPair, exportJWK } = require('jose');
  const fork = utilityProcess.fork.bind(utilityProcess);
  utilityProcess.fork = (path, args, opts) => opts?.serviceName === 'PartyVibe TUI runtime'
    ? fork(__filename, [...args, path], opts) : fork(path, args, opts);

  safeStorage.isEncryptionAvailable = () => true;
  safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
  safeStorage.encryptString = text => Buffer.from(text);
  safeStorage.decryptString = bytes => bytes.toString();
  const local = global.fetch;
  const client = 'fixture-client';
  const issuer = 'https://auth.openai.com';
  const key = generateKeyPair('RS256');
  let nonce;
  let welcomed = 0;
  let discoveries = 0;
  let inspections = 0;
  let usage = 0;
  let warnings = 0;
  let releaseRevocation;
  const dismissed = new Promise(resolve => { releaseRevocation = resolve; });
  shell.openExternal = async url => {
    if (url === 'https://chatgpt.com/settings/usage') { usage++; return; }
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin + pathname, `${issuer}/api/accounts/authorize`);
    assert.equal(searchParams.get('agent_name_hint'), 'PartyVibeIDE');
    nonce = searchParams.get('nonce');
    const callback = new URL(searchParams.get('redirect_uri'));
    assert.equal(callback.hostname, '127.0.0.1');
    callback.search = new URLSearchParams({ client_id: client, state: searchParams.get('state'), code: 'fixture-code' });
    await local(callback);
  };
  dialog.showMessageBox = async (_, opts) => {
    if (opts.message === 'ChatGPT sign-out could not be confirmed') {
      assert.match(opts.detail, /ChatGPT Settings/);
      warnings++;
      return { response: 0 };
    }
    if (opts.message === 'Send file content to ChatGPT?') {
      assert.equal(opts.defaultId, 0);
      assert.equal(opts.buttons[0], 'Deny');
      assert.match(opts.detail, /Path: change\.txt\n/);
      inspections++;
      return { response: 1 };
    }
    assert.match(opts.message, /using your ChatGPT plan/);
    welcomed++;
    return { response: 0 };
  };
  global.fetch = async (url, init) => {
    switch (String(url)) {
      case `${issuer}/.well-known/jwks.json`:
        return Response.json({ keys: [await exportJWK((await key).publicKey)] });
      case `${issuer}/api/accounts/oauth/token`:
        assert.equal(init.body.get('client_id'), client);
        return Response.json({
          id_token: await new SignJWT({ nonce, email: 'fixture@example.invalid' }).setIssuer(issuer)
            .setAudience(client).setSubject('fixture').setExpirationTime('5m')
            .setProtectedHeader({ alg: 'RS256' }).sign((await key).privateKey),
          scope: 'openid email profile offline_access resource.invoke chatgpt.tokens.use.direct',
          access_token: 'offline-fixture', refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'Bearer',
        });
      case 'https://api.openai.com/v1/models':
        assert.equal(init.headers.Authorization, 'Bearer offline-fixture');
        discoveries++;
        if (discoveries === 2) {
          return Response.json({ error: { code: 'subscription_sharing_usage_limit_exceeded' } }, { status: 429 });
        }
        return Response.json({ models: [
          { slug: 'hidden', display_name: 'Hidden model', visibility: 'hide' },
          { slug: 'fixture-model', display_name: 'Fixture model', visibility: 'list' },
        ] });
      case `${issuer}/api/accounts/oauth/revoke`:
        assert.equal(init.body.get('token'), 'fixture-refresh');
        await dismissed;
        return new Response(null, { status: 400 });
      default: throw new Error('Unexpected network request in the desktop smoke test');
    }
  };
  module.exports = () => {
    assert.equal(welcomed, 1);
    assert.equal(inspections, 1);
    assert.equal(usage, 1);
    assert.equal(discoveries, 3);
    assert.equal(warnings, 1);
  };
  module.exports.dismiss = releaseRevocation;
}
