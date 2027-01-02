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

export interface PopoverModelOption {
  id: string;
  label: string;
  contextWindow?: number;
  efforts?: string[];
  defaultEffort?: string;
}

export const DEFAULT_MODELS: PopoverModelOption[] = [
  { id: '', label: 'Модель: по умолчанию' },
];

const EFFORT_SHORT_LABELS: Record<string, string> = {
  none: 'None',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};

export function formatEffortShort(id: string): string {
  const key = id.trim().toLowerCase();
  if (!key) return '';
  return EFFORT_SHORT_LABELS[key] ?? (key.charAt(0).toUpperCase() + key.slice(1));
}

export interface ModelFamily {
  baseId: string;
  label: string;
  efforts: string[];
  defaultEffort?: string;
  variants: Record<string, string>;
  directId?: string;
}

function appendUniqueEffort(list: string[], effort: string) {
  const clean = effort.trim();
  if (clean && !list.includes(clean)) {
    list.push(clean);
  }
}

export function groupModelsIntoFamilies(
  models: PopoverModelOption[],
): ModelFamily[] {
  const families: ModelFamily[] = [];
  const byBase = new Map<string, ModelFamily>();

  const ensureFamily = (baseId: string, label: string): ModelFamily => {
    let fam = byBase.get(baseId);
    if (!fam) {
      fam = { baseId, label, efforts: [], variants: {} };
      byBase.set(baseId, fam);
      families.push(fam);
    }
    return fam;
  };

  for (const m of models) {
    if (!m.id) {
      families.push({ baseId: '', label: m.label, efforts: [], variants: {}, directId: '' });
      continue;
    }

    // OpenCode variant syntax: provider/model#variant
    const hashIdx = m.id.indexOf('#');
    if (hashIdx > 0 && hashIdx < m.id.length - 1) {
      const baseId = m.id.slice(0, hashIdx);
      const variantId = m.id.slice(hashIdx + 1);
      const fam = ensureFamily(baseId, baseId);
      fam.variants[variantId] = m.id;
      appendUniqueEffort(fam.efforts, variantId);
      continue;
    }

    // Agy suffix syntax: model-(low|medium|high|xhigh|max)
    const idMatch = m.id.match(/^(.+)-(low|medium|high|xhigh|max)$/i);
    if (idMatch) {
      const baseId = idMatch[1]!;
      const eff = idMatch[2]!.toLowerCase();
      const cleanLabel =
        m.label.replace(/\s*\((Low|Medium|High|XHigh|Max)\)\s*$/i, '').trim() || baseId;
      const fam = ensureFamily(baseId, cleanLabel);
      fam.variants[eff] = m.id;
      appendUniqueEffort(fam.efforts, eff);
      continue;
    }

    const fam = ensureFamily(m.id, m.label);
    fam.label = m.label;
    fam.directId = m.id;
    if (m.efforts) {
      for (const eff of m.efforts) {
        appendUniqueEffort(fam.efforts, eff);
      }
    }
    if (m.defaultEffort && fam.efforts.includes(m.defaultEffort)) {
      fam.defaultEffort = m.defaultEffort;
    }
  }
  return families;
}

export function resolveEffortForFamily(
  fam: ModelFamily | null | undefined,
  currentEffort: EffortLevel,
): EffortLevel {
  if (!fam || fam.efforts.length === 0) return '';
  if (currentEffort && fam.efforts.includes(currentEffort)) return currentEffort;
  if (fam.defaultEffort && fam.efforts.includes(fam.defaultEffort)) return fam.defaultEffort;
  return fam.efforts[0]!;
}

export function resolveModelForFamily(fam: ModelFamily, effort: EffortLevel): string {
  const validEffort = resolveEffortForFamily(fam, effort);
  if (validEffort && fam.variants[validEffort]) {
    return fam.variants[validEffort]!;
  }
  if (fam.directId !== undefined) return fam.directId;
  return (validEffort && fam.variants[validEffort]) || fam.baseId;
}

const PROVIDER_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  codex: 'Codex',
  claude: 'Claude',
  agy: 'Antigravity',
  kimi: 'Kimi',
  grok: 'Grok',
  gemini: 'Gemini',
};

function providerLabel(agent: DetectedAgent): string {
  return PROVIDER_LABELS[agent.type] ?? agent.label;
}

export type ModelErrorsByAgent = Partial<Record<AgentType, string>>;
export type ModelLoadingByAgent = Partial<Record<AgentType, boolean>>;

export function getAgentModelError(
  errorsByAgent: ModelErrorsByAgent,
  agent: AgentType,
): string {
  return errorsByAgent[agent] ?? '';
}

export function setAgentModelError(
  errorsByAgent: ModelErrorsByAgent,
  agent: AgentType,
  error: string,
): ModelErrorsByAgent {
  if (!error) {
    if (!(agent in errorsByAgent)) return errorsByAgent;
    const next = { ...errorsByAgent };
    delete next[agent];
    return next;
  }
  if (errorsByAgent[agent] === error) return errorsByAgent;
  return { ...errorsByAgent, [agent]: error };
}

export function getAgentLoadingModels(
  loadingByAgent: ModelLoadingByAgent,
  agent: AgentType,
): boolean {
  return Boolean(loadingByAgent[agent]);
}

export function setAgentLoadingModels(
  loadingByAgent: ModelLoadingByAgent,
  agent: AgentType,
  loading: boolean,
): ModelLoadingByAgent {
  if (!loading) {
    if (!loadingByAgent[agent]) return loadingByAgent;
    const next = { ...loadingByAgent };
    delete next[agent];
    return next;
  }
  if (loadingByAgent[agent]) return loadingByAgent;
  return { ...loadingByAgent, [agent]: true };
}

interface ProviderModelPopoverProps {
  agents: DetectedAgent[];
  selectedAgent: AgentType;
  selectedModel: string;
  selectedEffort: EffortLevel;
  isRunning: boolean;
  modelsByAgent: Partial<Record<AgentType, PopoverModelOption[]>>;
  loadingModelsByAgent: ModelLoadingByAgent;
  modelErrorByAgent: ModelErrorsByAgent;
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
  loadingModelsByAgent,
  modelErrorByAgent,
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
    () => groupModelsIntoFamilies(activeModels),
    [activeModels],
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
  const loadingModels = getAgentLoadingModels(loadingModelsByAgent, previewAgent);
  const modelError = getAgentModelError(modelErrorByAgent, previewAgent);
  const previewFamilies = useMemo(
    () => groupModelsIntoFamilies(previewModels),
    [previewModels],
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
    const rawEffort = isPreviewDifferentProvider ? previewEffort : selectedEffort;
    const validEffort = resolveEffortForFamily(fam, rawEffort);
    const resolved = resolveModelForFamily(fam, validEffort);
    onCommitSelection(previewAgent, resolved, validEffort);
    setOpen(false);
  };

  const handleApplyCustom = () => {
    if (providerSwitchBlocked) return;
    const trimmed = customDraft.trim();
    const matched = previewFamilies.find(
      (f) =>
        f.directId === trimmed ||
        f.baseId === trimmed ||
        Object.values(f.variants).includes(trimmed),
    );
    const validEffort = matched ? resolveEffortForFamily(matched, previewEffort) : '';
    onCommitSelection(previewAgent, trimmed, validEffort);
    setOpen(false);
  };

  const handleSelectEffort = (level: EffortLevel) => {
    setPreviewEffort(level);
    if (!isPreviewDifferentProvider) {
      const resolved =
        activeFamily && Object.keys(activeFamily.variants).length > 0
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

  const activeValidEffort = useMemo(() => {
    if (!activeFamily || activeFamily.efforts.length === 0) return '';
    // If model ID encodes a specific variant (e.g. provider/model#high or model-high), reflect it directly
    for (const [eff, variantModelId] of Object.entries(activeFamily.variants)) {
      if (variantModelId === selectedModel) return eff;
    }
    return resolveEffortForFamily(activeFamily, selectedEffort);
  }, [activeFamily, selectedModel, selectedEffort]);

  const activeEffortShort = activeValidEffort ? formatEffortShort(activeValidEffort) : '';

  const footerEfforts = !isPreviewDifferentProvider && activeFamily ? activeFamily.efforts : [];

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={!agents.length}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Провайдер ${triggerProviderLabel}, модель ${triggerModelLabel}${activeEffortShort ? `, усилие ${activeEffortShort}` : ''}`}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex max-w-[260px] items-center gap-1.5 rounded-md border border-transparent bg-transparent px-1.5 py-1 text-[12.5px] transition-colors duration-150 disabled:opacity-40 ${
          open
            ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
            : isSelectedModelMissing
              ? 'text-[var(--sem-warn)] hover:bg-[var(--bg-hover)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
        }`}
        title={
          isSelectedModelMissing
            ? `${triggerProviderLabel} · Модель «${selectedModel}» не найдена в актуальном списке провайдера`
            : `${triggerProviderLabel} · ${selectedModel || 'По умолчанию'}${activeEffortShort ? ` · ${activeEffortShort}` : ''}`
        }
      >
        <ProviderIcon provider={selectedAgent} className="h-4 w-4 shrink-0 text-[var(--accent)]" />
        <span
          className={`min-w-0 truncate ${
            isSelectedModelMissing ? 'text-[var(--sem-warn)]' : ''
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
        {activeEffortShort && (
          <span className="shrink-0 text-[12px] text-[var(--text-muted)]">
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

            {/* Reasoning / Effort footer — strictly only fetched per-model efforts */}
            {footerEfforts.length > 0 && (
              <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-2.5 py-2">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                    Reasoning
                  </span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {footerEfforts.map((effId) => {
                    const active = activeValidEffort === effId;
                    return (
                      <button
                        key={effId}
                        type="button"
                        onClick={() => handleSelectEffort(effId)}
                        className={`min-w-[54px] flex-1 rounded-md px-2 py-1 text-center font-mono-code text-[11.5px] font-medium transition-colors duration-100 ${
                          active
                            ? 'bg-[var(--accent)] text-white'
                            : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {formatEffortShort(effId)}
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
