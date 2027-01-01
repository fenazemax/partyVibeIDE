import { useEffect, useState } from 'react';
import { Check, Download, KeyRound, Loader2, Mic, Trash2 } from 'lucide-react';
import type {
  SttProvider,
  TinyAsrAssetId,
  TinyAsrLanguage,
  TinyAsrModelStatus,
  VoiceDictationSettings,
} from '@partyvibe/shared';
import { voiceManager } from '../services/voiceManager';
import { disposeTinyAsrWorker } from '../services/sttEngine';
import { useAdeStore } from '../store/adeStore';
import { formatUiError } from '../utils/errors';

const CLOUD_PRESETS = [
  {
    id: 'groq',
    label: 'Groq Whisper',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'whisper-large-v3-turbo',
  },
  {
    id: 'openai',
    label: 'OpenAI Whisper',
    baseUrl: 'https://api.openai.com/v1',
    model: 'whisper-1',
  },
  {
    id: 'local',
    label: 'Локальный сервер',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'whisper-1',
  },
] as const;

const TINYASR_LANGUAGES: Array<{ value: TinyAsrLanguage; label: string }> = [
  { value: 'auto', label: 'Автоопределение (TinyLID)' },
  { value: 'ru', label: 'Русский' },
  { value: 'en', label: 'English' },
  { value: 'uk', label: 'Українська' },
];

export function VoiceSettingsSection() {
  const setToast = useAdeStore((s) => s.setToast);
  const [settings, setSettings] = useState<VoiceDictationSettings | null>(null);
  const [assets, setAssets] = useState<TinyAsrModelStatus[]>([]);
  const [downloadProgress, setDownloadProgress] = useState<Partial<Record<TinyAsrAssetId, number>>>({});
  const [downloadingIds, setDownloadingIds] = useState<Set<TinyAsrAssetId>>(new Set());

  const [inputDevices, setInputDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedInputId, setSelectedInputId] = useState<string>(voiceManager.getInputDeviceId() ?? '');

  const [cloudBaseUrl, setCloudBaseUrl] = useState('');
  const [cloudModel, setCloudModel] = useState('');
  const [cloudLanguage, setCloudLanguage] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [savingCloud, setSavingCloud] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      window.partyvibe.sttGetSettings(),
      window.partyvibe.sttListAssets(),
    ]).then(([s, a]) => {
      if (!active) return;
      setSettings(s);
      setAssets(a);
      setCloudBaseUrl(s.cloudBaseUrl);
      setCloudModel(s.cloudModel);
      setCloudLanguage(s.cloudLanguage);
    }).catch(() => {});

    void navigator.mediaDevices?.enumerateDevices?.()
      .then((devices) => {
        if (!active) return;
        setInputDevices(devices.filter((d) => d.kind === 'audioinput'));
      })
      .catch(() => {});

    const off = window.partyvibe.onSttDownloadProgress((ev) => {
      setDownloadProgress((prev) => ({ ...prev, [ev.assetId]: ev.progress }));
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const updateSettings = async (
    patch: Parameters<typeof window.partyvibe.sttUpdateSettings>[0],
  ) => {
    try {
      const next = await window.partyvibe.sttUpdateSettings(patch);
      setSettings(next);
      return next;
    } catch (err) {
      setToast(formatUiError(err, { action: 'сохранить настройки голоса' }));
      return null;
    }
  };

  const handleDownload = async (ids: TinyAsrAssetId[]) => {
    if (ids.length === 0) return;
    setDownloadingIds((prev) => new Set([...prev, ...ids]));
    try {
      const next = await window.partyvibe.sttDownloadAssets(ids);
      setAssets(next);
      setToast('Файлы TinyASR загружены');
    } catch (err) {
      setToast(formatUiError(err, { action: 'скачать модель TinyASR' }));
    } finally {
      setDownloadingIds((prev) => {
        const copy = new Set(prev);
        for (const id of ids) copy.delete(id);
        return copy;
      });
      setDownloadProgress((prev) => {
        const copy = { ...prev };
        for (const id of ids) delete copy[id];
        return copy;
      });
    }
  };

  const handleDeleteAsset = async (id: TinyAsrAssetId) => {
    try {
      disposeTinyAsrWorker();
      const next = await window.partyvibe.sttDeleteAsset(id);
      setAssets(next);
    } catch (err) {
      setToast(formatUiError(err, { action: 'удалить файл модели' }));
    }
  };

  const handleSaveCloud = async () => {
    setSavingCloud(true);
    try {
      const next = await updateSettings({
        cloudBaseUrl,
        cloudModel,
        cloudLanguage,
        ...(apiKeyDraft.trim() ? { cloudApiKey: apiKeyDraft.trim() } : {}),
      });
      if (next) {
        setApiKeyDraft('');
        setToast('Настройки облачного STT сохранены');
      }
    } finally {
      setSavingCloud(false);
    }
  };

  const handleClearKey = async () => {
    const next = await updateSettings({ cloudApiKey: null });
    if (next) setToast('API-ключ удалён');
  };

  if (!settings) {
    return (
      <div className="flex items-center gap-2 py-8 text-[13px] text-[var(--text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin" />
        <span>Загрузка настроек голоса…</span>
      </div>
    );
  }

  const missingAssets = assets.filter((a) => !a.installed).map((a) => a.id);
  const totalMissingMb = assets
    .filter((a) => !a.installed)
    .reduce((sum, a) => sum + a.sizeMb, 0);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
          Голос и диктовка
        </h2>
        <p className="mt-1 text-[13px] text-[var(--text-secondary)]">
          Диктовка в ChatUI по кнопке микрофона или Alt+M (клик — запись, удержание — push-to-talk) и локальная расшифровка голосовых Пати-чата.
        </p>
      </div>

      {/* Microphone input */}
      <div className="space-y-2 border-t border-[var(--border-hairline)] pt-5">
        <label className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
          <Mic className="h-3.5 w-3.5 text-[var(--text-secondary)]" />
          <span>Устройство ввода (микрофон)</span>
        </label>
        <select
          value={selectedInputId}
          onChange={(e) => {
            const val = e.target.value;
            setSelectedInputId(val);
            void voiceManager.switchInputDevice(val).catch(() => {});
          }}
          className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
        >
          <option value="">Системный микрофон по умолчанию</option>
          {inputDevices.map((d, idx) => (
            <option key={d.deviceId || idx} value={d.deviceId}>
              {d.label || `Микрофон ${idx + 1}`}
            </option>
          ))}
        </select>
        <p className="text-[12px] text-[var(--text-muted)]">
          Используется одновременно для диктовки, голосовых сообщений и голосовых каналов Пати.
        </p>
      </div>

      {/* Behavior toggles */}
      <div className="space-y-3 border-t border-[var(--border-hairline)] pt-5">
        <div className="text-[13px] font-medium text-[var(--text-primary)]">
          Поведение при записи
        </div>
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span className="space-y-0.5">
            <span className="block text-[13px] text-[var(--text-primary)]">
              Авто-отправка после диктовки
            </span>
            <span className="block text-[12px] text-[var(--text-muted)]">
              Отправлять промпт агенту сразу после расшифровки без ручного подтверждения.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.autoSendAfterDictation}
            onChange={(e) =>
              void updateSettings({ autoSendAfterDictation: e.target.checked })
            }
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-4">
          <span className="space-y-0.5">
            <span className="block text-[13px] text-[var(--text-primary)]">
              Авто-мьют в голосовом канале на время записи
            </span>
            <span className="block text-[12px] text-[var(--text-muted)]">
              Временно выключает микрофон в Пати-звонке, чтобы друзья не слышали диктовку агенту.
            </span>
          </span>
          <input
            type="checkbox"
            checked={settings.autoMuteVoiceCall}
            onChange={(e) =>
              void updateSettings({ autoMuteVoiceCall: e.target.checked })
            }
            className="mt-1 h-4 w-4 shrink-0 accent-[var(--accent)]"
          />
        </label>
      </div>

      {/* STT Provider segmented control */}
      <div className="space-y-4 border-t border-[var(--border-hairline)] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Движок распознавания речи (STT)
            </div>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              Локальный TinyASR работает офлайн на CPU; внешний API удобен для плотной смеси RU+EN терминов.
            </p>
          </div>
          <div
            role="radiogroup"
            aria-label="Движок распознавания речи"
            className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[12.5px]"
          >
            {(
              [
                { id: 'tinyasr', label: 'TinyASR (локально)' },
                { id: 'openai_compatible', label: 'BYO API (OpenAI / Groq)' },
              ] as Array<{ id: SttProvider; label: string }>
            ).map((opt) => {
              const active = settings.provider === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => void updateSettings({ provider: opt.id })}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors duration-150 ${
                    active
                      ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {settings.provider === 'tinyasr' ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-[13px] text-[var(--text-secondary)]">
                Язык распознавания
              </label>
              <select
                value={settings.tinyAsrLanguage}
                onChange={(e) =>
                  void updateSettings({
                    tinyAsrLanguage: e.target.value as TinyAsrLanguage,
                  })
                }
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              >
                {TINYASR_LANGUAGES.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                  Локальные файлы модели (Telegram TinyASR, Apache 2.0)
                </span>
                {missingAssets.length > 0 && (
                  <button
                    type="button"
                    disabled={downloadingIds.size > 0}
                    onClick={() => void handleDownload(missingAssets)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-50"
                  >
                    {downloadingIds.size > 0 ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    <span className="tabular-nums">
                      Скачать всё ({totalMissingMb.toFixed(1)} МБ)
                    </span>
                  </button>
                )}
              </div>

              <div className="divide-y divide-[var(--border-hairline)] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                {assets.map((asset) => {
                  const isBusy = downloadingIds.has(asset.id);
                  const pct = downloadProgress[asset.id];
                  return (
                    <div
                      key={asset.id}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-[13px]"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-[var(--text-primary)]">
                          {asset.label}
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)] tabular-nums">
                          {asset.fileName} · {asset.sizeMb.toFixed(1)} МБ
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {isBusy ? (
                          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--accent)] tabular-nums">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>{pct !== undefined ? `${Math.round(pct * 100)}%` : 'Загрузка…'}</span>
                          </span>
                        ) : asset.installed ? (
                          <>
                            <span className="inline-flex items-center gap-1 text-[12px] text-[var(--sem-add)]">
                              <Check className="h-3.5 w-3.5" />
                              <span>Установлен</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => void handleDeleteAsset(asset.id)}
                              className="rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--sem-del)]"
                              title={`Удалить ${asset.fileName}`}
                              aria-label={`Удалить ${asset.fileName}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleDownload([asset.id])}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2.5 py-1 text-[12px] text-[var(--text-primary)] transition-colors duration-150 hover:bg-[var(--bg-elevated)]"
                          >
                            <Download className="h-3 w-3" />
                            <span>Скачать</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] text-[var(--text-muted)]">Быстрый пресет:</span>
              {CLOUD_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setCloudBaseUrl(preset.baseUrl);
                    setCloudModel(preset.model);
                  }}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[12.5px] text-[var(--text-secondary)]">Base URL</label>
                <input
                  type="url"
                  value={cloudBaseUrl}
                  onChange={(e) => setCloudBaseUrl(e.target.value)}
                  placeholder="https://api.groq.com/openai/v1"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12.5px] text-[var(--text-secondary)]">Модель</label>
                <input
                  type="text"
                  value={cloudModel}
                  onChange={(e) => setCloudModel(e.target.value)}
                  placeholder="whisper-large-v3-turbo"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="flex items-center gap-1.5 text-[12.5px] text-[var(--text-secondary)]">
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>API-ключ (хранится в safeStorage)</span>
                </label>
                <input
                  type="password"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder={
                    settings.hasCloudApiKey ? '•••••••• (ключ сохранён)' : 'gsk_… или sk-…'
                  }
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12.5px] text-[var(--text-secondary)]">
                  Язык (ISO-639-1, пусто = авто)
                </label>
                <input
                  type="text"
                  value={cloudLanguage}
                  onChange={(e) => setCloudLanguage(e.target.value)}
                  placeholder="ru"
                  maxLength={8}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              {settings.hasCloudApiKey ? (
                <button
                  type="button"
                  onClick={() => void handleClearKey()}
                  className="text-[12px] text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--sem-del)]"
                >
                  Удалить сохранённый ключ
                </button>
              ) : (
                <span className="text-[12px] text-[var(--text-muted)]">
                  Запросы отправляются из main-процесса, ключ не попадает в renderer.
                </span>
              )}
              <button
                type="button"
                disabled={savingCloud}
                onClick={() => void handleSaveCloud()}
                className="rounded-md bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-50"
              >
                {savingCloud ? 'Сохраняю…' : 'Сохранить API'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
