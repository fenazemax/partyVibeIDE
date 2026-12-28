import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const RENDERER = join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src');
const MAIN = join(ROOT, 'apps', 'desktop', 'src', 'main');

function walk(dir: string, extensions: string[]): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full, extensions));
    else if (extensions.some((ext) => name.endsWith(ext))) files.push(full);
  }
  return files;
}

// These places may inspect the raw error text: the formatter itself and the
// worktree-removal branch that decides whether to offer a force delete.
const ALLOWED_RAW_LINES = new Set([
  'const rawMessage = err instanceof Error ? err.message : String(err);',
]);

test('renderer UI code never passes raw error objects or messages into UI surfaces', () => {
  const rawPattern = new RegExp([
    String.raw`(?<![A-Za-z0-9_$])(?:err|error|e|forceErr)\s*(?:\?\.)?\.message\b`,
    String.raw`String\s*\(\s*(?:err|error|e|forceErr)\s*\)`,
    String.raw`instanceof\s+Error`,
    String.raw`\$\{\s*(?:err|error|forceErr)\b`,
    String.raw`\b(?:setToast|setError|setModelError|setGraphError|setCommitError|setStatus)\s*\(\s*(?:err|error)\b`,
  ].join('|'), 'g');

  const offenders: string[] = [];
  for (const file of walk(RENDERER, ['.ts', '.tsx'])) {
    const relativePath = relative(ROOT, file).replace(/\\/g, '/');
    if (relativePath.endsWith('/utils/errors.ts')) continue;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (!rawPattern.test(line)) return;
      rawPattern.lastIndex = 0;
      if (ALLOWED_RAW_LINES.has(line.trim())) return;
      offenders.push(`${relativePath}:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `Raw error details can leak into UI:\n${offenders.join('\n')}`);
});

test('all main-process IPC invoke handlers go through the safe wrapper', () => {
  const offenders: string[] = [];
  for (const file of walk(MAIN, ['.ts'])) {
    const relativePath = relative(ROOT, file).replace(/\\/g, '/');
    if (relativePath.endsWith('/main/ipc.ts')) continue;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, index) => {
      if (/\bipcMain\.handle\s*\(/.test(line)) offenders.push(`${relativePath}:${index + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `Direct ipcMain.handle bypasses error logging/formatting:\n${offenders.join('\n')}`);
});
