import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { OpenCodeClient } from '@opencode/client';
import { findOrcaOpenCodeExecutable } from '@partyvibe/agent-adapters';
import type { AgentEvent } from '@partyvibe/shared';
import { OpenCodeSessions } from '../src/daemon/opencode-sessions.ts';
import { LocalStateStore } from '../src/daemon/store.ts';

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('findOrcaOpenCodeExecutable picks the highest semver OpenCode v2 binary from Orca runtimes', (t) => {
  if (process.platform === 'darwin') return;
  const fakeAppData = tempDir(t, 'partyvibe-orca-rt-');
  const binName = process.platform === 'win32' ? 'opencode.exe' : 'opencode';
  const vOld = join(fakeAppData, 'orca', 'agent-runtimes', 'opencode2', '2.6.6');
  const vNew = join(fakeAppData, 'orca', 'agent-runtimes', 'opencode2', '2.6.10');
  mkdirSync(vOld, { recursive: true });
  mkdirSync(vNew, { recursive: true });
  writeFileSync(join(vOld, binName), '');
  writeFileSync(join(vNew, binName), '');

  const envKey = process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME';
  const prev = process.env[envKey];
  process.env[envKey] = fakeAppData;
  t.after(() => {
    if (prev === undefined) delete process.env[envKey];
    else process.env[envKey] = prev;
  });

  assert.equal(findOrcaOpenCodeExecutable(), join(vNew, binName));
});

test('OpenCodeSessions.models retries cold-start empty model.list responses until providers load', async (t) => {
  const dir = tempDir(t, 'partyvibe-oc-models-');
  const store = new LocalStateStore(dir);
  let calls = 0;
  const fakeClient = {
    model: {
      list: async () => {
        calls++;
        if (calls < 3) return { data: [] };
        return {
          data: [
            { providerID: 'opencode-go', id: 'glm-5.4', enabled: true, type: 'chat', variants: [] },
          ],
        };
      },
    },
  } as unknown as OpenCodeClient;

  const sessions = new OpenCodeSessions(store, async () => false, async () => fakeClient);
  const models = await sessions.models(dir);
  assert.equal(calls, 3);
  assert.deepEqual(models, [
    { id: '', label: 'OpenCode · по умолчанию' },
    { id: 'opencode-go/glm-5.4', label: 'opencode-go/glm-5.4' },
  ]);
});

test('OpenCodeSessions.run warms up providers and retries model.default on cold start', async (t) => {
  const dir = tempDir(t, 'partyvibe-oc-default-');
  const store = new LocalStateStore(dir);
  let createdModel: { providerID: string; id: string } | null = null;
  let defaultCalls = 0;
  let listCalls = 0;

  const fakeClient = {
    command: { list: async () => ({ data: [] }) },
    model: {
      default: async () => {
        defaultCalls++;
        if (defaultCalls === 1) return { data: null };
        return { data: { providerID: 'opencode-go', id: 'kimi-k3.1-pro', enabled: true, type: 'chat', variants: [] } };
      },
      list: async () => {
        listCalls++;
        if (listCalls === 1) return { data: [] };
        return {
          data: [
            { providerID: 'opencode-go', id: 'kimi-k3.1-pro', enabled: true, type: 'chat', variants: [] },
          ],
        };
      },
    },
    session: {
      create: async (args: { model: { providerID: string; id: string } }) => {
        createdModel = args.model;
        return {
          id: 'ses-1',
          location: { directory: dir },
          model: args.model,
          time: { created: 1, updated: 1, archived: null },
        };
      },
      prompt: async () => ({ id: 'msg-1', time: { created: 2 } }),
      interrupt: async () => {},
    },
    event: {
      subscribe: () => ({
        async *[Symbol.asyncIterator]() {
          yield { type: 'server.connected', id: 'e0', created: 1, data: {} };
          yield { type: 'session.execution.succeeded', id: 'e1', created: 3, data: { sessionID: 'ses-1' } };
        },
      }),
    },
  } as unknown as OpenCodeClient;

  const sessions = new OpenCodeSessions(store, async () => false, async () => fakeClient);
  const events: AgentEvent[] = [];
  await sessions.run('chat-1', dir, 'hello', undefined, (ev) => events.push(ev));

  assert.equal(defaultCalls, 2);
  assert.deepEqual(createdModel, { providerID: 'opencode-go', id: 'kimi-k3.1-pro' });
  assert.ok(events.some((e) => e.type === 'user_message' && e.text === 'hello'));
});
