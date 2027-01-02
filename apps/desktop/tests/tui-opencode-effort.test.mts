import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { OpenCode } from '@opencode/client';
import type { AgentEvent } from '@partyvibe/shared';
import {
  formatOpenCodeModelSelection,
  OpenCodeSessions,
} from '../src/daemon/opencode-sessions.ts';
import type { LocalStateStore } from '../src/daemon/store.ts';
import { listCliModels, resolveCliModelName } from '../src/daemon/tui/cli-runner.ts';
import { TuiRuntime, type AgentTurn, type RuntimeEvent } from '../src/daemon/tui/runtime.ts';
import {
  buildTuiSelectCommand,
  matchCatalogModelForLegacyBinding,
  prepareImportedTuiBinding,
} from '../src/main/tui-select.ts';
import {
  groupModelsIntoFamilies,
  resolveEffortForFamily,
  resolveModelForFamily,
} from '../src/renderer/src/components/ProviderModelPopover.tsx';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const CWD = '/workspace/project';

type Call = { path: string; query: URLSearchParams; body: unknown; signal: AbortSignal };

function createOpenCodeFixture(t: TestContext) {
  const saved: Record<string, string> = {};
  const store = {
    getState: () => ({ openCodeSessions: saved }),
    setOpenCodeSession(id: string, value: string | null) {
      if (value) saved[id] = value;
      else delete saved[id];
    },
  } as LocalStateStore;

  const catalogModels = [
    {
      providerID: 'opencode-go',
      id: 'deepseek-v4.1-flash',
      type: 'chat',
      enabled: true,
      variants: [{ id: 'low' }, { id: 'high' }, { id: 'max' }],
    },
    {
      providerID: 'opencode-go',
      id: 'plain-chat',
      type: 'chat',
      enabled: true,
      variants: [],
    },
  ];

  const session: {
    id: string;
    location: { directory: string };
    model: { providerID: string; id: string; variant?: string };
    time: Record<string, unknown>;
  } = {
    id: 'oc-sess-1',
    location: { directory: CWD },
    model: { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'high' },
    time: {},
  };

  const calls: Call[] = [];
  let feed: ReadableStreamDefaultController<Uint8Array>;

  const client = OpenCode.make({
    baseUrl: 'http://mock.invalid',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\//, '');
      const signal = init!.signal!;
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, query: url.searchParams, body, signal });

      if (path === 'event') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            feed = controller;
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
          },
        });
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
      }
      if (path === 'model') return Response.json({ data: catalogModels });
      if (path === 'session') {
        const reqBody = body as { model: { providerID: string; id: string; variant?: string } };
        session.model = reqBody.model;
        return Response.json({ data: session });
      }
      if (path === 'session/active') return Response.json({ data: {} });
      if (path === 'session/oc-sess-1') return Response.json({ data: session });
      if (path === 'session/oc-sess-1/model') {
        const reqBody = body as { model: { providerID: string; id: string; variant?: string } };
        session.model = reqBody.model;
        return new Response(null, { status: 204 });
      }
      if (path === 'session/oc-sess-1/prompt') {
        return Response.json({
          data: { id: 'u-1', sessionID: session.id, time: { created: 1 }, type: 'user' },
        });
      }
      if (path === 'session/oc-sess-1/interrupt') return Response.json({ interrupted: true });
      throw new Error(`Unexpected mock OpenCode route: ${path}`);
    },
  });

  const sessions = new OpenCodeSessions(store, async () => false, async () => client);
  t.after(() => sessions.stopAll());

  let seq = 0;
  function emitSse(type: string, fields: Record<string, unknown> = {}) {
    const data = type === 'server.connected' ? {} : { sessionID: session.id, ...fields };
    const event = { id: `evt-${++seq}`, created: seq, type, data };
    feed.enqueue(Buffer.from(`data: ${JSON.stringify(event)}\n\n`));
  }

  async function runTurn(chatId: string, prompt: string, model?: string, effort?: string) {
    const events: AgentEvent[] = [];
    const formatted = formatOpenCodeModelSelection(model, effort);
    const pending = sessions.run(chatId, CWD, prompt, formatted, (ev) => events.push(ev));
    await flush();
    emitSse('server.connected');
    emitSse('session.text.ended', { assistantMessageID: `m-${seq}`, ordinal: 0, text: 'ok' });
    emitSse('session.execution.succeeded');
    await pending;
    return events;
  }

  return { sessions, calls, runTurn };
}

test('#195: OpenCode model selection through TuiHost select helper preserves supportedEfforts and forwards effort changes to OpenCode', async (t) => {
  const oc = createOpenCodeFixture(t);
  const rawModels = await oc.sessions.models(CWD);

  // Chat UI and TUI see the exact same efforts for opencode-go/deepseek-v4.1-flash and plain-chat
  const chatFamilies = groupModelsIntoFamilies(rawModels);
  const chatDeepseek = chatFamilies.find((f) => f.baseId === 'opencode-go/deepseek-v4.1-flash');
  const chatPlain = chatFamilies.find((f) => f.baseId === 'opencode-go/plain-chat');
  assert.deepEqual(chatDeepseek?.efforts, ['low', 'high', 'max']);
  assert.deepEqual(chatPlain?.efforts, []);
  assert.equal(resolveEffortForFamily(chatPlain, 'high'), '');
  assert.equal(resolveModelForFamily(chatDeepseek!, 'max'), 'opencode-go/deepseek-v4.1-flash#max');

  const tuiCatalog = await listCliModels('opencode', {
    openCodeModels: async () => rawModels,
  });
  const tuiDeepseek = tuiCatalog.models.find((m) => m.slug === 'opencode-go/deepseek-v4.1-flash');
  const tuiPlain = tuiCatalog.models.find((m) => m.slug === 'opencode-go/plain-chat');
  assert.deepEqual(tuiDeepseek?.efforts, ['low', 'high', 'max']);
  assert.equal(tuiPlain?.efforts, undefined);

  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-195-tui-'));
  const dbPath = join(dir, 'sessions.sqlite');
  const turns: AgentTurn[] = [];
  let runtime = new TuiRuntime(dbPath, () => {}, async (turn, delta) => {
    turns.push(turn);
    await oc.runTurn(turn.session, turn.input.at(-1)!.content, turn.model, turn.effort);
    delta('ok');
  });
  t.after(() => {
    try { runtime.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  const events: RuntimeEvent[] = [];
  runtime.attach('c1', dir, 'wt', (ev) => events.push(structuredClone(ev)));
  const initial = events.at(-1)!;
  assert.equal(initial.type, 'state');
  const session = initial.active;

  // Simulate Rust TUI sending Request::Select through TuiHost.command()
  const selectInput = buildTuiSelectCommand(
    {
      type: 'select',
      session,
      account: 'cli:opencode',
      model: tuiDeepseek!.slug,
      effort: 'high',
      supportedEfforts: tuiDeepseek!.efforts ?? [],
      defaultEffort: tuiDeepseek!.defaultEffort,
    },
    (account, model) => {
      assert.equal(account, 'cli:opencode');
      return resolveCliModelName('opencode', model);
    },
  );
  assert.deepEqual(selectInput.supportedEfforts, ['low', 'high', 'max']);

  runtime.dispatch('c1', selectInput);
  const afterSelect = events.at(-1)!;
  assert.equal(afterSelect.type, 'state');
  assert.equal(afterSelect.model, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(afterSelect.effort, 'high');
  assert.deepEqual(afterSelect.supportedEfforts, ['low', 'high', 'max']);

  // Changing effort to 'max' (non-legacy token) succeeds and persists
  runtime.dispatch('c1', { type: 'effort', session, effort: 'max' });
  const afterMax = events.at(-1)!;
  assert.equal(afterMax.type, 'state');
  assert.equal(afterMax.effort, 'max');
  assert.deepEqual(afterMax.supportedEfforts, ['low', 'high', 'max']);

  // First turn sends opencode-go/deepseek-v4.1-flash#max to OpenCode
  runtime.dispatch('c1', { type: 'send', session, text: 'hello with max' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.effort, 'max');
  assert.deepEqual(
    oc.calls.filter((c) => c.path === 'session').map((c) => c.body),
    [
      {
        location: { directory: CWD },
        model: { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'max' },
        title: 'PartyVibeIDE',
      },
    ],
  );

  // Switch effort to 'low' and send another turn -> OpenCode switches variant to 'low'
  runtime.dispatch('c1', { type: 'effort', session, effort: 'low' });
  runtime.dispatch('c1', { type: 'send', session, text: 'hello with low' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(turns.length, 2);
  assert.equal(turns[1]!.effort, 'low');
  assert.deepEqual(
    oc.calls.filter((c) => c.path === 'session/oc-sess-1/model').map((c) => c.body),
    [
      {
        model: { providerID: 'opencode-go', id: 'deepseek-v4.1-flash', variant: 'low' },
      },
    ],
  );

  // Model without effort support clears effort and blocks /effort in TUI too
  const plainSelect = buildTuiSelectCommand(
    {
      type: 'select',
      session,
      account: 'cli:opencode',
      model: tuiPlain!.slug,
      supportedEfforts: tuiPlain!.efforts ?? [],
    },
    (_account, model) => resolveCliModelName('opencode', model),
  );
  runtime.dispatch('c1', plainSelect);
  const afterPlain = events.at(-1)!;
  assert.equal(afterPlain.type, 'state');
  assert.equal(afterPlain.effort, '');
  assert.deepEqual(afterPlain.supportedEfforts, []);

  runtime.dispatch('c1', { type: 'effort', session, effort: 'high' });
  const rejectedPlain = events.at(-1)!;
  assert.equal(rejectedPlain.type, 'error');
  assert.match(rejectedPlain.message, /does not support reasoning effort/i);

  // Restart preserves supportedEfforts for re-selected model
  runtime.dispatch('c1', selectInput);
  runtime.close();
  runtime = new TuiRuntime(dbPath);
  const restoredEvents: RuntimeEvent[] = [];
  runtime.attach('c2', dir, 'wt', (ev) => restoredEvents.push(structuredClone(ev)));
  const restored = restoredEvents.at(-1)!;
  assert.equal(restored.type, 'state');
  assert.equal(restored.effort, 'high');
  assert.deepEqual(restored.supportedEfforts, ['low', 'high', 'max']);
});

test('#195: previously saved legacy TUI sessions (supportedEfforts = NULL) hydrate automatically and work after model re-selection', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-195-legacy-'));
  const dbPath = join(dir, 'sessions.sqlite');
  let runtime: TuiRuntime | undefined;
  t.after(() => {
    try { runtime?.close(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // Seed legacy TUI database as saved before #195 (effort present, supportedEfforts NULL)
  {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, tree TEXT NOT NULL, title TEXT, visited INTEGER NOT NULL) STRICT;
        CREATE TABLE bindings (
          session TEXT PRIMARY KEY REFERENCES sessions(id),
          account TEXT NOT NULL,
          model TEXT NOT NULL,
          modelName TEXT NOT NULL,
          effort TEXT NOT NULL DEFAULT 'medium',
          supportedEfforts TEXT
        ) STRICT;
        INSERT INTO sessions(id, tree, title, visited) VALUES ('legacy-oc', '${dir.replaceAll("'", "''")}', 'Legacy OC', 2);
        INSERT INTO bindings(session, account, model, modelName, effort, supportedEfforts)
          VALUES ('legacy-oc', 'cli:opencode', 'opencode-go/deepseek-v4.1-flash', 'OpenCode · opencode-go/deepseek-v4.1-flash', 'high', NULL);
        INSERT INTO sessions(id, tree, title, visited) VALUES ('legacy-plain', '${dir.replaceAll("'", "''")}', 'Legacy Plain', 1);
        INSERT INTO bindings(session, account, model, modelName, effort, supportedEfforts)
          VALUES ('legacy-plain', 'cli:opencode', 'opencode-go/plain-chat', 'OpenCode · opencode-go/plain-chat', 'medium', NULL);
      `);
    } finally {
      db.close();
    }
  }

  runtime = new TuiRuntime(dbPath, () => {}, async () => {});
  const events: RuntimeEvent[] = [];
  runtime.attach('c1', dir, 'wt', (ev) => events.push(structuredClone(ev)));

  const initial = events.at(-1)!;
  assert.equal(initial.type, 'state');
  assert.equal(initial.active, 'legacy-oc');
  assert.equal(initial.effort, 'high');
  assert.equal(initial.supportedEfforts, undefined);

  const catalog = [
    { slug: 'default', name: 'OpenCode (default)' },
    { slug: 'opencode-go/deepseek-v4.1-flash', name: 'opencode-go/deepseek-v4.1-flash', efforts: ['low', 'high', 'max'] },
    { slug: 'opencode-go/plain-chat', name: 'opencode-go/plain-chat' },
  ];

  // Hydrate legacy OpenCode model with efforts -> preserves 'high' and unlocks 'low'/'high'/'max'
  const matchedOc = matchCatalogModelForLegacyBinding(catalog, 'opencode', initial.model!);
  assert.ok(matchedOc);
  runtime.hydrateBindingEfforts('c1', {
    session: 'legacy-oc',
    account: 'cli:opencode',
    model: initial.model!,
    nextModel: matchedOc.model.slug,
    supportedEfforts: matchedOc.model.efforts ?? [],
    defaultEffort: matchedOc.model.defaultEffort,
  });

  const hydratedOc = events.at(-1)!;
  assert.equal(hydratedOc.type, 'state');
  assert.equal(hydratedOc.effort, 'high');
  assert.deepEqual(hydratedOc.supportedEfforts, ['low', 'high', 'max']);

  // Switching effort to 'max' now succeeds without even re-selecting the model
  runtime.dispatch('c1', { type: 'effort', session: 'legacy-oc', effort: 'max' });
  const afterMax = events.at(-1)!;
  assert.equal(afterMax.type, 'state');
  assert.equal(afterMax.effort, 'max');

  // Open legacy model without effort support -> hydration clears stale 'medium' and locks /effort
  runtime.dispatch('c1', { type: 'open', session: 'legacy-plain' });
  const plainBefore = events.at(-1)!;
  assert.equal(plainBefore.type, 'state');
  assert.equal(plainBefore.effort, 'medium');
  assert.equal(plainBefore.supportedEfforts, undefined);

  const matchedPlain = matchCatalogModelForLegacyBinding(catalog, 'opencode', plainBefore.model!);
  assert.ok(matchedPlain);
  runtime.hydrateBindingEfforts('c1', {
    session: 'legacy-plain',
    account: 'cli:opencode',
    model: plainBefore.model!,
    nextModel: matchedPlain.model.slug,
    supportedEfforts: matchedPlain.model.efforts ?? [],
  });
  const hydratedPlain = events.at(-1)!;
  assert.equal(hydratedPlain.type, 'state');
  assert.equal(hydratedPlain.effort, '');
  assert.deepEqual(hydratedPlain.supportedEfforts, []);
});

test('#195: imported Chat UI OpenCode session splits #variant so TUI effort changes apply cleanly', () => {
  const imported = prepareImportedTuiBinding({
    agentType: 'opencode',
    model: 'opencode-go/deepseek-v4.1-flash#high',
    effort: 'high',
  });
  assert.equal(imported.account, 'cli:opencode');
  assert.equal(imported.model, 'opencode-go/deepseek-v4.1-flash');
  assert.equal(imported.effort, 'high');
  assert.equal(imported.supportedEfforts, undefined);

  const importedDefault = prepareImportedTuiBinding({
    agentType: 'opencode',
    model: '',
  });
  assert.equal(importedDefault.model, 'default');
  assert.equal(importedDefault.effort, '');
  assert.deepEqual(importedDefault.supportedEfforts, []);

  // formatOpenCodeModelSelection combines base model + effort and ignores default/empty
  assert.equal(
    formatOpenCodeModelSelection('opencode-go/deepseek-v4.1-flash', 'max'),
    'opencode-go/deepseek-v4.1-flash#max',
  );
  assert.equal(
    formatOpenCodeModelSelection('opencode-go/deepseek-v4.1-flash#high', 'high'),
    'opencode-go/deepseek-v4.1-flash#high',
  );
  assert.equal(formatOpenCodeModelSelection('opencode-go/plain-chat', ''), 'opencode-go/plain-chat');
  assert.equal(formatOpenCodeModelSelection('default', 'high'), undefined);
});

test('#195: TuiHost and main/index.ts wire select effort forwarding and OpenCode effort submission', () => {
  const tuiHostSrc = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'main', 'tui-host.ts'), 'utf8');
  const mainIndexSrc = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'main', 'index.ts'), 'utf8');

  assert.match(
    tuiHostSrc,
    /buildTuiSelectCommand\(/,
    'TuiHost.command() must delegate select normalization to buildTuiSelectCommand so supportedEfforts/defaultEffort are never dropped',
  );
  assert.match(
    tuiHostSrc,
    /hydrate-efforts/,
    'TuiHost must hydrate legacy bindings missing supportedEfforts',
  );
  assert.match(
    mainIndexSrc,
    /formatOpenCodeModelSelection\(/,
    'main/index.ts submitOpenCode must format OpenCode model + effort via formatOpenCodeModelSelection',
  );
  assert.match(
    mainIndexSrc,
    /submitOpenCode\(\s*worktreeId,\s*sessionId,\s*cwd,\s*prompt,\s*emit,\s*model,\s*attachments,\s*share,\s*undefined,\s*effort/,
    'TUI unified bridge runCliTurn must pass effort to submitOpenCode',
  );
});
