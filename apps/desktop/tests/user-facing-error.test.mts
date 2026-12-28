import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatUserError, OPENCODE_V2_REQUIRED_MESSAGE, serializeErrorForLog } from '@partyvibe/shared';

const TECHNICAL = /EBUSY|EACCES|EPERM|ENOENT|ENOTFOUND|ENOSPC|Error invoking remote method|rmdir|fatal:|error:|[A-Za-z]:\\|\/home\/|\bat\s+\S+:\d+:\d+/i;

function assertHuman(text: string) {
  assert.ok(text.length > 0);
  assert.doesNotMatch(text, TECHNICAL, `technical details leaked: ${text}`);
}

test('strips the Electron IPC wrapper and preserves clean Russian messages', () => {
  const wrapped = new Error("Error invoking remote method 'party:login': Error: Неверный пароль");
  assert.equal(formatUserError(wrapped, { action: 'войти' }), 'Неверный пароль');
  assert.equal(formatUserError('Нет изменений для коммита', { action: 'создать коммит' }), 'Нет изменений для коммита');
});

test('maps busy worktree removal to an actionable Russian message', () => {
  const raw = new Error(
    "Error invoking remote method 'worktrees:remove': Error: EBUSY: resource busy or locked, rmdir 'C:\\Users\\maxim\\.partyvibe\\worktrees\\partyvibeide\\issue-65-re-design-066u'",
  );
  const text = formatUserError(raw, { action: 'удалить worktree', context: 'worktree-remove' });
  assert.equal(
    text,
    'Не удалось удалить worktree: папка используется другим процессом. Закрой агент и терминалы в этом worktree и попробуй ещё раз.',
  );
  assertHuman(text);
});

test('explains a dirty worktree before the force confirmation', () => {
  const raw = new Error('fatal: contains modified or untracked files, use --force to delete it');
  assert.equal(
    formatUserError(raw, { action: 'удалить worktree', context: 'worktree-remove' }),
    'Не удалось удалить worktree: в нём есть несохранённые или неотслеживаемые изменения.',
  );
});

test('maps filesystem, network and disk errors without codes or paths', () => {
  assert.equal(
    formatUserError(new Error("EACCES: permission denied, open 'C:\\secret\\file.txt'"), { action: 'сохранить файл' }),
    'Не удалось сохранить файл: нет доступа к файлам или папке. Проверь права доступа.',
  );
  assert.equal(
    formatUserError(new Error('ENOSPC: no space left on device'), { action: 'сохранить файл' }),
    'Не удалось сохранить файл: недостаточно места на диске. Освободи место и попробуй ещё раз.',
  );
  assert.equal(
    formatUserError(new Error('getaddrinfo ENOTFOUND api.example.com'), { action: 'войти' }),
    'Не удалось войти: не удалось связаться с сервером. Проверь подключение к сети и попробуй ещё раз.',
  );
  assert.equal(
    formatUserError(new Error('ENOENT: no such file or directory, open /home/maxim/app.ts'), { action: 'прочитать файл' }),
    'Не удалось прочитать файл: нужный файл или папка не найдены. Возможно, они уже удалены или перемещены.',
  );
  for (const text of [
    formatUserError(new Error('EACCES: permission denied'), { action: 'сохранить файл' }),
    formatUserError(new Error('ENOSPC: no space left on device'), { action: 'сохранить файл' }),
    formatUserError(new Error('ETIMEDOUT'), { action: 'открыть туннель' }),
  ]) assertHuman(text);
});

test('maps git failures to readable operation messages', () => {
  assert.equal(
    formatUserError(new Error('CONFLICT (content): Merge conflict in src/app.ts'), { action: 'создать коммит', context: 'git-commit' }),
    'Не удалось выполнить операцию Git: в ветке есть конфликт. Разреши конфликт и попробуй ещё раз.',
  );
  assert.equal(
    formatUserError(new Error('nothing to commit, working tree clean'), { action: 'создать коммит', context: 'git-commit' }),
    'Не удалось создать коммит: нет изменений для коммита.',
  );
  assert.equal(
    formatUserError(new Error('fatal: not a git repository (or any of the parent directories): .git'), { action: 'создать коммит', context: 'git-commit' }),
    'Не удалось выполнить операцию Git: папка не является Git-репозиторием.',
  );
  assert.equal(
    formatUserError(new Error('! [rejected] main -> main (non-fast-forward)'), { action: 'создать коммит', context: 'git-commit' }),
    'Не удалось выполнить операцию Git: удалённая ветка ушла вперёд. Обнови ветку и попробуй ещё раз.',
  );
});

test('explains missing agents and OpenCode service failures', () => {
  const notFound = formatUserError(new Error('bash: agy: command not found'), { action: 'запустить агента' });
  assert.equal(notFound, 'Не удалось запустить Antigravity CLI: он не установлен или не найден. Проверь установку и PATH.');
  assert.equal(
    formatUserError(new Error('command not found'), { action: 'запустить агента', subject: 'OpenCode' }),
    'Не удалось запустить OpenCode: он не установлен или не найден. Проверь установку и PATH.',
  );
  const service = formatUserError(
    new Error('Не удалось запустить сервис OpenCode (C:\\nvm4w\\nodejs\\opencode.cmd): exited with code 1'),
    { action: 'загрузить модели', subject: 'OpenCode' },
  );
  assert.equal(service, 'Не удалось запустить OpenCode: сервис не отвечает. Проверь установку и попробуй ещё раз.');
  assertHuman(service);
});

test('maps OpenCode V1 V2-permissions failures to the v2 requirement message', () => {
  const raw = new Error(
    'V2 permissions are not supported by OpenCode V1. Use V1 "permission" rules or run opencode2.\n' +
    'agents.tests.permissions\nagents.docs.permissions\nagents.review.permissions',
  );
  const text = formatUserError(raw, { action: 'запустить OpenCode', subject: 'OpenCode' });
  assert.equal(text, OPENCODE_V2_REQUIRED_MESSAGE);
  assertHuman(text);
});

test('uses nested cause details for classification', () => {
  const error = new Error('Не удалось выполнить действие', {
    cause: Object.assign(new Error("EBUSY: resource busy or locked, rmdir 'C:\\tmp\\worktree'"), { code: 'EBUSY' }),
  });
  assert.equal(
    formatUserError(error, { action: 'удалить worktree', context: 'worktree-remove' }),
    'Не удалось удалить worktree: папка используется другим процессом. Закрой агент и терминалы в этом worktree и попробуй ещё раз.',
  );
});

test('falls back to an action-specific or generic human message for unknown errors', () => {
  assert.equal(
    formatUserError(new Error('Unexpected weird failure at /opt/app/index.js:12:3'), { action: 'сделать что-то' }),
    'Не удалось сделать что-то. Попробуй ещё раз.',
  );
  assert.equal(
    formatUserError(new Error('TypeError: cannot read properties of undefined'), {}),
    'Не удалось выполнить действие. Попробуй ещё раз.',
  );
  assert.equal(
    formatUserError(new Error('raw'), { fallback: 'Свой запасной текст.' }),
    'Свой запасной текст.',
  );
});

test('serializes nested errors for diagnostics and redacts secrets', () => {
  const error = new Error('request failed token=super-secret-token-value', {
    cause: Object.assign(new Error('disk busy'), { code: 'EBUSY' }),
  });
  const logged = serializeErrorForLog(error);
  assert.match(logged.message, /\[REDACTED_SECRET\]/);
  assert.doesNotMatch(logged.message, /super-secret-token-value/);
  assert.equal(logged.cause?.message, 'disk busy');
  assert.ok(logged.cause?.details?.includes('code=EBUSY'));
  assert.ok(logged.stack?.includes('Error:'));
});
