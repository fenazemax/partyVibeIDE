import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Lock,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { AgentType, DetectedAgent } from '@partyvibe/shared';
import type { EffortLevel } from '../store/adeStore';
import { ProviderIcon } from './ProviderIcon';

export const DEFAULT_MODELS: Array<{ id: string; label: string }> = [
  { id: '', label: 'Модель: по умолчанию' },
];

export const EFFORT_LEVELS: Array<{ id: EffortLevel; short: string; label: string }> = [
  { id: 'low', short: 'Low', label: 'Low' },
  { id: 'medium', short: 'Med', label: 'Medium' },
  { id: 'high', short: 'High', label: 'High' },
  { id: 'xhigh', short: 'XHigh', label: 'XHigh' },
];

export interface ModelFamily {
  baseId: string;
  label: string;
  variants: Partial<Record<EffortLevel, string>>;
  directId?: string;
}

export function groupModelsIntoFamilies(
  models: Array<{ id: string; label: string }>,
): ModelFamily[] {
  const families: ModelFamily[] = [];
  const byBase = new Map<string, ModelFamily>();
  for (const m of models) {
    if (!m.id) {
      families.push({ baseId: '', label: m.label, variants: {}, directId: '' });
      continue;
    }
    const idMatch = m.id.match(/^(.+)-(low|medium|high|xhigh)$/i);
    if (idMatch) {
      const baseId = idMatch[1]!;
      const eff = idMatch[2]!.toLowerCase() as EffortLevel;
      const cleanLabel =
        m.label.replace(/\s*\((Low|Medium|High|XHigh)\)\s*$/i, '').trim() || baseId;
      let fam = byBase.get(baseId);
      if (!fam) {
        fam = { baseId, label: cleanLabel, variants: {} };
        byBase.set(baseId, fam);
        families.push(fam);
      }
      fam.variants[eff] = m.id;
    } else {
      families.push({ baseId: m.id, label: m.label, variants: {}, directId: m.id });
    }
  }
  return families;
}

export function resolveModelForFamily(fam: ModelFamily, effort: EffortLevel): string {
  if (fam.directId !== undefined) return fam.directId;
  if (fam.variants[effort]) return fam.variants[effort]!;
  return (
    fam.variants.medium ??
    fam.variants.high ??
    fam.variants.low ??
    fam.variants.xhigh ??
    fam.baseId
  );
}

const PROVIDER_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  codex: 'Codex',
  claude: 'Claude',
  agy: 'Antigravity',
  kimi: 'Kimi',
  cursor: 'Cursor',
  gemini: 'Gemini',
};

function providerLabel(agent: DetectedAgent): string {
  return PROVIDER_LABELS[agent.type] ?? agent.label;
}

interface ProviderModelPopoverProps {
  agents: DetectedAgent[];
  selectedAgent: AgentType;
  selectedModel: string;
  selectedEffort: EffortLevel;
  isRunning: boolean;
  modelsByAgent: Partial<Record<AgentType, Array<{ id: string; label: string }>>>;
  loadingModels: boolean;
  modelError: string;
  onLoadModels: (agent: AgentType, forceRefresh?: boolean) => void;
  onCommitSelection: (agent: AgentType, model: string, effort?: EffortLevel) => void;
  onChangeEffort: (effort: EffortLevel, resolvedModel?: string) => void;
}

export function ProviderModelPopover({
  agents,
  selectedAgent,
  selectedModel,
  selectedEffort,
  isRunning,
  modelsByAgent,
  loadingModels,
  modelError,
  onLoadModels,
  onCommitSelection,
  onChangeEffort,
}: ProviderModelPopoverProps) {
  const [open, setOpen] = useState(false);
  const [previewAgent, setPreviewAgent] = useState<AgentType>(selectedAgent);
  const [previewEffort, setPreviewEffort] = useState<EffortLevel>(selectedEffort);
  const [search, setSearch] = useState('');
  const [customOpen, setCustomOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState('');
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onLoadModelsRef = useRef(onLoadModels);
  onLoadModelsRef.current = onLoadModels;
  const [pos, setPos] = useState<{ left: number; bottom: number; width: number } | null>(null);

  const chatProviders = useMemo(
    () => agents.filter((a) => a.type !== 'pty'),
    [agents],
  );

  const updatePos = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(340, Math.max(300, window.innerWidth - 16));
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    const bottom = Math.max(12, window.innerHeight - rect.top + 8);
    setPos({ left, bottom, width });
  }, []);

  useEffect(() => {
    if (!open) return;
    setPreviewAgent(selectedAgent);
    setPreviewEffort(selectedEffort);
    setSearch('');
    setCustomOpen(false);
    setCustomDraft(selectedModel);
    updatePos();
    onLoadModelsRef.current(selectedAgent, true);
    requestAnimationFrame(() => searchInputRef.current?.focus());

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popoverRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', updatePos);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, selectedAgent, selectedEffort, selectedModel, updatePos]);

  const activeAgentInfo = agents.find((a) => a.type === selectedAgent);
  const activeModels = modelsByAgent[selectedAgent] ?? DEFAULT_MODELS;
  const activeFamilies = useMemo(
    () =>
      selectedAgent === 'opencode'
        ? activeModels.map(({ id, label }) => ({ baseId: id, directId: id, label, variants: {} }))
        : groupModelsIntoFamilies(activeModels),
    [selectedAgent, activeModels],
  );
  const activeFamily =
    activeFamilies.find(
      (f) =>
        f.directId === selectedModel ||
        f.baseId === selectedModel ||
        Object.values(f.variants).includes(selectedModel),
    ) ?? null;
  const isSelectedModelMissing = Boolean(
    selectedModel && activeModels.length > 1 && !activeFamily,
  );

  const previewModels = modelsByAgent[previewAgent] ?? DEFAULT_MODELS;
  const previewFamilies = useMemo(
    () =>
      previewAgent === 'opencode'
        ? previewModels.map(({ id, label }) => ({ baseId: id, directId: id, label, variants: {} }))
        : groupModelsIntoFamilies(previewModels),
    [previewAgent, previewModels],
  );

  const filteredFamilies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return previewFamilies;
    return previewFamilies.filter(
      (f) =>
        f.label.toLowerCase().includes(q) ||
        f.baseId.toLowerCase().includes(q) ||
        Object.values(f.variants).some((v) => v?.toLowerCase().includes(q)),
    );
  }, [previewFamilies, search]);

  const isPreviewDifferentProvider = previewAgent !== selectedAgent;
  const providerSwitchBlocked = isRunning && isPreviewDifferentProvider;

  const handleSelectProviderTab = (agent: AgentType) => {
    setPreviewAgent(agent);
    setCustomOpen(false);
    setCustomDraft(agent === selectedAgent ? selectedModel : '');
    onLoadModels(agent, true);
  };

  const handleSelectFamily = (fam: ModelFamily) => {
    if (providerSwitchBlocked) return;
    const effortToUse = isPreviewDifferentProvider ? previewEffort : selectedEffort;
    const resolved = resolveModelForFamily(fam, effortToUse);
    onCommitSelection(
      previewAgent,
      resolved,
      previewAgent !== 'opencode' ? effortToUse : undefined,
    );
    setOpen(false);
  };

  const handleApplyCustom = () => {
    if (providerSwitchBlocked) return;
    const trimmed = customDraft.trim();
    onCommitSelection(
      previewAgent,
      trimmed,
      previewAgent !== 'opencode' ? previewEffort : undefined,
    );
    setOpen(false);
  };

  const handleSelectEffort = (level: EffortLevel) => {
    setPreviewEffort(level);
    if (!isPreviewDifferentProvider) {
      const resolved =
        activeFamily && activeFamily.directId === undefined
          ? resolveModelForFamily(activeFamily, level)
          : undefined;
      onChangeEffort(level, resolved);
    }
  };

  const triggerProviderLabel = activeAgentInfo
    ? providerLabel(activeAgentInfo)
    : !agents.length
      ? 'Поиск…'
      : PROVIDER_LABELS[selectedAgent] ?? selectedAgent;

  const triggerModelLabel = selectedModel
    ? activeFamily?.label ?? selectedModel
    : 'По умолчанию';

  const activeEffortShort =
    EFFORT_LEVELS.find((e) => e.id === selectedEffort)?.short ?? 'Med';

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={!agents.length}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Провайдер ${triggerProviderLabel}, модель ${triggerModelLabel}${selectedAgent !== 'opencode' ? `, усилие ${activeEffortShort}` : ''}`}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex max-w-[260px] items-center gap-1.5 rounded-md border px-2 py-1 text-[12.5px] transition-colors duration-150 disabled:opacity-40 ${
          open
            ? 'border-[var(--accent)] bg-[var(--bg-canvas)] text-[var(--text-primary)]'
            : isSelectedModelMissing
              ? 'border-[var(--sem-warn)]/70 bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--sem-warn)]'
              : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]'
        }`}
        title={
          isSelectedModelMissing
            ? `${triggerProviderLabel} · Модель «${selectedModel}» не найдена в актуальном списке провайдера`
            : `${triggerProviderLabel} · ${selectedModel || 'По умолчанию'}${selectedAgent !== 'opencode' ? ` · ${activeEffortShort}` : ''}`
        }
      >
        <ProviderIcon provider={selectedAgent} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
        <span
          className={`min-w-0 truncate ${
            isSelectedModelMissing ? 'text-[var(--sem-warn)]' : 'text-[var(--text-secondary)]'
          }`}
        >
          {triggerModelLabel}
        </span>
        {isSelectedModelMissing && (
          <AlertTriangle
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 text-[var(--sem-warn)]"
          />
        )}
        {selectedAgent !== 'opencode' && (
          <span className="shrink-0 rounded bg-[var(--bg-elevated)] px-1 py-0.2 font-mono-code text-[10.5px] text-[var(--text-muted)]">
            {activeEffortShort}
          </span>
        )}
        <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Провайдер, модель и уровень рассуждения"
            style={{ left: pos.left, bottom: pos.bottom, width: pos.width }}
            className="fixed z-50 flex max-h-[min(460px,calc(100vh-80px))] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] text-[12.5px] text-[var(--text-primary)] shadow-2xl"
          >
            {/* Provider switcher row */}
            <div className="border-b border-[var(--border-hairline)] p-2">
              <div
                role="tablist"
                aria-label="Провайдеры"
                className="flex flex-wrap items-center gap-1"
              >
                {chatProviders.map((agent) => {
                  const label = providerLabel(agent);
                  const isPreview = previewAgent === agent.type;
                  const isCurrent = selectedAgent === agent.type;
                  return (
                    <button
                      key={agent.type}
                      type="button"
                      role="tab"
                      aria-selected={isPreview}
                      aria-label={`${label}${agent.available ? '' : ' (не найден в PATH)'}`}
                      onClick={() => handleSelectProviderTab(agent.type)}
                      title={`${label}${agent.available ? '' : ' (не найден в PATH)'}`}
                      className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] ${
                        isPreview
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] ring-1 ring-[var(--accent)]/60'
                          : isCurrent
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                      } ${!agent.available ? 'opacity-45' : ''}`}
                    >
                      <ProviderIcon provider={agent.type} className="h-[18px] w-[18px] shrink-0" />
                      {isCurrent && (
                        <span
                          aria-hidden="true"
                          className="absolute right-1 bottom-1 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {providerSwitchBlocked && (
                <div className="mt-2 flex items-center gap-1.5 rounded-md bg-[var(--sem-warn)]/12 px-2 py-1 text-[11.5px] text-[var(--sem-warn)]">
                  <Lock className="h-3 w-3 shrink-0" />
                  <span>Смена провайдера заблокирована, пока агент выполняет задачу</span>
                </div>
              )}
              {!providerSwitchBlocked && isPreviewDifferentProvider && (
                <div className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                  Предпросмотр моделей — выбери модель ниже, чтобы переключиться на{' '}
                  <b>{agents.find((a) => a.type === previewAgent)?.label ?? previewAgent}</b>
                </div>
              )}
            </div>

            {/* Search + Refresh */}
            <div className="flex items-center gap-1.5 border-b border-[var(--border-hairline)] px-2.5 py-2">
              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <input
                ref={searchInputRef}
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск модели..."
                aria-label="Поиск модели"
                className="min-w-0 flex-1 bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => onLoadModels(previewAgent, true)}
                disabled={loadingModels}
                className="rounded p-1 text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                title="Обновить список моделей у провайдера"
                aria-label="Обновить список моделей"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loadingModels ? 'animate-spin text-[var(--accent)]' : ''}`}
                />
              </button>
            </div>

            {/* Model list */}
            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {!isPreviewDifferentProvider && isSelectedModelMissing && (
                <div className="mb-1.5 flex items-start justify-between gap-2 rounded-md bg-[var(--sem-warn)]/12 px-2 py-1.5 text-[11.5px] text-[var(--sem-warn)]">
                  <div className="flex min-w-0 items-start gap-1.5">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="min-w-0 break-words">
                      Модель <span className="font-mono-code">{selectedModel}</span> не найдена у провайдера
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onCommitSelection(selectedAgent, '');
                      setOpen(false);
                    }}
                    className="shrink-0 rounded bg-[var(--sem-warn)]/20 px-1.5 py-0.5 text-[11px] font-medium hover:bg-[var(--sem-warn)]/30"
                  >
                    По умолчанию
                  </button>
                </div>
              )}

              {modelError && (
                <div className="mb-1 rounded-md bg-[var(--sem-warn)]/10 px-2 py-1 text-[11.5px] text-[var(--sem-warn)]">
                  {modelError}
                </div>
              )}

              {loadingModels && previewModels.length <= 1 && (
                <div className="mb-1 px-2 py-1 text-[11.5px] text-[var(--text-muted)]">
                  Загрузка актуальных моделей…
                </div>
              )}

              {filteredFamilies.length === 0 ? (
                <div className="px-2.5 py-4 text-center text-[12px] text-[var(--text-muted)]">
                  {loadingModels ? 'Загрузка моделей…' : 'Модели не найдены'}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {filteredFamilies.map((fam) => {
                    const isSelected =
                      !isPreviewDifferentProvider &&
                      (fam.directId === selectedModel ||
                        fam.baseId === selectedModel ||
                        Object.values(fam.variants).includes(selectedModel));
                    return (
                      <button
                        key={fam.baseId || 'default'}
                        type="button"
                        disabled={providerSwitchBlocked}
                        onClick={() => handleSelectFamily(fam)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-100 disabled:cursor-not-allowed disabled:opacity-45 ${
                          isSelected
                            ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <span className="min-w-0 truncate">{fam.label}</span>
                        {isSelected && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Custom model section */}
              <div className="mt-1 border-t border-[var(--border-hairline)] pt-1">
                {!customOpen ? (
                  <button
                    type="button"
                    disabled={providerSwitchBlocked}
                    onClick={() => setCustomOpen(true)}
                    className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-[12px] text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Terminal className="h-3.5 w-3.5 shrink-0" />
                    <span>Своя модель…</span>
                  </button>
                ) : (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleApplyCustom();
                    }}
                    className="flex items-center gap-1.5 px-1 py-1"
                  >
                    <input
                      type="text"
                      value={customDraft}
                      onChange={(e) => setCustomDraft(e.target.value)}
                      placeholder="model-id"
                      autoFocus
                      disabled={providerSwitchBlocked}
                      className="min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-45"
                    />
                    <button
                      type="submit"
                      disabled={providerSwitchBlocked}
                      className="shrink-0 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-45"
                    >
                      OK
                    </button>
                  </form>
                )}
              </div>
            </div>

            {/* Reasoning / Effort footer */}
            {previewAgent !== 'opencode' && (
              <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-2.5 py-2">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    Reasoning
                  </span>
                  {isPreviewDifferentProvider && (
                    <span>применится при выборе модели</span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {EFFORT_LEVELS.map((lvl) => {
                    const active =
                      (isPreviewDifferentProvider ? previewEffort : selectedEffort) === lvl.id;
                    return (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => handleSelectEffort(lvl.id)}
                        className={`rounded-md py-1 text-center font-mono-code text-[11.5px] font-medium transition-colors duration-100 ${
                          active
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {lvl.short}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
