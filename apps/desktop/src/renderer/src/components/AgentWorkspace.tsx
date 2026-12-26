import { useEffect, useRef, useState } from 'react';
import {
  Code2,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Plus,
  Send,
  Square,
  Wrench,
} from 'lucide-react';
import type { AgentType } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { TerminalView } from './TerminalView';

export function AgentWorkspace() {
  const {
    activeWorktree,
    agents,
    selectedAgent,
    setSelectedAgent,
    centerMode,
    setCenterMode,
    chatEventsByWorktree,
    agentStatusByWorktree,
    sendPrompt,
    stopAgent,
    addProject,
    createNewProject,
  } = useAdeStore();

  const [prompt, setPrompt] = useState('');
  const [newName, setNewName] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const events = activeWorktree ? chatEventsByWorktree[activeWorktree.id] ?? [] : [];
  const status = activeWorktree ? agentStatusByWorktree[activeWorktree.id] ?? 'idle' : 'idle';
  const isRunning = status === 'thinking' || status === 'tool_running';

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [events.length]);

  if (!activeWorktree) {
    return (
      <section className="flex h-full items-center justify-center bg-[var(--bg-canvas)] px-8">
        <div className="w-full max-w-md space-y-5">
          <div className="space-y-2">
            <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
              Открой проект для работы с агентом
            </h1>
            <p className="text-[14px] leading-relaxed text-[var(--text-secondary)]">
              Каждый проект получает собственный Git и конфигурацию SpannerCG автоматически.
              Создавай отдельные worktree под задачи и подключай локальные CLI агенты.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void addProject()}
              className="inline-flex items-center gap-2 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-[14px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
            >
              <FolderPlus className="h-4 w-4" />
              Открыть папку
            </button>
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] px-4 py-2.5 text-[14px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)]"
            >
              <Plus className="h-4 w-4" />
              Новый проект
            </button>
          </div>

          {showCreateForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newName.trim()) return;
                void createNewProject(newName);
                setNewName('');
                setShowCreateForm(false);
              }}
              className="flex gap-2 border-t border-[var(--border-hairline)] pt-4"
            >
              <input
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Имя папки проекта, например my-party-app"
                autoFocus
                className="flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[14px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Выбрать место
              </button>
            </form>
          )}
        </div>
      </section>
    );
  }

  const handleSubmit = async () => {
    if (!prompt.trim() || isRunning) return;
    const text = prompt;
    setPrompt('');
    await sendPrompt(text);
  };

  return (
    <section className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)]">
      {/* Workspace sub-header */}
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-5 py-2.5">
        <div className="flex min-w-0 items-center gap-3">
          <h2 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-[var(--text-primary)]">
            {activeWorktree.name}
          </h2>
          <span className="flex items-center gap-1.5 font-mono-code text-[13px] text-[var(--text-secondary)]">
            <GitBranch className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            {activeWorktree.branch}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <select
            value={selectedAgent}
            onChange={(e) => setSelectedAgent(e.target.value as AgentType)}
            aria-label="Выбор агента"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
          >
            {agents.map((a) => (
              <option key={a.type} value={a.type}>
                {a.label} {a.available ? '' : '(не найден)'}
              </option>
            ))}
          </select>

          {/* Connected segmented mode switch */}
          <div
            role="tablist"
            className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-0.5 text-[13px]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'chat'}
              onClick={() => setCenterMode('chat')}
              className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                centerMode === 'chat'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Чат
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={centerMode === 'pty'}
              onClick={() => setCenterMode('pty')}
              className={`rounded px-2.5 py-1 font-medium transition-colors duration-150 ${
                centerMode === 'pty'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Терминал агента
            </button>
          </div>

          <div className="flex items-center gap-1 border-l border-[var(--border-hairline)] pl-3">
            <button
              type="button"
              onClick={() => void window.partyvibe.openInEditor(activeWorktree.path, 'code')}
              className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Открыть в VS Code"
            >
              <Code2 className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => void window.partyvibe.openPath(activeWorktree.path)}
              className="rounded-md p-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Открыть папку в проводнике"
            >
              <FolderOpen className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Workspace body */}
      {centerMode === 'pty' ? (
        <div className="min-h-0 flex-1">
          <TerminalView
            key={`agent-pty-${activeWorktree.id}-${selectedAgent}`}
            ptyId={`agent-pty-${activeWorktree.id}`}
            cwd={activeWorktree.path}
            agentType={selectedAgent}
            visible={centerMode === 'pty'}
          />
        </div>
      ) : (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            <div className="mx-auto max-w-[70ch] space-y-5">
              {events.length === 0 ? (
                <div className="py-12 text-[14px] leading-relaxed text-[var(--text-secondary)]">
                  Рабочая директория{' '}
                  <span className="font-mono-code text-[13px] text-[var(--text-primary)]">
                    {activeWorktree.path}
                  </span>
                  . Напиши задачу агенту ниже или переключись на вкладку «Терминал агента» для
                  интерактивной сессии.
                </div>
              ) : (
                events.map((ev) => {
                  if (ev.type === 'user_message') {
                    return (
                      <div key={ev.id} className="flex justify-end">
                        <div className="max-w-[85%] rounded-2xl bg-[var(--bg-elevated)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)] whitespace-pre-wrap">
                          {ev.text}
                        </div>
                      </div>
                    );
                  }
                  if (ev.type === 'thinking') {
                    return (
                      <details
                        key={ev.id}
                        className="border-l-2 border-[var(--border-strong)] pl-3.5 text-[13px] text-[var(--text-secondary)]"
                      >
                        <summary className="cursor-pointer font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
                          Размышления
                        </summary>
                        <pre className="mt-2 whitespace-pre-wrap font-mono-code text-[13px] leading-relaxed text-[var(--text-muted)]">
                          {ev.delta}
                        </pre>
                      </details>
                    );
                  }
                  if (ev.type === 'tool_call') {
                    return (
                      <div
                        key={ev.id}
                        className="flex items-center gap-2.5 border-l-2 border-[var(--accent)] pl-3.5 py-0.5 text-[13px]"
                      >
                        <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span className="font-mono-code font-medium text-[var(--text-primary)]">
                          {ev.name}
                        </span>
                        <span className="truncate font-mono-code text-[var(--text-secondary)]">
                          {ev.inputSummary}
                        </span>
                      </div>
                    );
                  }
                  if (ev.type === 'assistant_text') {
                    return (
                      <div
                        key={ev.id}
                        className="text-[14px] leading-[1.65] text-[var(--text-primary)] whitespace-pre-wrap"
                      >
                        {ev.delta || (ev.done ? '' : '...')}
                      </div>
                    );
                  }
                  return null;
                })
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          {/* Composer */}
          <div className="border-t border-[var(--border-hairline)] px-6 py-4">
            <div className="mx-auto flex max-w-[70ch] items-end gap-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3.5 py-2.5 transition-colors duration-150 focus-within:border-[var(--accent)]">
              <textarea
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit();
                  }
                }}
                placeholder={`Задача для ${selectedAgent}...`}
                className="max-h-40 min-h-[42px] flex-1 resize-none bg-transparent text-[14px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              {isRunning ? (
                <button
                  type="button"
                  onClick={() => void stopAgent()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--sem-del)] text-white transition-opacity duration-150 hover:opacity-90"
                  title="Остановить"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleSubmit()}
                  disabled={!prompt.trim()}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
                  title="Отправить (Enter)"
                >
                  <Send className="h-4 w-4" />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
