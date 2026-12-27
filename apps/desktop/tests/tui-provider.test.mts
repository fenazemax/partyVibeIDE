import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chatGptAgent, listModels, UsageLimit, type HostCall } from '../src/daemon/tui/chatgpt.ts';
import { AgentError, type AgentTurn } from '../src/daemon/tui/runtime.ts';
import { checkoutKey, inspectWorktree } from '../src/main/tui-inspect.ts';

function turn(text = 'Hello'): AgentTurn {
  return {
    account: 'a', model: 'model-one', tree: 'project:private', session: 'session',
    input: [{ role: 'user', content: text }], signal: new AbortController().signal,
  };
}

const token = 'fixture-access';
const text = (delta: string) => ({ type: 'response.output_text.delta', delta });
const complete = (output: readonly unknown[] = []) => ({ type: 'response.completed', response: { output } });
const read = { type: 'function_call', namespace: 'worktree', name: 'read', arguments: '{"path":"README.md"}', call_id: 'c1' };

function sse(...events: unknown[]) {
  const buffer = Buffer.from(`: comment\r\n\r\n${events.map(data => `data: ${JSON.stringify(data)}\r\n\r\n`).join('')}`);
  return new Response(new ReadableStream({
    start(controller) {
      // Every multibyte code point and every CRLF is fragmented.
      for (const byte of buffer) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

test('account-scoped catalog preserves list visibility, ordering, slugs and display names', async () => {
  const models = await listModels(token, turn().signal, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/models');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
    return Response.json({ models: [
      { slug: 'z', display_name: 'Last', visibility: 'list' },
      { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
      { slug: 'unknown', display_name: 'Unknown' },
      { slug: 'a', display_name: 'First', visibility: 'list' },
    ] });
  });
  assert.deepEqual(models, [{ slug: 'z', name: 'Last' }, { slug: 'a', name: 'First' }]);
  await assert.rejects(listModels(token, turn().signal, async () => Response.json({ models: [] })), AgentError);
});

test('a private question uses the selected model with stateless history and no file tools', async () => {
  const prompt = turn();
  prompt.input.unshift({ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' });
  const chunks: string[] = [];
  const agent = chatGptAgent(async call => {
    assert.deepEqual(call, { kind: 'access', account: 'a' });
    return token;
  }, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${token}`);
    const { instructions, ...payload } = JSON.parse(String(init?.body));
    assert.match(instructions, /PartyVibe/);
    assert.deepEqual(payload, { model: prompt.model, input: prompt.input, stream: true, store: false });
    return sse(text('Привет'), text(' 🌱'), complete(), '[DONE]');
  });
  await agent(prompt, chunk => chunks.push(chunk));
  assert.deepEqual(chunks, ['Привет', ' 🌱']);
});

test('usage, interrupted streams, failures and missing completion never become successful turns', async () => {
  for (const response of [
    sse(text('x')),
    sse(text('x'), { type: 'response.incomplete' }),
    sse({ type: 'error', message: 'sensitive' }),
    sse(complete()),
    Response.json({ detail: 'sensitive' }, { status: 403 }),
  ]) {
    const agent = chatGptAgent(async () => token, async () => response);
    await assert.rejects(agent(turn(), () => {}), e => e instanceof AgentError && !e.message.includes('sensitive'));
  }
  const partial: string[] = [];
  const error = { code: 'subscription_sharing_usage_limit_exceeded', message: 'sensitive' };
  const agent = chatGptAgent(async () => token, async () => sse(text('partial'), { type: 'response.failed', response: { error } }));
  await assert.rejects(agent(turn(), s => partial.push(s)), UsageLimit);
  assert.deepEqual(partial, ['partial']);
  await assert.rejects(listModels(token, turn().signal, async () => Response.json({ error }, { status: 429 })), UsageLimit);
});

test('explicit inspection continues with scoped approval and tool outputs only for this turn', async () => {
  const calls: HostCall[] = [];
  const request = turn('/inspect What is this project?');
  const output = [{ type: 'reasoning', encrypted_content: 'opaque' }, read];
  let round = 0;
  const agent = chatGptAgent(async call => {
    calls.push(call);
    return call.kind === 'access' ? token : 'approved contents';
  }, async (_, init) => {
    const body = JSON.parse(String(init?.body));
    assert.equal(body.tools[0].type, 'namespace');
    assert.deepEqual(body.tools[0].tools.map((item: { name: string }) => item.name), ['list', 'read']);
    assert.equal(body.input[0].content, 'What is this project?');
    if (++round === 1) return sse(complete(output));
    assert.deepEqual(body.input.slice(1), [...output, { type: 'function_call_output', call_id: 'c1', output: 'approved contents' }]);
    return sse(text('answer'), complete());
  });
  const result: string[] = [];
  await agent(request, chunk => result.push(chunk));
  assert.deepEqual(result, ['answer']);
  assert.deepEqual(calls[1], { kind: 'inspect', account: 'a', tree: request.tree, session: request.session, tool: 'read', path: 'README.md' });
  assert.equal(request.input.length, 1);
  assert.equal(round, 2);
});

test('unsolicited, unsupported and excess tool calls stop before touching the worktree', async () => {
  for (const [prompt, calls] of [
    [turn(), [read]],
    [turn('/inspect files'), [{ ...read, name: 'write' }]],
    [turn('/inspect files'), Array(7).fill(read)],
  ] as const) {
    let inspected = false;
    const agent = chatGptAgent(async call => {
      if (call.kind === 'inspect') inspected = true;
      return token;
    }, async () => sse(complete(calls)));
    await assert.rejects(agent(prompt, () => {}), AgentError);
    assert.equal(inspected, false);
  }
});

test('aborting a turn while awaiting approval prevents a follow-up request', async () => {
  const controller = new AbortController();
  let count = 0;
  const agent = chatGptAgent(async call => {
    if (call.kind === 'inspect') controller.abort();
    return token;
  }, async () => { count++; return sse(complete([read])); });
  await assert.rejects(agent({ ...turn('/inspect read'), signal: controller.signal }, () => {}), { name: 'AbortError' });
  assert.equal(count, 1);
});

test('a recreated worktree or Git directory at the same path has a new history key', t => {
  const parent = mkdtempSync(join(tmpdir(), 'pv-checkout-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'tree');
  const git = join(root, '.git');
  mkdirSync(git, { recursive: true });
  const original = checkoutKey(root, 'project:tree');
  writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main');
  writeFileSync(join(root, 'edit'), 'a');
  assert.equal(checkoutKey(root, 'project:tree'), original);
  renameSync(git, join(parent, 'old-git'));
  mkdirSync(git);
  assert.notEqual(checkoutKey(root, 'project:tree'), original);
  renameSync(root, join(parent, 'old-tree'));
  mkdirSync(root);
  writeFileSync(git, 'gitdir: ../repo/.git/worktrees/tree');
  assert.notEqual(checkoutKey(root, 'project:tree'), original);
});

test('inspection filters secret files, symlinks, generated folders, credentials, binary and oversized output', t => {
  const root = mkdtempSync(join(tmpdir(), 'pv-inspect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'src/info.md'), 'x'.repeat(22_000));
  writeFileSync(join(root, '.env'), 'private');
  writeFileSync(join(root, 'credentials.json'), '{}');
  writeFileSync(join(root, 'src/private.txt'), 'api_key=private');
  writeFileSync(join(root, 'src/binary'), '\0');
  if (process.platform !== 'win32') symlinkSync(join(root, 'src'), join(root, 'alias'));
  assert.deepEqual(JSON.parse(inspectWorktree(root, { tool: 'list', path: '.' })).entries, ['src/']);
  const result = JSON.parse(inspectWorktree(root, { tool: 'read', path: 'src/info.md' }));
  assert.equal(result.text.length, 16_384);
  assert.equal(result.truncated, true);
  for (const path of ['src/private.txt', 'src/binary', '../.env', '.env', 'alias/info.md', 'credentials.json', '/etc', 'src/../info.md']) {
    assert.throws(() => inspectWorktree(root, { tool: 'read', path }));
  }
});
