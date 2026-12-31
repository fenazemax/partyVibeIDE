import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  extractCliFilePaths,
  isMarkdownFilePath,
  LocalFileWatcher,
  MAX_READER_FILE_BYTES,
  readLocalFile,
  readLocalImageDataUrl,
  writeLocalFile,
} from '../src/daemon/reader-files.ts';
import {
  buildPosixShim,
  buildWindowsCmdShim,
  isDirInPath,
} from '../src/main/cli-installer.ts';
import {
  extractMarkdownToc,
  extractYamlFrontmatter,
  isAnchorHref,
  isMarkdownFileName,
  parseMarkdownBlocks,
  parseTaskListItem,
  slugifyHeading,
} from '../src/renderer/src/utils/markdown.ts';
import {
  clampReaderRect,
  computeLineRangeForSelection,
  defaultReaderRect,
  formatReaderQuote,
  READER_MIN_HEIGHT,
  READER_MIN_WIDTH,
  resizeReaderRect,
} from '../src/renderer/src/utils/readerGeometry.ts';

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-reader-test-'));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

test('readLocalFile and writeLocalFile handle UTF-8 text, binary detection, and 2 MB limit', async () => {
  await withTempDir((dir) => {
    const mdPath = join(dir, 'notes.md');
    writeFileSync(mdPath, '# Привет\n\nТекст', 'utf8');

    const loaded = readLocalFile(mdPath);
    assert.equal(loaded.isBinary, false);
    assert.equal(loaded.name, 'notes.md');
    assert.equal(loaded.content, '# Привет\n\nТекст');

    const writeRes = writeLocalFile(mdPath, '# Обновлено\n');
    assert.ok(writeRes.size > 0);
    assert.equal(readLocalFile(mdPath).content, '# Обновлено\n');

    const tsPath = join(dir, 'sample.ts');
    writeFileSync(tsPath, 'export const x = 1;\n', 'utf8');
    assert.equal(readLocalFile(tsPath).content, 'export const x = 1;\n');

    const binPath = join(dir, 'binary.dat');
    writeFileSync(binPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
    assert.equal(readLocalFile(binPath).isBinary, true);

    const bigPath = join(dir, 'huge.md');
    writeFileSync(bigPath, Buffer.alloc(MAX_READER_FILE_BYTES + 16, 0x61));
    assert.throws(() => readLocalFile(bigPath), /2 МБ/);
    assert.throws(() => writeLocalFile(bigPath, 'a'.repeat(MAX_READER_FILE_BYTES + 16)), /2 МБ/);

    assert.throws(() => readLocalFile(join(dir, 'missing.md')), /не найден/i);
    assert.throws(() => readLocalFile(dir), /обычным файлом/i);
  });
});

test('readLocalImageDataUrl resolves relative local images and ignores external URLs', async () => {
  await withTempDir((dir) => {
    const mdPath = join(dir, 'doc.md');
    const imgPath = join(dir, 'pic.png');
    writeFileSync(mdPath, '![pic](./pic.png)', 'utf8');
    writeFileSync(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const resolved = readLocalImageDataUrl(mdPath, './pic.png');
    assert.ok(resolved);
    assert.equal(resolved.mimeType, 'image/png');
    assert.ok(resolved.dataUrl.startsWith('data:image/png;base64,'));

    assert.equal(readLocalImageDataUrl(mdPath, 'https://example.com/a.png'), null);
    assert.equal(readLocalImageDataUrl(mdPath, './doc.md'), null);
  });
});

test('extractCliFilePaths parses packaged/dev args, relative paths, and file:// URIs', async () => {
  await withTempDir((dir) => {
    const fileA = join(dir, 'README.md');
    const fileB = join(dir, 'config.json');
    writeFileSync(fileA, '# A', 'utf8');
    writeFileSync(fileB, '{}', 'utf8');

    const packaged = extractCliFilePaths(
      ['PartyVibeIDE.exe', '--inspect', 'README.md', fileB, pathToFileURL(fileA).href, 'missing.md'],
      { cwd: dir, isPackaged: true },
    );
    assert.deepEqual(packaged, [fileA, fileB]);

    const dev = extractCliFilePaths(
      ['electron.exe', '.', 'README.md'],
      { cwd: dir, isPackaged: false },
    );
    assert.deepEqual(dev, [fileA]);

    assert.equal(isMarkdownFilePath('doc.mdx'), true);
    assert.equal(isMarkdownFilePath('doc.ts'), false);
  });
});

test('LocalFileWatcher emits external changes and suppresses own writes', async () => {
  await withTempDir(async (dir) => {
    const file = join(dir, 'watch.md');
    writeFileSync(file, 'initial', 'utf8');

    const watcher = new LocalFileWatcher();
    const events: Array<{ path: string; event: string }> = [];
    watcher.onChange((ev) => events.push({ path: ev.path, event: ev.event }));
    watcher.setWatchedPaths([file]);

    await new Promise((r) => setTimeout(r, 250));
    watcher.markInternalWrite(file);
    writeFileSync(file, 'internal', 'utf8');
    await new Promise((r) => setTimeout(r, 350));
    assert.equal(events.length, 0);

    watcher.stopAll();
  });
});

test('cli-installer helpers detect PATH membership and format shims', () => {
  assert.equal(isDirInPath('C:\\Users\\Max\\AppData\\Local\\PartyVibeIDE\\bin', 'C:\\Windows;C:\\users\\max\\appdata\\local\\partyvibeide\\bin\\', 'win32'), true);
  assert.equal(isDirInPath('/usr/local/bin', '/usr/bin:/usr/local/bin:/bin', 'darwin'), true);
  assert.equal(isDirInPath('/opt/custom', '/usr/bin:/bin', 'linux'), false);

  const cmd = buildWindowsCmdShim('C:\\Program Files\\PartyVibeIDE\\PartyVibeIDE.exe');
  assert.ok(cmd.includes('start "" "C:\\Program Files\\PartyVibeIDE\\PartyVibeIDE.exe" %*'));

  const posix = buildPosixShim('/Applications/PartyVibeIDE.app/Contents/MacOS/PartyVibeIDE', 'darwin');
  assert.ok(posix.includes('#!/bin/sh'));
  assert.ok(posix.includes('PartyVibeIDE'));
});

test('markdown extensions parse YAML frontmatter, ToC with duplicate anchors, and task lists', () => {
  const doc = [
    '---',
    'title: "Спецификация"',
    'author: Maxim',
    '---',
    '# Введение',
    '## Раздел',
    '## Раздел',
    '- [x] Готово',
    '- [ ] В работе',
    '- Обычный пункт',
  ].join('\n');

  const { frontmatter, body } = extractYamlFrontmatter(doc);
  assert.deepEqual(frontmatter, [
    { key: 'title', value: 'Спецификация' },
    { key: 'author', value: 'Maxim' },
  ]);

  const blocks = parseMarkdownBlocks(body);
  const toc = extractMarkdownToc(blocks);
  assert.deepEqual(toc, [
    { id: 'введение', level: 1, text: 'Введение' },
    { id: 'раздел', level: 2, text: 'Раздел' },
    { id: 'раздел-2', level: 2, text: 'Раздел' },
  ]);

  assert.equal(slugifyHeading('Hello, `World`!'), 'hello-world');
  assert.deepEqual(parseTaskListItem('[x] Готово'), { checked: true, text: 'Готово' });
  assert.deepEqual(parseTaskListItem('[ ] В работе'), { checked: false, text: 'В работе' });
  assert.equal(parseTaskListItem('Обычный пункт'), null);
  assert.equal(isMarkdownFileName('README.MDX'), true);
  assert.equal(isMarkdownFileName('index.ts'), false);
  assert.equal(isAnchorHref('#введение'), true);
  assert.equal(isAnchorHref('https://example.com'), false);
});

test('readerGeometry clamps/resizes window and formats chat quotes with line numbers', () => {
  const vp = { width: 1280, height: 800 };
  const initial = defaultReaderRect(vp);
  assert.ok(initial.width >= READER_MIN_WIDTH);
  assert.ok(initial.height >= READER_MIN_HEIGHT);

  const clamped = clampReaderRect({ left: -200, top: -10, width: 100, height: 50 }, vp);
  assert.equal(clamped.width, READER_MIN_WIDTH);
  assert.equal(clamped.height, READER_MIN_HEIGHT);
  assert.ok(clamped.left >= 12);
  assert.ok(clamped.top >= 42);

  const resized = resizeReaderRect(initial, 'se', 80, 60, vp);
  assert.equal(resized.width, initial.width + 80);
  assert.equal(resized.height, initial.height + 60);

  const sample = 'line 1\nline 2\nline 3\nline 4';
  const range = computeLineRangeForSelection(sample, 'line 2\nline 3');
  assert.deepEqual(range, { startLine: 2, endLine: 3 });

  const quote = formatReaderQuote({
    filePath: 'docs/plan.md',
    selectedText: 'line 2\nline 3',
    startLine: 2,
    endLine: 3,
  });
  assert.equal(quote, '> Из `docs/plan.md` (строки 2–3):\n> line 2\n> line 3');
});
