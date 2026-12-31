import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalStateStore } from '../src/daemon/store';
import {
  applyUiSetup,
  inspectProjectForUiSetup,
  planUiSetup,
} from '../src/daemon/ui-setup';

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-ui-setup-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('full AI UI setup creates valid executable guardrails, tests, skills and DESIGN.md (#161)', () => {
  withTempDir((dir) => {
    const inspection = inspectProjectForUiSetup(dir);
    assert.equal(inspection.detectedKind, 'ui');
    assert.equal(inspection.isGitHubRepo, false);
    assert.equal(inspection.alreadyConfigured, false);

    const res = applyUiSetup({
      projectRoot: dir,
      preset: 'full',
      scanRoot: 'src',
      includeWorkflow: false,
    });

    assert.equal(res.alreadyConfigured, false);
    assert.ok(res.created.includes('DESIGN.md'));
    assert.ok(res.created.includes('AGENTS.md'));
    assert.ok(res.created.includes('scripts/ui-guardrails.mjs'));
    assert.ok(res.created.includes('scripts/ui-guardrails.config.json'));
    assert.ok(res.created.includes('.ui-guardrails-baseline.json'));
    assert.ok(res.created.includes('scripts/ui-guardrails.test.mjs'));
    assert.ok(res.created.includes('.agents/skills/product-ui/SKILL.md'));
    assert.ok(res.created.includes('.agents/skills/design-review/SKILL.md'));
    assert.equal(existsSync(join(dir, '.github', 'workflows', 'ui-guardrails.yml')), false);

    // Generated guardrails and tests must actually pass in the new project
    execFileSync(process.execPath, ['scripts/ui-guardrails.mjs'], { cwd: dir, stdio: 'pipe' });
    execFileSync(process.execPath, ['--test', 'scripts/ui-guardrails.test.mjs'], {
      cwd: dir,
      stdio: 'pipe',
    });

    // Re-running is a safe no-op
    const second = applyUiSetup({
      projectRoot: dir,
      preset: 'full',
      scanRoot: 'src',
      includeWorkflow: false,
    });
    assert.equal(second.alreadyConfigured, true);
    assert.deepEqual(second.created, []);
    assert.deepEqual(second.updated, []);
  });
});

test('minimal setup creates only DESIGN.md and AGENTS.md without overwriting existing files (#161)', () => {
  withTempDir((dir) => {
    writeFileSync(join(dir, 'DESIGN.md'), '# Custom Design\n', 'utf8');
    writeFileSync(join(dir, 'AGENTS.md'), '# Existing Agents\n', 'utf8');

    const plan = planUiSetup({ projectRoot: dir, preset: 'minimal' });
    assert.equal(plan.find((p) => p.relPath === 'DESIGN.md')?.action, 'skip');
    assert.equal(plan.find((p) => p.relPath === 'AGENTS.md')?.action, 'append');

    const res = applyUiSetup({ projectRoot: dir, preset: 'minimal' });
    assert.deepEqual(res.created, []);
    assert.deepEqual(res.updated, ['AGENTS.md']);
    assert.deepEqual(res.skipped, ['DESIGN.md']);

    // Original DESIGN.md untouched, AGENTS.md preserved + block appended
    assert.equal(readFileSync(join(dir, 'DESIGN.md'), 'utf8'), '# Custom Design\n');
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    assert.ok(agents.startsWith('# Existing Agents\n'));
    assert.ok(agents.includes('<!-- partyvibe:ui-guardrails:start -->'));
    assert.equal(existsSync(join(dir, 'scripts', 'ui-guardrails.mjs')), false);
  });
});

test('detects UI vs non-UI stacks, extracts CSS tokens, merges package.json scripts and detects GitHub repo (#161)', () => {
  withTempDir((dir) => {
    // Non-UI Node project
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'cli-tool', dependencies: { commander: '^12.0.0' } }, null, 2),
      'utf8',
    );
    const nonUi = inspectProjectForUiSetup(dir);
    assert.equal(nonUi.detectedKind, 'non_ui');

    // Upgrade to React + Vite + CSS tokens + GitHub remote
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify(
        {
          name: 'web-app',
          scripts: { dev: 'vite' },
          dependencies: { react: '^19.0.0', vite: '^6.0.0' },
        },
        null,
        2,
      ),
      'utf8',
    );
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(
      join(dir, 'src', 'index.css'),
      ':root { --bg-canvas: #101112; --accent: #ff5500; }\n',
      'utf8',
    );
    mkdirSync(join(dir, '.git'), { recursive: true });
    writeFileSync(
      join(dir, '.git', 'config'),
      '[remote "origin"]\n\turl = git@github.com:example/web-app.git\n',
      'utf8',
    );

    const uiInfo = inspectProjectForUiSetup(dir);
    assert.equal(uiInfo.detectedKind, 'ui');
    assert.equal(uiInfo.isGitHubRepo, true);
    assert.equal(uiInfo.extractedCssTokensCount, 2);

    const res = applyUiSetup({
      projectRoot: dir,
      preset: 'full',
      scanRoot: uiInfo.defaultScanRoot,
      includeWorkflow: uiInfo.isGitHubRepo,
    });
    assert.ok(res.created.includes('.github/workflows/ui-guardrails.yml'));
    assert.ok(res.updated.includes('package.json'));

    const designMd = readFileSync(join(dir, 'DESIGN.md'), 'utf8');
    assert.ok(designMd.includes('bg-canvas: "#101112"'));
    assert.ok(designMd.includes('accent: "#ff5500"'));

    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    assert.equal(pkg.scripts.dev, 'vite');
    assert.ok(pkg.scripts['ui:check']);
  });
});

test('LocalStateStore persists uiSetupMode preference across reloads (#161)', () => {
  withTempDir((dir) => {
    const store1 = new LocalStateStore(dir);
    assert.equal(store1.getUiSetupMode(), 'ask');
    assert.equal(store1.setUiSetupMode('full'), 'full');

    const store2 = new LocalStateStore(dir);
    assert.equal(store2.getUiSetupMode(), 'full');
    assert.equal(store2.setUiSetupMode('off'), 'off');

    const store3 = new LocalStateStore(dir);
    assert.equal(store3.getUiSetupMode(), 'off');
  });
});
