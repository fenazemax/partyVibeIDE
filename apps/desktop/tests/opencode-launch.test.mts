import assert from 'node:assert/strict';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { OpenCodeClient } from '@opencode/client';
import {
  findOrcaOpenCodeExecutable,
  unwrapWindowsOpenCodeCmdShim,
} from '@partyvibe/agent-adapters';
import type { AgentEvent } from '@partyvibe/shared';
import {
  OpenCodeSessions,
  PrivateOpenCodeServer,
  parseOpenCodeServerUrl,
} from '../src/daemon/opencode-sessions.ts';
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

test('#98: unwrapWindowsOpenCodeCmdShim resolves npm .cmd shim to native opencode.exe', (t) => {
  const dir = tempDir(t, 'partyvibe-oc-shim-');
  const cmdPath = join(dir, 'opencode.cmd');
  const exePath = join(dir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe');
  mkdirSync(join(dir, 'node_modules', '@opencode', 'cli', 'bin'), { recursive: true });
  writeFileSync(cmdPath, '@echo off\r\n');
  writeFileSync(exePath, '');

  assert.equal(unwrapWindowsOpenCodeCmdShim(cmdPath), exePath);
  assert.equal(unwrapWindowsOpenCodeCmdShim(exePath), null);
});

test('#98: PrivateOpenCodeServer spawns hidden non-detached server without --service and cleans up on stop', async () => {
  assert.equal(
    parseOpenCodeServerUrl('server listening on http://127.0.0.1:28894\n'),
    'http://127.0.0.1:28894',
  );

  let spawnCount = 0;
  let lastCmd = '';
  let lastArgs: string[] = [];
  let lastOpts: SpawnOptions | undefined;
  let killCount = 0;
  let connectedUrl = '';

  const fakeSpawn = ((cmd: string, args: readonly string[], opts: SpawnOptions) => {
    spawnCount++;
    lastCmd = cmd;
    lastArgs = [...args];
    lastOpts = opts;
    const child = new EventEmitter() as unknown as ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      exitCode: number | null;
      killed: boolean;
      pid?: number;
      kill: () => boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.killed = false;
    child.pid = undefined; // force child.kill path in unit test without running taskkill
    child.kill = () => {
      killCount++;
      child.killed = true;
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return true;
    };
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from(`server listening on http://127.0.0.1:${29000 + spawnCount}\n`));
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;

  const server = new PrivateOpenCodeServer(
    async () => ({ file: 'C:\\opencode\\opencode.exe', useShell: false, env: {} }),
    fakeSpawn,
    (baseUrl) => {
      connectedUrl = baseUrl;
      return { baseUrl } as unknown as OpenCodeClient;
    },
  );

  const client1 = await server.connect();
  const client2 = await server.connect();
  assert.equal(client1, client2);
  assert.equal(spawnCount, 1);
  assert.equal(lastCmd, 'C:\\opencode\\opencode.exe');
  assert.deepEqual(lastArgs, ['serve', '--port', '0', '--hostname', '127.0.0.1']);
  assert.ok(!lastArgs.includes('--service'), 'must never pass --service');
  assert.equal(lastOpts?.detached, false);
  assert.equal(lastOpts?.windowsHide, true);
  assert.equal(connectedUrl, 'http://127.0.0.1:29001');

  server.stop();
  assert.equal(killCount, 1);

  // Subsequent connect cleanly starts a new hidden server
  await server.connect();
  assert.equal(spawnCount, 2);
  assert.equal(connectedUrl, 'http://127.0.0.1:29002');
  server.stop();
  assert.equal(killCount, 2);
});

test('#179: PrivateOpenCodeServer passes Basic auth credentials to opencode serve and client headers', async () => {
  let spawnEnv: NodeJS.ProcessEnv | undefined;
  let capturedHeaders: Record<string, string> | undefined;

  const fakeSpawn = ((_cmd: string, _args: readonly string[], opts: SpawnOptions) => {
    spawnEnv = opts.env;
    const child = new EventEmitter() as unknown as ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      exitCode: number | null;
      killed: boolean;
      pid?: number;
      kill: () => boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.killed = false;
    child.pid = undefined;
    child.kill = () => {
      child.killed = true;
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return true;
    };
    queueMicrotask(() => {
      child.stdout.emit('data', Buffer.from('server listening on http://127.0.0.1:31337\n'));
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;

  const server = new PrivateOpenCodeServer(
    async () => ({ file: 'C:\\opencode\\opencode.exe', useShell: false, env: {} }),
    fakeSpawn,
    (baseUrl, headers) => {
      capturedHeaders = headers;
      return { baseUrl } as unknown as OpenCodeClient;
    },
  );

  await server.connect();
  server.stop();

  const username = spawnEnv?.OPENCODE_SERVER_USERNAME;
  const password = spawnEnv?.OPENCODE_SERVER_PASSWORD;
  assert.ok(username && username.length > 0, 'OPENCODE_SERVER_USERNAME must be passed to opencode serve');
  assert.ok(password && password.length >= 16, 'OPENCODE_SERVER_PASSWORD must be passed to opencode serve');
  assert.equal(
    capturedHeaders?.authorization,
    `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`,
  );
});

test('#179: PrivateOpenCodeServer prefers printed server password when opencode serve outputs one', async () => {
  let capturedHeaders: Record<string, string> | undefined;

  const fakeSpawn = ((_cmd: string, _args: readonly string[], _opts: SpawnOptions) => {
    const child = new EventEmitter() as unknown as ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      exitCode: number | null;
      killed: boolean;
      pid?: number;
      kill: () => boolean;
    };
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.killed = false;
    child.pid = undefined;
    child.kill = () => {
      child.killed = true;
      child.exitCode = 0;
      child.emit('exit', 0, null);
      return true;
    };
    queueMicrotask(() => {
      child.stdout.emit(
        'data',
        Buffer.from('server listening on http://127.0.0.1:31338\nserver password printed-secret-42\n'),
      );
    });
    return child;
  }) as unknown as typeof import('node:child_process').spawn;

  const server = new PrivateOpenCodeServer(
    async () => ({ file: 'C:\\opencode\\opencode.exe', useShell: false, env: {} }),
    fakeSpawn,
    (baseUrl, headers) => {
      capturedHeaders = headers;
      return { baseUrl } as unknown as OpenCodeClient;
    },
  );

  await server.connect();
  server.stop();

  assert.equal(
    capturedHeaders?.authorization,
    `Basic ${Buffer.from('opencode:printed-secret-42').toString('base64')}`,
  );
});
