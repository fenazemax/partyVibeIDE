import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RotateCw, Terminal as TerminalIcon, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { AgentType, ShellOption } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';

const SHELL_PREF_KEY = 'partyvibe:preferredShell';

interface TerminalViewProps {
  ptyId: string;
  cwd: string;
  agentType?: AgentType;
  visible?: boolean;
  onBackToChat?: () => void;
  onClose: () => void;
}

// Each open terminal owns its xterm screen and PTY until explicitly closed
// or its worktree disappears. Changing tabs only changes visibility.
export function WorktreeTerminals({ panel }: { panel: 'agent' | 'shell' }) {
  const { activeWorktree, selectedAgent, centerMode, rightTab, projects,
    worktreesByProject, setCenterMode, setRightTab } = useAdeStore();
  const [sessions, setSessions] = useState<Array<{ id: string; worktree: string; agent?: AgentType }>>([]);
  const agent = panel === 'agent' ? selectedAgent : undefined;
  const visible = panel === 'agent' ? centerMode === 'pty' : rightTab === 'terminal';
  const worktree = visible ? activeWorktree?.id : undefined;
  const current = worktree ? `${panel}:${agent ?? 'shell'}:${worktree}` : null;
  useEffect(() => {
    if (!current || !worktree) return;
    setSessions((prev) => prev.some((s) => s.id === current) ? prev
      : [...prev, { id: current, worktree, agent }]);
  }, [current, worktree, agent]);

  const worktrees = projects.flatMap((p) => worktreesByProject[p.id] ?? []);
  useEffect(() => {
    const ids = new Set(projects.flatMap((p) => worktreesByProject[p.id]?.map((w) => w.id) ?? []));
    setSessions((prev) => prev.filter((s) => ids.has(s.worktree)));
  }, [projects, worktreesByProject]);

  return sessions.map((session) => {
    const wt = worktrees.find((w) => w.id === session.worktree);
    if (!wt) return null;
    const show = session.id === current;
    return (
      <div key={session.id} className={show ? 'min-h-0 min-w-0 flex-1 overflow-hidden' : 'hidden'}>
        <TerminalView
          ptyId={session.id}
          cwd={wt.path}
          visible={show}
          agentType={session.agent}
          onBackToChat={panel === 'agent' ? () => setCenterMode('chat') : undefined}
          onClose={() => {
            if (panel === 'agent') setCenterMode('chat');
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
  visible = true,
  onBackToChat,
  onClose,
}: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [status, setStatus] = useState('Подключение...');
  const [shells, setShells] = useState<ShellOption[]>([]);
  const [selectedShell, setSelectedShell] = useState<string>(() => {
    try {
      return localStorage.getItem(SHELL_PREF_KEY) ?? '';
    } catch {
      return '';
    }
  });
  const [shellsLoaded, setShellsLoaded] = useState(false);
  const [restartTick, setRestartTick] = useState(0);

  useEffect(() => {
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
  }, []);

  const handleShellChange = (shellId: string) => {
    setSelectedShell(shellId);
    try {
      localStorage.setItem(SHELL_PREF_KEY, shellId);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!shellsLoaded) return;
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.35,
      theme: {
        background: '#111210',
        foreground: '#f3f1ea',
        cursor: '#e85d2a',
        selectionBackground: 'rgba(232, 93, 42, 0.32)',
        green: '#38c172',
        red: '#e5534b',
        yellow: '#d9a036',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(container);
    if (container.clientWidth && container.clientHeight) fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    const sessionId = `${ptyId}:${crypto.randomUUID()}`;
    let active = true;
    const offData = window.partyvibe.onPtyData(({ id, data }) => {
      if (id === sessionId) term.write(data);
    });
    const offExit = window.partyvibe.onPtyExit(({ id, exitCode }) => {
      if (id === sessionId) setStatus(`Завершён (${exitCode})`);
    });
    const onInput = term.onData((data) => {
      window.partyvibe.writePty(sessionId, data);
    });
    const onResize = term.onResize(({ cols, rows }) => window.partyvibe.resizePty(sessionId, cols, rows));

    setStatus('Запуск...');
    void window.partyvibe
      .spawnPty({
        id: sessionId,
        cwd,
        cols: term.cols,
        rows: term.rows,
        agentType,
        shellId: selectedShell || undefined,
      })
      .then((res) => {
        if (active) setStatus(`${res.shell} · PID ${res.pid}`);
      })
      .catch((err: unknown) => { if (active) setStatus(`Ошибка: ${String(err)}`); });

    const ro = new ResizeObserver(() => {
      if (container.clientWidth && container.clientHeight) fit.fit();
    });
    ro.observe(container);

    return () => {
      active = false;
      ro.disconnect();
      onResize.dispose();
      onInput.dispose();
      offData();
      offExit();
      window.partyvibe.killPty(sessionId);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [ptyId, cwd, agentType, selectedShell, shellsLoaded, restartTick]);

  useEffect(() => {
    if (!visible || !shellsLoaded) return;
    const frame = requestAnimationFrame(() => {
      if (!containerRef.current?.clientWidth) return;
      fitRef.current?.fit();
      termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, shellsLoaded, restartTick, selectedShell]);

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-3 py-1.5 text-[13px] text-[var(--text-secondary)]">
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
      </div>
      <div ref={containerRef} className="mx-3 my-2 min-h-0 min-w-0 flex-1 overflow-hidden" />
    </div>
  );
}
