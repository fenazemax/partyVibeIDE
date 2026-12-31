#!/usr/bin/env node
// Test command used by StrykerJS (stryker.config.json -> commandRunner).
// Runs the unit and property tests that cover the mutated pure utilities.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'apps', 'server');
const TSX_CLI = path.join(SERVER_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
const TEST_FILES = [
  '../desktop/tests/diff-tree.test.mts',
  '../desktop/tests/commit-graph.test.mts',
  '../desktop/tests/properties.test.mts',
];

const result = spawnSync(process.execPath, [TSX_CLI, '--test', ...TEST_FILES], {
  cwd: SERVER_DIR,
  stdio: 'inherit',
});
process.exit(result.status ?? 1);
