#!/usr/bin/env node
// Lightweight test-impact map for PartyVibeIDE (zero dependencies).
// Static import graph: test file -> directly/transitively imported source files.
// Usage:
//   node scripts/test-impact.mjs index           # regenerate test_map.txt
//   node scripts/test-impact.mjs check           # fail if test_map.txt is stale
//   node scripts/test-impact.mjs affected        # run tests impacted by changes vs origin/dev
//   node scripts/test-impact.mjs affected --base HEAD --list
//   node scripts/test-impact.mjs affected --base origin/dev --json
//
// This is a local approximation of TDAD (arXiv 2603.17973): give the agent the
// list of tests at risk from its changed files instead of only prescribing "run tests".

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const MAP_FILE = path.join(ROOT, 'test_map.txt');
const SERVER_DIR = path.join(ROOT, 'apps', 'server');
const TSX_CLI = path.join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');

const IGNORED_DIRS = new Set(['node_modules', 'dist', 'out', 'release', '.git', '.turbo', '.stryker-tmp', 'target', 'coverage', 'reports', '.codegraph']);
const SOURCE_EXT = /\.(ts|tsx|mts|mjs|cjs|js)$/;
const TEST_EXT = /\.(test|spec)\.(mts|mjs|ts|js)$/;
const GLOBAL_CHANGE_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
]);
const GLOBAL_CHANGE_PATTERNS = [
  /^apps\/[^/]+\/(?:package\.json|tsconfig[^/]*\.json|electron\.vite\.config\.ts)$/,
  /^packages\/[^/]+\/(?:package\.json|tsconfig[^/]*\.json)$/,
  /^apps\/(?:desktop|server)\/tests\/[^/]+\.(?:cjs|mjs)$/,
];

const toPosix = (value) => value.split(path.sep).join('/');

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(path.join(dir, entry.name), out);
    } else if (SOURCE_EXT.test(entry.name)) {
      out.push(toPosix(path.relative(ROOT, path.join(dir, entry.name))));
    }
  }
  return out;
}

function parseImports(relativeFile) {
  const source = readFileSync(path.join(ROOT, relativeFile), 'utf8');
  const specifiers = new Set();
  const pattern =
    /(?:import\s+(?:type\s+)?(?:[\s\S]*?)\s+from\s+|import\s*\(|require\s*\(|export\s+(?:type\s+)?(?:[\s\S]*?)\s+from\s+)['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(pattern)) specifiers.add(match[1]);
  return [...specifiers];
}

function resolveSpecifier(fromFile, specifier, knownFiles) {
  if (specifier === '@partyvibe/shared' || specifier.startsWith('@partyvibe/shared/')) {
    return ['packages/shared/src/index.ts'];
  }
  if (specifier === '@partyvibe/agent-adapters' || specifier.startsWith('@partyvibe/agent-adapters/')) {
    return ['packages/agent-adapters/src/index.ts'];
  }
  if (!specifier.startsWith('.')) return [];

  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specifier));
  const candidates = [base];
  if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
  if (base.endsWith('.mjs')) candidates.push(`${base.slice(0, -4)}.mts`);
  if (base.endsWith('.jsx')) candidates.push(`${base.slice(0, -4)}.tsx`);
  candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.mts`, `${base}/index.ts`, `${base}/index.tsx`);
  const hit = candidates.find((candidate) => knownFiles.has(candidate));
  return hit ? [hit] : [];
}

/** Build a source->tests map from static imports (direct and transitive). */
export function buildImpactIndex() {
  const files = walkFiles(path.join(ROOT, 'apps')).concat(walkFiles(path.join(ROOT, 'packages')));
  const known = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const deps = new Set();
    for (const specifier of parseImports(file)) {
      for (const target of resolveSpecifier(file, specifier, known)) deps.add(target);
    }
    graph.set(file, [...deps]);
  }

  const testFiles = files.filter((file) => /\/(?:tests|__tests__)\//.test(file) && TEST_EXT.test(file)).sort();
  const testSet = new Set(testFiles);
  const sourceToTests = new Map();
  const globalTests = [];
  const testImports = new Map();

  for (const testFile of testFiles) {
    const seen = new Set();
    const stack = [...(graph.get(testFile) ?? [])];
    while (stack.length > 0) {
      const file = stack.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const dep of graph.get(file) ?? []) {
        if (!seen.has(dep)) stack.push(dep);
      }
    }
    testImports.set(testFile, seen.size);
    const sources = [...seen].filter((file) => !testSet.has(file)).sort();
    if (sources.length === 0) globalTests.push(testFile);
    for (const source of sources) {
      if (!sourceToTests.has(source)) sourceToTests.set(source, []);
      sourceToTests.get(source).push(testFile);
    }
  }

  const sortedSources = [...sourceToTests.keys()].sort();
  const map = new Map(sortedSources.map((source) => [source, sourceToTests.get(source).sort()]));
  return { files, testFiles, globalTests, map, testImports };
}

export function renderTestMap(index) {
  const lines = [
    '# Generated by `pnpm test:map` (scripts/test-impact.mjs). Do not edit by hand.',
    '# source -> test files that import it directly or transitively (repo-relative).',
    '# Tests listed under GLOBAL have no statically resolved imports and run for every change.',
  ];
  for (const [source, tests] of index.map) {
    lines.push(`${source} -> ${tests.join(', ')}`);
  }
  lines.push('# GLOBAL');
  for (const test of index.globalTests) lines.push(`(all) -> ${test}`);
  return `${lines.join('\n')}\n`;
}

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }).trim();
}

function gitRefExists(ref) {
  try {
    git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}

function changedFiles(baseOverride) {
  let base = baseOverride ?? process.env.TEST_IMPACT_BASE ?? null;
  if (!base) base = gitRefExists('origin/dev') ? 'origin/dev' : 'HEAD';
  if (!gitRefExists(base)) {
    throw new Error(`Base ref "${base}" not found. Fetch it or pass --base <ref> (use --base HEAD for uncommitted changes only).`);
  }
  const mergeBase = git(['merge-base', base, 'HEAD']) || base;
  const committedAndWorking = git(['diff', '--name-only', '--diff-filter=ACMR', mergeBase]).split('\n').filter(Boolean);
  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  return { base, mergeBase, files: [...new Set([...committedAndWorking, ...untracked])].sort() };
}

function isGlobalChange(file) {
  return GLOBAL_CHANGE_FILES.has(file) || GLOBAL_CHANGE_PATTERNS.some((pattern) => pattern.test(file));
}

export function selectAffected(index, files) {
  const tests = new Set(index.globalTests);
  const uncovered = [];
  let globalReason = null;

  if (files.some(isGlobalChange)) {
    globalReason = 'project-wide config changed';
    for (const test of index.testFiles) tests.add(test);
  } else {
    for (const file of files) {
      if (index.testFiles.includes(file)) {
        tests.add(file);
        continue;
      }
      const mapped = index.map.get(file);
      if (mapped && mapped.length > 0) {
        for (const test of mapped) tests.add(test);
      } else if (!file.startsWith('.') && !/\.(md|txt|json|yml|yaml|svg|png|jpg|css)$/.test(file)) {
        uncovered.push(file);
      }
    }
  }
  return { tests: [...tests].sort(), uncovered, globalReason };
}

function runTests(testFiles) {
  if (!existsSync(TSX_CLI)) {
    throw new Error(`tsx CLI not found at ${TSX_CLI}. Run \`pnpm install\` first.`);
  }
  const relative = testFiles.map((file) => toPosix(path.relative(SERVER_DIR, path.join(ROOT, file))));
  const result = spawnSync(process.execPath, [TSX_CLI, '--test', ...relative], {
    cwd: SERVER_DIR,
    stdio: 'inherit',
  });
  return result.status ?? 1;
}

function printHelp() {
  console.log(`Test impact map (zero dependencies, static import graph)

Usage:
  node scripts/test-impact.mjs index                 Regenerate test_map.txt
  node scripts/test-impact.mjs check                 Fail if test_map.txt is stale
  node scripts/test-impact.mjs affected [options]    Run tests impacted by the current diff

Options for "affected":
  --base <ref>   Compare against ref (default: origin/dev, or HEAD if missing)
  --list         Only print impacted tests; do not run them
  --json         Print machine-readable JSON (implies --list)
  --strict       Exit 1 when a changed source file has no mapped unit test
  --help, -h     Show this help

A changed source without a mapped test is reported as "uncovered" (no failure unless --strict).
Project-wide config changes run every test file.`);
}

function main() {
  const [command = 'help', ...rest] = process.argv.slice(2);
  if (command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }

  if (command === 'index') {
    const index = buildImpactIndex();
    writeFileSync(MAP_FILE, renderTestMap(index));
    console.log(
      `test_map.txt written: ${index.map.size} source file(s), ${index.testFiles.length} test file(s), ` +
        `${index.globalTests.length} global test(s).`,
    );
    const uncovered = index.files.filter(
      (file) => /\/src\//.test(file) && /\.(ts|tsx)$/.test(file) && !file.endsWith('.d.ts') && !index.map.has(file),
    );
    console.log(`Uncovered src files (no unit test imports them): ${uncovered.length}`);
    return;
  }

  if (command === 'check') {
    const index = buildImpactIndex();
    const expected = renderTestMap(index);
    const current = existsSync(MAP_FILE) ? readFileSync(MAP_FILE, 'utf8') : '';
    if (current !== expected) {
      console.error('test_map.txt is stale. Run `pnpm test:map` and commit the result.');
      process.exitCode = 1;
    } else {
      console.log('test_map.txt is up to date.');
    }
    return;
  }

  if (command === 'affected') {
    let base = null;
    let list = false;
    let json = false;
    let strict = false;
    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i];
      if (arg === '--base') base = rest[++i] ?? null;
      else if (arg === '--list') list = true;
      else if (arg === '--json') { json = true; list = true; }
      else if (arg === '--strict') strict = true;
      else if (arg === '--help' || arg === '-h') { printHelp(); return; }
      else throw new Error(`Unknown argument: ${arg}`);
    }

    const index = buildImpactIndex();
    const changed = changedFiles(base);
    const { tests, uncovered, globalReason } = selectAffected(index, changed.files);

    if (json) {
      console.log(JSON.stringify({ base: changed.base, mergeBase: changed.mergeBase, changed: changed.files, tests, uncovered, globalReason }, null, 2));
    } else {
      console.log(`Changed files vs ${changed.base} (${changed.files.length}):`);
      for (const file of changed.files) console.log(`  ${file}`);
      if (globalReason) console.log(`All tests selected: ${globalReason}.`);
      console.log(`Impacted tests (${tests.length}):`);
      for (const test of tests) console.log(`  ${test}`);
      if (uncovered.length > 0) {
        console.log('Uncovered changed files (no unit test imports them; consider adding one):');
        for (const file of uncovered) console.log(`  ${file}`);
      }
      if (tests.length === 0) console.log('No impacted tests found.');
    }

    if (strict && uncovered.length > 0) {
      process.exitCode = 1;
      return;
    }
    if (list || tests.length === 0) return;
    process.exitCode = runTests(tests);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`test-impact: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
