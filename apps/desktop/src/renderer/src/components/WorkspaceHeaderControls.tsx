import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Globe, Radio, X } from 'lucide-react';
import type { AgentType } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { StreamPickerModal } from './StreamPickerModal';

export function WorkspaceHeaderControls({ tuiEnabled }: { tuiEnabled: boolean }) {
  const {
    activeWorktree,
    activeRemoteWorktree,
    party,
    agents,
    selectedAgent,
    setSelectedAgent,
    centerMode,
    handoffActiveSession,
    remoteCenterMode,
    setRemoteCenterMode,
    remoteUnreadModesByWorktree,
    activeSessionIdByWorktree,
    agentStatusBySession,
    sharedPortsByLocalId,
    broadcastingWorktreeId,
    broadcastingInfo,
    shareLocalPort,
    unshareLocalPort,
    startWindowStream,
    stopWindowStream,
  } = useAdeStore();

  const [showStreamPicker, setShowStreamPicker] = useState(false);
  const [portPopoverOpen, setPortPopoverOpen] = useState(false);
  const [portInput, setPortInput] = useState('5173');
  const portBtnRef = useRef<HTMLButtonElement | null>(null);
  const portPopoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const isSpectator = Boolean(activeRemoteWorktree);
  const isTui = !isSpectator && centerMode === 'tui';
  const currentWorktreeId = activeRemoteWorktree?.id ?? activeWorktree?.id ?? null;

  useEffect(() => {
    setPortPopoverOpen(false);
    setShowStreamPicker(false);
  }, [currentWorktreeId, party?.activeSpaceId]);

  const updatePopoverPos = useCallback(() => {
    const el = portBtnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 264;
    const left = Math.min(
      Math.max(8, rect.left + rect.width / 2 - width / 2),
      Math.max(8, window.innerWidth - width - 8),
    );
    setPopoverPos({ top: rect.bottom + 6, left });
  }, []);

  useEffect(() => {
    if (!portPopoverOpen) return;
    updatePopoverPos();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPortPopoverOpen(false);
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !portPopoverRef.current?.contains(target) &&
        !portBtnRef.current?.contains(target)
      ) {
        setPortPopoverOpen(false);
      }
    };
    window.addEventListener('resize', updatePopoverPos);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePopoverPos);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [portPopoverOpen, updatePopoverPos]);

  if (!activeWorktree && !activeRemoteWorktree) {
    return null;
  }

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const myPublishedWorktree =
    activeWorktree && party?.user
      ? activeSpace?.worktrees.find(
          (w) => w.ownerId === party.user!.id && w.localId === activeWorktree.id,
        ) ?? null
      : null;
  const canShare = Boolean(
    party?.connected && myPublishedWorktree?.isOnline && activeWorktree?.visibility === 'party',
  );
  const mySharedPorts = activeWorktree ? sharedPortsByLocalId[activeWorktree.id] ?? [] : [];
  const isBroadcastingThisWt = Boolean(
    activeWorktree && broadcastingWorktreeId === activeWorktree.id && broadcastingInfo?.active,
  );
  const activeSessionId = activeWorktree ? activeSessionIdByWorktree[activeWorktree.id] : undefined;
  const status = currentWorktreeId
    ? activeRemoteWorktree
      ? activeRemoteWorktree.agentStatus
      : (activeSessionId ? agentStatusBySession[activeSessionId] : undefined) ?? 'idle'
    : 'idle';
  const isRunning =
    status === 'thinking' ||
    status === 'tool_running' ||
    status === 'waiting_approval' ||
    status === 'waiting_input';

  const remoteTerminalAvailable = Boolean(
    activeRemoteWorktree?.isOnline && activeRemoteWorktree.visibility === 'party',
  );
  const remoteMode =
    isSpectator && remoteTerminalAvailable ? remoteCenterMode : 'chat';
  const unreadRemoteModes = activeRemoteWorktree
    ? remoteUnreadModesByWorktree[activeRemoteWorktree.id] ?? {}
    : {};

  return (
    <div className="app-no-drag flex shrink-0 items-center gap-1.5">
      {isSpectator && activeRemoteWorktree ? (
        <div
          role="tablist"
          aria-label="Режим просмотра worktree"
          className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5 text-[12.5px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={remoteMode === 'chat'}
            onClick={() => setRemoteCenterMode('chat')}
            className={`relative rounded px-2.5 py-0.5 font-medium transition-colors duration-150 ${
              remoteMode === 'chat'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Чат
            {unreadRemoteModes.chat && remoteMode !== 'chat' && (
              <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)] align-middle" />
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={remoteMode === 'tui'}
            disabled={!remoteTerminalAvailable}
            onClick={() => setRemoteCenterMode('tui')}
            title={
              remoteTerminalAvailable
                ? 'Смотреть TUI владельца (только просмотр)'
                : activeRemoteWorktree.isOnline
                  ? 'TUI недоступен в режиме «Только Diff»'
                  : 'Владелец worktree сейчас офлайн'
            }
            className={`relative rounded px-2.5 py-0.5 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
              remoteMode === 'tui'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            TUI
            {unreadRemoteModes.tui && remoteMode !== 'tui' && (
              <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)] align-middle" />
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={remoteMode === 'pty'}
            disabled={!remoteTerminalAvailable}
            onClick={() => setRemoteCenterMode('pty')}
            title={
              remoteTerminalAvailable
                ? 'Смотреть терминал агента владельца (только просмотр)'
                : activeRemoteWorktree.isOnline
                  ? 'Терминал недоступен в режиме «Только Diff»'
                  : 'Владелец worktree сейчас офлайн'
            }
            className={`relative rounded px-2.5 py-0.5 font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40 ${
              remoteMode === 'pty'
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Терминал
            {unreadRemoteModes.pty && remoteMode !== 'pty' && (
              <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent)] align-middle" />
            )}
          </button>
        </div>
      ) : (
        <>
          <div
            role="tablist"
            aria-label="Режим рабочей области"
            className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5 text-[12.5px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'chat'}
              onClick={() => void handoffActiveSession('chat')}
              title={centerMode === 'chat' ? 'ChatUI' : 'Перейти / продолжить эту сессию в ChatUI'}
              className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 ${
                centerMode === 'chat'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Чат
            </button>
            {tuiEnabled && (
              <button
                type="button"
                role="tab"
                aria-selected={isTui}
                onClick={() => void handoffActiveSession('tui')}
                title={isTui ? 'PartyVibe TUI · /agents, /models, /handoff' : 'Перейти / продолжить эту сессию в TUI'}
                className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 ${
                  isTui
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                TUI
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'pty'}
              disabled={!agents.length}
              onClick={() => void handoffActiveSession('pty')}
              title={centerMode === 'pty' ? 'Терминал агента' : 'Перейти / продолжить эту сессию в Терминале'}
              className={`rounded px-2.5 py-0.5 font-medium transition-colors duration-150 disabled:opacity-40 ${
                centerMode === 'pty'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Терминал
            </button>
          </div>

          {centerMode === 'pty' && (
            <select
              value={selectedAgent}
              disabled={isRunning || !agents.length}
              onChange={(e) => setSelectedAgent(e.target.value as AgentType)}
              aria-label="Выбор агента для терминала"
              className="max-w-[136px] truncate rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-50"
            >
              {!agents.length && <option>Поиск агентов…</option>}
              {agents.map((a) => (
                <option key={a.type} value={a.type}>
                  {a.label} {a.available ? '' : '(не найден)'}
                </option>
              ))}
            </select>
          )}

          <div className="flex items-center gap-1 border-l border-[var(--border-hairline)] pl-1.5">
            {isBroadcastingThisWt ? (
              <button
                type="button"
                onClick={stopWindowStream}
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)]/20 px-2 py-1 text-[12px] font-medium text-[var(--accent)] transition-colors duration-150 hover:bg-[var(--accent)]/30"
                title={`Остановить стрим (${broadcastingInfo?.title})`}
              >
                <Radio className="h-3.5 w-3.5 animate-pulse" />
                <span>Стоп</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowStreamPicker(true)}
                disabled={!canShare}
                aria-label="Запустить стрим окна"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                title={
                  canShare
                    ? 'Запустить WebRTC стрим окна'
                    : 'Стрим: нужен опубликованный worktree в пати'
                }
              >
                <Radio className="h-3.5 w-3.5" />
              </button>
            )}

            <button
              ref={portBtnRef}
              type="button"
              onClick={() => setPortPopoverOpen((v) => !v)}
              disabled={!canShare}
              aria-expanded={portPopoverOpen}
              aria-haspopup="dialog"
              aria-label="Расшарить локальный порт"
              className={`inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[12px] transition-colors duration-150 disabled:opacity-35 ${
                mySharedPorts.length > 0
                  ? 'bg-[var(--sem-add)]/12 text-[var(--sem-add)] hover:bg-[var(--sem-add)]/20'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
              title={
                canShare
                  ? 'Расшарить локальный порт dev-сервера в пати'
                  : 'Порт: нужен опубликованный worktree в пати'
              }
            >
              <Globe className="h-3.5 w-3.5 shrink-0" />
              {mySharedPorts.length > 0 && (
                <span className="max-w-[84px] truncate font-mono-code tabular text-[11.5px]">
                  {mySharedPorts.length === 1
                    ? `:${mySharedPorts[0]!.port}`
                    : `:${mySharedPorts[0]!.port} +${mySharedPorts.length - 1}`}
                </span>
              )}
            </button>
          </div>
        </>
      )}

      {portPopoverOpen && canShare && activeWorktree && popoverPos &&
        createPortal(
          <div
            ref={portPopoverRef}
            role="dialog"
            aria-label="Расшаривание локальных портов"
            style={{ top: popoverPos.top, left: popoverPos.left, width: 264 }}
            className="fixed z-50 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-3 text-[12.5px] text-[var(--text-primary)] shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between">
              <span className="font-medium text-[var(--text-primary)]">Локальные порты</span>
              <button
                type="button"
                onClick={() => setPortPopoverOpen(false)}
                className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                aria-label="Закрыть"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const num = Number.parseInt(portInput, 10);
                if (num > 0 && num <= 65535) {
                  void shareLocalPort(num);
                }
              }}
              className="flex items-center gap-1.5"
            >
              <span className="shrink-0 font-mono-code text-[12px] text-[var(--text-muted)]">
                localhost:
              </span>
              <input
                type="number"
                min={1}
                max={65535}
                value={portInput}
                onChange={(e) => setPortInput(e.target.value)}
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="shrink-0 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Открыть
              </button>
            </form>

            {mySharedPorts.length > 0 ? (
              <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--border-hairline)] pt-2">
                {mySharedPorts.map((p) => (
                  <span
                    key={p.port}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-code text-[11.5px] text-[var(--sem-add)]"
                  >
                    :{p.port}
                    <button
                      type="button"
                      onClick={() => void unshareLocalPort(p.port)}
                      className="text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                      title="Закрыть порт"
                      aria-label={`Закрыть порт ${p.port}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-[11.5px] text-[var(--text-muted)]">
                Друзья в пати смогут открыть твой dev-сервер во встроенном браузере.
              </p>
            )}
          </div>,
          document.body,
        )}

      {showStreamPicker && (
        <StreamPickerModal
          onSelect={(opts) => {
            setShowStreamPicker(false);
            void startWindowStream(opts);
          }}
          onClose={() => setShowStreamPicker(false)}
        />
      )}
    </div>
  );
}
