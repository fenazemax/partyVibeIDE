import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { scanText, splitByBaseline } from './ui-guardrails.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui-guardrails.mjs');

function ruleIds(source, file = 'components/Demo.tsx', rules = {}) {
  return scanText(file, source, rules).map((finding) => finding.rule);
}

test('no-emoji flags emoji in product UI', () => {
  assert.deepEqual(ruleIds(`<button>✨ Generate</button>`), ['no-emoji']);
});

test('no-emoji respects allowFiles for party zones', () => {
  const rules = { 'no-emoji': { allowFiles: ['components/BingoWidget.tsx'] } };
  assert.deepEqual(ruleIds(`<span>🏆</span>`, 'components/BingoWidget.tsx', rules), []);
  assert.deepEqual(ruleIds(`<span>🏆</span>`, 'components/Other.tsx', rules), ['no-emoji']);
});

test('tokens are allowed but raw palette and literal colors are not', () => {
  const clean = `<div className="bg-[var(--bg-elevated)]/90 text-[var(--text-primary)] border-[var(--border-hairline)] gap-2 rounded-md" />`;
  assert.deepEqual(ruleIds(clean), []);

  assert.deepEqual(ruleIds(`<span className="text-amber-300">warn</span>`), ['no-raw-palette']);
  assert.deepEqual(ruleIds(`<span className="bg-[#3B82F6]">blue</span>`), ['no-literal-color']);
  assert.deepEqual(ruleIds(`<span style={{ color: '#ff0000' }} />`), ['no-literal-color']);
});

test('no-gradient, no-glow-neon, no-transition-all and no-oversized-radius detect their tells', () => {
  assert.deepEqual(ruleIds(`<div className="bg-gradient-to-r from-purple-500 to-blue-500" />`), [
    'no-raw-palette',
    'no-gradient',
  ]);
  assert.deepEqual(ruleIds(`<div className="bg-clip-text text-transparent" />`), ['no-gradient']);
  assert.deepEqual(ruleIds(`<div className="shadow-[0_0_8px_rgba(56,193,114,0.6)]" />`), [
    'no-glow-neon',
  ]);
  assert.deepEqual(ruleIds(`<div className="transition-all duration-200" />`), [
    'no-transition-all',
  ]);
  assert.deepEqual(ruleIds(`<div className="rounded-2xl" />`), ['no-oversized-radius']);
  assert.deepEqual(ruleIds(`<div className="rounded-xl" />`), []);
});

test('backdrop-blur is only allowed on a full-screen scrim', () => {
  const scrim = `<div className="fixed inset-0 z-50 bg-black/60 p-4 backdrop-blur-[2px]" />`;
  assert.deepEqual(ruleIds(scrim), []);
  const glassPanel = `<div className="rounded-lg bg-[var(--bg-rail)]/90 backdrop-blur-sm" />`;
  assert.deepEqual(ruleIds(glassPanel), ['no-decorative-blur']);
});

test('only lucide-react may provide UI icons', () => {
  assert.deepEqual(ruleIds(`import { X, Check } from 'lucide-react';`), []);
  assert.deepEqual(ruleIds(`import { X } from 'react-icons/fa';`), ['no-foreign-icon-library']);
  assert.deepEqual(ruleIds(`import { X } from '@heroicons/react/24/outline';`), [
    'no-foreign-icon-library',
  ]);
});

test('no-boxed-flat-controls flags bordered or surface-filled tablists, radiogroups and tabs', () => {
  const boxedTablist = `
    <div
      role="tablist"
      className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5"
    >
  `;
  assert.deepEqual(ruleIds(boxedTablist), ['no-boxed-flat-controls']);

  const boxedTab = `
    <button
      type="button"
      role="tab"
      className="rounded px-2 bg-[var(--bg-elevated)] text-[var(--text-primary)]"
    >Чат</button>
  `;
  assert.deepEqual(ruleIds(boxedTab), ['no-boxed-flat-controls']);

  const flatControls = `
    <div role="tablist" className="inline-flex items-center gap-0.5">
      <button type="button" role="tab" className="rounded-md bg-transparent text-[var(--accent)] hover:bg-[var(--bg-hover)]">Чат</button>
    </div>
  `;
  assert.deepEqual(ruleIds(flatControls), []);
});

test('splitByBaseline lets legacy findings through and flags anything above the baseline', () => {
  const findings = scanText(
    'components/Demo.tsx',
    `<span className="text-amber-300" />\n<span className="bg-red-500" />`,
  );
  assert.equal(findings.length, 2);
  const { fresh, legacy } = splitByBaseline(findings, {
    'components/Demo.tsx': { 'no-raw-palette': 1 },
  });
  assert.equal(legacy.length, 1);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].line, 2);
});

test('CLI passes on a clean tree and fails on a new violation', () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), 'pv-ui-guardrails-'));
  try {
    const components = path.join(fixture, 'components');
    mkdirSync(components);
    const baseline = path.join(fixture, 'baseline.json');
    writeFileSync(baseline, JSON.stringify({ counts: {} }));
    writeFileSync(path.join(components, 'Demo.tsx'), `<div className="rounded-md" />\n`);

    const clean = spawnSync(process.execPath, [SCRIPT, '--root', fixture, '--baseline', baseline], {
      encoding: 'utf8',
    });
    assert.equal(clean.status, 0, clean.stderr);

    writeFileSync(
      path.join(components, 'Demo.tsx'),
      `<div className="rounded-md" />\n<span className="text-amber-300" />\n`,
    );
    const dirty = spawnSync(process.execPath, [SCRIPT, '--root', fixture, '--baseline', baseline], {
      encoding: 'utf8',
    });
    assert.equal(dirty.status, 1);
    assert.match(dirty.stderr, /components\/Demo\.tsx:2\s+no-raw-palette/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
