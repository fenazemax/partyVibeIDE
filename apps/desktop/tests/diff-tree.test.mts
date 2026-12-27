import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DiffFileSummary } from '@partyvibe/shared';
import { buildDiffTree, diffStatusLetter, type DiffTreeNode } from '../src/renderer/src/utils/diffTree.ts';

function file(path: string, status: DiffFileSummary['status'] = 'M'): DiffFileSummary {
  return { path, status, additions: 1, deletions: 0, isSecret: false };
}

function flatten(nodes: DiffTreeNode[]): string[] {
  return nodes.flatMap((node) =>
    node.kind === 'dir' ? [`dir:${node.path}`, ...flatten(node.children)] : [`file:${node.path}`],
  );
}

test('buildDiffTree groups changed files into a sorted collapsible folder tree', () => {
  const tree = buildDiffTree([
    file('apps/desktop/src/main/index.ts'),
    file('apps/desktop/src/renderer/App.tsx'),
    file('README.md'),
    file('apps\\desktop\\src\\main\\index.ts'),
    file('apps/desktop/src/main/helper.ts', '?'),
  ]);
  assert.deepEqual(flatten(tree), [
    'dir:apps',
    'dir:apps/desktop',
    'dir:apps/desktop/src',
    'dir:apps/desktop/src/main',
    'file:apps/desktop/src/main/helper.ts',
    'file:apps/desktop/src/main/index.ts',
    'dir:apps/desktop/src/renderer',
    'file:apps/desktop/src/renderer/App.tsx',
    'file:README.md',
  ]);
  const apps = tree[0];
  assert.equal(apps?.kind, 'dir');
  if (apps?.kind === 'dir') {
    const main = apps.children[0]?.children[0]?.children[0];
    assert.equal(main?.kind, 'dir');
    if (main?.kind === 'dir') {
      assert.deepEqual(main.children.map((node) => node.name), ['helper.ts', 'index.ts']);
    }
  }
});

test('buildDiffTree keeps root files and gives untracked files VS Code status letter', () => {
  const tree = buildDiffTree([
    file('b.ts', 'D'),
    file('a.ts', 'A'),
    file('new.ts', '?'),
  ]);
  assert.deepEqual(tree.map((node) => node.kind === 'file' ? node.name : node.name), ['a.ts', 'b.ts', 'new.ts']);
  assert.equal(diffStatusLetter('?'), 'U');
  assert.equal(diffStatusLetter('A'), 'A');
  assert.equal(diffStatusLetter('M'), 'M');
  assert.equal(diffStatusLetter('D'), 'D');
  assert.equal(diffStatusLetter('R'), 'R');
});
