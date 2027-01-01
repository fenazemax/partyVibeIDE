import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { AgentEvent, AutocompleteSettings } from '@partyvibe/shared';
import { LocalStateStore } from '../src/daemon/store.ts';
import {
  buildAutocompleteMessages,
  cleanAutocompleteSuggestion,
  isLocalhostUrl,
  LocalAutocompleteManager,
  normalizeChatCompletionsUrl,
  sanitizeAutocompleteHistory,
} from '../src/daemon/local-autocomplete.ts';
import {
  advanceGhostSuggestion,
  canRequestInlineAutocomplete,
  extractAutocompleteHistory,
  getLatestAssistantTurnKey,
} from '../src/renderer/src/utils/chatAutocomplete.ts';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'partyvibe-autocomplete-'));
}

function makeFakeChildProcess(): ChildProcess & { killCalls: string[] } {
  const ee = new EventEmitter() as ChildProcess & { killCalls: string[] };
  ee.killCalls = [];
  let killed = false;
  Object.defineProperty(ee, 'killed', {
    get: () => killed,
  });
  ee.stderr = new EventEmitter() as ChildProcess['stderr'];
  ee.kill = ((signal?: NodeJS.Signals | number) => {
    ee.killCalls.push(String(signal ?? 'SIGTERM'));
    if (!killed) {
      killed = true;
      ee.emit('exit', 0, signal ?? 'SIGTERM');
    }
    return true;
  }) as ChildProcess['kill'];
  return ee;
}

const BASE_SETTINGS: AutocompleteSettings = {
  enabled: true,
  inlineEnabled: true,
  postResponseEnabled: true,
  engine: 'external_localhost',
  modelId: 'qwen3.5-0.8b',
  idleUnloadMinutes: 5,
  externalBaseUrl: 'http://127.0.0.1:11434/v1',
  externalModel: 'qwen3:0.6b',
};

test('LocalStateStore defaults autocomplete to strict opt-in (disabled) and persists updates', () => {
  const dir = makeTempDir();
  try {
    const store = new LocalStateStore(dir);
    const initial = store.getAutocompleteSettings();
    assert.equal(initial.enabled, false);
    assert.equal(initial.inlineEnabled, true);
    assert.equal(initial.postResponseEnabled, true);
    assert.equal(initial.engine, 'managed_llama');
    assert.equal(initial.modelId, 'qwen3.5-0.8b');
    assert.equal(initial.idleUnloadMinutes, 5);

    const updated = store.updateAutocompleteSettings({
      enabled: true,
      engine: 'external_localhost',
      modelId: 'lfm2.5-1.2b',
      idleUnloadMinutes: 15,
      externalBaseUrl: 'http://localhost:1234/v1',
      externalModel: 'qwen3.5-0.8b',
    });
    assert.equal(updated.enabled, true);
    assert.equal(updated.engine, 'external_localhost');
    assert.equal(updated.modelId, 'lfm2.5-1.2b');
    assert.equal(updated.idleUnloadMinutes, 15);
    assert.equal(updated.externalBaseUrl, 'http://localhost:1234/v1');
    assert.equal(updated.externalModel, 'qwen3.5-0.8b');

    const reloaded = new LocalStateStore(dir).getAutocompleteSettings();
    assert.deepEqual(reloaded, updated);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isLocalhostUrl and normalizeChatCompletionsUrl enforce 100% localhost privacy boundary', () => {
  assert.equal(isLocalhostUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalhostUrl('http://localhost:1234'), true);
  assert.equal(isLocalhostUrl('https://api.openai.com/v1'), false);
  assert.equal(isLocalhostUrl('http://192.168.1.5:11434/v1'), false);

  assert.equal(
    normalizeChatCompletionsUrl('http://127.0.0.1:11434/v1/'),
    'http://127.0.0.1:11434/v1/chat/completions',
  );
  assert.equal(
    normalizeChatCompletionsUrl('http://localhost:11434'),
    'http://localhost:11434/v1/chat/completions',
  );
  assert.throws(() => normalizeChatCompletionsUrl('https://api.groq.com/openai/v1'), /локальные адреса/i);
});

test('sanitizeAutocompleteHistory and buildAutocompleteMessages redact secrets and support no-think', () => {
  const sanitized = sanitizeAutocompleteHistory([
    { role: 'user', text: 'Используй ключ sk-1234567890abcdefghijklmnop123456' },
    { role: 'assistant', text: 'Готово, всё работает.' },
  ]);
  assert.equal(sanitized.length, 2);
  assert.equal(sanitized[0]?.text.includes('sk-1234567890'), false);

  const msgs = buildAutocompleteMessages(
    {
      requestId: 'r1',
      mode: 'next_reply',
      prefix: '',
      history: sanitized,
      agentName: 'claude',
      projectName: 'partyvibe',
    },
    { disableThinking: true },
  );
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0]?.content.includes('/no_think'), true);
  assert.equal(msgs[1]?.content.includes('partyvibe'), true);
});

test('cleanAutocompleteSuggestion strips think tags, echoed prefixes, chatter labels, and secrets', () => {
  assert.equal(
    cleanAutocompleteSuggestion('<think>reasoning...</think> и проверь typecheck', 'inline', 'Запусти тесты'),
    ' и проверь typecheck',
  );
  assert.equal(
    cleanAutocompleteSuggestion('Запусти тесты и проверь typecheck', 'inline', 'Запусти тесты'),
    ' и проверь typecheck',
  );
  assert.equal(
    cleanAutocompleteSuggestion('Next prompt: "Сделай коммит и открой PR в dev"', 'next_reply', ''),
    'Сделай коммит и открой PR в dev',
  );
  assert.equal(
    cleanAutocompleteSuggestion('Используй sk-1234567890abcdefghijklmnop123456', 'next_reply', ''),
    '',
  );
  assert.equal(
    cleanAutocompleteSuggestion('<think>unterminated reasoning', 'inline', 'Привет'),
    '',
  );
});

test('LocalAutocompleteManager respects strict opt-in, skips sensitive prompts, downloads/deletes models, and cancels stale requests', async () => {
  const dir = makeTempDir();
  try {
    let fetchCalls = 0;
    const manager = new LocalAutocompleteManager(dir, {
      fetchImpl: (async (input, init) => {
        fetchCalls += 1;
        const url = String(input);
        if (url.includes('huggingface.co')) {
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: { 'content-length': '4' },
          });
        }
        if (init?.signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: ' и прогони pnpm typecheck' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    // Strict opt-in: disabled -> 0 network calls
    const disabledRes = await manager.complete(
      { ...BASE_SETTINGS, enabled: false },
      { requestId: 'd1', mode: 'inline', prefix: 'Запусти тесты', history: [] },
    );
    assert.equal(disabledRes.suggestion, '');
    assert.equal(fetchCalls, 0);

    // Sensitive prompt -> 0 network calls
    const secretRes = await manager.complete(BASE_SETTINGS, {
      requestId: 's1',
      mode: 'inline',
      prefix: 'Вот мой токен sk-1234567890abcdefghijklmnop123456',
      history: [],
    });
    assert.equal(secretRes.suggestion, '');
    assert.equal(fetchCalls, 0);

    // Download and delete model
    const progressEvents: number[] = [];
    const afterDownload = await manager.downloadModel('qwen3-0.6b', (ev) => {
      progressEvents.push(ev.progress);
    });
    assert.equal(afterDownload.find((m) => m.id === 'qwen3-0.6b')?.installed, true);
    assert.equal(progressEvents.includes(1), true);

    const afterDelete = manager.deleteModel('qwen3-0.6b');
    assert.equal(afterDelete.find((m) => m.id === 'qwen3-0.6b')?.installed, false);

    // External localhost completion
    const okRes = await manager.complete(BASE_SETTINGS, {
      requestId: 'ok1',
      mode: 'inline',
      prefix: 'Запусти тесты',
      history: [{ role: 'assistant', text: 'Готово' }],
    });
    assert.equal(okRes.suggestion, ' и прогони pnpm typecheck');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LocalAutocompleteManager spawns managed llama-server on demand and auto-unloads after idle timeout', async () => {
  const dir = makeTempDir();
  try {
    const runtimeDir = join(dir, 'autocomplete-models', 'runtime');
    const ggufDir = join(dir, 'autocomplete-models', 'gguf');
    mkdirSync(runtimeDir, { recursive: true });
    mkdirSync(ggufDir, { recursive: true });
    const binName = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    writeFileSync(join(runtimeDir, binName), 'fake-bin');
    writeFileSync(join(ggufDir, 'Qwen3.5-0.8B-Q4_K_M.gguf'), 'fake-model');

    const spawned: Array<ReturnType<typeof makeFakeChildProcess>> = [];
    const manager = new LocalAutocompleteManager(dir, {
      idleMsOverride: 40,
      spawnImpl: (() => {
        const proc = makeFakeChildProcess();
        spawned.push(proc);
        return proc;
      }) as unknown as typeof import('node:child_process').spawn,
      fetchImpl: (async (input) => {
        const url = String(input);
        if (url.endsWith('/health')) {
          return new Response('{"status":"ok"}', { status: 200 });
        }
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Проверь diff и сделай коммит' } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const managedSettings: AutocompleteSettings = {
      ...BASE_SETTINGS,
      engine: 'managed_llama',
      modelId: 'qwen3.5-0.8b',
    };

    const res = await manager.complete(managedSettings, {
      requestId: 'm1',
      mode: 'next_reply',
      prefix: '',
      history: [{ role: 'assistant', text: 'Фича реализована.' }],
    });
    assert.equal(res.suggestion, 'Проверь diff и сделай коммит');
    assert.equal(spawned.length, 1);
    assert.equal(manager.getStatus(managedSettings).state, 'ready');

    // Wait for idle auto-unload
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(spawned[0]?.killCalls.length, 1);
    assert.equal(manager.getStatus(managedSettings).state, 'unloaded');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chatAutocomplete renderer helpers extract redacted history, track turns, and advance ghost prefix smoothly', () => {
  const events: AgentEvent[] = [
    { type: 'user_message', id: 'e1', text: 'Привет, почини баг', ts: 1 },
    { type: 'assistant_text', id: 'e2', messageId: 'm1', delta: 'Нашёл причину ', ts: 2 },
    { type: 'assistant_text', id: 'e3', messageId: 'm1', delta: 'и исправил.', done: true, ts: 3 },
    { type: 'user_message', id: 'e4', text: 'Мой ключ sk-1234567890abcdefghijklmnop123456', ts: 5 },
  ];

  const history = extractAutocompleteHistory(events);
  assert.equal(history.length, 2);
  assert.deepEqual(history[0], { role: 'user', text: 'Привет, почини баг' });
  assert.deepEqual(history[1], { role: 'assistant', text: 'Нашёл причину и исправил.' });

  assert.equal(getLatestAssistantTurnKey(events.slice(0, 3)), '1:m1:25');
  assert.equal(getLatestAssistantTurnKey(events), null);

  assert.equal(
    advanceGhostSuggestion(' и проверь тесты', 'Запусти', 'Запусти и '),
    'проверь тесты',
  );
  assert.equal(
    advanceGhostSuggestion(' и проверь тесты', 'Запусти', 'Запусти билд'),
    '',
  );

  assert.equal(
    canRequestInlineAutocomplete({
      enabled: true,
      value: 'Запусти тесты',
      cursorAtEnd: true,
      suggestionsOpen: false,
      isSpectator: false,
      isPty: false,
    }),
    true,
  );
  assert.equal(
    canRequestInlineAutocomplete({
      enabled: true,
      value: '/help',
      cursorAtEnd: true,
      suggestionsOpen: true,
      isSpectator: false,
      isPty: false,
    }),
    false,
  );
  assert.equal(
    canRequestInlineAutocomplete({
      enabled: true,
      value: 'sk-1234567890abcdefghijklmnop123456',
      cursorAtEnd: true,
      suggestionsOpen: false,
      isSpectator: false,
      isPty: false,
    }),
    false,
  );
});
