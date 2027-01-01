import { useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  Download,
  Loader2,
  Play,
  Power,
  Server,
  Trash2,
} from 'lucide-react';
import type {
  AutocompleteEngine,
  AutocompleteIdleTimeoutMinutes,
  AutocompleteModelId,
  AutocompleteModelStatus,
  AutocompleteRuntimeStatus,
  AutocompleteSettings,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';

const EXTERNAL_PRESETS = [
  {
    id: 'ollama',
    label: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen3:0.6b',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    model: 'qwen3.5-0.8b',
  },
] as const;

const IDLE_OPTIONS: Array<{ value: AutocompleteIdleTimeoutMinutes; label: string }> = [
  { value: 2, label: '2 мин' },
  { value: 5, label: '5 мин' },
  { value: 15, label: '15 мин' },
];

export function AutocompleteSettingsSection() {
  const setToast = useAdeStore((s) => s.setToast);
  const storeSettings = useAdeStore((s) => s.autocompleteSettings);
  const loadAutocompleteSettings = useAdeStore((s) => s.loadAutocompleteSettings);
  const updateAutocompleteSettings = useAdeStore((s) => s.updateAutocompleteSettings);

  const [settings, setSettings] = useState<AutocompleteSettings | null>(storeSettings);
  const [models, setModels] = useState<AutocompleteModelStatus[]>([]);
  const [status, setStatus] = useState<AutocompleteRuntimeStatus | null>(null);
  const [downloadingModel, setDownloadingModel] = useState<AutocompleteModelId | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<{
    target: 'runtime' | AutocompleteModelId;
    progress: number;
  } | null>(null);

  const [externalBaseUrl, setExternalBaseUrl] = useState(
    storeSettings?.externalBaseUrl ?? 'http://127.0.0.1:11434/v1',
  );
  const [externalModel, setExternalModel] = useState(
    storeSettings?.externalModel ?? 'qwen3:0.6b',
  );
  const [savingExternal, setSavingExternal] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ latencyMs: number; sample: string } | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([
      loadAutocompleteSettings(),
      window.partyvibe.autocompleteListModels(),
      window.partyvibe.autocompleteGetStatus(),
    ])
      .then(([s, m, st]) => {
        if (!active) return;
        setSettings(s);
        setModels(m);
        setStatus(st);
        setExternalBaseUrl(s.externalBaseUrl);
        setExternalModel(s.externalModel);
      })
      .catch(() => {});

    const offProgress = window.partyvibe.onAutocompleteDownloadProgress((ev) => {
      setDownloadProgress(ev);
    });
    const offStatus = window.partyvibe.onAutocompleteStatus((st) => {
      setStatus(st);
    });
    return () => {
      active = false;
      offProgress();
      offStatus();
    };
  }, [loadAutocompleteSettings]);

  const patchSettings = async (
    patch: Parameters<typeof updateAutocompleteSettings>[0],
  ) => {
    try {
      const next = await updateAutocompleteSettings(patch);
      setSettings(next);
      return next;
    } catch (err) {
      setToast(formatUiError(err, { action: 'сохранить настройки автокомплита' }));
      return null;
    }
  };

  const handleDownloadModel = async (id: AutocompleteModelId) => {
    if (downloadingModel) return;
    setDownloadingModel(id);
    setDownloadProgress({ target: id, progress: 0 });
    setTestError(null);
    try {
      const next = await window.partyvibe.autocompleteDownloadModel(id);
      setModels(next);
      const st = await window.partyvibe.autocompleteGetStatus();
      setStatus(st);
      await patchSettings({ modelId: id });
      setToast('Модель автокомплита загружена');
    } catch (err) {
      setToast(formatUiError(err, { action: 'скачать модель автокомплита' }));
    } finally {
      setDownloadingModel(null);
      setDownloadProgress(null);
    }
  };

  const handleDeleteModel = async (id: AutocompleteModelId) => {
    try {
      const next = await window.partyvibe.autocompleteDeleteModel(id);
      setModels(next);
      const st = await window.partyvibe.autocompleteGetStatus();
      setStatus(st);
      setToast('Модель удалена с диска');
    } catch (err) {
      setToast(formatUiError(err, { action: 'удалить модель автокомплита' }));
    }
  };

  const handleUnload = async () => {
    try {
      const st = await window.partyvibe.autocompleteUnload();
      setStatus(st);
    } catch (err) {
      setToast(formatUiError(err, { action: 'выгрузить модель из памяти' }));
    }
  };

  const handleSaveExternal = async () => {
    setSavingExternal(true);
    setTestError(null);
    try {
      const next = await patchSettings({
        externalBaseUrl,
        externalModel,
      });
      if (next) {
        setToast('Настройки локального сервера сохранены');
      }
    } finally {
      setSavingExternal(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestError(null);
    setTestResult(null);
    try {
      const res = await window.partyvibe.autocompleteTest();
      setTestResult({ latencyMs: res.latencyMs, sample: res.sample });
      const st = await window.partyvibe.autocompleteGetStatus();
      setStatus(st);
    } catch (err) {
      setTestError(formatUiError(err, { action: 'проверить автокомплит' }));
    } finally {
      setTesting(false);
    }
  };

  if (!settings) {
    return (
      <div className="flex items-center gap-2 py-8 text-[13px] text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Загрузка настроек автокомплита…</span>
      </div>
    );
  }

  const activeModel = models.find((m) => m.id === settings.modelId);
  const statusLabel =
    status?.state === 'ready'
      ? 'Активна в памяти'
      : status?.state === 'starting'
        ? 'Загружается…'
        : status?.state === 'error'
          ? 'Ошибка запуска'
          : 'Выгружена (0 МБ RAM)';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
          Локальный автокомплит
        </h2>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
          Дописывает фразы в чате агента по Tab и предлагает следующий ответ после хода ИИ. 100% локально; пока выключено — 0% CPU и 0 МБ RAM.
        </p>
      </div>

      {/* Master opt-in & modes */}
      <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span className="space-y-0.5">
            <span className="block text-[13px] font-medium text-[var(--text-primary)]">
              Включить локальный автокомплит
            </span>
            <span className="block text-[12px] text-[var(--text-muted)]">
              Работает только в композере чата агента. Пропускает секреты и приватные токены.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => void patchSettings({ enabled: e.target.checked })}
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
        </label>

        <div className={`space-y-2.5 pl-3 border-l border-[var(--border-hairline)] ${settings.enabled ? '' : 'opacity-50'}`}>
          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="space-y-0.5">
              <span className="block text-[13px] text-[var(--text-primary)]">
                Инлайн-автокомплит при наборе
              </span>
              <span className="block text-[12px] text-[var(--text-muted)]">
                Показывает серое продолжение фразы после паузы; Tab — принять, Esc — скрыть.
              </span>
            </span>
            <input
              type="checkbox"
              disabled={!settings.enabled}
              checked={settings.inlineEnabled}
              onChange={(e) => void patchSettings({ inlineEnabled: e.target.checked })}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-4">
            <span className="space-y-0.5">
              <span className="block text-[13px] text-[var(--text-primary)]">
                Подсказка следующего ответа после хода агента
              </span>
              <span className="block text-[12px] text-[var(--text-muted)]">
                Когда поле пустое и агент закончил ответ — предлагает вероятный следующий промпт.
              </span>
            </span>
            <input
              type="checkbox"
              disabled={!settings.enabled}
              checked={settings.postResponseEnabled}
              onChange={(e) => void patchSettings({ postResponseEnabled: e.target.checked })}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
            />
          </label>
        </div>
      </div>

      {/* Engine selector */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Локальный движок
        </div>
        <div role="radiogroup" aria-label="Локальный движок" className="grid grid-cols-2 gap-2">
          {(
            [
              {
                id: 'managed_llama',
                label: 'Встроенный llama.cpp',
                hint: 'Скачивается в userData, сам выгружается по idle',
                icon: Cpu,
              },
              {
                id: 'external_localhost',
                label: 'Внешний localhost',
                hint: 'Ollama / LM Studio (127.0.0.1)',
                icon: Server,
              },
            ] as Array<{
              id: AutocompleteEngine;
              label: string;
              hint: string;
              icon: typeof Cpu;
            }>
          ).map((opt) => {
            const active = settings.engine === opt.id;
            const Icon = opt.icon;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => void patchSettings({ engine: opt.id })}
                className={`rounded-lg border px-3 py-2 text-left transition-colors duration-150 ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <div className="flex items-center gap-1.5 text-[13px] font-medium">
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span>{opt.label}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {opt.hint}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Managed llama.cpp models */}
      {settings.engine === 'managed_llama' ? (
        <>
          <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-[13px] font-medium text-[var(--text-primary)]">
                  Локальные модели (GGUF Q4_K_M)
                </div>
                <div className="text-[12px] text-[var(--text-muted)]">
                  При первой загрузке автоматически скачается бинарник llama-server.
                </div>
              </div>
              {status?.runtimeInstalled && (
                <span className="inline-flex items-center gap-1 rounded bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--sem-add)]">
                  <Check className="h-3 w-3" />
                  llama-server готов
                </span>
              )}
            </div>

            <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
              {models.map((model) => {
                const isSelected = settings.modelId === model.id;
                const isDownloading = downloadingModel === model.id;
                const pct =
                  isDownloading && downloadProgress
                    ? Math.round(downloadProgress.progress * 100)
                    : null;
                return (
                  <div
                    key={model.id}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 ${
                      isSelected ? 'bg-[var(--bg-elevated)]/60' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <input
                          type="radio"
                          name="autocomplete-model"
                          checked={isSelected}
                          disabled={!model.installed}
                          onChange={() => void patchSettings({ modelId: model.id })}
                          className="h-3.5 w-3.5 shrink-0 accent-[var(--accent)]"
                        />
                        <span className="text-[13px] font-medium text-[var(--text-primary)]">
                          {model.label}
                        </span>
                        <span className="font-mono-code text-[11px] tabular text-[var(--text-muted)]">
                          {model.sizeMb >= 1000
                            ? `${(model.sizeMb / 1024).toFixed(2)} ГБ`
                            : `${model.sizeMb} МБ`}
                        </span>
                      </div>
                      <div className="mt-0.5 pl-5 text-[12px] text-[var(--text-muted)]">
                        {model.description}
                      </div>
                      {isDownloading && pct !== null && (
                        <div className="mt-1.5 pl-5 space-y-1">
                          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                            <span>
                              {downloadProgress?.target === 'runtime'
                                ? 'Скачивание llama-server…'
                                : `Скачивание ${model.label}…`}
                            </span>
                            <span className="font-mono-code tabular">{pct}%</span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                            <div
                              className="h-full bg-[var(--accent)] transition-opacity duration-150"
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {model.installed ? (
                        <>
                          {!isSelected && (
                            <button
                              type="button"
                              onClick={() => void patchSettings({ modelId: model.id })}
                              className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                            >
                              Выбрать
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleDeleteModel(model.id)}
                            aria-label={`Удалить ${model.label}`}
                            title="Удалить модель с диска"
                            className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={Boolean(downloadingModel)}
                          onClick={() => void handleDownloadModel(model.id)}
                          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-50"
                        >
                          {isDownloading ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Download className="h-3.5 w-3.5" />
                          )}
                          <span>{isDownloading ? 'Загрузка…' : 'Скачать'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Idle auto-unload */}
          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-5">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Авто-выгрузка модели при простое
            </div>
            <div
              role="radiogroup"
              aria-label="Авто-выгрузка модели при простое"
              className="grid grid-cols-3 gap-1.5"
            >
              {IDLE_OPTIONS.map((opt) => {
                const active = settings.idleUnloadMinutes === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => void patchSettings({ idleUnloadMinutes: opt.value })}
                    className={`h-8 rounded-md border px-2.5 text-[12px] font-medium transition-colors duration-150 ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      ) : (
        /* External localhost server settings */
        <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
          <div className="flex items-center justify-between gap-2">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Параметры локального сервера
            </div>
            <div className="flex items-center gap-1.5">
              {EXTERNAL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setExternalBaseUrl(preset.baseUrl);
                    setExternalModel(preset.model);
                  }}
                  className="h-7 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-[11px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[12px] text-[var(--text-secondary)]">
                Base URL (только localhost)
              </label>
              <input
                type="text"
                value={externalBaseUrl}
                onChange={(e) => setExternalBaseUrl(e.target.value)}
                placeholder="http://127.0.0.1:11434/v1"
                className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[12px] text-[var(--text-secondary)]">
                Имя модели
              </label>
              <input
                type="text"
                value={externalModel}
                onChange={(e) => setExternalModel(e.target.value)}
                placeholder="qwen3:0.6b"
                className="h-8 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 font-mono-code text-[12px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={savingExternal}
              onClick={() => void handleSaveExternal()}
              className="h-7 rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {savingExternal ? 'Сохранение…' : 'Сохранить сервер'}
            </button>
          </div>
        </div>
      )}

      {/* Status & quick test */}
      <div className="space-y-2.5 border-t border-[var(--border-hairline)] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Статус: <span className="text-[var(--text-secondary)]">{statusLabel}</span>
            </div>
            {typeof status?.lastLatencyMs === 'number' && (
              <div className="font-mono-code text-[11px] tabular text-[var(--text-muted)]">
                Последний ответ: {status.lastLatencyMs} мс
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {settings.engine === 'managed_llama' && status?.state === 'ready' && (
              <button
                type="button"
                onClick={() => void handleUnload()}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Power className="h-3.5 w-3.5" />
                <span>Выгрузить</span>
              </button>
            )}
            <button
              type="button"
              disabled={
                testing ||
                (settings.engine === 'managed_llama' &&
                  (!activeModel?.installed || !status?.runtimeInstalled))
              }
              onClick={() => void handleTest()}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] disabled:opacity-45"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>{testing ? 'Проверка…' : 'Проверить'}</span>
            </button>
          </div>
        </div>

        {testResult && (
          <div className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] text-[var(--text-secondary)]">
            <span className="font-mono-code tabular text-[var(--sem-add)]">
              OK · {testResult.latencyMs} мс
            </span>
            {testResult.sample ? (
              <span className="ml-2 text-[var(--text-primary)]">
                «Запусти тесты и проверь{testResult.sample}»
              </span>
            ) : null}
          </div>
        )}
        {(testError || status?.lastError) && (
          <div className="text-[12px] text-[var(--sem-del)]">
            {testError || status?.lastError}
          </div>
        )}
      </div>
    </div>
  );
}
