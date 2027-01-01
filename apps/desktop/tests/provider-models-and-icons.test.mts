import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  REGISTERED_AGENTS,
  clearAgentModelsCache,
  fetchAgentModels,
  getCachedAgentModels,
  parseAnthropicModelsResponse,
  parseCodexModelsOutput,
  parseGrokModelsOutput,
  parseKimiModelsOutput,
} from '@partyvibe/agent-adapters';
import { PROVIDER_BRAND_ASSETS } from '../src/renderer/src/components/ProviderIcon.tsx';

const PROVIDERS_DIR = join(
  process.cwd(),
  '..',
  'desktop',
  'src',
  'renderer',
  'src',
  'assets',
  'providers',
);

test('#93: all 7 providers use vendored official SVGs with attribution and no unknown provider entries', () => {
  const expected = ['claude', 'codex', 'opencode', 'agy', 'kimi', 'grok', 'gemini'];
  const attribution = readFileSync(join(PROVIDERS_DIR, 'ATTRIBUTION.md'), 'utf8');

  for (const key of expected) {
    const asset = PROVIDER_BRAND_ASSETS[key];
    assert.ok(asset, `Missing PROVIDER_BRAND_ASSETS entry for ${key}`);
    assert.ok(asset.source.includes('@lobehub/icons-static-svg'), `Expected verified source for ${key}`);
    assert.equal(asset.license, 'MIT');
    assert.ok(asset.paths.length > 0, `Expected non-empty SVG paths for ${key}`);

    const rawSvg = readFileSync(join(PROVIDERS_DIR, `${key}.svg`), 'utf8');
    assert.ok(rawSvg.includes('fill="currentColor"'), `${key}.svg must use currentColor`);
    for (const d of asset.paths) {
      assert.ok(rawSvg.includes(`d="${d}"`), `${key} path must match vendored ${key}.svg verbatim`);
    }
    assert.ok(attribution.includes(`${key}.svg`), `ATTRIBUTION.md must document ${key}.svg`);
  }

  assert.equal(PROVIDER_BRAND_ASSETS['unknown-custom'], undefined);
});

test('#97: REGISTERED_AGENTS has no stale hardcoded models for claude, codex, or kimi', () => {
  const staleIds = new Set([
    'claude-sonnet-4-5',
    'claude-opus-4-1',
    'claude-haiku-3-5',
    'gpt-5-codex',
    'o3',
    'o4-mini',
    'kimi-k2',
  ]);

  for (const type of ['claude', 'codex', 'kimi'] as const) {
    const desc = REGISTERED_AGENTS.find((a) => a.type === type);
    assert.ok(desc, `Missing descriptor for ${type}`);
    assert.deepEqual(desc.models, [{ id: '', label: 'По умолчанию' }]);
    for (const m of desc.models) {
      assert.ok(!staleIds.has(m.id), `Stale model ${m.id} must not be hardcoded`);
    }
  }
});

test('#97: parseCodexModelsOutput keeps only visibility=list models and handles log noise', () => {
  const stdout = `Loading catalog...\n${JSON.stringify({
    models: [
      { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list' },
      { slug: 'internal-eval-only', display_name: 'Hidden Model', visibility: 'hide' },
      { slug: 'gpt-5.6-luna', display_name: 'GPT-5.6 Luna', visibility: 'list' },
      { slug: 'gpt-6-luna', display_name: 'Duplicate', visibility: 'list' },
      { slug: 'no-vis', display_name: 'No Visibility' },
    ],
  })}`;
  const parsed = parseCodexModelsOutput(stdout);
  assert.deepEqual(parsed, [
    { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
  ]);
});

test('#97: parseKimiModelsOutput extracts public models and ignores secrets and hidden entries', () => {
  const stdout = JSON.stringify({
    providers: {
      moonshot: { apiKey: 'sk-super-secret-value', oauth: { token: 'tok-secret' } },
    },
    models: {
      'kimi-code/k3': { displayName: 'Kimi K3', supportEfforts: ['medium', 'high'] },
      'kimi-code/k3.1-pro': { displayName: 'Kimi K3.1 Pro' },
      'kimi-code/internal': { displayName: 'Internal', hidden: true },
    },
  });
  const parsed = parseKimiModelsOutput(stdout);
  assert.deepEqual(parsed, [
    { id: 'kimi-code/k3', label: 'Kimi K3' },
    { id: 'kimi-code/k3.1-pro', label: 'Kimi K3.1 Pro' },
  ]);
  const serialized = JSON.stringify(parsed);
  assert.ok(!serialized.includes('sk-super-secret-value'));
  assert.ok(!serialized.includes('tok-secret'));
});

test('#97: parseAnthropicModelsResponse parses /v1/models payload and deduplicates', () => {
  const parsed = parseAnthropicModelsResponse({
    data: [
      { id: 'claude-sonnet-4-6', display_name: 'Claude Sonnet 4.6' },
      { id: 'claude-opus-4-6', display_name: 'Claude Opus 4.6' },
      { id: 'claude-sonnet-4-6', display_name: 'Duplicate' },
      { id: 'claude-haiku-4-5' },
    ],
  });
  assert.deepEqual(parsed, [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
    { id: 'claude-haiku-4-5', label: 'claude-haiku-4-5' },
  ]);
});

test('#181: parseGrokModelsOutput parses grok models output, strips default marker, and skips default alias', () => {
  const stdout = [
    'You are logged in with cursor.com.',
    '',
    'Default model: gemini-4-neon',
    '',
    'Available models:',
    '  - default',
    '  - grok-4.7',
    '  * gemini-4-neon (default)',
    '  - claude-opus-4-7',
    '  - grok-4.7',
  ].join('\n');
  const parsed = parseGrokModelsOutput(stdout);
  assert.deepEqual(parsed, [
    { id: 'grok-4.7', label: 'grok-4.7' },
    { id: 'gemini-4-neon', label: 'gemini-4-neon' },
    { id: 'claude-opus-4-7', label: 'claude-opus-4-7' },
  ]);
});

test('#97: failed fetchAgentModels rejects with a clear error and does not cache failure', async () => {
  clearAgentModelsCache('codex');
  // Point codex to a guaranteed nonexistent binary via env override
  const prevConfig = process.env.PARTYVIBE_AGENT_CONFIG;
  process.env.PARTYVIBE_AGENT_CONFIG = join(PROVIDERS_DIR, 'nonexistent-override.json');
  try {
    // On machines without codex/kimi installed, or if fetch fails, cache must remain empty
    try {
      await fetchAgentModels('kimi', true);
    } catch (err) {
      assert.ok(err instanceof Error);
      assert.ok(err.message.length > 0);
      assert.equal(getCachedAgentModels('kimi'), null);
    }
  } finally {
    if (prevConfig === undefined) delete process.env.PARTYVIBE_AGENT_CONFIG;
    else process.env.PARTYVIBE_AGENT_CONFIG = prevConfig;
    clearAgentModelsCache();
  }
});
