import { useEffect, useState } from 'react';
import { Check, FilePlus2, FileText, Minus, Palette, Sparkles, X } from 'lucide-react';
import type {
  UiSetupFilePlanEntry,
  UiSetupInspection,
  UiSetupPreference,
  UiSetupPreset,
  UiSetupProjectKind,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';

const PRESET_OPTIONS: Array<{
  id: UiSetupPreset;
  title: string;
  description: string;
}> = [
  {
    id: 'full',
    title: 'Полный набор',
    description:
      'DESIGN.md, scripts/ui-guardrails + тесты, baseline, блок в AGENTS.md, скиллы product-ui и design-review',
  },
  {
    id: 'minimal',
    title: 'Только дизайн-система',
    description: 'Стартовый DESIGN.md + блок правил в AGENTS.md без скриптов и CI',
  },
  {
    id: 'skip',
    title: 'Пропустить',
    description: 'Не добавлять UI-артефакты в этот проект',
  },
];

export function UiSetupModal() {
  const {
    uiSetupModalProject,
    closeUiSetupModal,
    setUiSetupMode,
    refreshDiffAndFiles,
    sendPrompt,
    setToast,
  } = useAdeStore();

  const [inspection, setInspection] = useState<UiSetupInspection | null>(null);
  const [loading, setLoading] = useState(false);
  const [projectKind, setProjectKind] = useState<UiSetupProjectKind>('ui');
  const [preset, setPreset] = useState<UiSetupPreset>('full');
  const [scanRoot, setScanRoot] = useState('src');
  const [includeWorkflow, setIncludeWorkflow] = useState(false);
  const [rememberChoice, setRememberChoice] = useState(false);
  const [plan, setPlan] = useState<UiSetupFilePlanEntry[]>([]);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!uiSetupModalProject) return;
    let cancelled = false;
    setLoading(true);
    setRememberChoice(false);
    void window.partyvibe
      .inspectProjectUiSetup(uiSetupModalProject.rootPath)
      .then((info) => {
        if (cancelled) return;
        setInspection(info);
        setProjectKind(info.detectedKind);
        setPreset(info.detectedKind === 'ui' ? 'full' : 'skip');
        setScanRoot(info.defaultScanRoot);
        setIncludeWorkflow(info.isGitHubRepo);
      })
      .catch((err) => {
        if (!cancelled) {
          setToast(formatUiError(err, { action: 'проверить проект для AI UI setup' }));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [uiSetupModalProject, setToast]);

  useEffect(() => {
    if (!uiSetupModalProject) return;
    if (preset === 'skip') {
      setPlan([]);
      return;
    }
    let cancelled = false;
    void window.partyvibe
      .planProjectUiSetup({
        projectRoot: uiSetupModalProject.rootPath,
        preset,
        scanRoot,
        includeWorkflow,
      })
      .then((entries) => {
        if (!cancelled) setPlan(entries);
      })
      .catch(() => {
        if (!cancelled) setPlan([]);
      });
    return () => {
      cancelled = true;
    };
  }, [uiSetupModalProject, preset, scanRoot, includeWorkflow]);

  useEffect(() => {
    if (!uiSetupModalProject) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applying) {
        e.preventDefault();
        closeUiSetupModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [uiSetupModalProject, applying, closeUiSetupModal]);

  if (!uiSetupModalProject) return null;

  const handleSelectProjectKind = (kind: UiSetupProjectKind) => {
    setProjectKind(kind);
    setPreset(kind === 'ui' ? 'full' : 'skip');
  };

  const persistPreferenceIfChecked = async () => {
    if (!rememberChoice) return;
    const pref: UiSetupPreference =
      preset === 'full' ? 'full' : preset === 'minimal' ? 'minimal' : 'off';
    await setUiSetupMode(pref);
  };

  const handleApply = async (refineWithAgent = false) => {
    setApplying(true);
    try {
      await persistPreferenceIfChecked();
      if (preset === 'skip') {
        closeUiSetupModal();
        if (rememberChoice) {
          setToast('Запомнили выбор: AI UI setup отключён (можно вернуть в Настройках)');
        }
        return;
      }

      const result = await window.partyvibe.applyProjectUiSetup({
        projectRoot: uiSetupModalProject.rootPath,
        preset,
        scanRoot,
        includeWorkflow,
      });

      closeUiSetupModal();
      void refreshDiffAndFiles();

      if (result.alreadyConfigured) {
        setToast('AI UI setup: проект уже настроен, изменений нет');
      } else {
        const parts: string[] = [];
        if (result.created.length > 0) parts.push(`создано: ${result.created.length}`);
        if (result.updated.length > 0) parts.push(`дополнено: ${result.updated.length}`);
        if (result.skipped.length > 0) parts.push(`пропущено: ${result.skipped.length}`);
        setToast(`AI UI setup применён (${parts.join(', ')})`);
      }

      if (refineWithAgent) {
        await sendPrompt(
          'Прочитай существующие стили, CSS-токены и компоненты проекта, и уточни DESIGN.md реальными токенами, типографикой и правилами этого проекта. Затем проверь `node scripts/ui-guardrails.mjs` (если есть).',
        );
      }
    } catch (err) {
      setToast(formatUiError(err, { action: 'применить AI UI setup' }));
    } finally {
      setApplying(false);
    }
  };

  const willChangeCount = plan.filter((p) => p.action !== 'skip').length;
  const allAlreadyConfigured = preset !== 'skip' && plan.length > 0 && willChangeCount === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !applying) closeUiSetupModal();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI UI setup"
        className="flex max-h-[88vh] w-full max-w-[540px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-hairline)] px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <Palette className="h-4 w-4 shrink-0 text-[var(--accent)]" />
            <h2 className="truncate text-[14px] font-semibold">
              AI UI setup · {uiSetupModalProject.name}
            </h2>
            {inspection?.detectedStack && (
              <span className="shrink-0 rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-1.5 py-0.5 font-mono-code text-[11px] text-[var(--text-muted)]">
                {inspection.detectedStack}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={closeUiSetupModal}
            disabled={applying}
            aria-label="Закрыть"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {/* Project profile switch */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[12px] font-medium text-[var(--text-secondary)]">
              Тип проекта
            </span>
            <div
              role="radiogroup"
              aria-label="Тип проекта"
              className="inline-flex rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={projectKind === 'ui'}
                onClick={() => handleSelectProjectKind('ui')}
                className={`h-6 rounded px-2.5 text-[12px] font-medium transition-colors duration-150 ${
                  projectKind === 'ui'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Веб / Desktop UI
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={projectKind === 'non_ui'}
                onClick={() => handleSelectProjectKind('non_ui')}
                className={`h-6 rounded px-2.5 text-[12px] font-medium transition-colors duration-150 ${
                  projectKind === 'non_ui'
                    ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                Без UI (CLI / Backend)
              </button>
            </div>
          </div>

          {/* Preset selector */}
          <div role="radiogroup" aria-label="Набор UI-артефактов" className="flex flex-col gap-2">
            {PRESET_OPTIONS.map((opt) => {
              const active = preset === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setPreset(opt.id)}
                  className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors duration-150 ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--bg-canvas)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50 hover:border-[var(--border-strong)]'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]'
                        : 'border-[var(--border-strong)]'
                    }`}
                  >
                    {active && <Check className="h-2.5 w-2.5" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-[var(--text-primary)]">
                      {opt.title}
                    </div>
                    <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                      {opt.description}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Extra options for Full preset */}
          {preset === 'full' && (
            <div className="flex flex-col gap-2.5 border-t border-[var(--border-hairline)] pt-3">
              <div className="flex items-center justify-between gap-3">
                <label
                  htmlFor="ui-setup-scan-root"
                  className="text-[12px] font-medium text-[var(--text-secondary)]"
                >
                  Папка UI (scanRoot)
                </label>
                <input
                  id="ui-setup-scan-root"
                  type="text"
                  value={scanRoot}
                  onChange={(e) => setScanRoot(e.target.value)}
                  placeholder="src"
                  className="h-7 w-56 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={includeWorkflow}
                  onChange={(e) => setIncludeWorkflow(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
                />
                <span>
                  Добавить GitHub Actions workflow (`.github/workflows/ui-guardrails.yml`)
                </span>
              </label>
            </div>
          )}

          {/* Dry-run preview */}
          {preset !== 'skip' && (
            <div className="flex flex-col gap-1.5 border-t border-[var(--border-hairline)] pt-3">
              <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)]">
                <span>
                  {loading
                    ? 'Анализ проекта…'
                    : allAlreadyConfigured
                      ? 'Проект уже настроен (повторный запуск безопасен)'
                      : `Изменения (${willChangeCount} из ${plan.length})`}
                </span>
                {inspection && inspection.extractedCssTokensCount > 0 && (
                  <span className="font-mono-code text-[var(--sem-add)]">
                    токены CSS: {inspection.extractedCssTokensCount}
                  </span>
                )}
              </div>
              <div className="max-h-36 divide-y divide-[var(--border-hairline)] overflow-y-auto rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5">
                {plan.map((item) => (
                  <div
                    key={item.relPath}
                    className="flex items-center justify-between gap-2 py-1.5 text-[11px]"
                  >
                    <span className="flex min-w-0 items-center gap-1.5 font-mono-code text-[var(--text-primary)]">
                      {item.action === 'create' ? (
                        <FilePlus2 className="h-3 w-3 shrink-0 text-[var(--sem-add)]" />
                      ) : item.action === 'append' ? (
                        <FileText className="h-3 w-3 shrink-0 text-[var(--sem-warn)]" />
                      ) : (
                        <Minus className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                      )}
                      <span className="truncate">{item.relPath}</span>
                    </span>
                    <span
                      className={`shrink-0 ${
                        item.action === 'create'
                          ? 'text-[var(--sem-add)]'
                          : item.action === 'append'
                            ? 'text-[var(--sem-warn)]'
                            : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {item.action === 'create'
                        ? 'создастся'
                        : item.action === 'append'
                          ? 'дополнится'
                          : 'пропустится'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Remember choice */}
          <label className="flex cursor-pointer items-center gap-2 border-t border-[var(--border-hairline)] pt-3 text-[12px] text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={rememberChoice}
              onChange={(e) => setRememberChoice(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[var(--accent)]"
            />
            <span>Запомнить выбор и больше не спрашивать для новых проектов</span>
          </label>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-hairline)] bg-[var(--bg-rail)] px-4 py-3">
          {preset !== 'skip' ? (
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApply(true)}
              className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              title="Применить шаблоны и попросить агента заполнить DESIGN.md по реальным стилям проекта"
            >
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>Уточнить агентом</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={closeUiSetupModal}
              className="inline-flex h-7 items-center rounded-md px-3 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              Отмена
            </button>
            <button
              type="button"
              disabled={applying}
              onClick={() => void handleApply(false)}
              className="inline-flex h-7 items-center rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              {preset === 'skip'
                ? 'Пропустить'
                : allAlreadyConfigured
                  ? 'Готово'
                  : 'Применить'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
