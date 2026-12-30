import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import {
  getAgentDescriptor,
  parseAgentOutputLine,
  resolveAgentExecutable,
} from '@partyvibe/agent-adapters';

function withWindowsEnv(
  t: { after: (fn: () => void) => void },
  values: Partial<Record<'PATH' | 'LOCALAPPDATA' | 'USERPROFILE', string>>,
): void {
  const keys = ['PATH', 'LOCALAPPDATA', 'USERPROFILE'] as const;
  const previous = new Map<(typeof keys)[number], string | undefined>();
  for (const key of keys) {
    previous.set(key, process.env[key]);
    const value = values[key];
    if (value === undefined) continue;
    process.env[key] = value;
  }
  t.after(() => {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test('resolveAgentExecutable prefers an agy wrapper found on PATH on Windows', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-agy-path-'));
  const wrapperDir = join(dir, 'bin');
  const localAppData = join(dir, 'local');
  const homeDir = join(dir, 'home');
  const wrapperPath = join(wrapperDir, 'agy.cmd');
  mkdirSync(wrapperDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(join(localAppData, 'agy', 'bin'), { recursive: true });
  writeFileSync(wrapperPath, '@echo off\r\n');
  writeFileSync(join(localAppData, 'agy', 'bin', 'agy.exe'), '');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  withWindowsEnv(t, {
    PATH: `${wrapperDir}${delimiter}${process.env.PATH ?? ''}`,
    LOCALAPPDATA: localAppData,
    USERPROFILE: homeDir,
  });

  const resolved = resolveAgentExecutable('agy');
  assert.equal(resolved.file, wrapperPath);
  assert.equal(resolved.useShell, true);
});

test('resolveAgentExecutable falls back to ~/bin/agy.cmd when PATH has no agy wrapper', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-agy-home-wrapper-'));
  const emptyPathDir = join(dir, 'empty-bin');
  const localAppData = join(dir, 'local');
  const homeDir = join(dir, 'home');
  const wrapperPath = join(homeDir, 'bin', 'agy.cmd');
  mkdirSync(emptyPathDir, { recursive: true });
  mkdirSync(join(localAppData, 'agy', 'bin'), { recursive: true });
  mkdirSync(join(homeDir, 'bin'), { recursive: true });
  writeFileSync(wrapperPath, '@echo off\r\n');
  writeFileSync(join(localAppData, 'agy', 'bin', 'agy.exe'), '');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  withWindowsEnv(t, {
    PATH: emptyPathDir,
    LOCALAPPDATA: localAppData,
    USERPROFILE: homeDir,
  });

  const resolved = resolveAgentExecutable('agy');
  assert.equal(resolved.file, wrapperPath);
  assert.equal(resolved.useShell, true);
});

test('resolveAgentExecutable falls back to the installed agy binary when no wrapper exists', { skip: process.platform !== 'win32' }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-agy-direct-'));
  const emptyPathDir = join(dir, 'empty-bin');
  const localAppData = join(dir, 'local');
  const homeDir = join(dir, 'home');
  const directPath = join(localAppData, 'agy', 'bin', 'agy.exe');
  mkdirSync(emptyPathDir, { recursive: true });
  mkdirSync(join(localAppData, 'agy', 'bin'), { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(directPath, '');
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  withWindowsEnv(t, {
    PATH: emptyPathDir,
    LOCALAPPDATA: localAppData,
    USERPROFILE: homeDir,
  });

  const resolved = resolveAgentExecutable('agy');
  assert.equal(resolved.file, directPath);
  assert.equal(resolved.useShell, false);
});

test('agy runs with --dangerously-skip-permissions in print and interactive modes', () => {
  const agy = getAgentDescriptor('agy');
  assert.ok(agy);
  const args = agy.buildPromptArgs('fix the bug', 'model-x');
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(agy.interactiveArgs.includes('--dangerously-skip-permissions'));
  assert.deepEqual(args.slice(0, 2), ['-p', 'fix the bug']);
});

test('parseAgentOutputLine surfaces OpenCode V2 JSON events and structured error objects (#136)', () => {
  const errLine = JSON.stringify({
    type: 'error',
    error: { name: 'APIError', data: { message: 'Model opencode-go/deepseek-v4.1-flash rate limited' } },
  });
  const errEvents = parseAgentOutputLine(errLine, 'm1');
  assert.equal(errEvents.length, 1);
  assert.equal(errEvents[0]?.type, 'assistant_text');
  if (errEvents[0]?.type === 'assistant_text') {
    assert.ok(errEvents[0].delta.includes('rate limited'));
  }

  const v2Delta = parseAgentOutputLine(
    JSON.stringify({ type: 'session.text.delta', data: { delta: 'Привет из V2' } }),
    'm2',
  );
  assert.equal(v2Delta.length, 1);
  assert.equal(v2Delta[0]?.type === 'assistant_text' && v2Delta[0].delta, 'Привет из V2');

  const v2Fail = parseAgentOutputLine(
    JSON.stringify({
      type: 'session.execution.failed',
      data: { error: { message: 'Provider returned 500' } },
    }),
    'm3',
  );
  assert.equal(v2Fail.length, 1);
  assert.ok(v2Fail[0]?.type === 'assistant_text' && v2Fail[0].delta.includes('Provider returned 500'));
});
