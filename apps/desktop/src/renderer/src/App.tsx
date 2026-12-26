import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { DetectedAgent } from '@partyvibe/shared';
import { Cpu, Terminal as TerminalIcon, Users, Sparkles, RefreshCw } from 'lucide-react';

const PTY_ID = 'stage0-smoke-pty';

export function App() {
  const [sysInfo, setSysInfo] = useState<{
    platform: string;
    arch: string;
    electron: string;
    node: string;
    chrome: string;
  } | null>(null);
  const [agents, setAgents] = useState<DetectedAgent[]>([]);
  const [ptyStatus, setPtyStatus] = useState<string>('Запуск PTY...');
  const termContainerRef = useRef<HTMLDivElement | null>(null);

  const refreshAgents = async () => {
    const found = await window.partyvibe.detectAgents();
    setAgents(found);
  };

  useEffect(() => {
    void window.partyvibe.getSystemInfo().then(setSysInfo);
    void refreshAgents();
  }, []);

  useEffect(() => {
    const container = termContainerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      fontFamily: 'Cascadia Code, Consolas, Menlo, monospace',
      fontSize: 13,
      theme: {
        background: '#0f1219',
        foreground: '#e4e4e7',
        cursor: '#a78bfa',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(container);
    fitAddon.fit();

    const offData = window.partyvibe.onPtyData(({ id, data }) => {
      if (id === PTY_ID) term.write(data);
    });
    const offExit = window.partyvibe.onPtyExit(({ id, exitCode }) => {
      if (id === PTY_ID) setPtyStatus(`PTY завершился (код ${exitCode})`);
    });

    const onInput = term.onData((data) => {
      window.partyvibe.writePty(PTY_ID, data);
    });

    void window.partyvibe
      .spawnPty({ id: PTY_ID, cols: term.cols, rows: term.rows })
      .then((res) => {
        setPtyStatus(`node-pty активен • ${res.shell} (PID ${res.pid})`);
      })
      .catch((err: unknown) => {
        setPtyStatus(`Ошибка node-pty: ${String(err)}`);
      });

    const resizeObserver = new ResizeObserver(() => {
      fitAddon.fit();
      window.partyvibe.resizePty(PTY_ID, term.cols, term.rows);
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      onInput.dispose();
      offData();
      offExit();
      window.partyvibe.killPty(PTY_ID);
      term.dispose();
    };
  }, []);

  return (
    <div className="flex h-full flex-col bg-[#0b0d12] text-zinc-100">
      <header className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-600/20 text-violet-400 ring-1 ring-violet-500/30">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight">PartyVibeIDE</h1>
            <p className="text-[11px] text-zinc-400">Этап 0 • Каркас монорепы + Electron + node-pty</p>
          </div>
        </div>
        {sysInfo && (
          <div className="flex items-center gap-3 text-[11px] text-zinc-400">
            <span>Electron {sysInfo.electron}</span>
            <span>Node {sysInfo.node}</span>
            <span className="rounded bg-zinc-800/80 px-2 py-0.5 text-zinc-300">
              {sysInfo.platform}/{sysInfo.arch}
            </span>
          </div>
        )}
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[290px_1fr]">
        <aside className="flex flex-col gap-4 border-r border-zinc-800/80 bg-[#0d1017] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-zinc-400">
              <Cpu className="h-3.5 w-3.5" />
              <span>Локальные агенты</span>
            </div>
            <button
              type="button"
              onClick={() => void refreshAgents()}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              title="Обновить список"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex flex-col gap-1.5">
            {agents.map((agent) => (
              <div
                key={agent.type}
                className="flex items-center justify-between rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2"
              >
                <div>
                  <div className="text-xs font-medium text-zinc-200">{agent.label}</div>
                  <div className="text-[11px] text-zinc-500">{agent.command}</div>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    agent.available
                      ? 'bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30'
                      : 'bg-zinc-800 text-zinc-500'
                  }`}
                >
                  {agent.available ? 'OK' : 'не найден'}
                </span>
              </div>
            ))}
          </div>

          <div className="mt-auto rounded-lg border border-zinc-800/70 bg-zinc-900/40 p-3 text-xs text-zinc-400">
            <div className="mb-1 flex items-center gap-1.5 font-medium text-zinc-300">
              <Users className="h-3.5 w-3.5 text-violet-400" />
              <span>Следующий шаг: v0.1</span>
            </div>
            Проекты, авто-git init, worktree, адаптеры агентов, Live Diff и встроенный Chromium.
          </div>
        </aside>

        <main className="flex min-h-0 flex-col bg-[#0f1219]">
          <div className="flex items-center justify-between border-b border-zinc-800/80 px-4 py-2 text-xs">
            <div className="flex items-center gap-2 text-zinc-300">
              <TerminalIcon className="h-3.5 w-3.5 text-violet-400" />
              <span>Smoke-тест встроенного терминала (node-pty + xterm.js)</span>
            </div>
            <span className="text-[11px] text-emerald-400">{ptyStatus}</span>
          </div>
          <div ref={termContainerRef} className="min-h-0 flex-1 p-2" />
        </main>
      </div>
    </div>
  );
}
