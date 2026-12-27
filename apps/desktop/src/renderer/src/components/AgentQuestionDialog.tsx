import { useEffect, useMemo, useState } from 'react';
import { Check, HelpCircle, ShieldAlert, Sparkles, X } from 'lucide-react';
import type { AgentEvent, AgentQuestionField } from '@partyvibe/shared';

type QuestionEvent = Extract<AgentEvent, { type: 'question' }>;

export interface QuestionReplyPayload {
  requestId: string;
  kind: 'question' | 'permission';
  decision?: 'once' | 'always' | 'reject';
  answer?: Record<string, string | number | boolean | string[]>;
  answerSummary?: string;
  replyText?: string;
  cancelled?: boolean;
}

interface AgentQuestionDialogProps {
  questions: QuestionEvent[];
  isSpectator: boolean;
  onReply: (opts: QuestionReplyPayload) => Promise<void>;
}

const RECOMMENDED_RE = /\s*\((?:recommended|рекомендуется)\)\s*/i;

function parseRecommendedLabel(label: string): { text: string; recommended: boolean } {
  if (!RECOMMENDED_RE.test(label)) {
    return { text: label, recommended: false };
  }
  return {
    text: label.replace(RECOMMENDED_RE, ' ').replace(/\s+/g, ' ').trim(),
    recommended: true,
  };
}

function normalizeFields(current: QuestionEvent): AgentQuestionField[] {
  if (current.fields && current.fields.length > 0) {
    return current.fields;
  }
  const options = current.options ?? [];
  return [
    {
      key: 'answer',
      title: current.question,
      type: current.multiple ? 'multiselect' : options.length > 0 ? 'select' : 'string',
      required: true,
      ...(options.length > 0 ? { options } : {}),
      allowCustom: current.allowCustom ?? true,
    },
  ];
}

export function AgentQuestionDialog({
  questions,
  isSpectator,
  onReply,
}: AgentQuestionDialogProps) {
  const current = questions[0];
  const fields = useMemo(() => (current ? normalizeFields(current) : []), [current]);

  const [selectedByKey, setSelectedByKey] = useState<Record<string, string[]>>({});
  const [customByKey, setCustomByKey] = useState<Record<string, string>>({});
  const [boolByKey, setBoolByKey] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setSelectedByKey({});
    setCustomByKey({});
    setBoolByKey({});
    setSubmitting(false);
  }, [current?.requestId]);

  if (!current) return null;

  const isPermission = current.kind === 'permission';
  const isMultiField = !isPermission && fields.length > 1;

  const toggleOption = (field: AgentQuestionField, val: string) => {
    const isMulti = field.type === 'multiselect';
    setSelectedByKey((prev) => {
      const curr = prev[field.key] ?? [];
      if (isMulti) {
        return {
          ...prev,
          [field.key]: curr.includes(val) ? curr.filter((x) => x !== val) : [...curr, val],
        };
      }
      return { ...prev, [field.key]: [val] };
    });
    if (!isMulti) {
      setCustomByKey((prev) => ({ ...prev, [field.key]: '' }));
    }
  };

  const getFieldValue = (
    field: AgentQuestionField,
  ): string | number | boolean | string[] | undefined => {
    if (field.type === 'boolean') {
      return boolByKey[field.key];
    }
    const trimmedCustom = (customByKey[field.key] ?? '').trim();
    if (field.type === 'number') {
      if (!trimmedCustom) return undefined;
      const n = Number(trimmedCustom);
      return Number.isFinite(n) ? n : undefined;
    }
    const sel = selectedByKey[field.key] ?? [];
    if (field.type === 'multiselect') {
      const combined = [...sel, ...(trimmedCustom ? [trimmedCustom] : [])];
      return combined.length > 0 ? combined : undefined;
    }
    if (field.options && field.options.length > 0) {
      return trimmedCustom || sel[0] || undefined;
    }
    return trimmedCustom || undefined;
  };

  const hasRequiredAnswers = isPermission
    ? true
    : fields.every((field) => {
        const val = getFieldValue(field);
        if (field.required === false) return true;
        if (val === undefined) return false;
        if (Array.isArray(val)) return val.length > 0;
        if (typeof val === 'string') return val.trim().length > 0;
        return true;
      });

  const hasAnyAnswer = isPermission
    ? true
    : fields.some((field) => getFieldValue(field) !== undefined);

  const canSubmit = !submitting && hasRequiredAnswers && hasAnyAnswer;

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
    if (isSpectator || !canSubmit) return;
    const answer: Record<string, string | number | boolean | string[]> = {};
    const summaryParts: string[] = [];
    const replyLines: string[] = [];

    fields.forEach((field, idx) => {
      const val = getFieldValue(field);
      if (val === undefined) return;
      answer[field.key] = val;
      const formatted = Array.isArray(val)
        ? val.join(', ')
        : typeof val === 'boolean'
          ? val
            ? 'Да'
            : 'Нет'
          : String(val);
      const label = field.title || field.description || field.key;
      if (fields.length === 1) {
        summaryParts.push(formatted);
        replyLines.push(formatted);
      } else {
        summaryParts.push(`${idx + 1}. ${formatted}`);
        replyLines.push(`${idx + 1}. ${label}: ${formatted}`);
      }
    });

    if (Object.keys(answer).length === 0) return;

    setSubmitting(true);
    try {
      await onReply({
        requestId: current.requestId,
        kind: 'question',
        answer,
        answerSummary: summaryParts.join(' · '),
        replyText: replyLines.join('\n'),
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
    const isTypingInput =
      e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      void handleCancel();
      return;
    }
    if (!isTypingInput && !isPermission && fields.length === 1 && /^[1-9]$/.test(e.key)) {
      const field = fields[0]!;
      const opt = field.options?.[Number(e.key) - 1];
      if (opt) {
        e.preventDefault();
        toggleOption(field, opt.value ?? opt.label);
      }
      return;
    }
    if (
      e.key === 'Enter' &&
      !isPermission &&
      canSubmit &&
      ((!isMultiField && !e.shiftKey) || e.metaKey || e.ctrlKey)
    ) {
      e.preventDefault();
      void handleSubmitQuestion();
    }
  };

  const card = (
    <div
      role={isSpectator ? 'region' : 'dialog'}
      aria-modal={!isSpectator || undefined}
      aria-label={current.header ?? (isPermission ? 'Запрос разрешения' : 'Вопрос агента')}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className={
        isSpectator
          ? 'mx-auto max-w-[70ch] space-y-2 rounded-xl border border-[var(--accent)]/50 bg-[var(--bg-elevated)] p-3 shadow-lg focus:outline-none'
          : 'flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--accent)]/50 bg-[var(--bg-elevated)] shadow-2xl focus:outline-none'
      }
    >
      {/* Header */}
      <div
        className={`flex items-start justify-between gap-2 ${
          isSpectator ? '' : 'border-b border-[var(--border-hairline)] px-4 py-3'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isPermission ? (
            <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--sem-warn)]" />
          ) : (
            <HelpCircle className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
            {current.header ||
              (isPermission
                ? 'Запрос разрешения'
                : isMultiField
                  ? `Вопросы агента (${fields.length})`
                  : 'Вопрос агента')}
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
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Body */}
      <div
        className={
          isSpectator
            ? 'space-y-2'
            : 'flex-1 space-y-4 overflow-y-auto px-4 py-3.5'
        }
      >
        {(isPermission || !isMultiField) && (
          <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--text-primary)]">
            {current.question}
          </p>
        )}

        {current.resources && current.resources.length > 0 && (
          <div className="max-h-24 space-y-0.5 overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono-code text-[11.5px] text-[var(--text-secondary)]">
            {current.resources.map((res, i) => (
              <div key={i} className="truncate" title={res}>
                {res}
              </div>
            ))}
          </div>
        )}

        {!isPermission &&
          fields.map((field, fieldIdx) => {
            const options = field.options ?? [];
            const selected = selectedByKey[field.key] ?? [];
            const customVal = customByKey[field.key] ?? '';
            const boolVal = boolByKey[field.key];
            const showFieldHeading = isMultiField || Boolean(field.description);

            return (
              <div
                key={field.key}
                className={
                  isMultiField
                    ? 'space-y-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50 p-3'
                    : 'space-y-2'
                }
              >
                {showFieldHeading && (
                  <div className="space-y-0.5">
                    {isMultiField && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                        <span className="font-mono-code text-[11.5px] text-[var(--accent)]">
                          {fieldIdx + 1}.
                        </span>
                        <span>{field.title || field.key}</span>
                        {field.type === 'multiselect' && (
                          <span className="rounded bg-[var(--bg-rail)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-muted)]">
                            можно несколько
                          </span>
                        )}
                      </div>
                    )}
                    {field.description && field.description !== field.title && (
                      <p className="whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">
                        {field.description}
                      </p>
                    )}
                  </div>
                )}

                {field.type === 'boolean' && (
                  <div className="flex gap-2">
                    {[
                      { label: 'Да', value: true },
                      { label: 'Нет', value: false },
                    ].map((choice) => {
                      const active = boolVal === choice.value;
                      return (
                        <button
                          key={choice.label}
                          type="button"
                          disabled={isSpectator || submitting}
                          onClick={() =>
                            setBoolByKey((prev) => ({ ...prev, [field.key]: choice.value }))
                          }
                          className={`flex-1 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium transition-colors ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                          } disabled:opacity-60`}
                        >
                          {choice.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {field.type !== 'boolean' && options.length > 0 && (
                  <div className="space-y-1.5">
                    {options.map((opt, idx) => {
                      const val = opt.value ?? opt.label;
                      const isSelected = selected.includes(val);
                      const { text: cleanLabel, recommended } = parseRecommendedLabel(opt.label);
                      return (
                        <button
                          key={`${val}-${idx}`}
                          type="button"
                          disabled={isSpectator || submitting}
                          onClick={() => toggleOption(field, val)}
                          className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
                              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                          } disabled:opacity-60`}
                        >
                          <span
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border font-mono-code text-[10px] ${
                              field.type === 'multiselect' ? 'rounded' : 'rounded-full'
                            } ${
                              isSelected
                                ? 'border-[var(--accent)] bg-[var(--accent)]/15'
                                : 'border-[var(--border-strong)]'
                            }`}
                          >
                            {isSelected ? (
                              <Check className="h-3 w-3 text-[var(--accent)]" />
                            ) : !isMultiField ? (
                              idx + 1
                            ) : null}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-[var(--text-primary)]">
                                {cleanLabel}
                              </span>
                              {recommended && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                                  <Sparkles className="h-2.5 w-2.5" />
                                  Рекомендуется
                                </span>
                              )}
                            </span>
                            {opt.description && (
                              <span className="mt-0.5 block text-[11.5px] text-[var(--text-muted)]">
                                {opt.description}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {!isSpectator &&
                  field.type !== 'boolean' &&
                  (field.allowCustom || options.length === 0) && (
                    <input
                      type={field.type === 'number' ? 'number' : 'text'}
                      value={customVal}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setCustomByKey((prev) => ({ ...prev, [field.key]: nextVal }));
                        if (nextVal.trim() && field.type === 'select') {
                          setSelectedByKey((prev) => ({ ...prev, [field.key]: [] }));
                        }
                      }}
                      placeholder={
                        options.length > 0
                          ? 'Другое (введите свой вариант)...'
                          : field.type === 'number'
                            ? 'Введите число...'
                            : 'Введите ответ...'
                      }
                      className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  )}
              </div>
            );
          })}
      </div>

      {/* Footer */}
      {!isSpectator && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-4 py-2.5">
          <span className="text-[11px] text-[var(--text-muted)]">
            {isPermission
              ? 'Esc — отклонить'
              : isMultiField
                ? 'Ctrl+Enter — отправить · Esc — отменить'
                : '1–9 выбор · Enter — отправить · Esc — отменить'}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {isPermission ? (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePermission('reject')}
                  className="rounded-md border border-[var(--border-strong)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Отклонить
                </button>
                {current.allowAlways && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePermission('always')}
                    className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    Разрешить всегда
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handlePermission('once')}
                  className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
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
                  className="rounded-md px-3 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Отменить
                </button>
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => void handleSubmitQuestion()}
                  className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
                >
                  {isMultiField ? 'Отправить ответы' : 'Ответить'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );

  if (isSpectator) {
    return (
      <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/95 px-4 py-2.5">
        {card}
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          void handleCancel();
        }
      }}
    >
      {card}
    </div>
  );
}
