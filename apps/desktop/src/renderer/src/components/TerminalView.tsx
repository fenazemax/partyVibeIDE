import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { AgentType } from '@partyvibe/shared';

interface TerminalViewProps {
  ptyId: string;
  cwd: string;
  agentType?: AgentType;
  visible?: boolean;
}

export function TerminalView({ ptyId, cwd, agentType, visible = true }: TerminalViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const [status, setStatus] = useState('Подключение...');

  useEffect(() => {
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

    void window.partyvibe
      .spawnPty({ id: ptyId, cwd, cols: term.cols, rows: term.rows, agentType })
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
  }, [ptyId, cwd, agentType]);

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
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-2 text-[13px] text-[var(--text-secondary)]">
        <span className="truncate font-mono-code text-[12px] text-[var(--text-muted)]">{cwd}</span>
        <span className="shrink-0 tabular text-[12px] text-[var(--sem-add)]">{status}</span>
      </div>
      <div ref={containerRef} className="min-h-0 flex-1 px-3 py-2" />
    </div>
  );
}
