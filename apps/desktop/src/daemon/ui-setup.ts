import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type {
  UiSetupApplyOptions,
  UiSetupApplyResult,
  UiSetupFilePlanEntry,
  UiSetupInspection,
  UiSetupPreset,
  UiSetupProjectKind,
} from '@partyvibe/shared';

const AGENTS_MARKER_START = '<!-- partyvibe:ui-guardrails:start -->';
const AGENTS_MARKER_END = '<!-- partyvibe:ui-guardrails:end -->';

const UI_PACKAGES = [
  'react',
  'react-dom',
  'vue',
  'svelte',
  'solid-js',
  'next',
  'nuxt',
  'astro',
  'electron',
  'vite',
  'tailwindcss',
  '@angular/core',
  'preact',
  'lit',
];

const CANDIDATE_SCAN_ROOTS = [
  'apps/desktop/src/renderer/src',
  'apps/web/src',
  'src/renderer/src',
  'src',
  'app',
  'client/src',
  'frontend/src',
];

const CANDIDATE_CSS_FILES = [
  'src/index.css',
  'src/globals.css',
  'src/app.css',
  'src/styles/globals.css',
  'app/globals.css',
  'apps/desktop/src/renderer/src/index.css',
  'apps/web/src/index.css',
  'apps/web/src/app/globals.css',
];

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function sanitizeScanRoot(raw?: string): string {
  const cleaned = (raw ?? 'src')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned.includes('..')) return 'src';
  return cleaned;
}

function detectGitHubRepo(projectRoot: string): boolean {
  const gitConfigPath = join(projectRoot, '.git', 'config');
  if (!existsSync(gitConfigPath)) return false;
  try {
    const text = readFileSync(gitConfigPath, 'utf8');
    return /github\.com[:/]/i.test(text);
  } catch {
    return false;
  }
}

function extractCssColorTokens(projectRoot: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const rel of CANDIDATE_CSS_FILES) {
    const full = join(projectRoot, rel);
    if (!existsSync(full)) continue;
    try {
      const css = readFileSync(full, 'utf8');
      const matches = css.matchAll(/--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\))\s*;/g);
      for (const m of matches) {
        const key = m[1]!;
        const value = m[2]!.trim();
        if (!tokens[key]) tokens[key] = value;
        if (Object.keys(tokens).length >= 16) return tokens;
      }
    } catch {
      // ignore unreadable css
    }
  }
  return tokens;
}

function detectProjectStack(projectRoot: string): {
  kind: UiSetupProjectKind;
  stack?: string;
  hasPackageJson: boolean;
} {
  const pkgPath = join(projectRoot, 'package.json');
  const pkg = readJsonSafe(pkgPath);
  if (pkg) {
    const deps: Record<string, unknown> = {
      ...(typeof pkg.dependencies === 'object' && pkg.dependencies ? (pkg.dependencies as Record<string, unknown>) : {}),
      ...(typeof pkg.devDependencies === 'object' && pkg.devDependencies ? (pkg.devDependencies as Record<string, unknown>) : {}),
    };
    const matched = UI_PACKAGES.filter((name) => name in deps);
    if (matched.length > 0) {
      return { kind: 'ui', stack: matched.slice(0, 3).join(' + '), hasPackageJson: true };
    }
    return { kind: 'non_ui', stack: 'Node.js / CLI', hasPackageJson: true };
  }

  // Non-JS project heuristics
  if (existsSync(join(projectRoot, 'Cargo.toml'))) {
    return { kind: 'non_ui', stack: 'Rust', hasPackageJson: false };
  }
  if (existsSync(join(projectRoot, 'go.mod'))) {
    return { kind: 'non_ui', stack: 'Go', hasPackageJson: false };
  }
  if (existsSync(join(projectRoot, 'pyproject.toml')) || existsSync(join(projectRoot, 'requirements.txt'))) {
    return { kind: 'non_ui', stack: 'Python', hasPackageJson: false };
  }

  // Brand-new empty folder defaults to UI so the modal proposes the full setup by default.
  return { kind: 'ui', hasPackageJson: false };
}

function detectDefaultScanRoot(projectRoot: string): string {
  for (const candidate of CANDIDATE_SCAN_ROOTS) {
    if (existsSync(join(projectRoot, candidate))) {
      return candidate;
    }
  }
  return 'src';
}

function buildDesignMd(projectName: string, extractedTokens: Record<string, string>): string {
  const defaultColors: Record<string, string> = {
    'bg-canvas': '#111210',
    'bg-rail': '#161714',
    'bg-elevated': '#1d1f1b',
    'bg-hover': '#252822',
    'border-hairline': 'rgba(243, 241, 234, 0.09)',
    'border-strong': 'rgba(243, 241, 234, 0.17)',
    'text-primary': '#f3f1ea',
    'text-secondary': '#a8a69e',
    'text-muted': '#7f7d76',
    accent: '#e85d2a',
    'accent-hover': '#f26c3a',
    'accent-fg': '#ffffff',
    'sem-add': '#38c172',
    'sem-del': '#e5534b',
    'sem-warn': '#d9a036',
  };
  const colors = Object.keys(extractedTokens).length > 0 ? extractedTokens : defaultColors;
  const colorLines = Object.entries(colors)
    .map(([k, v]) => `  ${k}: "${v.replace(/"/g, '\\"')}"`)
    .join('\n');

  const safeName = projectName.replace(/["\r\n]/g, '').trim() || 'Project';

  return `---
version: alpha
name: ${safeName}
description: Restraint-first product UI design system for ${safeName}.
colors:
${colorLines}
typography:
  title:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 700
  body:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
  label:
    fontFamily: Inter
    fontSize: 11px
    fontWeight: 500
  code:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: 400
rounded:
  sm: 4px
  md: 6px
  lg: 8px
  xl: 12px
  full: 9999px
spacing:
  "1": 4px
  "2": 8px
  "3": 12px
  "4": 16px
  "6": 24px
  "8": 32px
motion:
  fast:
    duration: 150ms
    delay: 0ms
    timingFunction: "cubic-bezier(0.22, 1, 0.36, 1)"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.md}"
    padding: 8px
    height: 28px
  panel:
    backgroundColor: "{colors.bg-elevated}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
    padding: 12px
---

# ${safeName} Design System

## Overview

${safeName} uses a restrained, token-driven product UI: flat surfaces, hairline borders, one accent color per view, semantic status colors only for real state, and a single icon family (\`lucide-react\`).

## Hard Rules

- **Tokens only:** consume CSS custom properties (\`var(--...)\`). Do not hardcode hex/rgb/hsl/oklch literals or raw Tailwind palette classes (\`bg-blue-500\`, \`text-amber-300\`, etc.) in product UI.
- **Icons:** use \`lucide-react\` (12–16px, \`currentColor\`). Never use emoji as UI icons, labels, bullets, or status markers.
- **Surfaces & depth:** keep resting surfaces flat with hairline borders. No gradients, neon/glow shadows, decorative \`backdrop-blur\`, or nested card-in-card wrappers.
- **Radius & motion:** max \`rounded-xl\` (12px) on cards/panels; animate only named properties (\`transition-colors\`, \`transition-opacity\`, \`transition-transform\`) within 150–200ms — never \`transition-all\`.
- **Verification:** run \`node scripts/ui-guardrails.mjs\` (or \`pnpm ui:check\`) before claiming UI changes done.
`;
}

function buildAgentsUiBlock(scanRoot: string, preset: UiSetupPreset): string {
  const lines = [
    AGENTS_MARKER_START,
    `## UI work (\`${scanRoot}\`)`,
    '',
    `- Read \`DESIGN.md\` before changing anything in \`${scanRoot}\`. It is the source of truth for color tokens, typography, spacing, radius, motion, and icon rules.`,
    '- Product UI is strict: semantic tokens only, `lucide-react` icons only, no emoji, no gradients, no glow/neon, no decorative blur, no raw Tailwind palette classes, no `transition-all`, and no card-in-card.',
  ];
  if (preset === 'full') {
    lines.push(
      '- Run `node scripts/ui-guardrails.mjs` (or `pnpm ui:check`) before calling UI work done. Fix new findings; never widen `.ui-guardrails-baseline.json` to silence new code.',
      '- Follow `.agents/skills/product-ui/SKILL.md` when building UI and `.agents/skills/design-review/SKILL.md` for final visual verification.',
    );
  }
  lines.push(AGENTS_MARKER_END);
  return lines.join('\n');
}

function buildGuardrailsScript(projectName: string): string {
  return `#!/usr/bin/env node
// Zero-dependency UI guardrails for ${projectName}.
// See DESIGN.md for the rules in prose.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const EMOJI = /[\\p{Extended_Pictographic}\\p{Regional_Indicator}]/u;
const PALETTE_CLASS =
  /(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|outline|decoration|divide|accent|caret|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\\d{2,3}\\b/;
const LITERAL_COLOR_CLASS =
  /(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|outline|decoration|divide|accent|caret|placeholder)-\\[(?:#|rgba?\\(|hsla?\\(|oklch\\(|color\\()/;
const INLINE_STYLE_COLOR =
  /style=\\{\\{[^}]*?(?:color|background|background-color|borderColor|fill|stroke)\\s*:\\s*['"](?:#|rgba?\\(|hsla?\\(|oklch\\()/;
const GRADIENT = /\\b(?:bg-gradient|bg-linear|bg-radial|bg-conic)(?:-[a-z0-9[\\]_.#%-]+)?\\b|\\bbg-clip-text\\b/;
const GLOW =
  /shadow-\\[[^\\]]*(?:#|rgba?\\()[^\\]]*\\]|\\[text-shadow:|text-shadow\\s*:|(?:^|[\\s"'\`])drop-shadow(?:-|\\b)/;
const BLUR = /backdrop-blur(?:-[^\\s"'\`]+)?\\b/;
const TRANSITION_ALL = /\\btransition-all\\b/;
const BIG_RADIUS = /\\brounded-(?:2xl|3xl)\\b|\\brounded-\\[(?:1[6-9]|[2-9]\\d)px\\]/;
const FOREIGN_ICON_IMPORT =
  /from\\s+['"](react-icons(?:\\/[^'"]*)?|@heroicons\\/react(?:\\/[^'"]*)?|@radix-ui\\/react-icons(?:\\/[^'"]*)?|@tabler\\/icons-react(?:\\/[^'"]*)?|@phosphor-icons\\/react(?:\\/[^'"]*)?|@fortawesome\\/[^'"]+|@iconify\\/react|react-feather|feather-icons|@mdi\\/react)['"]/;

export const RULES = [
  {
    id: 'no-emoji',
    title: 'No emoji in product UI',
    message: 'Emoji is not an icon. Use a lucide-react icon (12-16px, currentColor) or remove the marker.',
    test: (line) => EMOJI.test(line),
  },
  {
    id: 'no-raw-palette',
    title: 'No raw Tailwind palette colors',
    message: 'Use semantic CSS tokens (var(--...)) instead of Tailwind palette classes.',
    test: (line) => PALETTE_CLASS.test(line),
  },
  {
    id: 'no-literal-color',
    title: 'No literal colors in classes or inline styles',
    message: 'Replace hex/rgb/hsl/oklch literals with a design token from DESIGN.md.',
    test: (line) => LITERAL_COLOR_CLASS.test(line) || INLINE_STYLE_COLOR.test(line),
  },
  {
    id: 'no-gradient',
    title: 'No gradients or gradient text',
    message: 'Product UI uses flat surfaces and solid text.',
    test: (line) => GRADIENT.test(line),
  },
  {
    id: 'no-glow-neon',
    title: 'No glow, neon or colored shadows',
    message: 'Use neutral shadows on floating layers only.',
    test: (line) => GLOW.test(line),
  },
  {
    id: 'no-decorative-blur',
    title: 'No glass/blur on product chrome',
    message: 'backdrop-blur is only allowed on a full-screen modal scrim (fixed inset-0).',
    test: (line) => BLUR.test(line) && !/\\bfixed\\b/.test(line) && !/\\binset-0\\b/.test(line),
  },
  {
    id: 'no-transition-all',
    title: 'No transition-all',
    message: 'Name animated properties explicitly: transition-colors, transition-opacity or transition-transform.',
    test: (line) => TRANSITION_ALL.test(line),
  },
  {
    id: 'no-oversized-radius',
    title: 'No oversized radii on cards and panels',
    message: 'Cards and panels top out at rounded-xl (12px).',
    test: (line) => BIG_RADIUS.test(line),
  },
  {
    id: 'no-foreign-icon-library',
    title: 'Only lucide-react for UI icons',
    message: 'Import icons from lucide-react. Do not add another icon package.',
    test: (line) => FOREIGN_ICON_IMPORT.test(line),
  },
];

function parseArgs(argv) {
  const opts = {
    config: path.join(SCRIPT_DIR, 'ui-guardrails.config.json'),
    root: null,
    baseline: null,
    writeBaseline: false,
    json: false,
    verbose: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write-baseline') opts.writeBaseline = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--config') opts.config = path.resolve(argv[++i] ?? '');
    else if (arg === '--root') opts.root = path.resolve(argv[++i] ?? '');
    else if (arg === '--baseline') opts.baseline = path.resolve(argv[++i] ?? '');
    else throw new Error(\`Unknown argument: \${arg}\`);
  }
  return opts;
}

function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function walkFiles(dir, extensions, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'out' || entry === 'build') continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walkFiles(full, extensions, out);
    else if (extensions.includes(path.extname(entry))) out.push(full);
  }
  return out;
}

export function scanText(relativeFile, source, rulesConfig = {}) {
  const findings = [];
  const lines = source.split(/\\r?\\n/);
  for (const rule of RULES) {
    const ruleConfig = rulesConfig[rule.id];
    if (ruleConfig && ruleConfig.enabled === false) continue;
    if (ruleConfig?.allowFiles?.includes(relativeFile)) continue;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (rule.test(line)) {
        findings.push({
          rule: rule.id,
          file: relativeFile,
          line: index + 1,
          text: line.trim().slice(0, 200),
        });
      }
    }
  }
  return findings;
}

export function scanRepository(root, config) {
  const extensions = config.extensions ?? ['.ts', '.tsx', '.js', '.jsx'];
  const files = walkFiles(root, extensions);
  const findings = [];
  for (const full of files) {
    const relative = path.relative(root, full).split(path.sep).join('/');
    findings.push(...scanText(relative, readFileSync(full, 'utf8'), config.rules));
  }
  return findings;
}

function countFindings(findings) {
  const counts = {};
  for (const finding of findings) {
    const fileCounts = (counts[finding.file] ??= {});
    fileCounts[finding.rule] = (fileCounts[finding.rule] ?? 0) + 1;
  }
  return counts;
}

export function splitByBaseline(findings, baselineCounts) {
  const remaining = {};
  for (const [file, rules] of Object.entries(baselineCounts ?? {})) {
    remaining[file] = { ...rules };
  }
  const fresh = [];
  const legacy = [];
  for (const finding of findings) {
    const allowed = remaining[finding.file]?.[finding.rule] ?? 0;
    if (allowed > 0) {
      remaining[finding.file][finding.rule] = allowed - 1;
      legacy.push(finding);
    } else {
      fresh.push(finding);
    }
  }
  return { fresh, legacy };
}

function fingerprint(finding) {
  return createHash('sha1')
    .update(\`\${finding.rule}\\0\${finding.file}\\0\${finding.line}\\0\${finding.text}\`)
    .digest('hex')
    .slice(0, 12);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadJson(opts.config, null);
  if (!config) throw new Error(\`Config not found: \${opts.config}\`);
  const root = opts.root ?? path.resolve(REPO_ROOT, config.scanRoot);
  const baselineFile = opts.baseline ?? path.resolve(REPO_ROOT, config.baseline);

  if (!existsSync(root)) {
    console.log(\`UI guardrails: OK — scanRoot "\${config.scanRoot}" does not exist yet (0 findings).\`);
    return;
  }

  const all = scanRepository(root, config);
  const counts = countFindings(all);

  if (opts.writeBaseline) {
    writeFileSync(
      baselineFile,
      \`\${JSON.stringify({ version: 1, counts }, null, 2)}\\n\`,
    );
    console.log(\`Baseline written: \${path.relative(REPO_ROOT, baselineFile)} (\${all.length} finding(s))\`);
    return;
  }

  const baseline = loadJson(baselineFile, { counts: {} });
  const { fresh, legacy } = splitByBaseline(all, baseline.counts);

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          ok: fresh.length === 0,
          scannedRoot: root,
          total: all.length,
          legacy: legacy.length,
          newFindings: fresh.map((finding) => ({ ...finding, fingerprint: fingerprint(finding) })),
        },
        null,
        2,
      ),
    );
  } else if (fresh.length === 0) {
    console.log(
      \`UI guardrails: OK — 0 new findings (\${legacy.length} legacy finding(s) covered by baseline; \${Object.keys(config.rules).length} rules).\`,
    );
  } else {
    console.error(\`UI guardrails: \${fresh.length} new finding(s):\\n\`);
    for (const finding of fresh) {
      const rule = RULES.find((entry) => entry.id === finding.rule);
      console.error(\`  \${finding.file}:\${finding.line}  \${finding.rule}\`);
      console.error(\`    \${rule?.message ?? rule?.title ?? ''}\`);
      console.error(\`    > \${finding.text}\`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(\`ui-guardrails: \${error instanceof Error ? error.message : String(error)}\`);
    process.exitCode = 2;
  }
}
`;
}

function buildGuardrailsConfig(scanRoot: string): string {
  return `${JSON.stringify(
    {
      scanRoot,
      extensions: ['.ts', '.tsx', '.js', '.jsx'],
      baseline: '.ui-guardrails-baseline.json',
      rules: {
        'no-emoji': { allowFiles: [] },
        'no-raw-palette': { allowFiles: [] },
        'no-literal-color': { allowFiles: [] },
        'no-gradient': { allowFiles: [] },
        'no-glow-neon': { allowFiles: [] },
        'no-decorative-blur': { allowFiles: [] },
        'no-transition-all': { allowFiles: [] },
        'no-oversized-radius': { allowFiles: [] },
        'no-foreign-icon-library': { allowFiles: [] },
      },
    },
    null,
    2,
  )}\n`;
}

function buildGuardrailsBaseline(): string {
  return `${JSON.stringify(
    {
      version: 1,
      note: 'Legacy UI guardrail debt. Never add entries to silence new code.',
      counts: {},
    },
    null,
    2,
  )}\n`;
}

function buildGuardrailsTest(): string {
  return `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanText, splitByBaseline } from './ui-guardrails.mjs';

test('tokens pass while raw palette, literal colors, gradients and transition-all are flagged', () => {
  const clean = '<button className="bg-[var(--accent)] text-[var(--accent-fg)] transition-colors rounded-md">Save</button>';
  assert.deepEqual(scanText('Clean.tsx', clean), []);

  const dirty = '<div className="bg-blue-500 bg-[#123456] bg-gradient-to-r transition-all rounded-3xl">Hi</div>';
  const rules = scanText('Dirty.tsx', dirty).map((f) => f.rule).sort();
  assert.deepEqual(rules, [
    'no-gradient',
    'no-literal-color',
    'no-oversized-radius',
    'no-raw-palette',
    'no-transition-all',
  ]);
});

test('splitByBaseline allows recorded legacy count and flags any new violation', () => {
  const findings = [
    { rule: 'no-raw-palette', file: 'A.tsx', line: 1, text: 'bg-blue-500' },
    { rule: 'no-raw-palette', file: 'A.tsx', line: 2, text: 'bg-red-500' },
  ];
  const { fresh, legacy } = splitByBaseline(findings, { 'A.tsx': { 'no-raw-palette': 1 } });
  assert.equal(legacy.length, 1);
  assert.equal(fresh.length, 1);
});
`;
}

function buildProductUiSkill(projectName: string, scanRoot: string): string {
  return `---
name: product-ui
description: "Lead visual rules for ${projectName} product UI in ${scanRoot}. Read DESIGN.md first."
---

# ${projectName} Product UI

1. Read \`DESIGN.md\` before editing files in \`${scanRoot}\`.
2. Use semantic CSS tokens (\`var(--...)\`) only — no hardcoded hex/rgb/hsl/oklch literals and no raw Tailwind palette classes.
3. Use \`lucide-react\` icons (12–16px, \`currentColor\`). Never use emoji as UI icons or status markers.
4. Keep resting surfaces flat with hairline borders. No gradients, neon/glow, decorative blur, \`transition-all\`, or card-in-card nesting.
5. Run \`node scripts/ui-guardrails.mjs\` and \`node --test scripts/ui-guardrails.test.mjs\` before claiming UI work done.
`;
}

function buildDesignReviewSkill(projectName: string): string {
  return `---
name: design-review
description: "Visual and rule-based review of ${projectName} UI changes. Verify with real screenshots at desktop and narrow viewports."
---

# ${projectName} Design Review

1. Run \`node scripts/ui-guardrails.mjs\` — must report 0 new findings.
2. Inspect affected screens with real screenshots at desktop (1440×900) and narrow (980×700) viewports.
3. Check hierarchy, alignment, contrast, truncation, empty/loading/error states, and focus visibility.
4. Report PASS or REVISE with concrete issues and fix any regressions before handoff.
`;
}

function buildGithubWorkflow(scanRoot: string): string {
  return `name: UI guardrails

on:
  pull_request:
    paths:
      - '${scanRoot}/**'
      - 'DESIGN.md'
      - 'AGENTS.md'
      - 'scripts/ui-guardrails*'
      - '.ui-guardrails-baseline.json'
      - '.agents/skills/**'
      - '.github/workflows/ui-guardrails.yml'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  ui-guardrails:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Guardrails and tests
        run: |
          node scripts/ui-guardrails.mjs
          node --test scripts/ui-guardrails.test.mjs
`;
}

interface PlannedFileWrite {
  relPath: string;
  action: 'create' | 'append' | 'skip';
  reason?: string;
  content?: string;
}

function computeFilePlan(opts: UiSetupApplyOptions): PlannedFileWrite[] {
  if (opts.preset === 'skip') return [];

  const projectRoot = opts.projectRoot;
  const projectName = basename(projectRoot) || 'Project';
  const scanRoot = sanitizeScanRoot(opts.scanRoot ?? detectDefaultScanRoot(projectRoot));
  const includeWorkflow = opts.includeWorkflow ?? detectGitHubRepo(projectRoot);
  const extractedTokens = extractCssColorTokens(projectRoot);

  const plan: PlannedFileWrite[] = [];

  const addCreateIfMissing = (relPath: string, content: string) => {
    const full = join(projectRoot, relPath);
    if (existsSync(full)) {
      plan.push({ relPath, action: 'skip', reason: 'Файл уже существует' });
    } else {
      plan.push({ relPath, action: 'create', content });
    }
  };

  // 1. DESIGN.md
  addCreateIfMissing('DESIGN.md', buildDesignMd(projectName, extractedTokens));

  // 2. AGENTS.md (create or idempotent append)
  const agentsPath = join(projectRoot, 'AGENTS.md');
  const agentsBlock = buildAgentsUiBlock(scanRoot, opts.preset);
  if (!existsSync(agentsPath)) {
    plan.push({
      relPath: 'AGENTS.md',
      action: 'create',
      content: `# ${projectName}\n\n${agentsBlock}\n`,
    });
  } else {
    const existing = readFileSync(agentsPath, 'utf8');
    if (existing.includes(AGENTS_MARKER_START)) {
      plan.push({ relPath: 'AGENTS.md', action: 'skip', reason: 'Блок UI-правил уже добавлен' });
    } else {
      const separator = existing.endsWith('\n') ? '\n' : '\n\n';
      plan.push({
        relPath: 'AGENTS.md',
        action: 'append',
        reason: 'Допишет блок правил в конец',
        content: `${existing}${separator}${agentsBlock}\n`,
      });
    }
  }

  if (opts.preset === 'full') {
    addCreateIfMissing('scripts/ui-guardrails.mjs', buildGuardrailsScript(projectName));
    addCreateIfMissing('scripts/ui-guardrails.config.json', buildGuardrailsConfig(scanRoot));
    addCreateIfMissing('.ui-guardrails-baseline.json', buildGuardrailsBaseline());
    addCreateIfMissing('scripts/ui-guardrails.test.mjs', buildGuardrailsTest());
    addCreateIfMissing(
      '.agents/skills/product-ui/SKILL.md',
      buildProductUiSkill(projectName, scanRoot),
    );
    addCreateIfMissing(
      '.agents/skills/design-review/SKILL.md',
      buildDesignReviewSkill(projectName),
    );

    if (includeWorkflow) {
      addCreateIfMissing('.github/workflows/ui-guardrails.yml', buildGithubWorkflow(scanRoot));
    }

    // package.json scripts merge (only if package.json exists)
    const pkgPath = join(projectRoot, 'package.json');
    const pkg = readJsonSafe(pkgPath);
    if (pkg) {
      const scripts =
        pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts)
          ? { ...(pkg.scripts as Record<string, unknown>) }
          : {};
      const desiredScripts: Record<string, string> = {
        'ui:guardrails': 'node scripts/ui-guardrails.mjs',
        'ui:guardrails:test': 'node --test scripts/ui-guardrails.test.mjs',
        'ui:check': 'node scripts/ui-guardrails.mjs && node --test scripts/ui-guardrails.test.mjs',
      };
      const addedKeys: string[] = [];
      for (const [k, v] of Object.entries(desiredScripts)) {
        if (!(k in scripts)) {
          scripts[k] = v;
          addedKeys.push(k);
        }
      }
      if (addedKeys.length > 0) {
        const nextPkg = { ...pkg, scripts };
        plan.push({
          relPath: 'package.json',
          action: 'append',
          reason: `Добавит скрипты: ${addedKeys.join(', ')}`,
          content: `${JSON.stringify(nextPkg, null, 2)}\n`,
        });
      } else {
        plan.push({
          relPath: 'package.json',
          action: 'skip',
          reason: 'Скрипты ui:check уже настроены',
        });
      }
    }
  }

  return plan;
}

export function inspectProjectForUiSetup(projectRoot: string): UiSetupInspection {
  const stack = detectProjectStack(projectRoot);
  const defaultScanRoot = detectDefaultScanRoot(projectRoot);
  const isGitHubRepo = detectGitHubRepo(projectRoot);
  const extracted = extractCssColorTokens(projectRoot);

  const fullPlan = computeFilePlan({
    projectRoot,
    preset: 'full',
    scanRoot: defaultScanRoot,
    includeWorkflow: isGitHubRepo,
  });
  const alreadyConfigured =
    fullPlan.length > 0 && fullPlan.every((entry) => entry.action === 'skip');

  return {
    projectRoot,
    projectName: basename(projectRoot) || 'Project',
    detectedKind: stack.kind,
    ...(stack.stack ? { detectedStack: stack.stack } : {}),
    defaultScanRoot,
    isGitHubRepo,
    hasPackageJson: stack.hasPackageJson,
    extractedCssTokensCount: Object.keys(extracted).length,
    alreadyConfigured,
  };
}

export function planUiSetup(opts: UiSetupApplyOptions): UiSetupFilePlanEntry[] {
  return computeFilePlan(opts).map(({ relPath, action, reason }) => ({
    relPath,
    action,
    ...(reason ? { reason } : {}),
  }));
}

export function applyUiSetup(opts: UiSetupApplyOptions): UiSetupApplyResult {
  if (opts.preset === 'skip') {
    return {
      preset: 'skip',
      alreadyConfigured: false,
      created: [],
      updated: [],
      skipped: [],
    };
  }

  const planned = computeFilePlan(opts);
  const created: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];

  for (const item of planned) {
    if (item.action === 'skip' || item.content === undefined) {
      skipped.push(item.relPath);
      continue;
    }
    const full = join(opts.projectRoot, item.relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, item.content, 'utf8');
    if (item.action === 'create') created.push(item.relPath);
    else updated.push(item.relPath);
  }

  return {
    preset: opts.preset,
    alreadyConfigured: created.length === 0 && updated.length === 0,
    created,
    updated,
    skipped,
  };
}
