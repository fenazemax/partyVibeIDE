#!/usr/bin/env node
// Zero-dependency UI guardrails for the PartyVibeIDE desktop renderer.
// See DESIGN.md for the rules in prose and docs/ui-guardrails.md for the workflow.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const PALETTE_CLASS =
  /(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|outline|decoration|divide|accent|caret|placeholder)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/;
const LITERAL_COLOR_CLASS =
  /(?:bg|text|border|ring|from|to|via|shadow|fill|stroke|outline|decoration|divide|accent|caret|placeholder)-\[(?:#|rgba?\(|hsla?\(|oklch\(|color\()/;
const INLINE_STYLE_COLOR =
  /style=\{\{[^}]*?(?:color|background|background-color|borderColor|fill|stroke)\s*:\s*['"](?:#|rgba?\(|hsla?\(|oklch\()/;
const GRADIENT = /\b(?:bg-gradient|bg-linear|bg-radial|bg-conic)(?:-[a-z0-9[\]_.#%-]+)?\b|\bbg-clip-text\b/;
const GLOW =
  /shadow-\[[^\]]*(?:#|rgba?\()[^\]]*\]|\[text-shadow:|text-shadow\s*:|(?:^|[\s"'`])drop-shadow(?:-|\b)/;
const BLUR = /backdrop-blur(?:-\[[^\]]+\]|-sm|-md|-lg|-xl|-2xl|-3xl)?\b/;
const TRANSITION_ALL = /\btransition-all\b/;
const BIG_RADIUS = /\brounded-(?:2xl|3xl)\b|\brounded-\[(?:1[6-9]|[2-9]\d)px\]/;
const FOREIGN_ICON_IMPORT =
  /from\s+['"](react-icons(?:\/[^'"]*)?|@heroicons\/react(?:\/[^'"]*)?|@radix-ui\/react-icons(?:\/[^'"]*)?|@tabler\/icons-react(?:\/[^'"]*)?|@phosphor-icons\/react(?:\/[^'"]*)?|@fortawesome\/[^'"]+|@iconify\/react|react-feather|feather-icons|@mdi\/react)['"]/;
const FLAT_CONTROL_ROLE = /\brole=["'](?:tablist|radiogroup|tab)["']/;
const RESTING_CARD_FILL = /(?<!hover:|focus:|focus-visible:|active:)bg-\[var\(--bg-(?:canvas|rail|elevated)\)\]/;
const RESTING_CARD_BORDER = /(?<!hover:|focus:|focus-visible:|active:)border-\[var\(--border-(?:hairline|strong)\)\]/;

/** Extract the JSX opening tag chunk around a line containing role="tablist|radiogroup|tab". */
function extractOpeningTagSnippet(lines, index) {
  let start = index;
  while (start > Math.max(0, index - 8) && !lines[start].includes('<')) start -= 1;
  let end = index;
  while (end < Math.min(lines.length - 1, index + 12) && !lines[end].includes('>')) end += 1;
  return lines.slice(start, end + 1).join(' ');
}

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
    message: 'Use semantic tokens from index.css (bg-[var(--...)], text-[var(--...)], border-[var(--...)]) instead of Tailwind palette classes.',
    test: (line) => PALETTE_CLASS.test(line),
  },
  {
    id: 'no-literal-color',
    title: 'No literal colors in classes or inline styles',
    message: 'Replace hex/rgb/hsl/oklch literals with a token from index.css (or add a token there first).',
    test: (line) => LITERAL_COLOR_CLASS.test(line) || INLINE_STYLE_COLOR.test(line),
  },
  {
    id: 'no-gradient',
    title: 'No gradients or gradient text',
    message: 'Product UI uses flat surfaces and solid text. Remove bg-gradient/bg-linear/bg-clip-text.',
    test: (line) => GRADIENT.test(line),
  },
  {
    id: 'no-glow-neon',
    title: 'No glow, neon or colored shadows',
    message: 'Use neutral shadows on floating layers only; express emphasis with weight, fill or a hairline border.',
    test: (line) => GLOW.test(line),
  },
  {
    id: 'no-decorative-blur',
    title: 'No glass/blur on product chrome',
    message: 'backdrop-blur is only allowed on the full-screen scrim of a modal/lightbox (fixed inset-0). Use a solid token surface instead.',
    test: (line) => BLUR.test(line) && !/\bfixed\b/.test(line) && !/\binset-0\b/.test(line),
  },
  {
    id: 'no-transition-all',
    title: 'No transition-all',
    message: 'Name the animated properties: transition-colors, transition-opacity or transition-transform.',
    test: (line) => TRANSITION_ALL.test(line),
  },
  {
    id: 'no-oversized-radius',
    title: 'No oversized radii on cards and panels',
    message: 'Cards and panels top out at rounded-xl (12px). Use rounded / rounded-md / rounded-lg / rounded-xl.',
    test: (line) => BIG_RADIUS.test(line),
  },
  {
    id: 'no-foreign-icon-library',
    title: 'Only lucide-react for UI icons',
    message: 'Import icons from lucide-react. Do not add another icon package.',
    test: (line) => FOREIGN_ICON_IMPORT.test(line),
  },
  {
    id: 'no-boxed-flat-controls',
    title: 'Segmented controls and tabs must stay flat',
    message: 'Tabs and segmented controls (role="tablist"|"radiogroup"|"tab") must be flat: transparent at rest without border or card surface fill. Use utils/flatControls.ts.',
    test: (line, lines, index) => {
      if (!FLAT_CONTROL_ROLE.test(line)) return false;
      const tag = extractOpeningTagSnippet(lines, index);
      return RESTING_CARD_FILL.test(tag) || RESTING_CARD_BORDER.test(tag);
    },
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
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--write-baseline') opts.writeBaseline = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--verbose' || arg === '-v') opts.verbose = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--config') opts.config = path.resolve(argv[++i] ?? '');
    else if (arg === '--root') opts.root = path.resolve(argv[++i] ?? '');
    else if (arg === '--baseline') opts.baseline = path.resolve(argv[++i] ?? '');
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  return JSON.parse(readFileSync(file, 'utf8'));
}

function walkFiles(dir, extensions, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'out' || entry === 'release') continue;
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walkFiles(full, extensions, out);
    else if (extensions.includes(path.extname(entry))) out.push(full);
  }
  return out;
}

/** Scan one file's source text and return findings with 1-based line numbers. */
export function scanText(relativeFile, source, rulesConfig = {}) {
  const findings = [];
  const lines = source.split(/\r?\n/);
  for (const rule of RULES) {
    const ruleConfig = rulesConfig[rule.id];
    if (ruleConfig && ruleConfig.enabled === false) continue;
    if (ruleConfig?.allowFiles?.includes(relativeFile)) continue;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (rule.test(line, lines, index)) {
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
  const extensions = config.extensions ?? ['.ts', '.tsx'];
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

/** Returns findings not covered by the baseline and the legacy findings that are covered. */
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
    .update(`${finding.rule}\0${finding.file}\0${finding.line}\0${finding.text}`)
    .digest('hex')
    .slice(0, 12);
}

function printHelp() {
  console.log(`UI guardrails for PartyVibeIDE

Usage:
  node scripts/ui-guardrails.mjs [options]

Options:
  --write-baseline   Rewrite the baseline from the current tree. Only to record
                     removals or after an explicit exception review.
  --json             Print machine-readable JSON.
  --verbose, -v      Also print legacy findings covered by the baseline.
  --root <dir>       Override scanRoot from the config (used by tests).
  --baseline <file>  Override the baseline file path.
  --config <file>    Use another config file.
  --help, -h         Show this help.

Exit codes: 0 clean, 1 new findings, 2 usage/config error.`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  const config = loadJson(opts.config, null);
  if (!config) throw new Error(`Config not found: ${opts.config}`);
  const root = opts.root ?? path.resolve(REPO_ROOT, config.scanRoot);
  const baselineFile = opts.baseline ?? path.resolve(REPO_ROOT, config.baseline);
  if (!existsSync(root)) throw new Error(`Scan root not found: ${root}`);

  const all = scanRepository(root, config);
  const counts = countFindings(all);

  if (opts.writeBaseline) {
    const payload = {
      version: 1,
      note: 'Legacy UI guardrail debt. This file may only shrink: fix a finding and rerun with --write-baseline. Never add entries to silence new code.',
      counts,
    };
    writeFileSync(baselineFile, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`Baseline written: ${path.relative(REPO_ROOT, baselineFile)} (${all.length} legacy finding(s))`);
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
      `UI guardrails: OK — 0 new findings (${all.length} legacy finding(s) covered by baseline; ${Object.keys(config.rules).length} rules).`,
    );
  } else {
    console.error(`UI guardrails: ${fresh.length} new finding(s):\n`);
    for (const finding of fresh) {
      const rule = RULES.find((entry) => entry.id === finding.rule);
      console.error(`  ${finding.file}:${finding.line}  ${finding.rule}`);
      console.error(`    ${rule?.message ?? rule?.title ?? ''}`);
      console.error(`    > ${finding.text}`);
    }
    console.error('\nFix these or, for a deliberate new exception, update DESIGN.md and scripts/ui-guardrails.config.json first.');
  }

  if (opts.verbose) {
    for (const finding of legacy) {
      console.error(`  legacy ${finding.file}:${finding.line}  ${finding.rule}`);
    }
  }

  if (fresh.length > 0) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`ui-guardrails: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
