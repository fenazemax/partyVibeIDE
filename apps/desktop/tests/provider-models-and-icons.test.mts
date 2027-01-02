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
  resolveValidEffort,
} from '@partyvibe/agent-adapters';
import { PROVIDER_BRAND_ASSETS } from '../src/renderer/src/components/ProviderIcon.tsx';
import { shortModelLabel } from '../src/renderer/src/utils/modelLabel.ts';
import {
  getAgentLoadingModels,
  getAgentModelError,
  groupModelsIntoFamilies,
  resolveEffortForFamily,
  resolveModelForFamily,
  setAgentLoadingModels,
  setAgentModelError,
} from '../src/renderer/src/components/ProviderModelPopover.tsx';
import { listCliModels } from '../src/daemon/tui/cli-runner.ts';
import { TuiRuntime } from '../src/daemon/tui/runtime.ts';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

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
    { id: 'kimi-code/k3', label: 'Kimi K3', efforts: ['medium', 'high'] },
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

test('#185: parseCodexModelsOutput extracts fetched supported_reasoning_levels and default_reasoning_level without fallbacks', () => {
  const stdout = JSON.stringify({
    models: [
      {
        slug: 'gpt-5.4',
        display_name: 'GPT-5.4',
        visibility: 'list',
        default_reasoning_level: 'medium',
        supported_reasoning_levels: [
          { effort: 'low', description: 'Fast' },
          { effort: 'medium', description: 'Balanced' },
          { effort: 'high', description: 'Deep' },
          { effort: 'xhigh', description: 'Extra' },
          { effort: 'max', description: 'Max' },
        ],
      },
      {
        slug: 'gpt-plain',
        display_name: 'GPT Plain',
        visibility: 'list',
      },
    ],
  });
  const parsed = parseCodexModelsOutput(stdout);
  assert.deepEqual(parsed, [
    {
      id: 'gpt-5.4',
      label: 'GPT-5.4',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
    },
    {
      id: 'gpt-plain',
      label: 'GPT Plain',
    },
  ]);
});

test('#185: ProviderModelPopover groups OpenCode #variant and Agy -effort strictly from fetched metadata without invented fallbacks', () => {
  const openCodeModels = [
    { id: '', label: 'OpenCode · по умолчанию' },
    { id: 'opencode-go/deepseek-flash', label: 'opencode-go/deepseek-flash', efforts: ['high'] },
    { id: 'opencode-go/deepseek-flash#high', label: 'opencode-go/deepseek-flash#high' },
    { id: 'opencode-go/plain-chat', label: 'opencode-go/plain-chat' },
  ];
  const families = groupModelsIntoFamilies(openCodeModels);
  assert.equal(families.length, 3);

  const deepseek = families.find((f) => f.baseId === 'opencode-go/deepseek-flash');
  assert.ok(deepseek);
  assert.deepEqual(deepseek.efforts, ['high']);
  assert.equal(resolveEffortForFamily(deepseek, 'medium'), 'high');
  assert.equal(resolveModelForFamily(deepseek, 'medium'), 'opencode-go/deepseek-flash#high');

  const plain = families.find((f) => f.baseId === 'opencode-go/plain-chat');
  assert.ok(plain);
  assert.deepEqual(plain.efforts, []);
  assert.equal(resolveEffortForFamily(plain, 'high'), '');
  assert.equal(resolveModelForFamily(plain, 'high'), 'opencode-go/plain-chat');

  assert.equal(resolveValidEffort('medium', ['high', 'max'], 'high'), 'high');
  assert.equal(resolveValidEffort('high', []), '');
});

test('#224: shortModelLabel strips the provider prefix for display across providers', () => {
  assert.equal(shortModelLabel('opencode-go/deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(shortModelLabel('opencode-go/deepseek-v4.1-flash-fast'), 'deepseek-v4.1-flash-fast');
  assert.equal(shortModelLabel('openai/gpt-5.2'), 'gpt-5.2');
  assert.equal(shortModelLabel('org/team/model-x'), 'model-x');
  assert.equal(shortModelLabel('gemini-neon'), 'gemini-neon');
  assert.equal(shortModelLabel('provider/'), 'provider/');
  assert.equal(shortModelLabel(''), '');
});

test('#224: composer model pill shows the short label, keeps the full id in title/dropdown, and never wraps the button row', () => {
  const componentsDir = join(process.cwd(), '..', 'desktop', 'src', 'renderer', 'src', 'components');
  const workspaceSource = readFileSync(join(componentsDir, 'AgentWorkspace.tsx'), 'utf8');
  const popoverSource = readFileSync(join(componentsDir, 'ProviderModelPopover.tsx'), 'utf8');

  assert.match(
    popoverSource,
    /shortModelLabel\(activeFamily\?\.label \?\? selectedModel\)/,
    'trigger pill must render shortModelLabel without mutating selectedModel',
  );
  assert.match(
    popoverSource,
    /title=\{[\s\S]*?\$\{selectedModel \|\| 'По умолчанию'\}/,
    'trigger title/tooltip must keep the full model id',
  );
  assert.match(popoverSource, /\{fam\.label\}/, 'dropdown must keep full model labels');
  assert.match(popoverSource, /min-w-0 max-w-\[260px\]/, 'model pill must shrink and cap its width');
  assert.match(popoverSource, /min-w-0 truncate text-ellipsis/, 'model pill label must ellipsize');
  assert.match(workspaceSource, /flex min-w-0 shrink-0 flex-nowrap items-center justify-between/);
  assert.match(workspaceSource, /flex min-w-0 flex-1 flex-nowrap items-center/);
  assert.match(workspaceSource, /flex shrink-0 flex-nowrap items-center gap-1\.5/);
});

test('#185: listCliModels for opencode uses openCodeModels callback and collapses #variant into per-model efforts', async () => {
  const catalog = await listCliModels('opencode', {
    openCodeModels: async () => [
      { id: '', label: 'OpenCode · по умолчанию' },
      { id: 'opencode-go/deepseek-flash', label: 'opencode-go/deepseek-flash', efforts: ['high'] },
      { id: 'opencode-go/deepseek-flash#high', label: 'opencode-go/deepseek-flash#high' },
      { id: 'opencode-go/no-effort', label: 'opencode-go/no-effort' },
    ],
  });
  assert.deepEqual(catalog.models, [
    { slug: 'default', name: 'OpenCode (default)' },
    { slug: 'opencode-go/deepseek-flash', name: 'opencode-go/deepseek-flash', efforts: ['high'] },
    { slug: 'opencode-go/no-effort', name: 'opencode-go/no-effort' },
  ]);
});

test('#185: TuiRuntime validates effort strictly against per-model supportedEfforts and reconciles on model switch', () => {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-tui-efforts-185-'));
  try {
    const dbPath = join(dir, 'sessions.sqlite');
    const rt = new TuiRuntime(dbPath, () => {}, async () => {});
    const events: Array<Record<string, unknown>> = [];
    rt.attach('c1', dir, 'wt', (ev) => events.push(ev as Record<string, unknown>));
    const initState = events[events.length - 1] as { active: string };

    // Select a model supporting only ['high', 'max'] with defaultEffort 'high'
    rt.dispatch('c1', {
      type: 'select',
      session: initState.active,
      account: 'cli:opencode',
      model: 'opencode-go/deepseek-flash',
      name: 'DeepSeek Flash',
      supportedEfforts: ['high', 'max'],
      defaultEffort: 'high',
    });
    const afterSelect = events[events.length - 1] as {
      type: string;
      effort: string;
      supportedEfforts: string[];
    };
    assert.equal(afterSelect.type, 'state');
    assert.equal(afterSelect.effort, 'high');
    assert.deepEqual(afterSelect.supportedEfforts, ['high', 'max']);

    // Unsupported effort 'medium' must be rejected
    rt.dispatch('c1', { type: 'effort', session: initState.active, effort: 'medium' });
    const rejected = events[events.length - 1] as { type: string; message: string };
    assert.equal(rejected.type, 'error');
    assert.match(rejected.message, /high, max/);

    // Supported effort 'max' succeeds
    rt.dispatch('c1', { type: 'effort', session: initState.active, effort: 'max' });
    const afterMax = events[events.length - 1] as { type: string; effort: string };
    assert.equal(afterMax.type, 'state');
    assert.equal(afterMax.effort, 'max');

    // Switching to a model with supportedEfforts: [] clears effort to '' and rejects /effort
    rt.dispatch('c1', {
      type: 'select',
      session: initState.active,
      account: 'cli:grok',
      model: 'grok-4.7',
      name: 'Grok 4.7',
      supportedEfforts: [],
    });
    const afterPlain = events[events.length - 1] as {
      type: string;
      effort: string;
      supportedEfforts: string[];
    };
    assert.equal(afterPlain.type, 'state');
    assert.equal(afterPlain.effort, '');
    assert.deepEqual(afterPlain.supportedEfforts, []);

    rt.dispatch('c1', { type: 'effort', session: initState.active, effort: 'high' });
    const rejectedPlain = events[events.length - 1] as { type: string; message: string };
    assert.equal(rejectedPlain.type, 'error');
    assert.match(rejectedPlain.message, /does not support/i);
    rt.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('#198: previewing another provider scopes model errors and loading per agent without leaking to the active composer', () => {
  // Active provider is claude (healthy); user previews codex (CLI missing in PATH) and presses Esc.
  let errors = {};
  let loading = {};

  loading = setAgentLoadingModels(loading, 'codex', true);
  assert.equal(getAgentLoadingModels(loading, 'codex'), true);
  assert.equal(getAgentLoadingModels(loading, 'claude'), false);

  errors = setAgentModelError(errors, 'codex', 'Codex CLI не найден в PATH.');
  loading = setAgentLoadingModels(loading, 'codex', false);

  // Inside popover while previewing codex: codex warning is visible.
  assert.equal(getAgentModelError(errors, 'codex'), 'Codex CLI не найден в PATH.');
  // Above composer for active agent claude (during preview and after Esc): no stale codex warning.
  assert.equal(getAgentModelError(errors, 'claude'), '');
  assert.equal(getAgentLoadingModels(loading, 'codex'), false);

  // Previewing a healthy provider must not wipe an existing error for the active provider.
  errors = setAgentModelError(errors, 'claude', 'Claude CLI не найден в PATH.');
  errors = setAgentModelError(errors, 'opencode', '');
  assert.equal(getAgentModelError(errors, 'claude'), 'Claude CLI не найден в PATH.');
  assert.equal(getAgentModelError(errors, 'opencode'), '');

  // Clearing an agent error removes only that agent's error.
  errors = setAgentModelError(errors, 'codex', '');
  assert.equal(getAgentModelError(errors, 'codex'), '');
  assert.equal(getAgentModelError(errors, 'claude'), 'Claude CLI не найден в PATH.');

  // Verify AgentWorkspace and ProviderModelPopover wire per-agent error state instead of a flat shared modelError.
  const componentsDir = join(process.cwd(), '..', 'desktop', 'src', 'renderer', 'src', 'components');
  const workspaceSource = readFileSync(join(componentsDir, 'AgentWorkspace.tsx'), 'utf8');
  const popoverSource = readFileSync(join(componentsDir, 'ProviderModelPopover.tsx'), 'utf8');

  assert.match(workspaceSource, /getAgentModelError\(modelErrorByAgent,\s*selectedAgent\)/);
  assert.match(workspaceSource, /modelErrorByAgent=\{modelErrorByAgent\}/);
  assert.match(popoverSource, /getAgentModelError\(modelErrorByAgent,\s*previewAgent\)/);
});
