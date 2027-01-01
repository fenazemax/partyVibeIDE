import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  buildPromptWithConversationContext,
  extractAgentSessionId,
  getAgentDescriptor,
  isStaleSessionError,
  parseAgentOutputLine,
} from '@partyvibe/agent-adapters';
import type { AgentEvent } from '@partyvibe/shared';
import { AgentSessionManager } from '../src/daemon/agent-manager.ts';
import { LocalStateStore } from '../src/daemon/store.ts';

function createTempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function createMockCli(dir: string, name: string, scriptBody: string): string {
  const jsPath = join(dir, `${name}.mjs`);
  writeFileSync(jsPath, `#!/usr/bin/env node\n${scriptBody}\n`, 'utf8');
  if (process.platform === 'win32') {
    const cmdPath = join(dir, `${name}.cmd`);
    writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${jsPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }
  chmodSync(jsPath, 0o755);
  return jsPath;
}

function waitForStatus(
  events: AgentEvent[],
  target: 'idle' | 'error',
  timeoutMs = 5000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (events.some((e) => e.type === 'status' && e.state === target)) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for status=${target}; got ${JSON.stringify(events)}`));
      }
    }, 20);
  });
}

test('extractAgentSessionId extracts session/conversation/thread IDs for agy, claude, codex', () => {
  assert.equal(
    extractAgentSessionId(JSON.stringify({ event: 'init', conversation_id: 'agy-conv-1' }), 'agy'),
    'agy-conv-1',
  );
  assert.equal(
    extractAgentSessionId(JSON.stringify({ event: 'result', session_id: 'agy-sess-2' }), 'agy'),
    'agy-sess-2',
  );
  assert.equal(
    extractAgentSessionId(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'claude-sess-1' }),
      'claude',
    ),
    'claude-sess-1',
  );
  assert.equal(
    extractAgentSessionId(
      JSON.stringify({ type: 'result', result: 'ok', session_id: 'claude-sess-2' }),
      'claude',
    ),
    'claude-sess-2',
  );
  assert.equal(
    extractAgentSessionId(
      JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread-99' }),
      'codex',
    ),
    'codex-thread-99',
  );
  assert.equal(
    extractAgentSessionId(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'grok-sess-77' }),
      'grok',
    ),
    'grok-sess-77',
  );
  assert.equal(extractAgentSessionId('plain text output', 'agy'), null);
  assert.equal(extractAgentSessionId('{"event":"init","conversation_id":"   "}', 'agy'), null);
});

test('buildPromptArgs builds fresh and resumed CLI args for agy, claude, codex, opencode, kimi, grok', () => {
  const agy = getAgentDescriptor('agy')!;
  assert.ok(!agy.buildPromptArgs('hello').includes('--resume'));
  const agyResumed = agy.buildPromptArgs('hello', 'model-x', 'high', undefined, 'conv-1');
  assert.deepEqual(agyResumed.slice(0, 2), ['--resume', 'conv-1']);

  const claude = getAgentDescriptor('claude')!;
  assert.ok(!claude.buildPromptArgs('hello').includes('--resume'));
  const claudeResumed = claude.buildPromptArgs('hello', 'claude-sonnet-4-5', undefined, undefined, 'sess-1');
  assert.deepEqual(claudeResumed.slice(0, 2), ['--resume', 'sess-1']);

  const codex = getAgentDescriptor('codex')!;
  assert.deepEqual(codex.buildPromptArgs('hello', 'o3', undefined, ['/tmp/a.png']), [
    'exec',
    '--json',
    '--model',
    'o3',
    '--image',
    '/tmp/a.png',
    'hello',
  ]);
  assert.deepEqual(codex.buildPromptArgs('follow up', 'o3', undefined, ['/tmp/a.png'], 'thread-42'), [
    'exec',
    'resume',
    '--json',
    '--model',
    'o3',
    '--image',
    '/tmp/a.png',
    'thread-42',
    'follow up',
  ]);

  const opencode = getAgentDescriptor('opencode')!;
  assert.ok(opencode.buildPromptArgs('hello', undefined, undefined, undefined, 'oc-1').includes('--session'));

  const kimi = getAgentDescriptor('kimi')!;
  assert.deepEqual(kimi.buildPromptArgs('hello', 'kimi-k2', undefined, undefined, 'ignored'), [
    '--model',
    'kimi-k2',
    '-p',
    'hello',
  ]);

  const grok = getAgentDescriptor('grok')!;
  assert.equal(grok.command, 'grok');
  assert.ok(!grok.buildPromptArgs('hello').includes('--resume'));
  assert.deepEqual(grok.buildPromptArgs('hello', 'grok-4.7', 'high', ['/tmp/a.png'], 'grok-1'), [
    '--resume',
    'grok-1',
    '-p',
    'hello\n\nAttached image files (inspect them with your file/image reading tool):\n- /tmp/a.png',
    '--add-dir',
    '/tmp',
    '--model',
    'grok-4.7',
    '--reasoning-effort',
    'high',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--always-approve',
  ]);
});

test('parseAgentOutputLine handles Grok CLI stream-json thinking, tool_call, partial dedup, diagnostics, and usage', () => {
  const parserState = {};
  assert.deepEqual(
    parseAgentOutputLine(
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'grok-1' }),
      'msg-1',
      parserState,
    ),
    [],
  );

  // Non-JSON diagnostic lines after JSON init must not leak into chat text.
  assert.deepEqual(
    parseAgentOutputLine(
      'Hooks loaded with 1 error. See /hooks or grok inspect.',
      'msg-1',
      parserState,
    ),
    [],
  );

  const thinkEvents = parseAgentOutputLine(
    JSON.stringify({ type: 'thinking', subtype: 'delta', text: 'Checking files...' }),
    'msg-1',
    parserState,
  );
  assert.equal(thinkEvents.length, 1);
  assert.equal(thinkEvents[0]?.type, 'thinking');
  assert.equal(thinkEvents[0]?.type === 'thinking' ? thinkEvents[0].delta : '', 'Checking files...');

  assert.deepEqual(
    parseAgentOutputLine(JSON.stringify({ type: 'thinking', subtype: 'completed' }), 'msg-1', parserState),
    [],
  );

  const startTool = parseAgentOutputLine(
    JSON.stringify({
      type: 'tool_call',
      subtype: 'started',
      call_id: 'tc-1',
      tool_call: { readToolCall: { args: { path: 'src/index.ts' } } },
    }),
    'msg-1',
    parserState,
  );
  assert.equal(startTool.length, 1);
  assert.equal(startTool[0]?.type, 'tool_call');
  if (startTool[0]?.type === 'tool_call') {
    assert.equal(startTool[0].callId, 'tc-1');
    assert.equal(startTool[0].name, 'read');
    assert.equal(startTool[0].inputSummary, 'src/index.ts');
    assert.equal(startTool[0].status, 'running');
  }

  const doneTool = parseAgentOutputLine(
    JSON.stringify({
      type: 'tool_call',
      subtype: 'completed',
      call_id: 'tc-1',
      tool_call: { readToolCall: { args: { path: 'src/index.ts' }, result: 'export {};' } },
    }),
    'msg-1',
    parserState,
  );
  assert.equal(doneTool.length, 2);
  assert.equal(doneTool[0]?.type === 'tool_call' ? doneTool[0].status : '', 'done');
  assert.equal(doneTool[1]?.type === 'tool_result' ? doneTool[1].outputSnippet : '', 'export {};');
  assert.equal(doneTool[1]?.type === 'tool_result' ? doneTool[1].exitCode : -1, 0);

  // Partial assistant deltas with timestamp_ms stream incrementally, and the final summary
  // assistant message without timestamp_ms is deduplicated instead of doubling output.
  const partial1 = parseAgentOutputLine(
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Done' }] },
      timestamp_ms: 1798812277679,
    }),
    'msg-1',
    parserState,
  );
  const partial2 = parseAgentOutputLine(
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: '!' }] },
      timestamp_ms: 1798812277715,
    }),
    'msg-1',
    parserState,
  );
  const finalDup = parseAgentOutputLine(
    JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'Done!' }] },
    }),
    'msg-1',
    parserState,
  );
  assert.equal(partial1[0]?.type === 'assistant_text' ? partial1[0].delta : '', 'Done');
  assert.equal(partial2[0]?.type === 'assistant_text' ? partial2[0].delta : '', '!');
  assert.deepEqual(finalDup, []);

  // Result usage parses Grok's camelCase cacheReadTokens / cacheWriteTokens / reasoningTokens.
  const resultEvents = parseAgentOutputLine(
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      result: 'Done!',
      usage: {
        inputTokens: 19720,
        outputTokens: 71,
        cacheReadTokens: 3036,
        cacheWriteTokens: 0,
        reasoningTokens: 50,
      },
    }),
    'msg-1',
    parserState,
  );
  const usageEv = resultEvents.find((e) => e.type === 'context_usage');
  assert.ok(usageEv && usageEv.type === 'context_usage');
  assert.equal(usageEv.inputTokens, 19720);
  assert.equal(usageEv.outputTokens, 71);
  assert.equal(usageEv.cacheReadTokens, 3036);
  assert.equal(usageEv.reasoningTokens, 50);
});

test('buildPromptWithConversationContext formats prior turns and isStaleSessionError detects stale IDs', () => {
  const formatted = buildPromptWithConversationContext('What number?', [
    { role: 'user', text: 'Remember 42' },
    { role: 'assistant', text: 'Got it, 42.' },
  ]);
  assert.match(formatted, /Previous conversation context:/);
  assert.match(formatted, /User: Remember 42/);
  assert.match(formatted, /Assistant: Got it, 42\./);
  assert.match(formatted, /Current message:\nWhat number\?$/);
  assert.equal(buildPromptWithConversationContext('Hi', []), 'Hi');

  assert.equal(isStaleSessionError('Error: Session abc-123 not found'), true);
  assert.equal(isStaleSessionError('Conversation does not exist'), true);
  assert.equal(isStaleSessionError('Failed to resume thread xyz'), true);
  assert.equal(isStaleSessionError('Network timeout while connecting'), false);
});

test('LocalStateStore persists, scopes by cwd, and clears agentSessions', (t) => {
  const dir = createTempDir(t, 'partyvibe-agent-store-');
  const store = new LocalStateStore(dir);
  assert.deepEqual(store.getState().agentSessions, {});

  store.setAgentSession('agy', 'chat-1', 'conv-1', '/repo/wt-a');
  store.setAgentSession('claude', 'chat-1', 'sess-1', '/repo/wt-a');
  store.setAgentSession('agy', 'chat-2', 'conv-2', '/repo/wt-a');

  const reopened = new LocalStateStore(dir);
  assert.equal(reopened.getAgentSession('agy', 'chat-1', '/repo/wt-a')?.sessionId, 'conv-1');
  assert.equal(reopened.getAgentSession('claude', 'chat-1', '/repo/wt-a')?.sessionId, 'sess-1');
  assert.equal(reopened.getAgentSession('agy', 'chat-1', '/repo/other'), null);

  reopened.clearAgentSession('chat-1');
  assert.equal(reopened.getAgentSession('agy', 'chat-1'), null);
  assert.equal(reopened.getAgentSession('claude', 'chat-1'), null);
  assert.equal(reopened.getAgentSession('agy', 'chat-2')?.sessionId, 'conv-2');
});

test('LocalStateStore migrates legacy cursor agentSessions to grok on load (#181)', (t) => {
  const dir = createTempDir(t, 'partyvibe-cursor-mig-');
  const statePath = join(dir, 'partyvibe-state.json');
  writeFileSync(
    statePath,
    JSON.stringify({
      projects: [],
      openCodeSessions: {},
      agentSessions: {
        'cursor:chat-old': {
          agentType: 'cursor',
          sessionId: 'cur-legacy-1',
          cwd: '/repo/wt',
          updatedAt: 1700000000000,
        },
      },
      worktreeVisibility: {},
      preferredEditor: 'code',
      minimizeToTray: true,
      party: {
        serverUrl: 'http://127.0.0.1:4780',
        token: null,
        activeSpaceId: null,
      },
    }),
    'utf8',
  );

  const store = new LocalStateStore(dir);
  assert.equal(store.getAgentSession('grok', 'chat-old', '/repo/wt')?.sessionId, 'cur-legacy-1');
});

test('AgentSessionManager persists sessionId, resumes on turn 2, and isolates chats in same worktree', async (t) => {
  const dir = createTempDir(t, 'partyvibe-mgr-resume-');
  const logFile = join(dir, 'invocations.jsonl');
  const mockAgy = createMockCli(
    dir,
    'mock-agy',
    `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(logFile)}, JSON.stringify(args) + '\\n');
const resumeIdx = args.indexOf('--resume');
const convId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'conv-' + Math.random().toString(36).slice(2, 8);
console.log(JSON.stringify({ event: 'init', conversation_id: convId }));
console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'agent_response', state: 'DONE', text_delta: 'ok:' + convId } }));
console.log(JSON.stringify({ event: 'result', conversation_id: convId }));
`,
  );

  const configPath = join(dir, 'agents.local.json');
  writeFileSync(configPath, JSON.stringify({ agents: { agy: { command: mockAgy } } }));
  const prev = process.env.PARTYVIBE_AGENT_CONFIG;
  process.env.PARTYVIBE_AGENT_CONFIG = configPath;
  const store = new LocalStateStore(dir);
  const manager = new AgentSessionManager(store);
  t.after(() => {
    manager.stopAll();
    if (prev === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = prev;
  });

  // Turn 1 in chat-A
  const evA1: AgentEvent[] = [];
  await manager.runPrompt('wt-1', dir, 'agy', 'first', (_, e) => evA1.push(e), undefined, undefined, undefined, { chatId: 'chat-A' });
  await waitForStatus(evA1, 'idle');
  const savedA = store.getAgentSession('agy', 'chat-A', dir)?.sessionId;
  assert.ok(savedA && savedA.startsWith('conv-'));

  // Turn 2 in chat-A should pass --resume <savedA>
  const evA2: AgentEvent[] = [];
  await manager.runPrompt('wt-1', dir, 'agy', 'second', (_, e) => evA2.push(e), undefined, undefined, undefined, { chatId: 'chat-A' });
  await waitForStatus(evA2, 'idle');

  // Turn 1 in chat-B (same worktree!) must NOT reuse chat-A's session
  const evB1: AgentEvent[] = [];
  await manager.runPrompt('wt-1', dir, 'agy', 'other chat', (_, e) => evB1.push(e), undefined, undefined, undefined, { chatId: 'chat-B' });
  await waitForStatus(evB1, 'idle');
  const savedB = store.getAgentSession('agy', 'chat-B', dir)?.sessionId;
  assert.ok(savedB && savedB !== savedA);

  const calls = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]);
  assert.equal(calls.length, 3);
  assert.ok(!calls[0]!.includes('--resume'));
  assert.equal(calls[1]![calls[1]!.indexOf('--resume') + 1], savedA);
  assert.ok(!calls[2]!.includes('--resume'));
});

test('AgentSessionManager clears stale session and retries once with a fresh session', async (t) => {
  const dir = createTempDir(t, 'partyvibe-mgr-stale-');
  const mockClaude = createMockCli(
    dir,
    'mock-claude',
    `
const args = process.argv.slice(2);
const resumeIdx = args.indexOf('--resume');
if (resumeIdx >= 0 && args[resumeIdx + 1] === 'stale-id-999') {
  console.error('Error: Session stale-id-999 not found');
  process.exit(1);
}
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fresh-id-777' }));
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Recovered answer' }] } }));
console.log(JSON.stringify({ type: 'result', result: 'Recovered answer', session_id: 'fresh-id-777' }));
`,
  );

  const configPath = join(dir, 'agents.local.json');
  writeFileSync(configPath, JSON.stringify({ agents: { claude: { command: mockClaude } } }));
  const prev = process.env.PARTYVIBE_AGENT_CONFIG;
  process.env.PARTYVIBE_AGENT_CONFIG = configPath;
  const store = new LocalStateStore(dir);
  store.setAgentSession('claude', 'chat-stale', 'stale-id-999', dir);
  const manager = new AgentSessionManager(store);
  t.after(() => {
    manager.stopAll();
    if (prev === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = prev;
  });

  const events: AgentEvent[] = [];
  await manager.runPrompt('wt-1', dir, 'claude', 'hello again', (_, e) => events.push(e), undefined, undefined, undefined, { chatId: 'chat-stale' });
  await waitForStatus(events, 'idle');

  assert.equal(store.getAgentSession('claude', 'chat-stale', dir)?.sessionId, 'fresh-id-777');
  assert.equal(events.filter((e) => e.type === 'user_message').length, 1);
  const fullText = events
    .filter((e): e is Extract<AgentEvent, { type: 'assistant_text' }> => e.type === 'assistant_text')
    .map((e) => e.delta)
    .join('');
  assert.match(fullText, /начинаю новую сессию/i);
  assert.match(fullText, /Recovered answer/);
  assert.doesNotMatch(fullText, /stale-id-999 not found/);
});

test('AgentSessionManager prepends conversation context for kimi without duplicating UI user_message', async (t) => {
  const dir = createTempDir(t, 'partyvibe-mgr-kimi-');
  const receivedFile = join(dir, 'kimi-prompt.txt');
  const mockKimi = createMockCli(
    dir,
    'mock-kimi',
    `
import { writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const pIdx = args.indexOf('-p');
writeFileSync(${JSON.stringify(receivedFile)}, pIdx >= 0 ? args[pIdx + 1] : '', 'utf8');
console.log('42');
`,
  );

  const configPath = join(dir, 'agents.local.json');
  writeFileSync(configPath, JSON.stringify({ agents: { kimi: { command: mockKimi } } }));
  const prev = process.env.PARTYVIBE_AGENT_CONFIG;
  process.env.PARTYVIBE_AGENT_CONFIG = configPath;
  const manager = new AgentSessionManager();
  t.after(() => {
    manager.stopAll();
    if (prev === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = prev;
  });

  const events: AgentEvent[] = [];
  await manager.runPrompt(
    'wt-1',
    dir,
    'kimi',
    'What number?',
    (_, e) => events.push(e),
    undefined,
    undefined,
    undefined,
    {
      chatId: 'chat-kimi',
      contextTurns: [
        { role: 'user', text: 'Remember 42' },
        { role: 'assistant', text: 'Saved 42' },
      ],
    },
  );
  await waitForStatus(events, 'idle');

  const promptPassedToCli = readFileSync(receivedFile, 'utf8');
  assert.match(promptPassedToCli, /User: Remember 42/);
  assert.match(promptPassedToCli, /Assistant: Saved 42/);
  assert.match(promptPassedToCli, /Current message:\s+What number\?/);

  const userMsg = events.find((e): e is Extract<AgentEvent, { type: 'user_message' }> => e.type === 'user_message');
  assert.equal(userMsg?.text, 'What number?');
});
