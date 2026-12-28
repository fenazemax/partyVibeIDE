import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import type {
  AgentType,
  ComposerCommandOption,
  WorktreeMention,
} from '@partyvibe/shared';
import {
  applyComposerSuggestion,
  filterComposerCommands,
  filterWorktreeMentions,
  findComposerToken,
  type ComposerSuggestionItem,
  type ComposerTrigger,
} from '../utils/composerSuggestions';
import { formatUiError } from '../utils/errors';

export interface UseComposerSuggestionsOptions {
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  worktreePath: string | null;
  agentType: Exclude<AgentType, 'pty'> | null;
  value: string;
  setValue: (value: string) => void;
  enabled: boolean;
}

export interface ComposerSuggestionsState {
  open: boolean;
  trigger: ComposerTrigger | null;
  items: ComposerSuggestionItem[];
  activeIndex: number;
  loading: boolean;
  error: string;
  accept: (item?: ComposerSuggestionItem) => void;
  setActiveIndex: (index: number) => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => boolean;
  openCommandsAtCursor: () => void;
}

type CommandCache = { key: string; items: ComposerCommandOption[]; error?: string };
type MentionCache = { path: string; items: WorktreeMention[]; error?: string };

export function useComposerSuggestions({
  textareaRef,
  worktreePath,
  agentType,
  value,
  setValue,
  enabled,
}: UseComposerSuggestionsOptions): ComposerSuggestionsState {
  const [cursor, setCursor] = useState(0);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [commandCache, setCommandCache] = useState<CommandCache | null>(null);
  const [mentionCache, setMentionCache] = useState<MentionCache | null>(null);
  const pendingCursor = useRef<number | null>(null);

  useEffect(() => {
    const element = textareaRef.current;
    const sync = () => setCursor(element?.selectionStart ?? element?.value.length ?? 0);
    sync();
    if (!element) return undefined;
    const events = ['select', 'keyup', 'mouseup', 'click', 'focus'] as const;
    for (const event of events) element.addEventListener(event, sync);
    return () => {
      for (const event of events) element.removeEventListener(event, sync);
    };
  }, [textareaRef, enabled]);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    if (pendingCursor.current !== null) {
      const position = Math.max(0, Math.min(element.value.length, pendingCursor.current));
      pendingCursor.current = null;
      element.setSelectionRange(position, position);
      setCursor(position);
      return;
    }
    setCursor(element.selectionStart ?? element.value.length);
  }, [value, textareaRef]);

  const token = useMemo(
    () => (enabled ? findComposerToken(value, cursor) : null),
    [enabled, value, cursor],
  );
  const tokenKey = token ? `${token.trigger}:${token.start}:${token.query}` : null;
  const open = Boolean(enabled && token && dismissedKey !== tokenKey);

  const slashKey = agentType && worktreePath ? `${agentType}\0${worktreePath}` : '';
  useEffect(() => {
    if (!enabled || !open || token?.trigger !== '/' || !agentType || !worktreePath || !slashKey) return;
    if (commandCache?.key === slashKey) return;
    let live = true;
    void window.partyvibe.composerCommands(agentType, worktreePath).then(
      (items) => {
        if (live) setCommandCache({ key: slashKey, items });
      },
      (err) => {
        if (live) setCommandCache({
          key: slashKey,
          items: [],
          error: formatUiError(err, { action: 'загрузить команды' }),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, open, token?.trigger, agentType, worktreePath, slashKey, commandCache?.key]);

  useEffect(() => {
    if (!enabled || !open || token?.trigger !== '@' || !worktreePath) return;
    if (mentionCache?.path === worktreePath) return;
    let live = true;
    void window.partyvibe.composerFiles(worktreePath).then(
      (items) => {
        if (live) setMentionCache({ path: worktreePath, items });
      },
      (err) => {
        if (live) setMentionCache({
          path: worktreePath,
          items: [],
          error: formatUiError(err, { action: 'загрузить файлы' }),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, open, token?.trigger, worktreePath, mentionCache?.path]);

  const commandsState = commandCache?.key === slashKey ? commandCache : null;
  const mentionState = mentionCache?.path === worktreePath ? mentionCache : null;

  const items = useMemo<ComposerSuggestionItem[]>(() => {
    if (!token) return [];
    if (token.trigger === '/') {
      if (!commandsState || commandsState.error) return [];
      return filterComposerCommands(commandsState.items, token.query).map((item) => ({
        key: `command:${item.kind}:${item.name}`,
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
        kind: item.kind,
        provider: item.provider,
      }));
    }
    if (!mentionState || mentionState.error) return [];
    return filterWorktreeMentions(mentionState.items, token.query).map((entry) => ({
      key: `mention:${entry.kind}:${entry.path}`,
      name: entry.path,
      kind: entry.kind,
    }));
  }, [token, commandsState, mentionState]);

  const loading =
    open &&
    (token?.trigger === '/'
      ? commandsState === null
      : token?.trigger === '@'
        ? mentionState === null
        : false);
  const error =
    token?.trigger === '/'
      ? commandsState?.error ?? ''
      : token?.trigger === '@'
        ? mentionState?.error ?? ''
        : '';
  const activeIndex = items.length > 0 ? Math.min(selectedIndex, items.length - 1) : 0;

  useEffect(() => {
    setSelectedIndex(0);
  }, [tokenKey]);

  function accept(item?: ComposerSuggestionItem) {
    const target = item ?? items[activeIndex];
    if (!token || !target) return;
    const result = applyComposerSuggestion(value, token, target);
    pendingCursor.current = result.cursor;
    setValue(result.text);
    setDismissedKey(null);
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.focus();
      if (pendingCursor.current !== null) {
        const position = Math.max(0, Math.min(element.value.length, pendingCursor.current));
        pendingCursor.current = null;
        element.setSelectionRange(position, position);
        setCursor(position);
      }
    });
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>): boolean {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return false;
    if (!open || !token) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      setDismissedKey(tokenKey);
      return true;
    }
    if (loading || error || items.length === 0) return false;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex((activeIndex + 1) % items.length);
      return true;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex((activeIndex - 1 + items.length) % items.length);
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      accept(items[activeIndex]);
      return true;
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      accept(items[activeIndex]);
      return true;
    }
    return false;
  }

  function openCommandsAtCursor() {
    if (!enabled || !worktreePath) return;
    const element = textareaRef.current;
    const position = element?.selectionStart ?? value.length;
    if (findComposerToken(value, position)?.trigger === '/') {
      setDismissedKey(null);
      element?.focus();
      return;
    }
    const previous = value[position - 1];
    const insertion = previous && !/\s/.test(previous) ? ' /' : '/';
    const next = value.slice(0, position) + insertion + value.slice(position);
    pendingCursor.current = position + insertion.length;
    setDismissedKey(null);
    setValue(next);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  return {
    open,
    trigger: token?.trigger ?? null,
    items,
    activeIndex,
    loading,
    error,
    accept,
    setActiveIndex: setSelectedIndex,
    handleKeyDown,
    openCommandsAtCursor,
  };
}

const KIND_BADGE: Record<ComposerSuggestionItem['kind'], string> = {
  command: 'cmd',
  skill: 'skill',
  file: 'файл',
  dir: 'папка',
};

export function ComposerSuggestions({
  state,
  agentType,
}: {
  state: ComposerSuggestionsState;
  agentType: Exclude<AgentType, 'pty'> | null;
}) {
  if (!state.open) return null;
  const label = state.trigger === '@' ? 'Упоминания файлов' : 'Подсказки команд';
  return (
    <div
      role="listbox"
      aria-label={label}
      className="mb-1.5 max-h-44 overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1 text-[12px]"
    >
      {state.error ? (
        <div role="alert" className="break-words px-1 py-1 text-[var(--sem-warn)]">
          {state.error}
        </div>
      ) : state.loading ? (
        <div className="px-1 py-1 text-[var(--text-muted)]">
          {state.trigger === '@' ? 'Загрузка файлов…' : 'Загрузка команд…'}
        </div>
      ) : state.items.length === 0 ? (
        <div className="px-1 py-1 text-[var(--text-muted)]">
          {state.trigger === '@' ? 'Файлы не найдены' : 'Команды не найдены'}
        </div>
      ) : (
        state.items.map((item, index) => {
          const title = item.description ?? (state.trigger === '@' ? `@${item.name}` : `/${item.name}`);
          return (
            <button
              key={item.key}
              type="button"
              role="option"
              aria-selected={index === state.activeIndex}
              title={title}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => state.setActiveIndex(index)}
              onClick={() => state.accept(item)}
              className={`flex w-full items-center gap-2 rounded-md px-2 py-1 text-left ${
                index === state.activeIndex
                  ? 'bg-[var(--accent-soft)]'
                  : 'hover:bg-[var(--bg-hover)]'
              }`}
            >
              <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                {KIND_BADGE[item.kind]}
              </span>
              <span className="min-w-0 shrink-0 font-mono-code text-[var(--accent-hover)]">
                {state.trigger === '@'
                  ? `@${item.name}${item.kind === 'dir' ? '/' : ''}`
                  : `/${item.name}`}
              </span>
              {item.description ? (
                <span className="truncate text-[var(--text-secondary)]" title={item.description}>
                  {item.description}
                </span>
              ) : null}
            </button>
          );
        })
      )}
      {state.trigger === '/' && agentType === 'opencode' && (
        <div className="px-2 py-1 text-[11px] text-[var(--text-muted)]">
          // — отправить как текст
        </div>
      )}
    </div>
  );
}
