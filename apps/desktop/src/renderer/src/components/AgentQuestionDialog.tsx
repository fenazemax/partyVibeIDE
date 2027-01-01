import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, HelpCircle, ShieldAlert, Sparkles, X } from 'lucide-react';
import type { AgentEvent, AgentQuestionField, QuestionOptionVote } from '@partyvibe/shared';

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
  votes?: QuestionOptionVote[];
  myUserId?: string;
  onVote?: (opts: {
    requestId: string;
    fieldKey: string;
    optionValue: string;
    multiple?: boolean;
  }) => void;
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
  votes = [],
  myUserId,
  onVote,
  onReply,
}: AgentQuestionDialogProps) {
  const current = questions[0];
  const fields = useMemo(() => (current ? normalizeFields(current) : []), [current]);

  const [activeStep, setActiveStep] = useState(0);
  const [selectedByKey, setSelectedByKey] = useState<Record<string, string[]>>({});
  const [customByKey, setCustomByKey] = useState<Record<string, string>>({});
  const [boolByKey, setBoolByKey] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  const currentRequestId = current?.requestId;

  useEffect(() => {
    setActiveStep(0);
    setSelectedByKey({});
    setCustomByKey({});
    setBoolByKey({});
    setSubmitting(false);
    if (currentRequestId && !isSpectator) {
      queueMicrotask(() => cardRef.current?.focus());
    }
  }, [currentRequestId, isSpectator]);

  if (!current) return null;

  const isPermission = current.kind === 'permission';
  const isMultiField = !isPermission && fields.length > 1;
  const safeStep = Math.min(activeStep, Math.max(0, fields.length - 1));
  const activeField = fields[safeStep];

  const getFieldValue = (
    field: AgentQuestionField,
    overrides?: {
      selected?: Record<string, string[]>;
      custom?: Record<string, string>;
      bool?: Record<string, boolean>;
    },
  ): string | number | boolean | string[] | undefined => {
    const selMap = overrides?.selected ?? selectedByKey;
    const custMap = overrides?.custom ?? customByKey;
    const bMap = overrides?.bool ?? boolByKey;

    if (field.type === 'boolean') {
      return bMap[field.key];
    }
    const trimmedCustom = (custMap[field.key] ?? '').trim();
    if (field.type === 'number') {
      if (!trimmedCustom) return undefined;
      const n = Number(trimmedCustom);
      return Number.isFinite(n) ? n : undefined;
    }
    const sel = selMap[field.key] ?? [];
    if (field.type === 'multiselect') {
      const combined = [...sel, ...(trimmedCustom ? [trimmedCustom] : [])];
      return combined.length > 0 ? combined : undefined;
    }
    if (field.options && field.options.length > 0) {
      return trimmedCustom || sel[0] || undefined;
    }
    return trimmedCustom || undefined;
  };

  const isFieldAnswered = (
    field: AgentQuestionField,
    overrides?: {
      selected?: Record<string, string[]>;
      custom?: Record<string, string>;
      bool?: Record<string, boolean>;
    },
  ): boolean => {
    const val = getFieldValue(field, overrides);
    if (val === undefined) return false;
    if (Array.isArray(val)) return val.length > 0;
    if (typeof val === 'string') return val.trim().length > 0;
    return true;
  };

  const advanceToNextUnanswered = (
    fromStep: number,
    overrides?: {
      selected?: Record<string, string[]>;
      custom?: Record<string, string>;
      bool?: Record<string, boolean>;
    },
  ) => {
    if (!isMultiField) return;
    for (let i = fromStep + 1; i < fields.length; i++) {
      if (!isFieldAnswered(fields[i]!, overrides)) {
        setActiveStep(i);
        return;
      }
    }
    if (fromStep + 1 < fields.length) {
      setActiveStep(fromStep + 1);
    }
  };

  const toggleOption = (field: AgentQuestionField, val: string) => {
    const isMulti = field.type === 'multiselect';
    const curr = selectedByKey[field.key] ?? [];
    const nextSel: Record<string, string[]> = {
      ...selectedByKey,
      [field.key]: isMulti
        ? curr.includes(val)
          ? curr.filter((x) => x !== val)
          : [...curr, val]
        : [val],
    };
    const nextCustom = isMulti ? customByKey : { ...customByKey, [field.key]: '' };
    setSelectedByKey(nextSel);
    if (!isMulti) {
      setCustomByKey(nextCustom);
      advanceToNextUnanswered(safeStep, { selected: nextSel, custom: nextCustom });
    }
  };

  const selectBoolean = (field: AgentQuestionField, value: boolean) => {
    const nextBool = { ...boolByKey, [field.key]: value };
    setBoolByKey(nextBool);
    advanceToNextUnanswered(safeStep, { bool: nextBool });
  };

  const hasRequiredAnswers = isPermission
    ? true
    : fields.every((field) => {
        if (field.required === false) return true;
        return isFieldAnswered(field);
      });

  const hasAnyAnswer = isPermission
    ? true
    : fields.some((field) => isFieldAnswered(field));

  const canSubmit = !submitting && hasRequiredAnswers && hasAnyAnswer;
  const answeredCount = isPermission ? 0 : fields.filter((f) => isFieldAnswered(f)).length;
  const isLastStep = !isMultiField || safeStep === fields.length - 1;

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
    if (!isTypingInput && !isPermission && activeField && /^[1-9]$/.test(e.key)) {
      const opt = activeField.options?.[Number(e.key) - 1];
      if (opt) {
        e.preventDefault();
        toggleOption(activeField, opt.value ?? opt.label);
      }
      return;
    }
    if (!isTypingInput && isMultiField && e.key === 'ArrowLeft' && safeStep > 0) {
      e.preventDefault();
      setActiveStep((s) => Math.max(0, s - 1));
      return;
    }
    if (!isTypingInput && isMultiField && e.key === 'ArrowRight' && safeStep < fields.length - 1) {
      e.preventDefault();
      setActiveStep((s) => Math.min(fields.length - 1, s + 1));
      return;
    }
    if (e.key === 'Enter' && !isPermission && !e.shiftKey) {
      if (e.metaKey || e.ctrlKey) {
        if (canSubmit) {
          e.preventDefault();
          void handleSubmitQuestion();
        }
        return;
      }
      if (!isLastStep && activeField && isFieldAnswered(activeField)) {
        e.preventDefault();
        advanceToNextUnanswered(safeStep);
        return;
      }
      if (isLastStep && canSubmit) {
        e.preventDefault();
        void handleSubmitQuestion();
      }
    }
  };

  const renderField = (field: AgentQuestionField) => {
    const options = field.options ?? [];
    const selected = selectedByKey[field.key] ?? [];
    const customVal = customByKey[field.key] ?? '';
    const boolVal = boolByKey[field.key];

    return (
      <div key={field.key} className="space-y-2.5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-1.5 text-[13.5px] font-medium leading-snug text-[var(--text-primary)]">
            {isMultiField && (
              <span className="font-mono-code text-[12px] text-[var(--accent)]">
                {safeStep + 1}.
              </span>
            )}
            <span className="whitespace-pre-wrap">{field.title || current.question}</span>
            {field.type === 'multiselect' && (
              <span className="rounded bg-[var(--bg-rail)] px-1.5 py-0.5 text-[10.5px] font-normal text-[var(--text-muted)]">
                можно несколько
              </span>
            )}
          </div>
          {field.description && field.description !== field.title && (
            <p className="whitespace-pre-wrap text-[12px] text-[var(--text-secondary)]">
              {field.description}
            </p>
          )}
        </div>

        {field.type === 'boolean' && (
          <div className="flex gap-2">
            {[
              { label: 'Да', value: true },
              { label: 'Нет', value: false },
            ].map((choice) => {
              const active = boolVal === choice.value;
              const optVal = String(choice.value);
              const optVotes = votes.filter(
                (v) => v.fieldKey === field.key && v.optionValue === optVal,
              );
              const iVoted = Boolean(myUserId && optVotes.some((v) => v.userId === myUserId));
              const canSpectatorVote = isSpectator && Boolean(onVote);
              return (
                <button
                  key={choice.label}
                  type="button"
                  disabled={(isSpectator && !canSpectatorVote) || submitting}
                  onClick={() => {
                    if (isSpectator) {
                      onVote?.({
                        requestId: current.requestId,
                        fieldKey: field.key,
                        optionValue: optVal,
                        multiple: false,
                      });
                    } else {
                      selectBoolean(field, choice.value);
                    }
                  }}
                  className={`flex flex-1 items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[12.5px] font-medium transition-colors ${
                    active || iVoted
                      ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  } disabled:opacity-60`}
                >
                  <span>{choice.label}</span>
                  {optVotes.length > 0 && (
                    <span
                      className="inline-flex items-center gap-1"
                      title={`Проголосовали: ${optVotes.map((v) => v.handle.split('#')[0]).join(', ')}`}
                    >
                      <span className="flex -space-x-1">
                        {optVotes.slice(0, 4).map((v) => (
                          <span
                            key={v.userId}
                            className="h-2.5 w-2.5 rounded-full ring-1 ring-[var(--bg-elevated)]"
                            style={{ backgroundColor: v.avatarColor }}
                          />
                        ))}
                      </span>
                      <span className="tabular text-[11px] text-[var(--text-muted)]">
                        {optVotes.length}
                      </span>
                    </span>
                  )}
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
              const optVotes = votes.filter(
                (v) => v.fieldKey === field.key && v.optionValue === val,
              );
              const iVoted = Boolean(myUserId && optVotes.some((v) => v.userId === myUserId));
              const canSpectatorVote = isSpectator && Boolean(onVote);
              return (
                <button
                  key={`${val}-${idx}`}
                  type="button"
                  disabled={(isSpectator && !canSpectatorVote) || submitting}
                  onClick={() => {
                    if (isSpectator) {
                      onVote?.({
                        requestId: current.requestId,
                        fieldKey: field.key,
                        optionValue: val,
                        multiple: field.type === 'multiselect',
                      });
                    } else {
                      toggleOption(field, val);
                    }
                  }}
                  className={`flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-[12.5px] transition-colors ${
                    isSelected || iVoted
                      ? 'border-[var(--accent)] bg-[var(--accent)]/12 text-[var(--text-primary)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  } disabled:opacity-60`}
                >
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border font-mono-code text-[10px] ${
                      field.type === 'multiselect' ? 'rounded' : 'rounded-full'
                    } ${
                      isSelected || iVoted
                        ? 'border-[var(--accent)] bg-[var(--accent)]/15'
                        : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {isSelected || iVoted ? <Check className="h-3 w-3 text-[var(--accent)]" /> : idx + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-[var(--text-primary)]">{cleanLabel}</span>
                        {recommended && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--accent)]/15 px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                            <Sparkles className="h-2.5 w-2.5" />
                            Рекомендуется
                          </span>
                        )}
                      </span>
                      {optVotes.length > 0 && (
                        <span
                          className="inline-flex shrink-0 items-center gap-1"
                          title={`Голоса друзей: ${optVotes.map((v) => v.handle.split('#')[0]).join(', ')}`}
                        >
                          <span className="flex -space-x-1">
                            {optVotes.slice(0, 4).map((v) => (
                              <span
                                key={v.userId}
                                className="h-2.5 w-2.5 rounded-full ring-1 ring-[var(--bg-elevated)]"
                                style={{ backgroundColor: v.avatarColor }}
                              />
                            ))}
                          </span>
                          <span className="tabular text-[11px] text-[var(--text-muted)]">
                            {optVotes.length}
                          </span>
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
  };

  const card = (
    <div
      ref={cardRef}
      role="region"
      aria-label={current.header ?? (isPermission ? 'Запрос разрешения' : 'Вопрос агента')}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="mx-auto flex max-h-[52vh] w-full max-w-[70ch] flex-col overflow-hidden rounded-xl border border-[var(--accent)]/50 bg-[var(--bg-elevated)] shadow-lg focus:outline-none"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {isPermission ? (
            <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--sem-warn)]" />
          ) : (
            <HelpCircle className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          )}
          <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
            {current.header ||
              (isPermission
                ? 'Запрос разрешения'
                : isMultiField
                  ? `Вопрос ${safeStep + 1} из ${fields.length}`
                  : 'Вопрос агента')}
          </span>
          {isMultiField && (
            <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
              {answeredCount}/{fields.length}
            </span>
          )}
          {questions.length > 1 && (
            <span className="rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
              запрос 1/{questions.length}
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
            title="Отменить и вернуться к чату (Esc)"
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Multi-question step pills (Orca-style) */}
      {isMultiField && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/40 px-4 py-1.5">
          {fields.map((field, idx) => {
            const answered = isFieldAnswered(field);
            const active = idx === safeStep;
            return (
              <button
                key={field.key}
                type="button"
                onClick={() => setActiveStep(idx)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-[11.5px] font-medium transition-colors ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent)]/15 text-[var(--text-primary)]'
                    : answered
                      ? 'border-[var(--sem-add)]/40 bg-[var(--sem-add)]/10 text-[var(--text-primary)] hover:border-[var(--sem-add)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                {answered && <Check className="h-3 w-3 text-[var(--sem-add)]" />}
                <span>Вопрос {idx + 1}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Body */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {isPermission && (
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

        {!isPermission && activeField && renderField(activeField)}
      </div>

      {/* Footer */}
      {!isSpectator && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)]/60 px-4 py-2.5">
          <span className="text-[11px] text-[var(--text-muted)]">
            {isPermission
              ? 'Esc — отклонить'
              : isMultiField
                ? '1–9 выбор · ←/→ вопросы · Enter — далее/отправить · Esc — в чат'
                : '1–9 выбор · Enter — отправить · Esc — в чат'}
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
                  className="rounded-md px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                >
                  Отменить
                </button>
                {isMultiField && safeStep > 0 && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setActiveStep((s) => Math.max(0, s - 1))}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Назад</span>
                  </button>
                )}
                {isMultiField && !isLastStep && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setActiveStep((s) => Math.min(fields.length - 1, s + 1))}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-40"
                  >
                    <span>Далее</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                )}
                {(isLastStep || canSubmit) && (
                  <button
                    type="button"
                    disabled={!canSubmit}
                    onClick={() => void handleSubmitQuestion()}
                    className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
                  >
                    {isMultiField ? 'Отправить ответы' : 'Ответить'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="shrink-0 z-20 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4 py-3">
      {card}
    </div>
  );
}
