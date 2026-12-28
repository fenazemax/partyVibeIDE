import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  clearOpenCodeVersionCache,
  detectInstalledAgents,
  resolveAgentLaunch,
  resolveTerminalAgentExecutable,
} from '@partyvibe/agent-adapters';
import { OPENCODE_V2_REQUIRED_MESSAGE } from '@partyvibe/shared';
import { runCliTurn } from '../src/daemon/tui/cli-runner.ts';

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function isolateOpenCodeEnv(
  t: TestContext,
  options: { pathEntries: string[]; config?: string },
): void {
  const root = tempDir(t, 'partyvibe-opencode-env-');
  const home = join(root, 'home');
  const appData = join(root, 'appdata');
  const localAppData = join(root, 'localappdata');
  mkdirSync(home, { recursive: true });
  mkdirSync(appData, { recursive: true });
  mkdirSync(localAppData, { recursive: true });

  const keys = [
    'PATH',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'PARTYVIBE_AGENT_CONFIG',
  ];
  const previous = new Map<string, string | undefined>();
  for (const key of keys) previous.set(key, process.env[key]);

  process.env.PATH = options.pathEntries.join(delimiter);
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.APPDATA = appData;
  process.env.LOCALAPPDATA = localAppData;
  process.env.XDG_CONFIG_HOME = join(root, 'xdg');
  process.env.PARTYVIBE_AGENT_CONFIG = options.config ?? join(root, 'missing-agents.local.json');
  clearOpenCodeVersionCache();

  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    clearOpenCodeVersionCache();
  });
}

function createOpenCodeShim(
  dir: string,
  versionOutput: string,
  failureStderr?: string,
): string {
  mkdirSync(dir, { recursive: true });
  if (process.platform === 'win32') {
    const file = join(dir, 'opencode.cmd');
    const lines = [
      '@echo off',
      'if "%1"=="--version" (',
      `  echo ${versionOutput}`,
      '  exit /b 0',
      ')',
      ...(failureStderr
        ? [`echo ${failureStderr} 1>&2`, 'exit /b 1']
        : ['echo ok', 'exit /b 0']),
    ];
    writeFileSync(file, `${lines.join('\r\n')}\r\n`, 'utf8');
    return file;
  }
  const file = join(dir, 'opencode');
  const lines = [
    '#!/bin/sh',
    `if [ "$1" = "--version" ]; then echo '${versionOutput}'; exit 0; fi`,
    failureStderr ? `echo '${failureStderr}' 1>&2; exit 1` : 'echo ok; exit 0',
  ];
  writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  chmodSync(file, 0o755);
  return file;
}

test('resolveAgentLaunch prefers OpenCode v2 even when v1 comes first in PATH', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-prefer-v2-');
  const v1Dir = join(root, 'v1');
  const v2OldDir = join(root, 'v2-old');
  const v2NewDir = join(root, 'v2-new');
  createOpenCodeShim(v1Dir, 'opencode v1.19.6');
  createOpenCodeShim(v2OldDir, 'opencode v2.6.4');
  const newest = createOpenCodeShim(v2NewDir, 'opencode v2.7.1');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir, v2OldDir, v2NewDir] });

  const launch = await resolveAgentLaunch('opencode');
  assert.equal(launch.file, newest);
  assert.equal(launch.useShell, process.platform === 'win32');

  const terminal = await resolveTerminalAgentExecutable('opencode');
  assert.equal(terminal.file, newest);
});

test('resolveAgentLaunch explains that OpenCode v2 is required when only v1 exists, while terminal falls back to v1', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-only-v1-');
  const v1Dir = join(root, 'v1');
  const v1File = createOpenCodeShim(v1Dir, 'opencode v1.19.6');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir] });

  await assert.rejects(
    resolveAgentLaunch('opencode'),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, OPENCODE_V2_REQUIRED_MESSAGE);
      return true;
    },
  );
  const terminal = await resolveTerminalAgentExecutable('opencode');
  assert.equal(terminal.file, v1File);
});

test('agents.local override is trusted without OpenCode version validation', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-override-');
  const v1Dir = join(root, 'v1');
  const v2Dir = join(root, 'v2');
  const overrideFile = createOpenCodeShim(join(root, 'override'), 'opencode v1.0.0');
  createOpenCodeShim(v2Dir, 'opencode v2.6.4');
  const config = join(root, 'agents.local.json');
  writeFileSync(config, JSON.stringify({ agents: { opencode: { command: overrideFile } } }), 'utf8');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir, v2Dir], config });

  const launch = await resolveAgentLaunch('opencode');
  assert.equal(launch.file, overrideFile);
});

test('detectInstalledAgents marks OpenCode unavailable when only v1 exists', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-detect-v1-');
  const v1Dir = join(root, 'v1');
  createOpenCodeShim(v1Dir, 'opencode v1.19.6');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir] });

  const detected = await detectInstalledAgents();
  assert.equal(detected.find((agent) => agent.type === 'opencode')?.available, false);
});

test('detectInstalledAgents reports OpenCode v2 when it is available', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-detect-v2-');
  const v1Dir = join(root, 'v1');
  const v2Dir = join(root, 'v2');
  createOpenCodeShim(v1Dir, 'opencode v1.19.6');
  createOpenCodeShim(v2Dir, 'opencode v2.6.4');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir, v2Dir] });

  const detected = await detectInstalledAgents();
  const opencode = detected.find((agent) => agent.type === 'opencode');
  assert.equal(opencode?.available, true);
  assert.match(opencode?.version ?? '', /2\.6\.4/);
});

test('runCliTurn surfaces a friendly v2-required error when only OpenCode v1 is installed', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-turn-v1-');
  const v1Dir = join(root, 'v1');
  createOpenCodeShim(v1Dir, 'opencode v1.19.6');
  isolateOpenCodeEnv(t, { pathEntries: [v1Dir] });

  await assert.rejects(
    runCliTurn({
      agentType: 'opencode',
      model: 'default',
      cwd: root,
      prompt: 'hello',
      signal: new AbortController().signal,
      onSessionId: () => {},
      onDelta: () => {},
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, OPENCODE_V2_REQUIRED_MESSAGE);
      return true;
    },
  );
});

test('runCliTurn maps OpenCode V1 V2-permissions stderr to the actionable v2 message', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-turn-permissions-');
  const binDir = join(root, 'bin');
  createOpenCodeShim(
    binDir,
    'opencode v2.6.4',
    'V2 permissions are not supported by OpenCode V1. Use V1 "permission" rules or run opencode2.',
  );
  isolateOpenCodeEnv(t, { pathEntries: [binDir] });

  await assert.rejects(
    runCliTurn({
      agentType: 'opencode',
      model: 'default',
      cwd: root,
      prompt: 'hello',
      signal: new AbortController().signal,
      onSessionId: () => {},
      onDelta: () => {},
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, OPENCODE_V2_REQUIRED_MESSAGE);
      return true;
    },
  );
});

test('runCliTurn shows an exit-code message for unrecognized technical stderr', async (t) => {
  const root = tempDir(t, 'partyvibe-oc-turn-stderr-');
  const binDir = join(root, 'bin');
  createOpenCodeShim(binDir, 'opencode v2.6.4', 'weird native failure at /opt/agent/index.js:12:3');
  isolateOpenCodeEnv(t, { pathEntries: [binDir] });

  await assert.rejects(
    runCliTurn({
      agentType: 'opencode',
      model: 'default',
      cwd: root,
      prompt: 'hello',
      signal: new AbortController().signal,
      onSessionId: () => {},
      onDelta: () => {},
    }),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        'Не удалось запустить OpenCode: агент завершился с ошибкой (код 1). Попробуй ещё раз.',
      );
      return true;
    },
  );
});
