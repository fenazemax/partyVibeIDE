import assert from 'node:assert/strict';
import { test } from 'node:test';
import { redactAssignments, sensitivePrompt, StreamRedactor } from '../../../packages/shared/src/stream-redaction.ts';

const mask = '[REDACTED_SECRET]';

function checkSplits(text: string, expected: string) {
  assert.equal(redactAssignments(text), expected);
  assert.equal(redactAssignments(expected), expected, 'a second pass must not change the result');
  for (let i = 0; i <= text.length; i++) {
    const stream = new StreamRedactor();
    const first = stream.push(text.slice(0, i));
    assert.ok(expected.startsWith(first), `unsafe first delta at ${i}: ${first}`);
    assert.equal(first + stream.push(text.slice(i), true), expected, `split at ${i}`);
  }
  const stream = new StreamRedactor();
  const relay = new StreamRedactor();
  let received = '';
  for (const ch of text) {
    received += relay.push(stream.push(ch));
    assert.ok(expected.startsWith(received), `unsafe forwarded delta: ${received}`);
  }
  assert.equal(received + relay.push(stream.push('', true), true), expected);
}

test('recognizes credential prefixes before a complete token and masks across all splits', () => {
  for (const prefix of [
    'sk-', 'sk-ant-', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_',
    'xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-', 'AKIA', 'AIza', 'Bearer ',
  ]) {
    assert.equal(sensitivePrompt(`check ${prefix}`), true, prefix);
    checkSplits(`check ${prefix}aB1_-2 then continue`, `check ${mask} then continue`);
  }
  checkSplits('keys "ghp_short" and `sk-project-key`', `keys "${mask}" and \`${mask}\``);
});

test('masks quoted, prefixed and bare assignments and complete authorization values', () => {
  for (const key of [
    'DB_PASSWORD', '"password"', "'client_secret'", 'api_key', 'API-Key', 'token',
    'GITHUB_TOKEN', 'accessToken', 'AWS_SECRET_ACCESS_KEY', 'SECRET_KEY', 'private_key', 'Authorization',
  ]) {
    assert.equal(sensitivePrompt(`set ${key} =`), true, key);
    checkSplits(`set ${key} = p@ss+/= now`, `set ${key} = ${mask} now`);
  }
  checkSplits('{"password":"one \\" two, three","token":"abc"}', `{"password":"${mask}","token":"${mask}"}`);
  checkSplits("client_secret: 'multi\nline; secret' ok", `client_secret: '${mask}' ok`);
  checkSplits('Authorization: Bearer abc.def+/== ok', `Authorization: ${mask} ok`);
  checkSplits('Authorization: Bearer "abc def" ok', `Authorization: ${mask} ok`);
  checkSplits('authorization: Basic   eHl6 ok', `authorization: ${mask} ok`);
  checkSplits('{"Authorization": "Bearer abc def"}', `{"Authorization": "${mask}"}`);
  checkSplits('token = "unterminated value', `token = "${mask}`);
});

test('private key blocks stay hidden until the footer, even across newlines', () => {
  for (const type of ['PRIVATE KEY', 'OPENSSH PRIVATE KEY', 'RSA PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
    const pem = `-----BEGIN ${type}-----\nfirst\nsecond\n-----END ${type}-----`;
    assert.equal(sensitivePrompt(pem), true);
    checkSplits(`before ${pem}\nafter`, `before ${mask}\nafter`);
    checkSplits(`PRIVATE_KEY=${pem}\nafter`, `PRIVATE_KEY=${mask}\nafter`);
  }
  checkSplits('-----BEGIN EC PRIVATE KEY-----\nunfinished', mask);
});

test('streams ordinary text immediately, releasing ambiguous suffixes on mismatch or done', () => {
  const normal = 'token count: 42; password reset, ask-me, API key docs, github_patch, skills 🎉';
  assert.equal(sensitivePrompt(normal), false);
  checkSplits(normal, normal);
  const stream = new StreamRedactor();
  assert.equal(stream.push('hello world'), 'hello world');
  assert.equal(stream.push(' sk'), ' ');
  assert.equal(stream.push('etch gh'), 'sketch ');
  assert.equal(stream.push('', true), 'gh');
  assert.equal(stream.push('', true), '');
});

test('large gaps and bodies need no buffered transcript and do not expose a suffix', () => {
  const stream = new StreamRedactor();
  const gap = ' '.repeat(10_000);
  assert.equal(stream.push(`DB_PASSWORD${gap}=${gap}`), `DB_PASSWORD${gap}=${gap}`);
  assert.equal(stream.push('hidden'), mask);
  for (let i = 0; i < 10; i++) assert.equal(stream.push('z'.repeat(10_000)), '');
  assert.equal(stream.push('still-hidden safe', true), ' safe');
});
