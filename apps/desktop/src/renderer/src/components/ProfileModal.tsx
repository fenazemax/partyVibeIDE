import { useEffect, useRef, useState } from 'react';
import { Copy, EyeOff, RefreshCw, Upload, X } from 'lucide-react';
import { formatDisplayHandle } from '@partyvibe/shared';
import type { DesktopUpdateState } from '../../../preload/desktop-update';
import { useAdeStore } from '../store/adeStore';
import type { BusySendMode } from '../store/chatQueue';
import { APP_THEMES } from '../themes';
import { sanitizeUiErrorText } from '../utils/errors';
import { GitHubReleaseButton } from './DesktopUpdate';
import { FriendsSection } from './FriendsSection';
import { UserAvatar } from './UserAvatar';

const BUSY_SEND_OPTIONS: Array<{ value: BusySendMode; label: string; hint: string }> = [
  {
    value: 'queue',
    label: 'Всегда в очередь',
    hint: 'Сообщение ждёт окончания текущего хода и уходит автоматически (по умолчанию).',
  },
  {
    value: 'steer',
    label: 'Всегда steer',
    hint: 'Вмешаться в текущий ход (OpenCode нативно; для CLI остановит текущий ход и запустит новый).',
  },
  {
    value: 'ask',
    label: 'Спрашивать при отправке',
    hint: 'Показывать выбор «В очередь» / «Steer» прямо в композере, пока агент работает.',
  },
];

const COLOR_SWATCHES = ['#e85d2a', '#38c172', '#3b82f6', '#d9a036', '#ec4899', '#14b8a6'];

function UpdateStatus() {
  const [update, setUpdate] = useState<DesktopUpdateState>();
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState('');
  useEffect(() => {
    let active = true;
    const off = window.partyvibe.onDesktopUpdate(setUpdate);
    void window.partyvibe.getDesktopUpdate().then(snapshot => {
      if (active) setUpdate(current => current ?? snapshot);
    }).catch(() => {
      if (active) setResult('Не удалось получить сведения об обновлениях.');
    });
    return () => { active = false; off(); };
  }, []);

  async function check() {
    setChecking(true);
    try {
      const state = await window.partyvibe.checkDesktopUpdate();
      setResult(state.phase === 'idle' ? 'Установлена последняя версия.' : '');
    } catch {
      setResult('Не удалось проверить обновления.');
    } finally {
      setChecking(false);
    }
  }

  const phase = update?.phase;
  const canCheck = phase === 'idle' || phase === 'error' || phase === 'available' || phase === 'manual';
  const message = phase === 'disabled' ? 'В этой сборке обновления устанавливаются вручную.'
    : checking || phase === 'checking' ? 'Проверяю обновления…'
    : phase === 'error' ? sanitizeUiErrorText(update?.message, { action: 'проверить обновления' })
    : phase === 'manual' ? `Версия ${update?.version} · Установка вручную, без цифровой подписи.`
    : update?.version ? `Версия ${update.version} · см. Update в верхней панели.`
    : result;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3 text-[12px]">
      <div className="min-w-0">
        <div className="tabular font-medium text-[var(--text-primary)]">PartyVibeIDE {update?.currentVersion}</div>
        <div role="status" className="text-[var(--text-secondary)]">{message}</div>
        {phase === 'manual' && <div className="text-[var(--text-secondary)] [overflow-wrap:anywhere]">{update?.manualAsset}</div>}
      </div>
      {(canCheck || phase === 'checking') && (
        <div className="flex shrink-0 flex-col gap-2">
          {update?.phase === 'manual' && <GitHubReleaseButton update={update} />}
          <button type="button" disabled={!canCheck || checking} onClick={() => void check()}
            className="rounded-md border border-[var(--border-strong)] px-2 py-1.5 text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-50">
            Проверить обновления
          </button>
        </div>
      )}
    </div>
  );
}

async function compressAvatarFile(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const minSide = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - minSide) / 2;
  const sy = (bitmap.height - minSide) / 2;
  ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
  bitmap.close();
  return canvas.toDataURL('image/webp', 0.82);
}

export function ProfileModal({ onClose }: { onClose: () => void }) {
  const {
    party,
    partyUpdateProfile,
    busySendMode,
    setBusySendMode,
    vscodeDiffTree,
    setVscodeDiffTree,
    themeId,
    setThemeId,
    soundboardSettings,
    updateSoundboardSettings,
    setToast,
  } = useAdeStore();
  const user = party?.user;

  const [activeTab, setActiveTab] = useState<'profile' | 'friends'>('profile');
  const [username, setUsername] = useState(user?.realUsername ?? user?.username ?? '');
  const [statusText, setStatusText] = useState(user?.statusText ?? '');
  const [avatarColor, setAvatarColor] = useState(user?.avatarColor ?? '#e85d2a');
  const [password, setPassword] = useState('');
  const [anonBusy, setAnonBusy] = useState(false);
  const [sendMode, setSendMode] = useState<BusySendMode>(busySendMode);
  const [diffAsVscode, setDiffAsVscode] = useState(vscodeDiffTree);
  const [minimizeToTray, setMinimizeToTray] = useState(true);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let active = true;
    void window.partyvibe.getMinimizeToTray().then((enabled) => {
      if (active) setMinimizeToTray(enabled);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  if (!user) return null;

  const handlePickFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressAvatarFile(file);
      setPreviewDataUrl(compressed);
    } catch {
      setToast('Не удалось обработать изображение');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      setBusySendMode(sendMode);
      setVscodeDiffTree(diffAsVscode);
      await window.partyvibe.setMinimizeToTray(minimizeToTray);
      await partyUpdateProfile({
        username: username.trim() || user.realUsername || user.username,
        statusText,
        avatarColor,
        ...(password.trim() ? { password: password.trim() } : {}),
        ...(previewDataUrl !== undefined ? { avatarDataUrl: previewDataUrl } : {}),
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-5 shadow-2xl"
      >
        <div className="mb-4 flex items-center justify-between">
          <div role="tablist" className="inline-flex rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-0.5 text-[13px]">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'profile'}
              onClick={() => setActiveTab('profile')}
              className={`rounded-md px-3 py-1 font-medium transition-colors duration-150 ${
                activeTab === 'profile'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              Профиль
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'friends'}
              onClick={() => setActiveTab('friends')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition-colors duration-150 ${
                activeTab === 'friends'
                  ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>Друзья</span>
              {(party?.incomingRequests.length ?? 0) > 0 && (
                <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.2 font-mono-code text-[10.5px] font-semibold text-white">
                  {party!.incomingRequests.length}
                </span>
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {activeTab === 'friends' ? (
          <FriendsSection />
        ) : (
        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="flex items-center gap-4">
            {previewDataUrl ? (
              <img
                src={previewDataUrl}
                alt="preview"
                className="h-14 w-14 rounded-full object-cover ring-2 ring-[var(--border-strong)]"
              />
            ) : (
              <UserAvatar
                username={username || user.username}
                avatarColor={avatarColor}
                avatarUrl={previewDataUrl === null ? null : user.avatarUrl}
                size="lg"
              />
            )}

            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Загрузить фото
                </button>
                {(user.avatarUrl || previewDataUrl) && (
                  <button
                    type="button"
                    onClick={() => setPreviewDataUrl(null)}
                    className="text-[12px] text-[var(--text-muted)] hover:text-[var(--sem-del)]"
                  >
                    Убрать
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  const display = formatDisplayHandle(user.handle, Boolean(user.anonymousMode));
                  void navigator.clipboard.writeText(display);
                  setToast(`Скопировано: ${display}`);
                }}
                className="inline-flex items-center gap-1.5 font-mono-code text-[12px] text-[var(--text-secondary)] hover:text-[var(--accent)]"
              >
                <span>{formatDisplayHandle(user.handle, Boolean(user.anonymousMode))}</span>
                <Copy className="h-3 w-3" />
              </button>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => void handlePickFile(e)}
                className="hidden"
              />
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]">
                  <EyeOff className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                  <span>Anonymous Mode</span>
                </div>
                <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--text-muted)]">
                  Случайный ник для всех участников, скрытие #tag и блюр кода комнаты (удобно для стримов).
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(user.anonymousMode)}
                disabled={anonBusy}
                onClick={() => {
                  setAnonBusy(true);
                  void partyUpdateProfile({ anonymousMode: !user.anonymousMode })
                    .finally(() => setAnonBusy(false));
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors duration-150 disabled:opacity-50 ${
                  user.anonymousMode ? 'bg-[var(--accent)]' : 'bg-[var(--border-strong)]'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform duration-150 ${
                    user.anonymousMode ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            {user.anonymousMode && (
              <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2 text-[12px]">
                <div className="min-w-0 truncate text-[var(--text-secondary)]">
                  Подменный ник:{' '}
                  <span className="font-mono-code font-medium text-[var(--text-primary)]">
                    {user.anonymousName || user.username}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={anonBusy}
                  onClick={() => {
                    setAnonBusy(true);
                    void partyUpdateProfile({ regenerateAnonymousName: true })
                      .finally(() => setAnonBusy(false));
                  }}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${anonBusy ? 'animate-spin' : ''}`} />
                  <span>Новый ник</span>
                </button>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] text-[var(--text-secondary)]">Отображаемый ник</label>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] text-[var(--text-secondary)]">Статус</label>
            <input
              type="text"
              value={statusText}
              onChange={(e) => setStatusText(e.target.value)}
              placeholder="Например: Вайбкожу платформер в Godot"
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] text-[var(--text-secondary)]">Цвет акцента</label>
            <div className="flex items-center gap-2">
              {COLOR_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setAvatarColor(c)}
                  style={{ backgroundColor: c }}
                  className={`h-6 w-6 rounded-full transition-transform duration-150 ${
                    avatarColor === c ? 'scale-110 ring-2 ring-white' : 'opacity-70 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[13px] text-[var(--text-secondary)]">
              Пароль / PIN (опционально, для входа с другого ПК по {user.handle})
            </label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={user.hasPassword ? '•••••••• (установлен)' : 'Задать пароль...'}
              className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-[var(--text-primary)]">
                Тема оформления
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                Применяется мгновенно
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {APP_THEMES.map((theme) => {
                const active = themeId === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => setThemeId(theme.id)}
                    aria-pressed={active}
                    className={`flex flex-col items-start gap-1.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--bg-elevated)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                        {theme.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1" aria-hidden="true">
                        {theme.swatches.map((color, idx) => (
                          <span
                            key={`${theme.id}-sw-${idx}`}
                            style={{ backgroundColor: color }}
                            className="h-3 w-3 rounded-full border border-white/15"
                          />
                        ))}
                      </span>
                    </div>
                    <span className="line-clamp-1 text-[11px] text-[var(--text-muted)]">
                      {theme.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Отправка во время работы агента
            </div>
            <div className="space-y-1.5">
              {BUSY_SEND_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors ${
                    sendMode === opt.value
                      ? 'border-[var(--accent)] bg-[var(--bg-elevated)]'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  <input
                    type="radio"
                    name="busySendMode"
                    value={opt.value}
                    checked={sendMode === opt.value}
                    onChange={() => setSendMode(opt.value)}
                    className="mt-0.5 accent-[var(--accent)]"
                  />
                  <span className="space-y-0.5">
                    <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                      {opt.label}
                    </span>
                    <span className="block text-[11.5px] leading-snug text-[var(--text-muted)]">
                      {opt.hint}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-3">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 transition-colors hover:border-[var(--border-strong)]">
              <input
                type="checkbox"
                checked={diffAsVscode}
                onChange={(e) => setDiffAsVscode(e.target.checked)}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="space-y-0.5">
                <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                  Diff как в VS Code
                </span>
                <span className="block text-[11.5px] leading-snug text-[var(--text-muted)]">
                  Показывать изменённые файлы деревом, как в панели Source Control VS Code. Сам просмотр Diff остаётся текущим.
                </span>
              </span>
            </label>
          </div>

          <div className="border-t border-[var(--border-hairline)] pt-3">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 transition-colors hover:border-[var(--border-strong)]">
              <input
                type="checkbox"
                checked={minimizeToTray}
                onChange={(e) => setMinimizeToTray(e.target.checked)}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="space-y-0.5">
                <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                  Сворачивать в трей при закрытии
                </span>
                <span className="block text-[11.5px] leading-snug text-[var(--text-muted)]">
                  Крестик скрывает окно и оставляет агентов и пати работать в фоне. Полный выход — через меню иконки в трее.
                </span>
              </span>
            </label>
          </div>

          <div className="space-y-2 border-t border-[var(--border-hairline)] pt-3">
            <div className="text-[13px] font-medium text-[var(--text-primary)]">
              Soundboard и авто-звуки агента
            </div>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 transition-colors hover:border-[var(--border-strong)]">
              <input
                type="checkbox"
                checked={soundboardSettings.hearOutsideVoice}
                onChange={(e) => updateSoundboardSettings({ hearOutsideVoice: e.target.checked })}
                className="mt-0.5 accent-[var(--accent)]"
              />
              <span className="space-y-0.5">
                <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                  Слышать Soundboard вне голосового канала
                </span>
                <span className="block text-[11.5px] leading-snug text-[var(--text-muted)]">
                  По умолчанию звуки комнаты слышны только участникам активного войса.
                </span>
              </span>
            </label>

            <div className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={soundboardSettings.autoSoundsEnabled}
                  onChange={(e) =>
                    updateSoundboardSettings({ autoSoundsEnabled: e.target.checked })
                  }
                  className="mt-0.5 accent-[var(--accent)]"
                />
                <span className="space-y-0.5">
                  <span className="block text-[13px] font-medium text-[var(--text-primary)]">
                    Авто-звуки на события агента (локально)
                  </span>
                  <span className="block text-[11.5px] leading-snug text-[var(--text-muted)]">
                    Заменяют стандартные звуки уведомлений агента на тематические (без дублирования).
                  </span>
                </span>
              </label>

              {soundboardSettings.autoSoundsEnabled && (
                <div className="mt-2.5 space-y-1.5 border-t border-[var(--border-hairline)] pt-2 pl-6 text-[12.5px] text-[var(--text-secondary)]">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={soundboardSettings.autoSoundDone}
                      onChange={(e) =>
                        updateSoundboardSettings({ autoSoundDone: e.target.checked })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span>Завершение хода → 🎉 Fanfare</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={soundboardSettings.autoSoundError}
                      onChange={(e) =>
                        updateSoundboardSettings({ autoSoundError: e.target.checked })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span>Ошибка агента → 🎺 Sad Trombone</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={soundboardSettings.autoSoundQuestion}
                      onChange={(e) =>
                        updateSoundboardSettings({ autoSoundQuestion: e.target.checked })
                      }
                      className="accent-[var(--accent)]"
                    />
                    <span>Вопрос / запрос разрешения → 🔔 Ping</span>
                  </label>
                </div>
              )}
            </div>
          </div>

          <UpdateStatus />

          <div className="flex justify-end gap-2 border-t border-[var(--border-hairline)] pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3.5 py-1.5 text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-[var(--accent)] px-4 py-1.5 text-[13px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              {saving ? 'Сохраняю...' : 'Сохранить'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
