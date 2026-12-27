import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { OpenCode } from '@opencode/client';
import {
  DEFAULT_IMAGE_ONLY_PROMPT,
  getAgentDescriptor,
} from '@partyvibe/agent-adapters';
import {
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_FILE_BYTES,
  MAX_PARTY_ATTACHMENT_LENGTH,
  redactAgentEvent,
  type AgentEvent,
} from '@partyvibe/shared';
import { AgentSessionManager } from '../src/daemon/agent-manager.ts';
import { validateAndSaveAttachments } from '../src/daemon/attachments.ts';
import { historyEvents, OpenCodeSessions } from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';
import {
  extractImagesFromClipboard,
  validateImageFile,
} from '../src/renderer/src/utils/imageAttachments.ts';

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

function makeFakeFile(name: string, type: string, size = 128, lastModified = 1000): File {
  return { name, type, size, lastModified } as unknown as File;
}

test('extractImagesFromClipboard handles screenshots, multiple files, text-only and empty clipboard', () => {
  assert.deepEqual(extractImagesFromClipboard(null), []);
  assert.deepEqual(extractImagesFromClipboard({ items: [], files: [] }), []);

  // Text-only clipboard
  assert.deepEqual(
    extractImagesFromClipboard({
      items: [{ kind: 'string', type: 'text/plain', getAsFile: () => null }],
      files: [],
    }),
    [],
  );

  // Screenshot PNG via clipboardData.items
  const screenshot = makeFakeFile('image.png', 'image/png', 2048, 1);
  const fromItems = extractImagesFromClipboard({
    items: [{ kind: 'file', type: 'image/png', getAsFile: () => screenshot }],
    files: [screenshot], // duplicate entry in files should be deduplicated
  });
  assert.equal(fromItems.length, 1);
  assert.equal(fromItems[0], screenshot);

  // Multiple images (items + files) and non-image file ignored
  const second = makeFakeFile('photo.webp', 'image/webp', 4096, 2);
  const pdf = makeFakeFile('doc.pdf', 'application/pdf', 1024, 3);
  const byExt = makeFakeFile('copied.jpg', '', 512, 4);
  const multi = extractImagesFromClipboard({
    items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'image/png', getAsFile: () => screenshot },
      { kind: 'file', type: 'application/pdf', getAsFile: () => pdf },
    ],
    files: [second, byExt, pdf],
  });
  assert.deepEqual(multi, [screenshot, second, byExt]);
});

test('validateImageFile enforces mime types, non-empty size and max file size', () => {
  assert.deepEqual(validateImageFile({ name: 'a.png', type: 'image/png', size: 100 }), {
    ok: true,
    mimeType: 'image/png',
  });
  assert.deepEqual(validateImageFile({ name: 'a.jpeg', type: '', size: 100 }), {
    ok: true,
    mimeType: 'image/jpeg',
  });
  assert.deepEqual(validateImageFile({ name: 'a.webp', type: 'image/webp', size: 100 }), {
    ok: true,
    mimeType: 'image/webp',
  });
  assert.deepEqual(validateImageFile({ name: 'a.gif', type: 'image/gif', size: 100 }), {
    ok: true,
    mimeType: 'image/gif',
  });

  const badMime = validateImageFile({ name: 'x.svg', type: 'image/svg+xml', size: 100 });
  assert.equal(badMime.ok, false);

  const empty = validateImageFile({ name: 'empty.png', type: 'image/png', size: 0 });
  assert.equal(empty.ok, false);

  const huge = validateImageFile({
    name: 'huge.png',
    type: 'image/png',
    size: MAX_IMAGE_FILE_BYTES + 1,
  });
  assert.equal(huge.ok, false);
});

test('validateAndSaveAttachments saves validated images under userData and rejects invalid payloads', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-att-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const saved = validateAndSaveAttachments(dir, 'chat/../unsafe:id', [
    {
      name: '../../evil/screen shot.png',
      mimeType: 'image/png',
      dataUrl: TINY_PNG_DATA_URL,
      previewDataUrl: TINY_PNG_DATA_URL,
    },
  ]);

  assert.equal(saved.length, 1);
  const first = saved[0]!;
  assert.ok(existsSync(first.filePath));
  // File must stay inside baseDir/attachments even with traversal attempts in chatId & name
  assert.ok(resolve(first.filePath).startsWith(resolve(join(dir, 'attachments'))));
  assert.equal(readFileSync(first.filePath).toString('base64'), TINY_PNG_BASE64);
  assert.equal(first.previewDataUrl, TINY_PNG_DATA_URL);

  // Exceeding attachment count limit
  const tooMany = Array.from({ length: MAX_IMAGE_ATTACHMENTS + 1 }, () => ({
    name: 'a.png',
    mimeType: 'image/png' as const,
    dataUrl: TINY_PNG_DATA_URL,
  }));
  assert.throws(() => validateAndSaveAttachments(dir, 'chat1', tooMany), /Максимум/);

  // Mismatched mimeType vs dataUrl
  assert.throws(
    () =>
      validateAndSaveAttachments(dir, 'chat1', [
        {
          name: 'a.jpg',
          mimeType: 'image/jpeg',
          dataUrl: TINY_PNG_DATA_URL,
        },
      ]),
    /Некорректные данные/,
  );

  // Unsupported mimeType
  assert.throws(
    () =>
      validateAndSaveAttachments(dir, 'chat1', [
        {
          name: 'a.svg',
          mimeType: 'image/svg+xml' as unknown as 'image/png',
          dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        },
      ]),
    /Неподдерживаемый формат/,
  );
});

test('redactAgentEvent strips local paths and oversized images while preserving safe previews', () => {
  const oversized = `data:image/png;base64,${'A'.repeat(MAX_PARTY_ATTACHMENT_LENGTH + 40)}`;
  const ev: AgentEvent = {
    id: 'u1',
    ts: 1,
    type: 'user_message',
    text: 'Check token sk-1234567890abcdefghij12345',
    attachments: [
      'C:\\Users\\secret\\shot.png',
      '/home/alice/.ssh/id_rsa',
      'file:///tmp/pic.png',
      TINY_PNG_DATA_URL,
      oversized,
    ],
  };

  const redacted = redactAgentEvent(ev);
  assert.equal(redacted.type, 'user_message');
  assert.equal(redacted.text, 'Check token [REDACTED_SECRET]');
  assert.deepEqual(redacted.attachments, [TINY_PNG_DATA_URL]);

  const onlyPaths = redactAgentEvent({
    id: 'u2',
    ts: 2,
    type: 'user_message',
    text: 'hi',
    attachments: ['/tmp/local.png'],
  });
  assert.equal(onlyPaths.type, 'user_message');
  assert.equal(onlyPaths.attachments, undefined);
});

test('agent descriptors build image args appropriately per CLI agent', () => {
  const img1 = join(tmpdir(), 'att-dir', 'a.png');
  const img2 = join(tmpdir(), 'att-dir', 'b.webp');

  const codex = getAgentDescriptor('codex')!;
  const codexArgs = codex.buildPromptArgs('', undefined, undefined, [img1, img2]);
  assert.deepEqual(codexArgs, [
    'exec',
    '--json',
    '--image',
    img1,
    '--image',
    img2,
    DEFAULT_IMAGE_ONLY_PROMPT,
  ]);

  const opencode = getAgentDescriptor('opencode')!;
  const opencodeArgs = opencode.buildPromptArgs('describe', 'prov/m', undefined, [img1]);
  assert.deepEqual(opencodeArgs, ['run', '--format', 'json', '--model', 'prov/m', '--file', img1, 'describe']);

  const claude = getAgentDescriptor('claude')!;
  const claudeArgs = claude.buildPromptArgs('check ui', undefined, undefined, [img1, img2]);
  assert.equal(claudeArgs[0], '-p');
  assert.ok(claudeArgs[1]!.includes('check ui'));
  assert.ok(claudeArgs[1]!.includes(img1));
  assert.ok(claudeArgs[1]!.includes(img2));
  assert.equal(claudeArgs.filter((a) => a === '--add-dir').length, 1);
  assert.equal(claudeArgs[claudeArgs.indexOf('--add-dir') + 1], dirname(img1));

  const agy = getAgentDescriptor('agy')!;
  const agyArgs = agy.buildPromptArgs('', undefined, 'high', [img1]);
  assert.ok(agyArgs[1]!.includes(DEFAULT_IMAGE_ONLY_PROMPT));
  assert.ok(agyArgs[1]!.includes(img1));
  assert.ok(agyArgs.includes('--add-dir'));

  const kimi = getAgentDescriptor('kimi')!;
  const kimiArgs = kimi.buildPromptArgs('look', undefined, undefined, [img1]);
  assert.equal(kimiArgs[0], '-p');
  assert.ok(kimiArgs[1]!.includes(img1));
});

test('OpenCodeSessions sends inline image files on prompt and restores them in historyEvents', async (t) => {
  const cwd = '/workspace/img';
  const model = { providerID: 'mock', id: 'vision' };
  const saved: Record<string, string> = {};
  const store = {
    getState: () => ({ openCodeSessions: saved }),
    setOpenCodeSession(id: string, value: string | null) {
      if (value) saved[id] = value;
      else delete saved[id];
    },
  } as LocalStateStore;
  const session = { id: 's-img', location: { directory: cwd }, model, time: {} };
  const promptBodies: unknown[] = [];
  let feed: ReadableStreamDefaultController<Uint8Array>;

  const client = OpenCode.make({
    baseUrl: 'http://mock.invalid',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\//, '');
      const signal = init!.signal!;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (path === 'event') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            feed = controller;
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      if (path === 'session') return Response.json({ data: session });
      if (path === 'session/s-img/prompt') {
        promptBodies.push(body);
        return Response.json({ data: { id: 'u-img', sessionID: 's-img', time: { created: 10 }, type: 'user' } });
      }
      return new Response(null, { status: 204 });
    },
  });

  const sessions = new OpenCodeSessions(store, async () => false, async () => client);
  t.after(() => sessions.stopAll());

  const events: AgentEvent[] = [];
  const run = sessions.run(
    'chat-img',
    cwd,
    '',
    'mock/vision',
    (e) => events.push(e),
    [
      {
        name: 'shot.png',
        mimeType: 'image/png',
        filePath: '/tmp/shot.png',
        dataUrl: TINY_PNG_DATA_URL,
        previewDataUrl: TINY_PNG_DATA_URL,
      },
    ],
  );
  await flush();
  feed!.enqueue(Buffer.from(`data: ${JSON.stringify({ id: 'e1', created: 1, type: 'server.connected', data: {} })}\n\n`));
  feed!.enqueue(Buffer.from(`data: ${JSON.stringify({ id: 'e2', created: 2, type: 'session.execution.succeeded', data: { sessionID: 's-img' } })}\n\n`));
  await run;

  assert.deepEqual(promptBodies, [
    {
      text: DEFAULT_IMAGE_ONLY_PROMPT,
      files: [{ uri: TINY_PNG_DATA_URL, source: { type: 'inline' }, name: 'shot.png' }],
    },
  ]);

  const userMsg = events.find((e) => e.type === 'user_message');
  assert.ok(userMsg && userMsg.type === 'user_message');
  assert.equal(userMsg.text, '');
  assert.deepEqual(userMsg.attachments, [TINY_PNG_DATA_URL]);

  // Verify history restoration decodes user message image files into data URLs
  const restored = historyEvents([
    {
      type: 'user',
      id: 'h1',
      time: { created: 5 },
      text: 'with image',
      files: [
        { data: TINY_PNG_BASE64, mime: 'image/png', source: { type: 'inline' }, name: 'shot.png' },
        { data: 'ignored', mime: 'text/plain', source: { type: 'inline' }, name: 'a.txt' },
      ],
    },
  ]);
  assert.deepEqual(restored, [
    { type: 'user_message', id: 'h1', ts: 5, text: 'with image', attachments: [TINY_PNG_DATA_URL] },
  ]);
});

test('AgentSessionManager passes saved attachment path to CLI args and emits preview data URLs in user_message', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-agent-att-'));
  const previousConfig = process.env.PARTYVIBE_AGENT_CONFIG;
  const manager = new AgentSessionManager();
  t.after(() => {
    manager.stopAll();
    if (previousConfig === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = previousConfig;
    rmSync(dir, { recursive: true, force: true });
  });

  const saved = validateAndSaveAttachments(dir, 'chat-cli', [
    { name: 'screen.png', mimeType: 'image/png', dataUrl: TINY_PNG_DATA_URL, previewDataUrl: TINY_PNG_DATA_URL },
  ]);

  // Override codex binary with node printing its argv so the test is cross-platform and offline
  const configPath = join(dir, 'agents.local.json');
  const scriptPath = join(dir, 'echo-args.cjs');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(scriptPath, 'console.log(JSON.stringify(process.argv.slice(2)));');
  const wrapper =
    process.platform === 'win32'
      ? (() => {
          const cmd = join(dir, 'mock-codex.cmd');
          writeFileSync(cmd, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
          return cmd;
        })()
      : (() => {
          const sh = join(dir, 'mock-codex.sh');
          writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
          return sh;
        })();
  writeFileSync(configPath, JSON.stringify({ agents: { codex: { command: wrapper } } }));
  process.env.PARTYVIBE_AGENT_CONFIG = configPath;

  const events: AgentEvent[] = [];
  const done = Promise.withResolvers<void>();
  const ok = await manager.runPrompt(
    'wt-cli',
    dir,
    'codex',
    '',
    (_wtId, ev) => {
      events.push(ev);
      if (ev.type === 'status' && (ev.state === 'idle' || ev.state === 'error')) done.resolve();
    },
    undefined,
    undefined,
    saved,
  );
  assert.equal(ok, true);
  await done.promise;

  const userMsg = events.find((e) => e.type === 'user_message');
  assert.ok(userMsg && userMsg.type === 'user_message');
  assert.equal(userMsg.text, '');
  assert.deepEqual(userMsg.attachments, [TINY_PNG_DATA_URL]);

  const assistantOutput = events
    .filter((e): e is Extract<AgentEvent, { type: 'assistant_text' }> => e.type === 'assistant_text')
    .map((e) => e.delta)
    .join('')
    .trim();
  const parsedArgs = JSON.parse(assistantOutput) as string[];
  assert.ok(parsedArgs.includes('--image'), `expected --image in args: ${assistantOutput}`);
  assert.equal(parsedArgs[parsedArgs.indexOf('--image') + 1], saved[0]!.filePath);
});
