import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  discoverComposerCommands,
  listWorktreeMentions,
} from '../src/daemon/composer-context-service.ts';
import {
  applyComposerSuggestion,
  filterComposerCommands,
  filterWorktreeMentions,
  findComposerToken,
} from '../src/renderer/src/utils/composerSuggestions.ts';

function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(root: string, rel: string, content = ''): void {
  const full = join(root, ...rel.split('/'));
  mkdirSync(join(full, '..'), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

test('findComposerToken triggers slash and mention tokens only at boundaries', () => {
  assert.deepEqual(findComposerToken('/gr', 3), { trigger: '/', start: 0, end: 3, query: 'gr' });
  assert.deepEqual(findComposerToken('hello @src/app', 14), {
    trigger: '@',
    start: 6,
    end: 14,
    query: 'src/app',
  });
  assert.deepEqual(findComposerToken('line one\n/team/review arg', 21), {
    trigger: '/',
    start: 9,
    end: 21,
    query: 'team/review',
  });
  assert.equal(findComposerToken('// literal', 2), null);
  assert.equal(findComposerToken('https://example.com/@file', 24), null);
  assert.equal(findComposerToken('mail me@example.com', 18), null);
  assert.equal(findComposerToken('word/path', 9), null);
  assert.equal(findComposerToken('hello', 5), null);
});

test('filterComposerCommands supports prefix, substring, fuzzy and description search', () => {
  const commands = [
    { name: 'review', description: 'Review staged changes', kind: 'command' as const, provider: 'opencode' as const },
    { name: 'grill-me', description: 'Sharpen a plan', kind: 'skill' as const, provider: 'claude' as const },
    { name: 'grilling', description: 'Interview design tree', kind: 'skill' as const, provider: 'claude' as const },
    { name: 'deploy', description: 'Run staged release', kind: 'command' as const, provider: 'codex' as const },
  ];
  assert.deepEqual(filterComposerCommands(commands, 'gr').map((item) => item.name), ['grill-me', 'grilling']);
  assert.deepEqual(filterComposerCommands(commands, 'grm').map((item) => item.name), ['grill-me']);
  assert.deepEqual(filterComposerCommands(commands, 'staged').map((item) => item.name).sort(), ['deploy', 'review']);
  assert.deepEqual(filterComposerCommands(commands, 'interview').map((item) => item.name), ['grilling']);
  assert.deepEqual(filterComposerCommands(commands, 'rev').map((item) => item.name), ['review']);
  assert.equal(filterComposerCommands(commands, '').length, 4);
});

test('filterWorktreeMentions ranks paths and supports folder navigation', () => {
  const entries = [
    { path: 'src', kind: 'dir' as const },
    { path: 'src/app.ts', kind: 'file' as const },
    { path: 'src/components/App.tsx', kind: 'file' as const },
    { path: 'docs/app.md', kind: 'file' as const },
    { path: 'README.md', kind: 'file' as const },
  ];
  assert.deepEqual(filterWorktreeMentions(entries, '').map((entry) => entry.path), [
    'src',
    'README.md',
    'docs/app.md',
    'src/app.ts',
    'src/components/App.tsx',
  ]);
  assert.equal(filterWorktreeMentions(entries, 'src/')[0]?.path, 'src/app.ts');
  assert.equal(filterWorktreeMentions(entries, 'src/c')[0]?.path, 'src/components/App.tsx');
  assert.equal(filterWorktreeMentions(entries, 'app.ts')[0]?.path, 'src/app.ts');
});

test('applyComposerSuggestion replaces only the active token and preserves surrounding text', () => {
  const slashText = 'please /rev now';
  const slashToken = findComposerToken(slashText, 11)!;
  const slashResult = applyComposerSuggestion(slashText, slashToken, { kind: 'command', name: 'review' });
  assert.equal(slashResult.text, 'please /review  now');
  assert.equal(slashResult.cursor, 'please /review '.length);

  const endSlash = applyComposerSuggestion('/gr', findComposerToken('/gr', 3)!, {
    kind: 'skill',
    name: 'grill-me',
  });
  assert.equal(endSlash.text, '/grill-me ');
  assert.equal(endSlash.cursor, '/grill-me '.length);

  const mentionText = 'open @src/app';
  const mentionToken = findComposerToken(mentionText, mentionText.length)!;
  const mentionResult = applyComposerSuggestion(mentionText, mentionToken, {
    kind: 'file',
    name: 'src/app file.ts',
  });
  assert.equal(mentionResult.text, 'open @src/app\\ file.ts ');
  assert.equal(mentionResult.cursor, 'open @src/app\\ file.ts '.length);

  const dirText = '@sr';
  const dirToken = findComposerToken(dirText, dirText.length)!;
  const dirResult = applyComposerSuggestion(dirText, dirToken, { kind: 'dir', name: 'src' });
  assert.equal(dirResult.text, '@src/');
  assert.equal(dirResult.cursor, '@src/'.length);
});

test('discoverComposerCommands finds commands and skills with provider scoping and project priority', async (t) => {
  const root = tempDir(t, 'pv-composer-');
  const worktree = join(root, 'worktree');
  const home = join(root, 'home');
  write(worktree, '.claude/commands/review.md', '---\ndescription: Review staged changes\n---\nsecret body');
  write(worktree, '.claude/skills/local/SKILL.md', '---\nname: local-skill\ndescription: Local project skill\n---\n');
  write(worktree, '.agents/skills/grill-me/SKILL.md', '---\ndescription: A relentless interview\n---\n');
  write(worktree, '.opencode/command/build.md', '---\ndescription: Build project\n---\n');
  write(worktree, '.codex/prompts/ship.md', '---\ndescription: Ship it\n---\n');
  write(worktree, '.gemini/commands/usage.toml', 'description = "Show usage"\n');
  write(home, '.claude/commands/review.md', '---\ndescription: Global review\n---\n');
  write(home, '.claude/commands/global.md', '---\ndescription: Global only\n---\n');
  write(home, '.agents/skills/orca-cli/SKILL.md', '---\ndescription: Orca CLI skill\n---\n');

  const claude = await discoverComposerCommands('claude', worktree, { homeDir: home });
  const claudeByName = new Map(claude.map((item) => [item.name, item]));
  assert.equal(claudeByName.get('review')?.description, 'Review staged changes');
  assert.equal(claudeByName.get('review')?.kind, 'command');
  assert.equal(claudeByName.get('local-skill')?.kind, 'skill');
  assert.equal(claudeByName.get('grill-me')?.kind, 'skill');
  assert.equal(claudeByName.get('grill-me')?.provider, 'claude');
  assert.equal(claudeByName.get('global')?.kind, 'command');
  assert.equal(claudeByName.get('orca-cli')?.kind, 'skill');
  assert.equal(claudeByName.has('build'), false);
  assert.equal(claudeByName.has('ship'), false);
  assert.ok(claude.every((item) => item.provider === 'claude'));
  assert.ok(claude.every((item) => item.kind !== 'command' || !item.description?.includes('secret body')));

  const agy = await discoverComposerCommands('agy', worktree, { homeDir: home });
  const agyNames = new Set(agy.map((item) => item.name));
  assert.equal(agyNames.has('review'), false);
  assert.equal(agyNames.has('global'), false);
  assert.equal(agyNames.has('grill-me'), true);
  assert.equal(agy.find((item) => item.name === 'usage')?.kind, 'command');
  assert.equal(agy.find((item) => item.name === 'usage')?.description, 'Show usage');
  assert.ok(agy.every((item) => item.provider === 'agy'));

  const opencode = await discoverComposerCommands('opencode', worktree, {
    homeDir: home,
    openCodeCommands: async () => [
      { name: 'native', description: 'Native OpenCode command' },
      { name: 'unsafe name', description: 'ignored' },
    ],
  });
  const openNames = new Map(opencode.map((item) => [item.name, item]));
  assert.equal(openNames.get('native')?.description, 'Native OpenCode command');
  assert.equal(openNames.get('build')?.kind, 'command');
  assert.equal(openNames.get('grill-me')?.kind, 'skill');
  assert.equal(openNames.has('unsafe name'), false);
});

test('discoverComposerCommands tolerates a failing native OpenCode service', async (t) => {
  const root = tempDir(t, 'pv-composer-');
  const worktree = join(root, 'worktree');
  const home = join(root, 'home');
  write(worktree, '.agents/skills/test/SKILL.md', '---\nname: test\ndescription: Test\n---\n');
  const commands = await discoverComposerCommands('opencode', worktree, {
    homeDir: home,
    openCodeCommands: async () => {
      throw new Error('offline');
    },
  });
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.name, 'test');
});

test('listWorktreeMentions excludes ignored dirs, secrets and paths outside the worktree', async (t) => {
  const worktree = tempDir(t, 'pv-mentions-');
  write(worktree, 'src/app.ts', 'export {};\n');
  write(worktree, 'src/components/View.tsx', 'export {};\n');
  write(worktree, 'docs/Guide.md', '# Guide\n');
  write(worktree, 'README.md', '# Readme\n');
  write(worktree, 'package.json', '{}\n');
  write(worktree, '.env', 'SECRET=1\n');
  write(worktree, '.env.example', 'SECRET=\n');
  write(worktree, 'certs/key.pem', 'secret\n');
  write(worktree, '.ssh/id_rsa', 'secret\n');
  write(worktree, 'node_modules/pkg/index.js', 'ignored\n');
  write(worktree, 'dist/out.js', 'ignored\n');
  write(worktree, '.git/HEAD', 'ref: refs/heads/main\n');

  const entries = await listWorktreeMentions(worktree, { useGit: false });
  const paths = new Set(entries.map((entry) => `${entry.kind}:${entry.path}`));
  assert.equal(paths.has('file:src/app.ts'), true);
  assert.equal(paths.has('dir:src'), true);
  assert.equal(paths.has('dir:src/components'), true);
  assert.equal(paths.has('file:README.md'), true);
  assert.equal(paths.has('file:.env.example'), true);
  assert.equal(paths.has('file:.env'), false);
  assert.equal(paths.has('file:certs/key.pem'), false);
  assert.equal(paths.has('dir:.ssh'), false);
  assert.equal(paths.has('dir:node_modules'), false);
  assert.equal(paths.has('file:dist/out.js'), false);
  assert.equal(paths.has('dir:.git'), false);
  assert.ok(entries.every((entry) => !entry.path.startsWith('/') && !entry.path.includes('..')));
  assert.ok(entries.every((entry) => entry.path.length <= 500));
});
