import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { formatUserError, type FormatUserErrorOptions } from '@partyvibe/shared';
import { logError } from './error-log';

export type IpcHandler = (event: IpcMainInvokeEvent, ...args: any[]) => unknown;

const CHANNEL_ERROR_OPTIONS: Record<string, FormatUserErrorOptions> = {
  'worktrees:remove': { action: 'удалить worktree', context: 'worktree-remove' },
  'worktrees:create': { action: 'создать worktree' },
  'worktrees:list': { action: 'загрузить список worktree' },
  'worktrees:setVisibility': { action: 'изменить видимость worktree' },
  'worktrees:watch': { action: 'обновить отслеживание worktree' },
  'projects:pickAndAdd': { action: 'добавить проект' },
  'projects:createNew': { action: 'создать проект' },
  'projects:remove': { action: 'удалить проект' },
  'projects:list': { action: 'загрузить список проектов' },
  'spannercg:status': { action: 'проверить SpannerCG' },
  'spannercg:sync': { action: 'синхронизировать SpannerCG' },
  'git:commit': { action: 'создать коммит', context: 'git-commit' },
  'git:branchHealth': { action: 'проверить состояние ветки' },
  'git:diffSummary': { action: 'загрузить изменения' },
  'git:fileDiff': { action: 'загрузить файл изменений' },
  'git:log': { action: 'загрузить историю коммитов' },
  'fs:tree': { action: 'загрузить список файлов' },
  'fs:read': { action: 'прочитать файл' },
  'fs:write': { action: 'сохранить файл' },
  'shell:openPath': { action: 'открыть папку' },
  'shell:openExternal': { action: 'открыть ссылку' },
  'shell:openInEditor': { action: 'открыть редактор' },
  'dialog:confirm': { action: 'показать подтверждение' },
  'pty:spawn': { action: 'запустить терминал' },
  'pty:shells': { action: 'загрузить список оболочек' },
  'tui:spawn': { action: 'запустить TUI' },
  'tui:selectAgent': { action: 'выбрать агента в TUI' },
  'agents:detect': { action: 'найти установленных агентов' },
  'agents:models': { action: 'загрузить список моделей' },
  'agents:usage': { action: 'загрузить использование агентов' },
  'agents:runPrompt': { action: 'запустить агента' },
  'agents:stop': { action: 'остановить агента' },
  'agents:replyQuestion': { action: 'ответить на вопрос агента' },
  'agents:clearSession': { action: 'сбросить сессию агента' },
  'composer:commands': { action: 'загрузить команды' },
  'composer:files': { action: 'загрузить файлы' },
  'opencode:history': { action: 'загрузить историю OpenCode', subject: 'OpenCode' },
  'opencode:commands': { action: 'загрузить команды OpenCode', subject: 'OpenCode' },
  'opencode:manage': { action: 'выполнить действие с сессией OpenCode', subject: 'OpenCode' },
  'opencode:new': { action: 'создать новую сессию OpenCode', subject: 'OpenCode' },
  'opencode:inboxUpdate': { action: 'обновить очередь сообщений OpenCode', subject: 'OpenCode' },
  'opencode:inboxCancel': { action: 'отменить сообщение в OpenCode', subject: 'OpenCode' },
  'opencode:pending': { action: 'проверить очередь OpenCode', subject: 'OpenCode' },
  'opencode:sessions': { action: 'загрузить сессии OpenCode', subject: 'OpenCode' },
  'usage:openCodeLogin': { action: 'войти в OpenCode', subject: 'OpenCode' },
  'usage:openCodeDisconnect': { action: 'выйти из OpenCode', subject: 'OpenCode' },
  'desktop-update:openLog': { action: 'открыть журнал обновления' },
  'desktop:listSources': { action: 'получить список окон для стрима' },
  'party:login': { action: 'войти' },
  'party:updateProfile': { action: 'обновить профиль' },
  'party:sendFriendRequest': { action: 'отправить запрос в друзья' },
  'party:respondFriendRequest': { action: 'ответить на заявку в друзья' },
  'party:inviteFriend': { action: 'пригласить друга' },
  'party:createSpace': { action: 'создать пространство' },
  'party:joinSpace': { action: 'войти в пространство' },
  'party:deleteSpace': { action: 'удалить пространство' },
  'party:leaveSpace': { action: 'покинуть пространство' },
  'party:sendChat': { action: 'отправить сообщение в Пати' },
  'party:openTunnel': { action: 'открыть туннель' },
  'party:checkoutRemoteSnapshot': { action: 'забрать worktree друга к себе' },
  'party:sharePort': { action: 'расшарить порт' },
  'party:unsharePort': { action: 'закрыть общий порт' },
  'party:remoteFileTree': { action: 'загрузить список файлов друга' },
  'party:remoteReadFile': { action: 'прочитать файл друга' },
  'party:remoteFileDiff': { action: 'загрузить изменения друга' },
  'party:getSharedPorts': { action: 'загрузить общие порты' },
  'party:requestExec': { action: 'запросить запуск скрипта' },
  'party:streamWatch': { action: 'запустить просмотр стрима' },
  'party:streamUnwatch': { action: 'остановить просмотр стрима' },
  'party:streamSignal': { action: 'отправить сигнал стрима' },
  'party:voiceJoin': { action: 'подключиться к голосу' },
  'party:voiceLeave': { action: 'покинуть голосовой канал' },
  'party:voiceSignal': { action: 'отправить голосовой сигнал' },
  'party:getSnapshot': { action: 'загрузить состояние Пати' },
};

function channelErrorOptions(channel: string): FormatUserErrorOptions {
  const exact = CHANNEL_ERROR_OPTIONS[channel];
  if (exact) return exact;
  if (channel.startsWith('opencode:')) return { action: 'выполнить действие OpenCode', subject: 'OpenCode' };
  if (channel.startsWith('git:')) return { action: 'выполнить операцию Git' };
  if (channel.startsWith('fs:')) return { action: 'выполнить действие с файлом' };
  if (channel.startsWith('party:')) return { action: 'выполнить действие в Пати' };
  if (channel.startsWith('agents:')) return { action: 'выполнить действие с агентом' };
  if (channel.startsWith('browser:')) return { action: 'выполнить действие в браузере' };
  if (channel.startsWith('desktop-update:')) {
    if (channel.endsWith(':check')) return { action: 'проверить обновления' };
    if (channel.endsWith(':download')) return { action: 'скачать обновление' };
    if (channel.endsWith(':install') || channel.endsWith(':updateNow')) return { action: 'установить обновление' };
    if (channel.endsWith(':get')) return { action: 'получить состояние обновления' };
    if (channel.endsWith(':openRelease')) return { action: 'открыть страницу релиза' };
    return { action: 'выполнить действие с обновлением' };
  }
  if (channel.startsWith('notifications:')) return { action: 'показать уведомление' };
  if (channel.startsWith('clipboard:')) return { action: 'работать с буфером обмена' };
  if (channel.startsWith('settings:')) return { action: 'изменить настройки' };
  if (channel.startsWith('spannercg:')) return { action: 'выполнить действие SpannerCG' };
  if (channel.startsWith('composer:')) return { action: 'загрузить подсказки' };
  if (channel.startsWith('tui:')) return { action: 'выполнить действие TUI' };
  if (channel.startsWith('pty:')) return { action: 'выполнить действие терминала' };
  if (channel.startsWith('desktop:')) return { action: 'получить данные рабочего стола' };
  if (channel.startsWith('usage:')) return { action: 'загрузить использование' };
  if (channel.startsWith('system:')) return { action: 'получить информацию о системе' };
  if (channel.startsWith('window:')) return { action: 'изменить окно' };
  return {};
}

/**
 * Registers an IPC invoke handler that logs full technical details in main and
 * throws only a human-readable message back to the renderer.
 */
export function handleIpc(channel: string, handler: IpcHandler): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...args);
    } catch (error) {
      const options = channelErrorOptions(channel);
      logError({ source: 'main', context: channel, action: options.action, error });
      throw new Error(formatUserError(error, options));
    }
  });
}
