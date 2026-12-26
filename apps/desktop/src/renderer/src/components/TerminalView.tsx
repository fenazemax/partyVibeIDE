import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RotateCw, Terminal as TerminalIcon } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { AgentType, ShellOption } from '@partyvibe/shared';

const SHELL_PREF_KEY = 'partyvibe:preferredShell';

interface TerminalViewProps {
  ptyId: string;
  cwd: string;
  agentType?: AgentType;
  visible?: boolean;
  onBackToChat?: () => void;
}

export function TerminalView({
  ptyId,
  cwd,
  agentType,
  visible = true,
  onBackToChat,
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
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    const offData = window.partyvibe.onPtyData(({ id, data }) => {
      if (id === ptyId) term.write(data);
    });
    const offExit = window.partyvibe.onPtyExit(({ id, exitCode }) => {
      if (id === ptyId) setStatus(`Завершён (${exitCode})`);
    });
    const onInput = term.onData((data) => {
      window.partyvibe.writePty(ptyId, data);
    });

    setStatus('Запуск...');
    void window.partyvibe
      .spawnPty({
        id: ptyId,
        cwd,
        cols: term.cols,
        rows: term.rows,
        agentType,
        shellId: selectedShell || undefined,
      })
      .then((res) => setStatus(`${res.shell} · PID ${res.pid}`))
      .catch((err: unknown) => setStatus(`Ошибка: ${String(err)}`));

    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
        window.partyvibe.resizePty(ptyId, term.cols, term.rows);
      } catch {
        // ignore hidden resize
      }
    });
    ro.observe(container);

    return () => {
      ro.disconnect();
      onInput.dispose();
      offData();
      offExit();
      window.partyvibe.killPty(ptyId);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [ptyId, cwd, agentType, selectedShell, shellsLoaded, restartTick]);

  useEffect(() => {
    if (visible && fitRef.current && termRef.current) {
      requestAnimationFrame(() => {
        try {
          fitRef.current?.fit();
          if (termRef.current) {
            window.partyvibe.resizePty(ptyId, termRef.current.cols, termRef.current.rows);
          }
        } catch {
          // ignore
        }
      });
    }
  }, [visible, ptyId]);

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

        <div className="flex shrink-0 items-center gap-2">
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

          <span className="shrink-0 tabular text-[12px] text-[var(--sem-add)]">{status}</span>
        </div>
      </div>
      <div ref={containerRef} className="min-h-0 min-w-0 flex-1 overflow-hidden px-3 py-2" />
    </div>
  );
}
