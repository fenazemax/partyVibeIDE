import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDiffDocument,
  buildExpandedGapRows,
  computeInlineDiff,
  mergeTokensWithInlineDiff,
  parseUnifiedDiff,
} from '../src/renderer/src/utils/diffEngine.ts';
import { detectLanguage, highlightLines } from '../src/renderer/src/utils/syntaxHighlight.ts';

test('detectLanguage recognizes everyday languages and special config filenames', () => {
  const cases: Array<[string, string | null]> = [
    ['src/app.tsx', 'typescript'],
    ['src/index.ts', 'typescript'],
    ['web/button.jsx', 'javascript'],
    ['scripts/build.mjs', 'javascript'],
    ['cmd/server/main.go', 'go'],
    ['crates/core/src/lib.rs', 'rust'],
    ['ml/train.py', 'python'],
    ['.github/workflows/ci.yml', 'yaml'],
    ['docker-compose.yaml', 'yaml'],
    ['scripts/deploy.sh', 'bash'],
    ['scripts/setup.ps1', 'powershell'],
    ['Dockerfile', 'dockerfile'],
    ['Dockerfile.prod', 'dockerfile'],
    ['Makefile', 'makefile'],
    ['Cargo.toml', 'ini'],
    ['.env.local', 'ini'],
    ['db/migrations/001.sql', 'sql'],
    ['README.md', 'markdown'],
    ['styles/theme.scss', 'scss'],
    ['index.html', 'xml'],
    ['src/main.cpp', 'cpp'],
    ['src/Program.cs', 'csharp'],
    ['src/Main.java', 'java'],
    ['src/App.kt', 'kotlin'],
    ['ios/App.swift', 'swift'],
    ['api/index.php', 'php'],
    ['Gemfile', 'ruby'],
    ['nginx.conf', 'nginx'],
    ['unknown.xyz123', null],
  ];

  for (const [filePath, expected] of cases) {
    assert.equal(detectLanguage(filePath), expected, `Expected ${filePath} -> ${expected}`);
  }
});

test('highlightLines preserves multi-line spans and decodes HTML entities safely', () => {
  const lines = [
    '/* start comment',
    '   middle comment',
    '   end comment */',
    'const ok = a < b && c > d;',
  ];
  const highlighted = highlightLines(lines, 'typescript');
  assert.equal(highlighted.length, lines.length);

  // Every comment line should carry hljs-comment class
  for (let i = 0; i < 3; i++) {
    assert.ok(
      highlighted[i]!.some((t) => t.className?.includes('hljs-comment')),
      `Line ${i} should retain comment highlight`,
    );
  }

  // Reconstructed text must match original text exactly (HTML entities decoded)
  const reconstructed = highlighted.map((row) => row.map((t) => t.text).join(''));
  assert.deepEqual(reconstructed, lines);
});

test('parseUnifiedDiff tracks line numbers across hunks and ignores no-newline markers', () => {
  const diff = [
    'diff --git a/main.go b/main.go',
    'index 1111111..2222222 100644',
    '--- a/main.go',
    '+++ b/main.go',
    '@@ -10,4 +10,5 @@ func main() {',
    ' \tfmt.Println("hello")',
    '-\tcount := 1',
    '+\tcount := 2',
    '+\tfmt.Println(count)',
    ' }',
    '\\ No newline at end of file',
  ].join('\n');

  const hunks = parseUnifiedDiff(diff);
  assert.equal(hunks.length, 1);
  assert.equal(hunks[0]!.contextLabel, 'func main() {');
  assert.deepEqual(
    hunks[0]!.lines.map((l) => [l.type, l.oldLine, l.newLine]),
    [
      ['context', 10, 10],
      ['del', 11, null],
      ['add', null, 11],
      ['add', null, 12],
      ['context', 12, 13],
    ],
  );
});

test('computeInlineDiff and mergeTokensWithInlineDiff isolate changed words without losing syntax classes', () => {
  const oldLine = 'const timeout = 1000;';
  const newLine = 'const timeout = 5000;';

  const { oldSpans, newSpans } = computeInlineDiff(oldLine, newLine);
  assert.deepEqual(oldSpans, [{ start: 16, end: 20 }]);
  assert.deepEqual(newSpans, [{ start: 16, end: 20 }]);

  const [newTokens] = highlightLines([newLine], 'typescript');
  const merged = mergeTokensWithInlineDiff(newTokens!, newSpans);
  const emphasizedText = merged
    .filter((t) => t.emphasized)
    .map((t) => t.text)
    .join('');
  assert.equal(emphasizedText, '5000');
  assert.ok(
    merged.some((t) => t.emphasized && t.className?.includes('hljs-number')),
    'Emphasized token should retain syntax highlight class',
  );

  // Completely unrelated lines skip noisy inline diff
  const unrelated = computeInlineDiff('import fs from "node:fs";', 'return total * 42;');
  assert.deepEqual(unrelated, { oldSpans: [], newSpans: [] });
});

test('buildDiffDocument aligns split rows with spacers, computes expandable gaps, and supports diff_only', () => {
  const oldLines = Array.from({ length: 30 }, (_, i) => `const line${i + 1} = ${i + 1};`);
  const newLines = [...oldLines];
  newLines.splice(14, 1, 'const line15 = 999;', 'const extra = true;');

  const unifiedDiff = [
    '--- a/app.ts',
    '+++ b/app.ts',
    '@@ -14,3 +14,4 @@',
    ' const line14 = 14;',
    '-const line15 = 15;',
    '+const line15 = 999;',
    '+const extra = true;',
    ' const line16 = 16;',
  ].join('\n');

  const fullDoc = buildDiffDocument({
    path: 'app.ts',
    status: 'M',
    unifiedDiff,
    oldContent: oldLines.join('\n') + '\n',
    newContent: newLines.join('\n') + '\n',
    isBinary: false,
  });

  assert.equal(fullDoc.language, 'typescript');
  assert.equal(fullDoc.canExpandContext, true);
  assert.equal(fullDoc.changeCount, 1);
  assert.equal(fullDoc.additions, 2);
  assert.equal(fullDoc.deletions, 1);

  // Expect top gap (13 lines), hunk, bottom gap (14 lines)
  assert.equal(fullDoc.sections.length, 3);
  assert.equal(fullDoc.sections[0]!.kind, 'gap');
  assert.equal(fullDoc.sections[0]!.count, 13);
  assert.equal(fullDoc.sections[1]!.kind, 'hunk');
  assert.equal(fullDoc.sections[2]!.kind, 'gap');
  assert.equal(fullDoc.sections[2]!.count, 14);

  const hunk = fullDoc.sections[1]!;
  assert.equal(hunk.kind, 'hunk');
  // Split rows should align del+add on row 1, and spacer+add on row 2
  assert.equal(hunk.splitRows[1]!.left.type, 'del');
  assert.equal(hunk.splitRows[1]!.right.type, 'add');
  assert.equal(hunk.splitRows[2]!.left.type, 'spacer');
  assert.equal(hunk.splitRows[2]!.right.type, 'add');

  // Expanding top gap returns highlighted context rows
  const topGap = fullDoc.sections[0]!;
  assert.equal(topGap.kind, 'gap');
  const expanded = buildExpandedGapRows(fullDoc, topGap, 0, 5);
  assert.equal(expanded.unified.length, 5);
  assert.equal(expanded.unified[0]!.oldLine, 1);
  assert.equal(expanded.unified[0]!.newLine, 1);
  assert.ok(expanded.unified[0]!.tokens.some((t) => t.className?.includes('hljs-keyword')));

  // In diff_only mode, oldContent/newContent are empty and context cannot be expanded
  const diffOnlyDoc = buildDiffDocument(
    {
      path: 'app.ts',
      status: 'M',
      unifiedDiff,
      oldContent: '',
      newContent: '',
      isBinary: false,
    },
    { diffOnly: true },
  );
  assert.equal(diffOnlyDoc.canExpandContext, false);
  assert.equal(diffOnlyDoc.changeCount, 1);
  const diffOnlyHunk = diffOnlyDoc.sections.find((s) => s.kind === 'hunk');
  assert.ok(diffOnlyHunk && diffOnlyHunk.kind === 'hunk');
  assert.ok(
    diffOnlyHunk.unifiedRows.some((r) => r.tokens.some((t) => t.className?.includes('hljs-keyword'))),
    'diff_only should still syntax-highlight hunks',
  );
});
