import { useEffect, useState } from 'react';
import { Check, HelpCircle, ShieldAlert, X } from 'lucide-react';
import type { AgentEvent } from '@partyvibe/shared';

type QuestionEvent = Extract<AgentEvent, { type: 'question' }>;

interface AgentQuestionDialogProps {
  questions: QuestionEvent[];
  isSpectator: boolean;
  onReply: (opts: {
    requestId: string;
    kind: 'question' | 'permission';
    decision?: 'once' | 'always' | 'reject';
    answer?: Record<string, string | number | boolean | string[]>;
    answerSummary?: string;
    cancelled?: boolean;
  }) => Promise<void>;
}

export function AgentQuestionDialog({
  questions,
  isSpectator,
  onReply,
}: AgentQuestionDialogProps) {
  const current = questions[0];
  const [selected, setSelected] = useState<string[]>([]);
  const [customText, setCustomText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSelected([]);
    setCustomText('');
    setSubmitting(false);
  }, [current?.requestId]);

  if (!current) return null;

  const isPermission = current.kind === 'permission';
  const options = current.options ?? [];
  const multiple = Boolean(current.multiple);
  const firstFieldKey = current.fields?.[0]?.key ?? 'answer';

  const toggleOption = (val: string) => {
    if (multiple) {
      setSelected((prev) =>
        prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
      );
    } else {
      setSelected([val]);
    }
  };

  const handlePermission = async (decision: 'once' | 'always' | 'reject') => {
    if (isSpectator || submitting) return;
    setSubmitting(true);
    try {
      await onReply({
        requestId: current.requestId,
        kind: 'permission',
        decision,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitQuestion = async () => {
    if (isSpectator || submitting) return;
    const trimmedCustom = customText.trim();
    const value: string | string[] = multiple
      ? [...selected, ...(trimmedCustom ? [trimmedCustom] : [])]
      : trimmedCustom || selected[0] || '';
    const isEmpty = Array.isArray(value) ? value.length === 0 : !value;
    if (isEmpty) return;

    const summary = Array.isArray(value) ? value.join(', ') : value;
    setSubmitting(true);
    try {
      await onReply({
        requestId: current.requestId,
        kind: 'question',
        answer: { [firstFieldKey]: value },
        answerSummary: summary,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (isSpectator || submitting) return;
    setSubmitting(true);
    try {
      await onReply({
        requestId: current.requestId,
        kind: current.kind,
        ...(isPermission ? { decision: 'reject' as const } : { cancelled: true }),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (isSpectator || submitting) return;
    const isTypingInput = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void handleCancel();
      return;
    }
    if (!isTypingInput && !isPermission && /^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1;
      const opt = options[idx];
      if (opt) {
        e.preventDefault();
        toggleOption(opt.value ?? opt.label);
      }
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !isPermission) {
      e.preventDefault();
      void handleSubmitQuestion();
    }
  };

  return (
    <div
      role="region"
      aria-label={current.header ?? (isPermission ? 'Запрос разрешения' : 'Вопрос агента')}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/95 px-4 py-2.5 focus:outline-none"
    >
      <div className="mx-auto max-w-[70ch] space-y-2 rounded-xl border border-[var(--accent)]/50 bg-[var(--bg-elevated)] p-3 shadow-lg">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {isPermission ? (
              <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--sem-warn)]" />
            ) : (
              <HelpCircle className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            )}
            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
              {current.header || (isPermission ? 'Запрос разрешения' : 'Вопрос агента')}
            </span>
            {questions.length > 1 && (
              <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                1 из {questions.length}
              </span>
            )}
          </div>
          {isSpectator ? (
            <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
              Ожидает ответа владельца
            </span>
          ) : (
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleCancel()}
              title="Отменить (Esc)"
              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
          {current.question}
        </p>

        {current.resources && current.resources.length > 0 && (
          <div className="max-h-20 space-y-0.5 overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-code text-[11.5px] text-[var(--text-secondary)]">
            {current.resources.map((res, i) => (
              <div key={i} className="truncate" title={res}>
                {res}
              </div>
            ))}
          </div>
        )}

        {!isPermission && options.length > 0 && (
          <div className="space-y-1">
            {options.map((opt, idx) => {
              const val = opt.value ?? opt.label;
              const isSelected = selected.includes(val);
              return (
                <button
                  key={`${val}-${idx}`}
                  type="button"
                  disabled={isSpectator || submitting}
                  onClick={() => toggleOption(val)}
                  className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[12.5px] transition-colors ${
                    isSelected
                      ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  } disabled:opacity-60`}
                >
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[var(--border-strong)] font-mono-code text-[10px]">
                    {isSelected ? <Check className="h-3 w-3 text-[var(--accent)]" /> : idx + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-[var(--text-primary)]">{opt.label}</span>
                    {opt.description && (
                      <span className="block text-[11.5px] text-[var(--text-muted)]">
                        {opt.description}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {!isPermission && !isSpectator && (current.allowCustom || options.length === 0) && (
          <input
            type="text"
            value={customText}
            onChange={(e) => setCustomText(e.target.value)}
            placeholder={options.length > 0 ? 'Или введите свой ответ...' : 'Введите ответ...'}
            className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
          />
        )}

        {!isSpectator && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {isPermission ? (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePermission('reject')}
                  className="rounded-md border border-[var(--border-strong)] px-3 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Отклонить
                </button>
                {current.allowAlways && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePermission('always')}
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    Разрешить всегда
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePermission('once')}
                  className="rounded-md bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
                >
                  Разрешить один раз
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleCancel()}
                  className="rounded-md px-3 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Отменить
                </button>
                <button
                  type="button"
                  disabled={submitting || (selected.length === 0 && !customText.trim())}
                  onClick={() => void handleSubmitQuestion()}
                  className="rounded-md bg-[var(--accent)] px-3 py-1 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
                >
                  Ответить
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
