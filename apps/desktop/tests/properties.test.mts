import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type { DiffFileSummary, GitCommitSummary } from '@partyvibe/shared';
import {
  computeInlineDiff,
  parseUnifiedDiff,
  splitFileLines,
  type InlineDiffSpan,
} from '../src/renderer/src/utils/diffEngine.ts';
import { buildDiffTree, type DiffTreeNode } from '../src/renderer/src/utils/diffTree.ts';
import { buildCommitGraph } from '../src/renderer/src/utils/commitGraph.ts';

const TEXT_CHARS = 'abc xyz_-.,;:/()[]{}0123456789АБВгдеёжз';
const textArb = fc
  .array(fc.constantFrom(...TEXT_CHARS), { maxLength: 48 })
  .map((chars) => chars.join(''));
const lineArb = fc
  .array(fc.constantFrom(...TEXT_CHARS), { maxLength: 24 })
  .map((chars) => chars.join(''));
const eolArb = fc.constantFrom('\n', '\r\n');

const contentArb = fc
  .tuple(fc.array(lineArb, { maxLength: 8 }), eolArb, fc.boolean())
  .map(([lines, eol, trailing]) => lines.join(eol) + (trailing && lines.length > 0 ? eol : ''));

function assertValidSpans(spans: readonly InlineDiffSpan[], text: string): void {
  let previousEnd = -1;
  for (const span of spans) {
    assert.ok(Number.isInteger(span.start) && Number.isInteger(span.end));
    assert.ok(span.start >= 0 && span.start < span.end, `span ${span.start}..${span.end}`);
    assert.ok(span.end <= text.length, `span end ${span.end} <= ${text.length}`);
    assert.ok(span.start > previousEnd, 'spans must be sorted and non-overlapping');
    previousEnd = span.end;
  }
}

test('splitFileLines keeps lines intact, drops one trailing newline and normalizes CRLF', async () => {
  await fc.assert(
    fc.property(contentArb, (content) => {
      const lines = splitFileLines(content);
      const expected = content === '' ? [] : content.split(/\r?\n/);
      if (expected.length > 1 && expected[expected.length - 1] === '') expected.pop();
      assert.deepEqual(lines, expected);
      if (content !== '') {
        assert.equal(lines.join('\n'), content.replace(/\r\n/g, '\n').replace(/\n$/, ''));
      }
      for (const line of lines) {
        assert.ok(!line.includes('\n') && !line.includes('\r'));
      }
    }),
  );
});

test('computeInlineDiff returns sorted, in-bounds, non-overlapping spans', async () => {
  await fc.assert(
    fc.property(textArb, textArb, (oldText, newText) => {
      const { oldSpans, newSpans } = computeInlineDiff(oldText, newText);
      assertValidSpans(oldSpans, oldText);
      assertValidSpans(newSpans, newText);
    }),
  );
  assert.deepEqual(computeInlineDiff('same text', 'same text'), { oldSpans: [], newSpans: [] });
  assert.deepEqual(computeInlineDiff('', 'added'), { oldSpans: [], newSpans: [] });
  assert.deepEqual(computeInlineDiff('removed', ''), { oldSpans: [], newSpans: [] });
  assert.ok(computeInlineDiff('a'.repeat(2001), 'b').oldSpans.length === 0);
});

const opArb = fc.record({
  type: fc.constantFrom('context', 'add', 'del' as const),
  text: lineArb,
});

test('parseUnifiedDiff round-trips generated hunks and their line numbers', async () => {
  await fc.assert(
    fc.property(
      fc.array(opArb, { minLength: 1, maxLength: 12 }),
      fc.constantFrom('\n', '\r\n'),
      (ops, eol) => {
        const oldCount = ops.filter((op) => op.type !== 'add').length;
        const newCount = ops.filter((op) => op.type !== 'del').length;
        const body = ops.map(
          (op) => `${op.type === 'context' ? ' ' : op.type === 'add' ? '+' : '-'}${op.text}`,
        );
        const diff = ['--- a/file', '+++ b/file', `@@ -1,${oldCount} +1,${newCount} @@`, ...body].join(eol);

        const hunks = parseUnifiedDiff(diff);
        assert.equal(hunks.length, 1);
        const hunk = hunks[0]!;
        assert.equal(hunk.oldStart, 1);
        assert.equal(hunk.newStart, 1);
        assert.equal(hunk.oldCount, oldCount);
        assert.equal(hunk.newCount, newCount);
        assert.deepEqual(
          hunk.lines.map((line) => [line.type, line.text]),
          ops.map((op) => [op.type, op.text]),
        );

        let oldLine = 1;
        let newLine = 1;
        for (let index = 0; index < ops.length; index += 1) {
          const op = ops[index]!;
          const parsed = hunk.lines[index]!;
          if (op.type === 'context') {
            assert.equal(parsed.oldLine, oldLine);
            assert.equal(parsed.newLine, newLine);
            oldLine += 1;
            newLine += 1;
          } else if (op.type === 'add') {
            assert.equal(parsed.oldLine, null);
            assert.equal(parsed.newLine, newLine);
            newLine += 1;
          } else {
            assert.equal(parsed.oldLine, oldLine);
            assert.equal(parsed.newLine, null);
            oldLine += 1;
          }
        }
      },
    ),
  );
});

const SEGMENT_CHARS = 'abcXYZ019_-.абв';
const segmentArb = fc
  .array(fc.constantFrom(...SEGMENT_CHARS), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join(''));
const pathArb = fc
  .tuple(
    fc.array(segmentArb, { maxLength: 5 }),
    fc.constantFrom('/', '\\'),
    fc.boolean(),
  )
  .map(([segments, separator, leading]) => `${leading ? separator : ''}${segments.join(separator)}`);
const diffFileArb: fc.Arbitrary<DiffFileSummary> = fc.record({
  path: pathArb,
  status: fc.constantFrom('M', 'A', 'D', 'R', '?' as const),
  additions: fc.integer({ min: 0, max: 999 }),
  deletions: fc.integer({ min: 0, max: 999 }),
  isSecret: fc.boolean(),
});

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\/+/, '');
}

function sortByName(a: DiffTreeNode, b: DiffTreeNode): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

function collectLeaves(nodes: readonly DiffTreeNode[], out: DiffTreeNode[] = []): DiffTreeNode[] {
  for (const node of nodes) {
    if (node.kind === 'dir') collectLeaves(node.children, out);
    else out.push(node);
  }
  return out;
}

function assertTreeInvariants(nodes: DiffTreeNode[]): void {
  const dirs = new Set<string>();
  const files = new Set<string>();
  const visit = (children: DiffTreeNode[], parentPath: string) => {
    for (let index = 0; index < children.length; index += 1) {
      const node = children[index]!;
      if (index > 0) {
        assert.ok(sortByName(children[index - 1]!, node) <= 0, 'children must be sorted');
      }
      if (node.kind === 'dir') {
        assert.equal(node.path, parentPath ? `${parentPath}/${node.name}` : node.name);
        assert.ok(!dirs.has(node.path), `duplicate directory path ${node.path}`);
        dirs.add(node.path);
        visit(node.children, node.path);
      } else {
        assert.ok(!files.has(node.path), `duplicate file path ${node.path}`);
        files.add(node.path);
        assert.equal(node.name, node.path.split('/').pop());
        assert.equal(normalizePath(node.file.path), node.path);
      }
    }
  };
  visit(nodes, '');
}

test('buildDiffTree returns one sorted leaf per unique normalized path', async () => {
  await fc.assert(
    fc.property(fc.array(diffFileArb, { maxLength: 14 }), (files) => {
      const tree = buildDiffTree(files);
      assertTreeInvariants(tree);

      const expected = [...new Set(files.map((file) => normalizePath(file.path)).filter((path) => path && !path.startsWith('/') && path.split('/').some(Boolean)))]
        .map((path) => path.split('/').filter(Boolean).join('/'))
        .filter(Boolean)
        .sort();
      const actual = collectLeaves(tree)
        .map((leaf) => leaf.path)
        .sort();
      assert.deepEqual(actual, expected);
    }),
  );
});

test('buildDiffTree is independent of input order', async () => {
  await fc.assert(
    fc.property(fc.array(diffFileArb, { maxLength: 12 }), (files) => {
      const unique = files.filter(
        (file, index) => files.findIndex((other) => other.path === file.path) === index,
      );
      const shuffled = [...unique].reverse();
      assert.deepEqual(buildDiffTree(shuffled), buildDiffTree(unique));
    }),
  );
});

const commitCountArb = fc.integer({ min: 0, max: 12 });
const parentsArb = fc.array(fc.array(fc.integer({ min: 0, max: 11 }), { maxLength: 3 }), {
  minLength: 12,
  maxLength: 12,
});

function buildCommits(parentLists: number[][], count: number): GitCommitSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    hash: `c${index}`,
    parents: [...new Set(parentLists[index] ?? [])]
      .filter((parent) => parent > index && parent < count)
      .slice(0, 2)
      .map((parent) => `c${parent}`),
    author: 'Test',
    date: '2026-01-01T00:00:00.000Z',
    subject: `commit ${index}`,
    refs: [],
  }));
}

test('buildCommitGraph keeps lanes unique, bounded and connected to parents', async () => {
  await fc.assert(
    fc.property(commitCountArb, parentsArb, (count, parentLists) => {
      const commits = buildCommits(parentLists, count);
      const rows = buildCommitGraph(commits);
      assert.equal(rows.length, commits.length);

      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index]!;
        assert.equal(row.commit.hash, `c${index}`);
        for (const lanes of [row.lanesBefore, row.lanesAfter]) {
          const nonNull = lanes.filter((lane): lane is string => lane !== null);
          assert.equal(new Set(nonNull).size, nonNull.length, 'lane tips must be unique');
          assert.ok(lanes.length <= row.laneCount);
        }
        assert.ok(row.lane >= 0 && row.lane < row.laneCount);
        assert.equal(new Set(row.parentLanes).size, row.parentLanes.length);
        for (const parentLane of row.parentLanes) {
          assert.ok(parentLane >= 0 && parentLane < row.lanesAfter.length);
          assert.ok(row.commit.parents.includes(row.lanesAfter[parentLane]!));
        }
        for (const parent of row.commit.parents) {
          const lane = row.lanesAfter.indexOf(parent);
          if (lane !== -1) assert.ok(row.parentLanes.includes(lane));
        }
      }
    }),
  );
});

test('buildCommitGraph keeps a linear history in one lane', async () => {
  await fc.assert(
    fc.property(fc.integer({ min: 1, max: 30 }), (count) => {
      const commits: GitCommitSummary[] = Array.from({ length: count }, (_, index) => ({
        hash: `c${index}`,
        parents: index + 1 < count ? [`c${index + 1}`] : [],
        author: 'Test',
        date: '2026-01-01T00:00:00.000Z',
        subject: `commit ${index}`,
        refs: [],
      }));
      const rows = buildCommitGraph(commits);
      assert.equal(rows.length, count);
      for (const row of rows) {
        assert.equal(row.laneCount, 1);
        assert.ok(row.lanesBefore.every((tip) => tip === null || tip === row.commit.hash));
      }
      assert.equal(rows[rows.length - 1]!.lanesAfter.length, 0);
    }),
  );
});
