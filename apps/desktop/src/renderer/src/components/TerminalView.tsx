import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ClipboardPaste, Copy, Paperclip, RotateCw, Terminal as TerminalIcon, Trash2, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { type AgentType, type RemoteWorktree, type ShellOption, type TerminalChannel } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { parseTuiAccountAgent } from '../store/worktreePrefs';
import { getThemeById } from '../themes';
import { formatUiError, sanitizeUiErrorText } from '../utils/errors';
import { classifyTerminalKeyEvent } from '../utils/terminalInput';
import type { TuiAppearance } from '../../../preload/tui';
import {
  RemoteTerminalPlayer,
  computeRemoteTerminalLayout,
  subscribeRemoteTerminalStream,
} from '../utils/remoteTerminal';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

async function readClipboardTextSafe(): Promise<string> {
  try {
    if (window.partyvibe?.readClipboardText) {
      return await window.partyvibe.readClipboardText();
    }
  } catch {
    // fallback to browser clipboard API
  }
  try {
    return await navigator.clipboard.readText();
  } catch {
    return '';
  }
}

async function writeClipboardTextSafe(text: string): Promise<void> {
  if (!text) return;
  try {
    if (window.partyvibe?.writeClipboardText) {
      await window.partyvibe.writeClipboardText(text);
      return;
    }
  } catch {
    // fallback to browser clipboard API
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // ignore clipboard errors
  }
}

const SHELL_PREF_KEY = 'partyvibe:preferredShell';
const TERMINAL_THEME = {
  background: '#111210',
  foreground: '#f3f1ea',
  cursor: '#e85d2a',
  selectionBackground: 'rgba(232, 93, 42, 0.32)',
  green: '#38c172',
  red: '#e5534b',
  yellow: '#d9a036',
};
// Match the terminal's unpainted margins, cursor and selection to Ratatui.
const TUI_THEMES = {
  'lucent-orng': { background: '#100e0d', foreground: '#fff7f1', cursor: '#ee7948',
    cursorAccent: '#100e0d', selectionBackground: '#ec5b2b66' },
  nord: { background: '#2e3440', foreground: '#eceff4', cursor: '#88c0d0',
    cursorAccent: '#2e3440', selectionBackground: '#88c0d055' },
  dracula: { background: '#282a36', foreground: '#f8f8f2', cursor: '#bd93f9',
    cursorAccent: '#282a36', selectionBackground: '#bd93f955' },
  'cursor-dark': { background: '#181818', foreground: '#e4e4e4', cursor: '#4f8ff7',
    cursorAccent: '#181818', selectionBackground: '#4f8ff755' },
  black: { background: '#000000', foreground: '#f5f5f5', cursor: '#ffffff',
    cursorAccent: '#000000', selectionBackground: '#ffffff55' },
  white: { background: '#ffffff', foreground: '#181818', cursor: '#000000',
    cursorAccent: '#ffffff', selectionBackground: '#00000033' },
};

interface TerminalViewProps {
  ptyId: string;
  cwd: string;
  agentType?: AgentType;
  localWorktreeId: string;
  chatSessionId?: string;
  tui?: boolean;
  shareWithParty?: boolean;
  visible?: boolean;
  onTuiAccountChange?: (agent: AgentType) => void;
  onBackToChat?: () => void;
  onClose: () => void;
}

// Each open terminal owns its xterm screen and PTY until explicitly closed
// or its worktree disappears. Changing tabs only changes visibility.
export function WorktreeTerminals({ panel }: { panel: 'agent' | 'shell' }) {
  const {
    activeWorktree,
    worktreePrefsById,
    defaultAgent,
    selectedAgent,
    centerMode,
    rightTab,
    projects,
    worktreesByProject,
    sessionsByWorktree,
    activeSessionIdByWorktree,
    setCenterMode,
    setRightTab,
    setWorktreeTuiAgent,
    handoffActiveSession,
  } = useAdeStore();
  const [sessions, setSessions] = useState<
    Array<{ id: string; worktree: string; agent?: AgentType; tui: boolean; chatSessionId?: string }>
  >([]);
  const tui = panel === 'agent' && Boolean(activeWorktree) && centerMode === 'tui';
  const activeChatSessionId = activeWorktree ? activeSessionIdByWorktree[activeWorktree.id] : undefined;
  const activeChatSession = activeWorktree
    ? (sessionsByWorktree[activeWorktree.id] ?? []).find((s) => s.id === activeChatSessionId)
    : undefined;
  const agent = panel === 'agent' && !tui
    ? (activeWorktree
        ? (worktreePrefsById[activeWorktree.id]?.ptyAgent ?? activeChatSession?.agentType ?? selectedAgent)
        : selectedAgent)
    : undefined;
  const visible = panel === 'agent' ? Boolean(activeWorktree) && (tui || centerMode === 'pty') : rightTab === 'terminal';
  const worktree = visible ? activeWorktree?.id : undefined;
  // TUI keeps 1 process per worktree and switches active session via RPC `open`;
  // PTY gets its own node-pty process keyed per `chatSessionId` and `agent` so
  // switching the agent in the header immediately opens a terminal for the new agent.
  const current = worktree
    ? tui
      ? `${panel}:tui:${worktree}`
      : panel === 'agent' && activeChatSessionId
        ? `${panel}:pty:${activeChatSessionId}:${agent ?? 'shell'}`
        : `${panel}:${agent ?? 'shell'}:${worktree}`
    : null;
  useEffect(() => {
    if (!current || !worktree) return;
    setSessions((prev) =>
      prev.some((s) => s.id === current)
        ? prev
        : [
            ...prev,
            {
              id: current,
              worktree,
              agent,
              tui,
              ...(panel === 'agent' && activeChatSessionId ? { chatSessionId: activeChatSessionId } : {}),
            },
          ],
    );
  }, [current, worktree, agent, tui, panel, activeChatSessionId]);

  const worktrees = projects.flatMap((p) => worktreesByProject[p.id] ?? []);
  useEffect(() => {
    const ids = new Set(projects.flatMap((p) => worktreesByProject[p.id]?.map((w) => w.id) ?? []));
    setSessions((prev) => prev.filter((s) => ids.has(s.worktree)));
  }, [projects, worktreesByProject]);

  return sessions.map((session) => {
    const wt = worktrees.find((w) => w.id === session.worktree);
    if (!wt) return null;
    const show = session.id === current;
    const sessionAgentType = session.tui
      ? (worktreePrefsById[session.worktree]?.tuiAgent ?? (defaultAgent !== 'pty' ? defaultAgent : 'agy'))
      : session.agent;
    const effectiveChatSessionId = session.tui
      ? activeSessionIdByWorktree[session.worktree]
      : session.chatSessionId;
    return (
      <div key={session.id} className={show ? 'min-h-0 min-w-0 flex-1 overflow-hidden' : 'hidden'}>
        <TerminalView
          ptyId={session.id}
          cwd={wt.path}
          visible={show}
          agentType={sessionAgentType}
          localWorktreeId={session.worktree}
          chatSessionId={effectiveChatSessionId}
          tui={session.tui}
          shareWithParty={panel === 'agent'}
          onTuiAccountChange={session.tui ? (nextAgent) => setWorktreeTuiAgent(session.worktree, nextAgent) : undefined}
          onBackToChat={panel === 'agent' ? () => void handoffActiveSession('chat') : undefined}
          onClose={() => {
            if (panel === 'agent') setCenterMode('chat', session.worktree);
            else setRightTab('diff');
            setSessions((prev) => prev.filter((s) => s.id !== session.id));
          }}
        />
      </div>
    );
  });
}

function TerminalView({
  ptyId,
  cwd,
  agentType,
  localWorktreeId,
  chatSessionId,
  tui = false,
  shareWithParty = false,
  visible = true,
  onTuiAccountChange,
  onBackToChat,
  onClose,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const [status, setStatus] = useState('Подключение...');
  const [shells, setShells] = useState<ShellOption[]>([]);
  const [selectedShell, setSelectedShell] = useState<string>(() => {
    try {
      return localStorage.getItem(SHELL_PREF_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [shellsLoaded, setShellsLoaded] = useState(tui);
  const [appearance, setAppearance] = useState<TuiAppearance>();
  const displayedPane = useRef<string | undefined>(undefined);
  const initialTuiAgentRef = useRef<AgentType | undefined>(agentType);
  const lastAppliedTuiAgentRef = useRef<AgentType | undefined>(agentType);
  const visibleRef = useRef(visible);
  const onTuiAccountChangeRef = useRef(onTuiAccountChange);
  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);
  useEffect(() => {
    onTuiAccountChangeRef.current = onTuiAccountChange;
  }, [onTuiAccountChange]);
  useEffect(() => {
    displayedPane.current = appearance?.id;
  }, [appearance]);
  useEffect(() => {
    if (!tui || !agentType || agentType === 'pty') return;
    initialTuiAgentRef.current = agentType;
    if (lastAppliedTuiAgentRef.current === agentType) return;
    lastAppliedTuiAgentRef.current = agentType;
    const id = sessionIdRef.current;
    if (!id) return;
    void window.partyvibe.selectTuiAgent(id, agentType).catch(() => {});
    if (visibleRef.current) termRef.current?.focus();
  }, [tui, agentType]);
  const palette = TUI_THEMES[appearance?.theme ?? 'lucent-orng'];
  const [exited, setExited] = useState(false);
  const [restartTick, setRestartTick] = useState(0);
  const [resumedProviderSessionId, setResumedProviderSessionId] = useState<string | null>(null);
  const [availableProviderSessionId, setAvailableProviderSessionId] = useState<string | null>(null);
  const [tuiDragOver, setTuiDragOver] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!tui || !chatSessionId || !visible) return;
    void window.partyvibe.openTuiSession?.(localWorktreeId, chatSessionId)?.catch?.(() => {});
  }, [tui, localWorktreeId, chatSessionId, visible]);

  useEffect(() => {
    if (tui || !visible || !chatSessionId || !sessionIdRef.current) return;
    useAdeStore.getState().setPtyRuntimeId(chatSessionId, sessionIdRef.current);
  }, [tui, visible, chatSessionId]);

  useEffect(() => {
    if (tui || !visible || !chatSessionId || !agentType || agentType === 'pty') {
      setAvailableProviderSessionId(null);
      return;
    }
    let cancelled = false;
    void window.partyvibe
      .listProviderSessions?.(chatSessionId)
      .then((bindings) => {
        if (cancelled) return;
        const match = bindings?.find((b) => b.agentType === agentType);
        setAvailableProviderSessionId(match?.providerSessionId ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tui, visible, chatSessionId, agentType, restartTick]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (tui) return;
    let active = true;
    void window.partyvibe
      .listShells()
      .then((list) => {
        if (!active) return;
        setShells(list);
        setSelectedShell((prev) => {
          if (prev && list.some((s) => s.id === prev)) return prev;
          return list[0]?.id ?? '';
        });
        setShellsLoaded(true);
      })
      .catch(() => {
        if (active) setShellsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [tui]);

  const handleShellChange = (shellId: string) => {
    setSelectedShell(shellId);
    try {
      localStorage.setItem(SHELL_PREF_KEY, shellId);
    } catch {
      // ignore
    }
  };

  const themeId = useAdeStore((s) => s.themeId);

  useEffect(() => {
    if (!tui && termRef.current) {
      termRef.current.options.theme = getThemeById(themeId).terminal;
    }
  }, [themeId, tui]);

  const ptyAgentType = tui ? undefined : agentType;
  const ptyChatSessionId = tui ? undefined : chatSessionId;
  const initialTuiSessionIdRef = useRef(chatSessionId);
  initialTuiSessionIdRef.current = chatSessionId;

  useEffect(() => {
    if (!shellsLoaded) return;
    const container = containerRef.current;
    if (!container) return;

    const sessionId = `${tui ? 'tui' : ptyId}:${crypto.randomUUID()}`;
    if (tui) setAppearance(undefined);
    const term = new Terminal({
      cursorBlink: true,
      scrollback: tui ? 0 : 1000,
      ...(tui && { cursorStyle: 'bar' as const, cursorWidth: 2 }),
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.35,
      theme: tui ? TUI_THEMES['lucent-orng'] : getThemeById(useAdeStore.getState().themeId).terminal,
    });
    term.attachCustomKeyEventHandler((ev) => {
      if (tui && ev.type === 'keydown' && !ev.isComposing && ev.keyCode !== 229 &&
          ev.key === 'Enter' && ev.shiftKey) {
        ev.preventDefault();
        window.partyvibe.pasteTui(sessionId, '\n');
        return false;
      }
      if (tui && ev.type === 'keydown' && !ev.isComposing && !term.hasSelection() &&
          ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey &&
          (ev.code === 'KeyC' || ev.key.toLowerCase() === 'c')) {
        ev.preventDefault();
        window.partyvibe.writePty(sessionId, '\x1b[67;6u');
        return false;
      }
      const decision = classifyTerminalKeyEvent(ev, {
        isMac: IS_MAC,
        hasSelection: term.hasSelection(),
      });
      if (decision.action === 'copy') {
        ev.preventDefault();
        const selection = term.getSelection();
        if (selection) {
          void writeClipboardTextSafe(selection);
          term.clearSelection();
        }
        return false;
      }
      if (decision.action === 'paste') {
        ev.preventDefault();
        if (tui) {
          window.partyvibe.pasteTui(sessionId);
          return false;
        }
        void readClipboardTextSafe().then((text) => {
          if (text && termRef.current === term) {
            term.paste(text);
          }
        });
        return false;
      }
      if (decision.action === 'input') {
        ev.preventDefault();
        term.input(decision.data, true);
        return false;
      }
      return true;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    if (container.clientWidth && container.clientHeight) fit.fit();
    void document.fonts?.ready.then(() => {
      if (active && container.clientWidth && container.clientHeight) {
        fit.fit();
      }
    });
    termRef.current = term;
    fitRef.current = fit;

    sessionIdRef.current = sessionId;
    let active = true;
    const offData = window.partyvibe.onPtyData(({ id, data }) => {
      if (id === sessionId) term.write(data);
    });
    const offAppearance = tui && window.partyvibe.onTuiAppearance(next => {
      if (next.id !== sessionId) return;
      displayedPane.current = next.id;
      term.options.theme = TUI_THEMES[next.theme];
      setAppearance(next);
      const parsedAgent = parseTuiAccountAgent(next.account);
      if (parsedAgent) {
        lastAppliedTuiAgentRef.current = parsedAgent;
        initialTuiAgentRef.current = parsedAgent;
        onTuiAccountChangeRef.current?.(parsedAgent);
      }
    });
    const offExit = window.partyvibe.onPtyExit(({ id, exitCode, message }) => {
      if (id === sessionId) {
        setExited(true);
        setStatus(message ? sanitizeUiErrorText(message, { action: 'запустить терминал' }) : `Завершён (${exitCode})`);
      }
    });
    const onInput = term.onData((data) => {
      // Keep early typing and clipboard edits, but require a fresh Enter after
      // the user can see whether this pane restored ChatGPT or the local demo.
      if (tui && displayedPane.current !== sessionId && /[\r\n]/.test(data)) return;
      window.partyvibe.writePty(sessionId, data);
    });
    const onResize = term.onResize(({ cols, rows }) => window.partyvibe.resizePty(sessionId, cols, rows));

    setStatus('Запуск...');
    setExited(false);
    const launch = tui
      ? window.partyvibe.spawnTui({
        id: sessionId,
        cwd,
        cols: term.cols,
        rows: term.rows,
        worktreeId: localWorktreeId,
        agentType: initialTuiAgentRef.current,
        shareWithParty,
        ...(initialTuiSessionIdRef.current ? { initialSessionId: initialTuiSessionIdRef.current } : {}),
      })
      : window.partyvibe.spawnPty({
        id: sessionId,
        cwd,
        cols: term.cols,
        rows: term.rows,
        agentType: ptyAgentType,
        shellId: selectedShell || undefined,
        localWorktreeId,
        shareWithParty,
        ...(ptyChatSessionId ? { chatSessionId: ptyChatSessionId } : {}),
      });
    if (!tui && ptyChatSessionId) {
      useAdeStore.getState().setPtyRuntimeId(ptyChatSessionId, sessionId);
    }
    void launch.then((res) => {
      if (!active) return;
      const resumed =
        !tui && 'resumedSessionId' in res && typeof res.resumedSessionId === 'string'
          ? res.resumedSessionId
          : null;
      setResumedProviderSessionId(resumed);
      setStatus(`${res.shell} · PID ${res.pid}${resumed ? ' · resume' : ''}`);
      window.partyvibe.resizePty(sessionId, term.cols, term.rows);
    }).catch((err: unknown) => {
      if (active) {
        setExited(true);
        setStatus(formatUiError(err, { action: 'запустить терминал' }));
      }
    });

    const ro = new ResizeObserver(() => {
      if (container.clientWidth && container.clientHeight) fit.fit();
    });
    ro.observe(container);

    return () => {
      active = false;
      if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
      if (!tui && ptyChatSessionId) {
        useAdeStore.getState().setPtyRuntimeId(ptyChatSessionId, null);
      }
      ro.disconnect();
      onResize.dispose();
      onInput.dispose();
      offData();
      if (offAppearance) offAppearance();
      offExit();
      window.partyvibe.killPty(sessionId);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [ptyId, cwd, ptyAgentType, ptyChatSessionId, localWorktreeId, tui, shareWithParty, selectedShell, shellsLoaded, restartTick]);

  useEffect(() => {
    if (!visible || !shellsLoaded) return;
    if (shareWithParty && sessionIdRef.current) {
      window.partyvibe.setActiveSharedPty(sessionIdRef.current);
    }
    const frame = requestAnimationFrame(() => {
      if (!containerRef.current?.clientWidth) return;
      fitRef.current?.fit();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, shareWithParty, shellsLoaded, restartTick, selectedShell]);

  return (
    <div aria-label={tui ? 'PartyVibe TUI' : undefined}
      style={tui ? { backgroundColor: palette.background, color: palette.foreground } : undefined}
      onDragOver={tui ? (e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
          e.preventDefault();
          setTuiDragOver(true);
        }
      } : undefined}
      onDragLeave={tui ? (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setTuiDragOver(false);
        }
      } : undefined}
      onDrop={tui ? (e) => {
        setTuiDragOver(false);
        const files = e.dataTransfer?.files;
        if (!files || files.length === 0) return;
        e.preventDefault();
        const id = sessionIdRef.current;
        if (!id) return;
        const paths: string[] = [];
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          if (!f) continue;
          const p = window.partyvibe.getPathForFile?.(f);
          if (p) paths.push(p);
        }
        if (paths.length > 0) {
          void window.partyvibe.attachTuiFiles(id, paths).then((res) => {
            if (!res.ok && res.error) {
              useAdeStore.getState().setToast(res.error);
            }
            termRef.current?.focus();
          });
        }
      } : undefined}
      className={`flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-canvas)] ${
        tui && tuiDragOver ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
      }`}>
      {tui ? (
        <div className="flex items-center gap-2 border-b border-current/15 px-3 py-1.5 text-[13px]">
          <TerminalIcon className="size-3.5 shrink-0" style={{ color: palette.cursor }} />
          <span role="status" title={status} className="min-w-0 flex-1 truncate">
            {exited
              ? status
              : !appearance
                ? 'Открываем сессию…'
                : appearance.model
                  ? `${appearance.model} · ${shareWithParty ? 'read-only стрим в пати (если worktree открыт)' : 'приватный режим'}`
                  : 'Выбери агента в шапке или /agents'}
          </span>
          {!exited && (
            <button
              type="button"
              onClick={() => {
                const id = sessionIdRef.current;
                if (!id) return;
                void window.partyvibe.pickTuiAttachments(id).then((res) => {
                  if (!res.ok && res.error) {
                    useAdeStore.getState().setToast(res.error);
                  }
                  termRef.current?.focus();
                });
              }}
              title="Прикрепить файлы в TUI (или /attach / перетащите сюда)"
              aria-label="Прикрепить файлы в TUI"
              className="rounded p-1 hover:bg-current/10"
            >
              <Paperclip className="size-3.5" />
            </button>
          )}
          {exited && <button type="button" onClick={() => setRestartTick(t => t + 1)}
            className="shrink-0 underline">Перезапустить TUI</button>}
          <button type="button" onClick={() => {
            if (!useAdeStore.getState().tuiActivity.dirtyWorktrees.includes(localWorktreeId)) {
              onClose();
              return;
            }
            void useAdeStore.getState().requestConfirm({
              title: 'Закрыть TUI?',
              description: 'Неотправленный текст в этом TUI будет потерян.',
              confirmLabel: 'Закрыть',
              cancelLabel: 'Отмена',
              variant: 'danger',
            }).then((ok) => {
              if (ok) onClose();
            });
          }} title="Закрыть TUI" aria-label="Закрыть TUI" className="rounded p-1 hover:bg-current/10">
            <X className="size-3.5" />
          </button>
        </div>
      ) : <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-1.5 text-[13px] text-[var(--text-secondary)]">
        <div className="flex min-w-0 items-center gap-2">
          {onBackToChat && (
            <button
              type="button"
              onClick={onBackToChat}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)]"
              title="Вернуться в ChatUI"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>В Чат</span>
            </button>
          )}
          <span className="truncate font-mono-code text-[12px] text-[var(--text-muted)]" title={cwd}>
            {cwd}
          </span>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {shells.length > 0 && (
            <div className="inline-flex items-center gap-1.5">
              <TerminalIcon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <select
                value={selectedShell}
                onChange={(e) => handleShellChange(e.target.value)}
                aria-label="Выбор оболочки терминала"
                className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                {shells.map((sh) => (
                  <option key={sh.id} value={sh.id}>
                    {sh.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <button
            type="button"
            onClick={() => setRestartTick((t) => t + 1)}
            className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Перезапустить терминал"
          >
            <RotateCw className="h-3.5 w-3.5" />
          </button>

          <span role="status" className={`min-w-0 truncate tabular text-[12px] ${status.startsWith('Ошибка') ? 'text-[var(--sem-del)]' : 'text-[var(--text-secondary)]'}`} title={status}>{status}</span>
          <button type="button" onClick={onClose} title="Завершить терминал" aria-label="Завершить терминал"
            className="rounded p-1 hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>}
      {!tui && availableProviderSessionId && availableProviderSessionId !== resumedProviderSessionId && (
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--accent)]/10 px-3 py-1.5 text-[12px] text-[var(--text-primary)]">
          <span className="truncate">
            Для этой сессии доступен контекст агента — можно перезапустить терминал с <code className="font-mono-code">--resume</code>.
          </span>
          <button
            type="button"
            onClick={() => setRestartTick((t) => t + 1)}
            className="shrink-0 rounded-md bg-[var(--accent)] px-2.5 py-0.5 text-[12px] font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
          >
            Продолжить текущую сессию в терминале
          </button>
        </div>
      )}
      <div
        ref={containerRef}
        onMouseDown={() => termRef.current?.focus()}
        onPasteCapture={tui ? event => {
          event.preventDefault();
          event.stopPropagation();
          const id = sessionIdRef.current;
          if (!id) return;
          const plainText = event.clipboardData.getData('text/plain');
          if (plainText) {
            window.partyvibe.pasteTui(id, plainText);
          } else {
            window.partyvibe.pasteTui(id);
          }
        } : undefined}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({
            x: Math.min(e.clientX, Math.max(8, window.innerWidth - 180)),
            y: Math.min(e.clientY, Math.max(8, window.innerHeight - 160)),
          });
        }}
        className="mx-3 my-2 min-h-0 min-w-0 flex-1 overflow-hidden"
      />
      {contextMenu && (
        <div
          role="menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 min-w-[164px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1 text-[13px] text-[var(--text-primary)] shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            disabled={!termRef.current?.hasSelection()}
            onClick={() => {
              const sel = termRef.current?.getSelection();
              if (sel) {
                void writeClipboardTextSafe(sel);
                termRef.current?.clearSelection();
              }
              setContextMenu(null);
              termRef.current?.focus();
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)] disabled:opacity-40"
          >
            <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>Копировать</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setContextMenu(null);
              const t = termRef.current;
              if (tui && sessionIdRef.current) {
                window.partyvibe.pasteTui(sessionIdRef.current);
                t?.focus();
                return;
              }
              void readClipboardTextSafe().then((text) => {
                if (text && t && termRef.current === t) {
                  t.paste(text);
                }
                termRef.current?.focus();
              });
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>Вставить</span>
          </button>
          <div className="my-1 border-t border-[var(--border-hairline)]" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              termRef.current?.selectAll();
              setContextMenu(null);
              termRef.current?.focus();
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
          >
            <span>Выделить всё</span>
          </button>
          {!tui && <button
            type="button"
            role="menuitem"
            onClick={() => {
              termRef.current?.clear();
              setContextMenu(null);
              termRef.current?.focus();
            }}
            className="flex w-full items-center gap-2 rounded px-2.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
          >
            <Trash2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>Очистить</span>
          </button>}
        </div>
      )}
    </div>
  );
}

export function RemoteTerminalView({
  worktree,
  channel = 'pty',
}: {
  worktree: RemoteWorktree;
  channel?: TerminalChannel;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const termHostRef = useRef<HTMLDivElement | null>(null);
  const terminal = useAdeStore((s) =>
    channel === 'tui'
      ? s.remoteTuiTerminalByWorktree[worktree.id]
      : s.remoteTerminalByWorktree[worktree.id],
  );
  const setRemoteCenterMode = useAdeStore((s) => s.setRemoteCenterMode);
  const themeId = useAdeStore((s) => s.themeId);
  const remoteTermRef = useRef<Terminal | null>(null);
  const canView = worktree.isOnline && worktree.visibility === 'party';
  const [layout, setLayout] = useState<{
    hasFixedSize: boolean;
    scale: number;
    screenWidth: number;
    screenHeight: number;
    scaledWidth: number;
    scaledHeight: number;
  }>({
    hasFixedSize: false,
    scale: 1,
    screenWidth: 0,
    screenHeight: 0,
    scaledWidth: 0,
    scaledHeight: 0,
  });

  useEffect(() => {
    if (remoteTermRef.current) {
      remoteTermRef.current.options.theme = getThemeById(themeId).terminal;
    }
  }, [themeId]);

  useEffect(() => {
    const viewport = viewportRef.current;
    const termHost = termHostRef.current;
    if (!viewport || !termHost) return;

    const term = new Terminal({
      cursorBlink: false,
      disableStdin: true,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.35,
      scrollback: 5000,
      theme: getThemeById(useAdeStore.getState().themeId).terminal,
    });
    remoteTermRef.current = term;
    term.attachCustomKeyEventHandler((ev) => {
      const decision = classifyTerminalKeyEvent(ev, {
        isMac: IS_MAC,
        hasSelection: term.hasSelection(),
        readOnly: true,
      });
      if (decision.action === 'copy') {
        ev.preventDefault();
        const selection = term.getSelection();
        if (selection) {
          void writeClipboardTextSafe(selection);
          term.clearSelection();
        }
        return false;
      }
      return true;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(termHost);

    const player = new RemoteTerminalPlayer(term);
    let rafId: number | null = null;

    const updateLayout = () => {
      rafId = null;
      const availW = Math.max(0, viewport.clientWidth - 16);
      const availH = Math.max(0, viewport.clientHeight - 16);
      if (player.currentCols && player.currentRows) {
        const screen = termHost.querySelector<HTMLElement>('.xterm-screen');
        const screenWidth = screen?.offsetWidth ?? 0;
        const screenHeight = screen?.offsetHeight ?? 0;
        if (screenWidth > 0 && screenHeight > 0 && availW > 0 && availH > 0) {
          const next = computeRemoteTerminalLayout(screenWidth, screenHeight, availW, availH);
          setLayout((prev) =>
            prev.hasFixedSize &&
            prev.screenWidth === screenWidth &&
            prev.screenHeight === screenHeight &&
            Math.abs(prev.scale - next.scale) < 0.001 &&
            prev.scaledWidth === next.scaledWidth &&
            prev.scaledHeight === next.scaledHeight
              ? prev
              : {
                  hasFixedSize: true,
                  scale: next.scale,
                  screenWidth,
                  screenHeight,
                  scaledWidth: next.scaledWidth,
                  scaledHeight: next.scaledHeight,
                },
          );
        }
        return;
      }
      setLayout((prev) =>
        !prev.hasFixedSize
          ? prev
          : {
              hasFixedSize: false,
              scale: 1,
              screenWidth: 0,
              screenHeight: 0,
              scaledWidth: 0,
              scaledHeight: 0,
            },
      );
      if (availW > 0 && availH > 0) fit.fit();
    };

    const scheduleLayout = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updateLayout);
    };

    const initial =
      channel === 'tui'
        ? useAdeStore.getState().remoteTuiTerminalByWorktree[worktree.id]
        : useAdeStore.getState().remoteTerminalByWorktree[worktree.id];
    if (initial) {
      player.applySnapshot(initial);
    }
    scheduleLayout();

    const unsubscribe = subscribeRemoteTerminalStream(
      worktree.id,
      (event) => {
        if (event.type === 'snapshot') {
          if (player.applySnapshot(event.terminal)) scheduleLayout();
        } else if (event.type === 'state') {
          if (player.applyState(event.terminal, event.hasSnapshot)) scheduleLayout();
        } else if (event.type === 'output') {
          player.applyOutput(event.sessionId, event.data, event.seq);
        } else if (event.type === 'clear') {
          player.clear();
          scheduleLayout();
        }
      },
      channel,
    );

    const ro = new ResizeObserver(() => scheduleLayout());
    ro.observe(viewport);

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      unsubscribe();
      ro.disconnect();
      term.dispose();
    };
  }, [worktree.id, channel]);

  const ownerName = worktree.ownerHandle.split('#')[0];
  const agent = terminal?.agentType ?? worktree.agentType;
  const channelLabel = channel === 'tui' ? 'TUI' : 'Терминал';
  let statusText: string;
  let statusClass = 'text-[var(--text-secondary)]';
  if (!canView) {
    statusText = worktree.isOnline
      ? `${channelLabel} недоступен в режиме «Только Diff»`
      : 'Владелец worktree сейчас офлайн';
    statusClass = 'text-[var(--text-muted)]';
  } else if (!terminal) {
    statusText = channel === 'tui' ? 'Ожидание запуска TUI владельцем' : 'Ожидание запуска терминала владельцем';
    statusClass = 'text-[var(--text-muted)]';
  } else if (terminal.active) {
    statusText = `${channelLabel} · только просмотр · в реальном времени`;
    statusClass = 'text-[var(--sem-add)]';
  } else {
    statusText = `${channelLabel} завершён${terminal.exitCode != null ? ` (код ${terminal.exitCode})` : ''} · только просмотр`;
    if (terminal.exitCode && terminal.exitCode !== 0) statusClass = 'text-[var(--sem-del)]';
  }
  const placeholder = !canView
    ? statusText
    : !terminal
      ? channel === 'tui'
        ? `Владелец (${ownerName}) ещё не открывал TUI в этом worktree`
        : `Владелец (${ownerName}) ещё не запускал терминал агента`
      : !terminal.data
        ? terminal.active
          ? channel === 'tui'
            ? 'Ожидание экрана TUI…'
            : 'Ожидание вывода терминала…'
          : `${channelLabel} завершён без вывода`
        : '';

  const sizeBadge =
    terminal?.cols && terminal?.rows
      ? `${terminal.cols}×${terminal.rows}${layout.hasFixedSize && layout.scale < 0.995 ? ` · ${Math.round(layout.scale * 100)}%` : ''}`
      : null;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-1.5 text-[13px] text-[var(--text-secondary)]">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setRemoteCenterMode('chat')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:border-[var(--accent)] hover:text-[var(--accent)]"
            title="Вернуться в ChatUI"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>В Чат</span>
          </button>
          <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className="truncate font-medium text-[var(--text-primary)]">
            Терминал агента{agent ? ` · ${agent}` : ''}
          </span>
          <span className="truncate font-mono-code text-[12px] text-[var(--text-muted)]">
            {ownerName}
          </span>
          {sizeBadge && (
            <span
              className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] tabular text-[var(--text-muted)]"
              title="Размер терминала владельца (cols×rows)"
            >
              {sizeBadge}
            </span>
          )}
        </div>
        <span role="status" className={`min-w-0 truncate tabular text-[12px] ${statusClass}`} title={statusText}>
          {statusText}
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={viewportRef} className="min-h-0 min-w-0 flex-1 overflow-auto p-2">
          <div
            className={layout.hasFixedSize ? 'relative' : 'h-full w-full'}
            style={
              layout.hasFixedSize && layout.scaledWidth > 0 && layout.scaledHeight > 0
                ? { width: layout.scaledWidth, height: layout.scaledHeight }
                : undefined
            }
          >
            <div
              ref={termHostRef}
              className={layout.hasFixedSize ? undefined : 'h-full w-full'}
              style={
                layout.hasFixedSize && layout.screenWidth > 0 && layout.screenHeight > 0
                  ? {
                      width: layout.screenWidth,
                      height: layout.screenHeight,
                      transform: layout.scale < 0.999 ? `scale(${layout.scale})` : undefined,
                      transformOrigin: 'top left',
                    }
                  : undefined
              }
            />
          </div>
        </div>
        {placeholder && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center text-[13px] text-[var(--text-muted)]">
            {placeholder}
          </div>
        )}
      </div>
    </div>
  );
}
