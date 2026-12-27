import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { isManagedWorktreePath, listWorktrees, removeWorktree } from '../src/daemon/git-service.ts';
import {
  isSafeMarkdownHref,
  parseFileUri,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  toWorktreeRelativePath,
} from '../src/renderer/src/utils/markdown.ts';

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

test('isManagedWorktreePath only allows paths strictly inside managed root', () => {
  const root = join(tmpdir(), 'partyvibe-managed-root');
  assert.equal(isManagedWorktreePath(join(root, 'repo', 'wt-1'), root), true);
  assert.equal(isManagedWorktreePath(root, root), false);
  assert.equal(isManagedWorktreePath(join(root, '..', 'outside'), root), false);
});

test('removeWorktree cleans up orphaned managed directory when git reports not a working tree', async (t) => {
  const root = tempDir(t, 'partyvibe-wt-remove-');
  const repo = join(root, 'repo');
  const managedRoot = join(root, 'managed-worktrees');
  const orphanWt = join(managedRoot, 'repo', 'issue-generator-fkko');
  const outsideDir = join(root, 'outside-dir');
  mkdirSync(repo, { recursive: true });
  mkdirSync(orphanWt, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  writeFileSync(join(orphanWt, 'leftover.txt'), 'stale');
  writeFileSync(join(outsideDir, 'keep.txt'), 'safe');
  initRepo(repo);

  // Orphaned dir inside managed root is pruned & deleted without throwing
  await removeWorktree(repo, orphanWt, false, managedRoot);
  assert.equal(existsSync(orphanWt), false);

  // Non-worktree dir OUTSIDE managed root must NEVER be deleted
  await removeWorktree(repo, outsideDir, false, managedRoot);
  assert.equal(existsSync(join(outsideDir, 'keep.txt')), true);
});

test('removeWorktree requires force for dirty worktree and succeeds with force=true', async (t) => {
  const root = tempDir(t, 'partyvibe-wt-dirty-');
  const repo = join(root, 'repo');
  const managedRoot = join(root, 'managed-worktrees');
  const wtDir = join(managedRoot, 'repo', 'dirty-wt');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(managedRoot, 'repo'), { recursive: true });
  initRepo(repo);

  execFileSync('git', ['worktree', 'add', '-b', 'party/dirty', wtDir], { cwd: repo, stdio: 'ignore' });
  writeFileSync(join(wtDir, 'untracked.txt'), 'wip');

  await assert.rejects(() => removeWorktree(repo, wtDir, false, managedRoot), /modified or untracked/i);
  assert.equal(existsSync(wtDir), true);

  await removeWorktree(repo, wtDir, true, managedRoot);
  assert.equal(existsSync(wtDir), false);
  const remaining = await listWorktrees(repo, 'p1', () => 'private');
  assert.equal(remaining.length, 1);
});

test('parseMarkdownBlocks handles headings, lists, blockquotes, tables, and fenced code', () => {
  const md = [
    '### Заголовок раздела',
    '',
    '3. **Компонент `DiffViewer` и интеграция в `RightPanel`** — [DiffViewer.tsx](file:///D:/repo/DiffViewer.tsx)',
    '- Первый пункт',
    '- Второй пункт',
    '',
    '> Цитата с `кодом`',
    '',
    '| Код | Описание |',
    '| --- | --- |',
    '| `ok` | Готово |',
    '',
    '```ts',
    'const x = 1;',
    '```',
  ].join('\n');

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks[0]?.type, 'heading');
  assert.equal(blocks[0]?.type === 'heading' && blocks[0].level, 3);
  assert.equal(blocks[0]?.type === 'heading' && blocks[0].text, 'Заголовок раздела');

  assert.equal(blocks[1]?.type, 'list');
  assert.equal(blocks[1]?.type === 'list' && blocks[1].ordered, true);
  assert.equal(blocks[1]?.type === 'list' && blocks[1].start, 3);

  assert.equal(blocks[2]?.type, 'list');
  assert.equal(blocks[2]?.type === 'list' && blocks[2].ordered, false);
  assert.equal(blocks[2]?.type === 'list' && blocks[2].items.length, 2);

  assert.equal(blocks[3]?.type, 'blockquote');
  assert.equal(blocks[4]?.type, 'table');
  assert.equal(blocks[4]?.type === 'table' && blocks[4].rows[0]?.[1], 'Готово');

  assert.equal(blocks[5]?.type, 'code');
  assert.equal(blocks[5]?.type === 'code' && blocks[5].language, 'ts');
  assert.equal(blocks[5]?.type === 'code' && blocks[5].code, 'const x = 1;');
});

test('parseInlineMarkdown parses nested code inside bold, clickable links, and rejects unsafe protocols', () => {
  const nodes = parseInlineMarkdown(
    '**Компонент `DiffViewer` и `RightPanel`** — [DiffViewer.tsx](file:///D:/repo/DiffViewer.tsx#L12) и [bad](javascript:alert(1)) и https://example.com/docs.',
  );
  const strong = nodes.find((n) => n.type === 'strong');
  assert.ok(strong && strong.type === 'strong');
  assert.ok(strong.children.some((c) => c.type === 'code' && c.code === 'DiffViewer'));
  assert.ok(strong.children.some((c) => c.type === 'code' && c.code === 'RightPanel'));

  const links = nodes.filter((n) => n.type === 'link');
  assert.equal(links.length, 2);
  assert.equal(links[0]?.type === 'link' && links[0].href, 'file:///D:/repo/DiffViewer.tsx#L12');
  assert.equal(links[1]?.type === 'link' && links[1].href, 'https://example.com/docs');
  assert.equal(isSafeMarkdownHref('javascript:alert(1)'), false);
});

test('parseFileUri and toWorktreeRelativePath resolve Windows and POSIX file links safely', () => {
  const win = parseFileUri('file:///D:/grehbgjkuerger/REACT/pet/partyVibeIDE/apps/desktop/src/DiffViewer.tsx#L10-L20');
  assert.deepEqual(win, {
    filePath: 'D:/grehbgjkuerger/REACT/pet/partyVibeIDE/apps/desktop/src/DiffViewer.tsx',
    line: 10,
  });
  assert.equal(
    toWorktreeRelativePath(win!.filePath, 'D:\\grehbgjkuerger\\REACT\\pet\\partyVibeIDE'),
    'apps/desktop/src/DiffViewer.tsx',
  );
  assert.equal(
    toWorktreeRelativePath('C:/Windows/System32/cmd.exe', 'D:\\grehbgjkuerger\\REACT\\pet\\partyVibeIDE'),
    null,
  );
  assert.deepEqual(parseFileUri('file:///home/user/repo/a%20b.ts'), {
    filePath: '/home/user/repo/a b.ts',
  });
});
