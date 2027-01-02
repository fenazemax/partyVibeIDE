import {
  redactSecrets,
  sensitivePrompt,
  type AgentNotificationPayload,
  type AgentType,
  type SessionMode,
} from '@partyvibe/shared';

export interface NotificationSessionLike {
  id: string;
  title: string;
  agentType?: AgentType;
  privateChat?: boolean;
}

export interface NotificationWorktreeLike {
  id: string;
  projectId: string;
  name: string;
  branch: string;
}

export interface NotificationContext {
  projects: Array<{ id: string; name: string }>;
  worktreesByProject: Record<string, NotificationWorktreeLike[]>;
  sessionsByWorktree: Record<string, NotificationSessionLike[]>;
}

export interface NotificationVisibility {
  windowFocused: boolean;
  activeWorktreeId: string | null;
  activeChatId: string | null;
  centerMode: string;
}

function findWorktree(context: NotificationContext, worktreeId: string): NotificationWorktreeLike | null {
  for (const list of Object.values(context.worktreesByProject)) {
    const found = list.find((item) => item.id === worktreeId);
    if (found) return found;
  }
  return null;
}

function targetContext(
  context: NotificationContext,
  worktreeId: string,
  chatId: string,
): { worktreeName: string; location: string; chatTitle: string } {
  const worktree = findWorktree(context, worktreeId);
  const project = worktree ? context.projects.find((item) => item.id === worktree.projectId) : null;
  const session = context.sessionsByWorktree[worktreeId]?.find((item) => item.id === chatId);
  const worktreeName = worktree?.name?.trim() || 'worktree';
  const chatTitle = session?.title?.trim() ?? '';
  const location = [
    project?.name?.trim() ?? '',
    worktreeName,
    worktree?.branch?.trim() ? `(${worktree.branch.trim()})` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return { worktreeName, location, chatTitle };
}

function cleanText(raw: string, maxLength: number): string {
  const compact = raw.replace(/\s+/g, ' ').trim();
  if (!compact) return '';
  const safe = sensitivePrompt(compact) ? '' : redactSecrets(compact);
  return safe.length > maxLength ? `${safe.slice(0, maxLength - 1)}…` : safe;
}

export function isViewingNotificationTarget(
  visibility: NotificationVisibility,
  worktreeId: string,
  chatId: string,
  mode: SessionMode = 'chat',
): boolean {
  if (!visibility.windowFocused || visibility.activeWorktreeId !== worktreeId) return false;
  if (visibility.centerMode !== mode) return false;
  if (mode === 'chat') {
    return visibility.activeChatId === chatId;
  }
  return !chatId || !visibility.activeChatId || visibility.activeChatId === chatId;
}

export function shouldShowSystemNotification(
  visibility: NotificationVisibility,
  worktreeId: string,
  chatId: string,
  mode: SessionMode = 'chat',
): boolean {
  return !isViewingNotificationTarget(visibility, worktreeId, chatId, mode);
}

export function doneNotificationId(worktreeId: string, chatId: string, eventId: string): string {
  return `agent-done:${worktreeId}:${chatId}:${eventId}`;
}

export function questionNotificationId(worktreeId: string, chatId: string, requestId: string): string {
  return `agent-question:${worktreeId}:${chatId}:${requestId}`;
}

const ATTENTION_KEY_SEPARATOR = '\u0000';

export function attentionChatKey(worktreeId: string, chatId: string): string {
  return `${worktreeId}${ATTENTION_KEY_SEPARATOR}${chatId}`;
}

export function addAttentionChat(keys: string[], key: string): string[] {
  return keys.includes(key) ? keys : [...keys, key];
}

export function removeAttentionChat(keys: string[], key: string): string[] {
  return keys.includes(key) ? keys.filter((item) => item !== key) : keys;
}

export function pruneAttentionChatsForWorktree(
  keys: string[],
  worktreeId: string,
  chatIds: readonly string[],
): string[] {
  const prefix = `${worktreeId}${ATTENTION_KEY_SEPARATOR}`;
  const valid = new Set(chatIds.map((chatId) => `${prefix}${chatId}`));
  const next = keys.filter((key) => !key.startsWith(prefix) || valid.has(key));
  return next.length === keys.length ? keys : next;
}

export function clearAttentionChatsForWorktree(keys: string[], worktreeId: string): string[] {
  return pruneAttentionChatsForWorktree(keys, worktreeId, []);
}

export function buildAgentDoneNotification(options: {
  worktreeId: string;
  chatId: string;
  eventId: string;
  state: 'idle' | 'error';
  mode?: SessionMode;
  detail?: string;
  context: NotificationContext;
}): AgentNotificationPayload {
  const { worktreeName, location, chatTitle } = targetContext(
    options.context,
    options.worktreeId,
    options.chatId,
  );
  const mode = options.mode ?? 'chat';
  const modePrefix = mode === 'tui' ? 'TUI · ' : mode === 'pty' ? 'Терминал · ' : '';
  const title =
    options.state === 'error'
      ? `${modePrefix}Агент завершился с ошибкой · ${worktreeName}`
      : `${modePrefix}Агент завершил работу · ${worktreeName}`;
  const detailText = options.detail ? cleanText(options.detail, 140) : '';
  const body =
    [detailText, location, chatTitle].filter(Boolean).join(' · ') || 'PartyVibeIDE';
  return {
    id: doneNotificationId(options.worktreeId, options.chatId, options.eventId),
    kind: 'done',
    title,
    body,
    worktreeId: options.worktreeId,
    chatId: options.chatId,
    mode,
  };
}

export function buildAgentQuestionNotification(options: {
  worktreeId: string;
  chatId: string;
  requestId: string;
  kind: 'question' | 'permission';
  question: string;
  context: NotificationContext;
}): AgentNotificationPayload {
  const { worktreeName, location, chatTitle } = targetContext(
    options.context,
    options.worktreeId,
    options.chatId,
  );
  const title =
    options.kind === 'permission'
      ? `Агент просит разрешение · ${worktreeName}`
      : `Агент задаёт вопрос · ${worktreeName}`;
  const question =
    cleanText(options.question, 180) ||
    (sensitivePrompt(options.question) ? 'Вопрос требует вашего внимания' : 'Агент ждёт ответа');
  const contextLine = [location, chatTitle].filter(Boolean).join(' · ');
  return {
    id: questionNotificationId(options.worktreeId, options.chatId, options.requestId),
    kind: 'question',
    title,
    body: contextLine ? `${question}\n${contextLine}` : question,
    worktreeId: options.worktreeId,
    chatId: options.chatId,
    requestId: options.requestId,
  };
}
