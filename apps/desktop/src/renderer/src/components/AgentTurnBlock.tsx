import { useEffect, useState } from 'react';
import {
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  HelpCircle,
  MessageSquarePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import { isSafeImageDataUrl, type AgentEvent, type SideComment } from '@partyvibe/shared';

const QUICK_EMOJIS = ['🔥', '👀', '👍', '🐛'];

export interface AgentTurn {
  id: string;
  userMessage?: Extract<AgentEvent, { type: 'user_message' }>;
  steps: Array<
    | { kind: 'thinking'; event: Extract<AgentEvent, { type: 'thinking' }> }
    | {
        kind: 'tool';
        event: Extract<AgentEvent, { type: 'tool_call' }>;
        result?: Extract<AgentEvent, { type: 'tool_result' }>;
      }
    | { kind: 'question_resolved'; event: Extract<AgentEvent, { type: 'question_resolved' }> }
  >;
  assistantTexts: Extract<AgentEvent, { type: 'assistant_text' }>[];
  startedAt: number;
  endedAt: number;
}

export function describeToolStep(
  name: string,
  inputSummary: string,
): { icon: 'read' | 'search' | 'shell' | 'tool'; label: string; detail: string } {
  const lower = name.toLowerCase();
  const trimmed = inputSummary.trim();
  if (
    lower === 'read' ||
    lower === 'read_file' ||
    lower === 'view_file' ||
    lower === 'view_file_outline' ||
    lower === 'view_code_item' ||
    lower === 'cat'
  ) {
    const base = trimmed ? trimmed.split(/[\\/]/).pop() || trimmed : '';
    return { icon: 'read', label: 'Прочитано', detail: base };
  }
  if (
    lower === 'grep' ||
    lower === 'grep_search' ||
    lower === 'find_by_name' ||
    lower === 'glob' ||
    lower === 'search' ||
    lower === 'ripgrep' ||
    lower === 'list_dir'
  ) {
    return { icon: 'search', label: 'Ищет', detail: trimmed };
  }
  if (
    lower === 'shell' ||
    lower === 'run_command' ||
    lower === 'bash' ||
    lower === 'exec' ||
    lower === 'terminal'
  ) {
    return { icon: 'shell', label: '', detail: trimmed || name };
  }
  return { icon: 'tool', label: name, detail: trimmed };
}

export function groupEventsIntoTurns(events: AgentEvent[]): AgentTurn[] {
  const resultsByCallId = new Map<string, Extract<AgentEvent, { type: 'tool_result' }>>();
  for (const ev of events) {
    if (ev.type === 'tool_result') {
      resultsByCallId.set(`${ev.runId ?? ''}:${ev.callId}`, ev);
    }
  }

  const turns: AgentTurn[] = [];
  const byRun = new Map<string, AgentTurn>();
  let current: AgentTurn | null = null;

  const ensureTurn = (ts: number, fallbackId: string): AgentTurn => {
    if (!current) {
      current = {
        id: fallbackId,
        steps: [],
        assistantTexts: [],
        startedAt: ts,
        endedAt: ts,
      };
      turns.push(current);
    }
    return current;
  };

  for (const ev of events) {
    // Late tool calls and partial history may arrive after the next prompt.
    if (ev.runId) current = byRun.get(ev.runId) ?? null;
    if (ev.type === 'user_message') {
      current = {
        id: ev.runId ? `${ev.runId}:${ev.id}` : ev.id,
        userMessage: ev,
        steps: [],
        assistantTexts: [],
        startedAt: ev.ts,
        endedAt: ev.ts,
      };
      if (ev.runId) byRun.set(ev.runId, current);
      turns.push(current);
      continue;
    }

    if (
      ev.type === 'status' ||
      ev.type === 'pty_chunk' ||
      ev.type === 'tool_result' ||
      ev.type === 'todo_list' ||
      ev.type === 'background_tasks' ||
      ev.type === 'question'
    ) {
      if (current && ev.ts > current.endedAt) current.endedAt = ev.ts;
      continue;
    }

    const turn = ensureTurn(ev.ts, ev.runId ? `${ev.runId}:${ev.id}` : ev.id);
    if (ev.runId) byRun.set(ev.runId, turn);
    if (ev.ts > turn.endedAt) turn.endedAt = ev.ts;

    if (ev.type === 'thinking') {
      turn.steps.push({ kind: 'thinking', event: ev });
    } else if (ev.type === 'tool_call') {
      turn.steps.push({
        kind: 'tool',
        event: ev,
        result: resultsByCallId.get(`${ev.runId ?? ''}:${ev.callId}`),
      });
    } else if (ev.type === 'question_resolved') {
      turn.steps.push({ kind: 'question_resolved', event: ev });
    } else if (ev.type === 'assistant_text') {
      turn.assistantTexts.push(ev);
    }
  }

  return turns;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec} с`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec > 0 ? `${min} мин ${sec} с` : `${min} мин`;
}

function pluralizeActions(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} действие`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} действия`;
  return `${n} действий`;
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0]!;
    if (token.startsWith('**') && token.endsWith('**')) {
      parts.push(
        <strong key={key++} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      parts.push(
        <code
          key={key++}
          className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[12.5px] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

function SimpleMarkdown({ text }: { text: string }) {
  const segments = text.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-2.5 text-[14px] leading-[1.65] text-[var(--text-primary)]">
      {segments.map((seg, idx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const inner = seg.slice(3, -3).replace(/^[a-zA-Z0-9_-]*\r?\n/, '');
          return (
            <pre
              key={idx}
              className="overflow-x-auto rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-3 font-mono-code text-[12.5px] leading-relaxed text-[var(--text-primary)]"
            >
              {inner}
            </pre>
          );
        }
        const trimmed = seg.trim();
        if (!trimmed) return null;
        return (
          <div key={idx} className="whitespace-pre-wrap">
            {renderInlineMarkdown(trimmed)}
          </div>
        );
      })}
    </div>
  );
}

interface AgentTurnBlockProps {
  turn: AgentTurn;
  isLiveTurn: boolean;
  isSpectator: boolean;
  comments: SideComment[];
  commentingAnchor: string | null;
  setCommentingAnchor: (id: string | null) => void;
  commentText: string;
  setCommentText: (text: string) => void;
  onSendSideComment: (anchorId: string, text: string, emoji?: string) => Promise<boolean>;
}

export function AgentTurnBlock({
  turn,
  isLiveTurn,
  isSpectator,
  comments,
  commentingAnchor,
  setCommentingAnchor,
  commentText,
  setCommentText,
  onSendSideComment,
}: AgentTurnBlockProps) {
  const [expanded, setExpanded] = useState(isLiveTurn);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!lightboxSrc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxSrc(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxSrc]);

  // Auto-collapse when a live turn finishes; expand while running
  useEffect(() => {
    setExpanded(isLiveTurn);
  }, [isLiveTurn]);

  useEffect(() => {
    if (!isLiveTurn) return;
    const id = setInterval(() => setNowTs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isLiveTurn]);

  const toolSteps = turn.steps.filter((s) => s.kind === 'tool');
  const durationMs = isLiveTurn
    ? Math.max(1000, nowTs - turn.startedAt)
    : Math.max(1000, turn.endedAt - turn.startedAt);
  const finalText = turn.assistantTexts
    .map((t) => t.delta)
    .join('')
    .trim();
  const hasStepsOrLive = turn.steps.length > 0 || isLiveTurn;

  const userAnchorId = turn.userMessage?.id ?? turn.id;
  const assistantAnchorId = turn.assistantTexts[0]?.messageId ?? `${turn.id}-ans`;
  const userComments = comments.filter((c) => c.anchorId === userAnchorId);
  const assistantComments = comments.filter((c) => c.anchorId === assistantAnchorId);

  const handleCopy = () => {
    if (!finalText) return;
    void navigator.clipboard.writeText(finalText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="space-y-3">
      {/* 1. User prompt bubble */}
      {turn.userMessage && (() => {
        const imageAttachments = (turn.userMessage.attachments ?? []).filter(isSafeImageDataUrl);
        return (
        <div className="group space-y-1">
          <div className="flex justify-end">
            <div className="max-w-[85%] space-y-2 rounded-2xl bg-[var(--bg-elevated)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--text-primary)]">
              {imageAttachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {imageAttachments.map((src, idx) => (
                    <button
                      key={`${turn.userMessage!.id}-att-${idx}`}
                      type="button"
                      onClick={() => setLightboxSrc(src)}
                      className="group/img relative overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] transition-colors hover:border-[var(--accent)]"
                      title="Нажмите, чтобы увеличить"
                    >
                      <img
                        src={src}
                        alt={`Вложение ${idx + 1}`}
                        className="max-h-48 max-w-[240px] object-contain"
                      />
                    </button>
                  ))}
                </div>
              )}
              {turn.userMessage.text && (
                <div className="whitespace-pre-wrap">{turn.userMessage.text}</div>
              )}
            </div>
          </div>
          {userComments.length > 0 && (
            <div className="space-y-1 border-l border-[var(--border-strong)] pl-3">
              {userComments.map((c) => (
                <div
                  key={c.id}
                  className="flex items-baseline gap-2 text-[13px] text-[var(--text-secondary)]"
                >
                  <span className="font-medium" style={{ color: c.authorColor }}>
                    {c.authorHandle.split('#')[0]}
                  </span>
                  {c.emoji && <span>{c.emoji}</span>}
                  {c.text && <span className="text-[var(--text-primary)]">{c.text}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        );
      })()}

      {/* 2. Collapsible Work Summary Block (Orca-style) */}
      {hasStepsOrLive && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:text-[var(--text-primary)]"
          >
            {isLiveTurn && <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />}
            <span>
              {isLiveTurn ? 'Работает' : 'Работал'} {formatDuration(durationMs)}
              {toolSteps.length > 0 && ` · ${pluralizeActions(toolSteps.length)}`}
            </span>
            {turn.steps.length > 0 &&
              (expanded ? (
                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              ))}
          </button>

          {expanded && turn.steps.length > 0 && (
            <div className="ml-1.5 space-y-1 border-l border-[var(--border-hairline)] pl-4">
              {turn.steps.map((step) => {
                if (step.kind === 'thinking') {
                  return (
                    <details key={step.event.id} className="text-[13px] text-[var(--text-secondary)]">
                      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-1.5 py-1 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
                        <Brain className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <span>Рассуждения</span>
                      </summary>
                      <pre className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-3 font-mono-code text-[13px] leading-relaxed text-[var(--text-muted)]">
                        {step.event.delta}
                      </pre>
                    </details>
                  );
                }

                if (step.kind === 'question_resolved') {
                  const qev = step.event;
                  const statusLabel =
                    qev.answerSummary ??
                    (qev.status === 'approved_always'
                      ? 'Разрешено всегда'
                      : qev.status === 'approved'
                        ? 'Разрешено'
                        : qev.status === 'rejected'
                          ? 'Отклонено'
                          : qev.status === 'cancelled'
                            ? 'Отменено'
                            : 'Отвечено');
                  return (
                    <div
                      key={qev.id}
                      className="flex items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] text-[var(--text-secondary)]"
                    >
                      {qev.kind === 'permission' ? (
                        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      ) : (
                        <HelpCircle className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                      )}
                      <span className="truncate">
                        {qev.question ? `${qev.question} → ` : ''}
                        <span className="font-medium text-[var(--text-primary)]">{statusLabel}</span>
                      </span>
                    </div>
                  );
                }

                const { event: ev, result } = step;
                const desc = describeToolStep(ev.name, ev.inputSummary);
                const hasOutput = Boolean(result?.outputSnippet?.trim());

                return (
                  <details key={ev.id} className="text-[13px]">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-md px-1.5 py-1 transition-colors duration-150 hover:bg-[var(--bg-hover)]">
                      <div className="flex min-w-0 items-center gap-2" title={ev.inputSummary || ev.name}>
                        {ev.status === 'running' ? (
                          <RefreshCw className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                        ) : ev.status === 'error' ? (
                          <X className="h-3.5 w-3.5 shrink-0 text-[var(--sem-del)]" />
                        ) : desc.icon === 'read' ? (
                          <Eye className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : desc.icon === 'search' ? (
                          <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : desc.icon === 'shell' ? (
                          <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : (
                          <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                        {desc.label && (
                          <span className="shrink-0 text-[13px] font-medium text-[var(--text-primary)]">
                            {desc.label}
                          </span>
                        )}
                        {desc.detail && (
                          <span className="min-w-0 truncate font-mono-code text-[12.5px] text-[var(--text-secondary)]">
                            {desc.detail}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-2 tabular text-[13px] text-[var(--text-muted)]">
                        {result?.exitCode !== undefined ? (
                          <span
                            className={
                              result.exitCode === 0
                                ? 'text-[var(--text-muted)]'
                                : 'font-medium text-[var(--sem-del)]'
                            }
                          >
                            код {result.exitCode}
                          </span>
                        ) : ev.status === 'done' ? (
                          <Check className="h-3.5 w-3.5 text-[var(--sem-add)]" />
                        ) : null}
                      </div>
                    </summary>
                    {hasOutput && (
                      <pre className="mt-1.5 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-[var(--border-hairline)] bg-[var(--bg-rail)] p-3 font-mono-code text-[13px] leading-relaxed text-[var(--text-secondary)]">
                        {result!.outputSnippet}
                      </pre>
                    )}
                  </details>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 3. Final Assistant Answer — ALWAYS rendered AFTER all tool steps */}
      {finalText && (
        <div className="group space-y-2">
          <SimpleMarkdown text={finalText} />

          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              title="Копировать ответ"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[var(--sem-add)]" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Скопировано' : 'Копировать'}</span>
            </button>

            {isSpectator && (
              <div className="flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                {QUICK_EMOJIS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => void onSendSideComment(assistantAnchorId, '', em)}
                    className="rounded px-1.5 py-0.5 text-[13px] hover:bg-[var(--bg-elevated)]"
                  >
                    {em}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setCommentingAnchor(
                      commentingAnchor === assistantAnchorId ? null : assistantAnchorId,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[13px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <MessageSquarePlus className="h-3.5 w-3.5" />
                  Коммент
                </button>
              </div>
            )}
          </div>

          {assistantComments.length > 0 && (
            <div className="space-y-1 border-l border-[var(--border-strong)] pl-3">
              {assistantComments.map((c) => (
                <div
                  key={c.id}
                  className="flex items-baseline gap-2 text-[13px] text-[var(--text-secondary)]"
                >
                  <span className="font-medium" style={{ color: c.authorColor }}>
                    {c.authorHandle.split('#')[0]}
                  </span>
                  {c.emoji && <span>{c.emoji}</span>}
                  {c.text && <span className="text-[var(--text-primary)]">{c.text}</span>}
                </div>
              ))}
            </div>
          )}

          {commentingAnchor === assistantAnchorId && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!commentText.trim()) return;
                void onSendSideComment(assistantAnchorId, commentText.trim()).then((sent) => {
                  if (!sent) return;
                  setCommentText('');
                  setCommentingAnchor(null);
                });
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Заметка для друга (агент не увидит)..."
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="submit"
                className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)]"
              >
                Отправить
              </button>
            </form>
          )}
        </div>
      )}
      {lightboxSrc && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Просмотр изображения"
          onClick={() => setLightboxSrc(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 backdrop-blur-[2px]"
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            aria-label="Закрыть просмотр"
            className="absolute top-4 right-4 rounded-full bg-[var(--bg-elevated)] p-2 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxSrc}
            alt="Увеличенное вложение"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[90vw] rounded-lg border border-[var(--border-strong)] object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
