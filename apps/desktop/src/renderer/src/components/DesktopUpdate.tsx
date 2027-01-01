import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Check, Download, ExternalLink, RefreshCw, X } from 'lucide-react';
import type { DesktopUpdateState } from '../../../preload/desktop-update';
import { useAdeStore } from '../store/adeStore';
import { useUpdateDrafts } from '../store/updateDrafts';
import { sanitizeUiErrorText } from '../utils/errors';

function restartBlockers(store = useAdeStore.getState(), drafts = useUpdateDrafts.getState()) {
  const reasons: string[] = [];
  if (store.relayRestart) reasons.push('Дождись окончания голосования или перезапуска сервера.');
  if (store.openFileDirty) reasons.push('Сохрани изменения во вкладке «Файлы».');
  if (drafts.workspace) reasons.push('Отправь или очисти черновики и вложения в чатах агента и в режиме наблюдения.');
  if (drafts.party) reasons.push('Отправь или очисти черновики во всех комнатах на вкладке «Пати».');
  if (drafts.comment) reasons.push('Отправь или очисти комментарий к ответу агента.');
  if (drafts.canvas) reasons.push('Заверши рисунок или комментарий на холсте.');
  if (store.tuiActivity.dirtyWorktrees.length) reasons.push('Отправь или очисти черновики TUI во всех проектах.');
  if (Object.values(store.promptQueueByChat).some(queue => queue.length)) {
    reasons.push('Отправь или удали сообщения из очередей во всех чатах агента.');
  }

  // The status map also contains observed agents on other people's machines.
  const statuses = Object.values(store.worktreesByProject).flat().map(w => store.agentStatusByWorktree[w.id]);
  if (statuses.includes('waiting_approval') || statuses.includes('waiting_input')) {
    reasons.push('Ответь на запрос разрешения или вопрос от агента.');
  }
  if (store.tuiActivity.busy || statuses.some(s => s === 'thinking' || s === 'tool_running') ||
      Object.values(store.runningChatByWorktree).some(Boolean)) {
    reasons.push('Дождись завершения работы агентов или останови их во всех проектах.');
  }
  if (store.pendingExecRequests.length) reasons.push('Ответь на запросы запуска команд от участников пати.');
  if (store.voiceSpaceId) reasons.push('Выйди из голосового канала.');
  if (store.broadcastingWorktreeId || store.broadcastingInfo?.active) reasons.push('Останови трансляцию окна.');
  if (store.watchingStreamWorktreeId || store.remoteVideoStream) reasons.push('Заверши просмотр стрима.');
  return reasons;
}

type Action = 'check' | 'download' | 'install';
const inProgress = (state: DesktopUpdateState | null) =>
  state && ['checking', 'downloading', 'verifying', 'installing'].includes(state.phase);

export function GitHubReleaseButton({ update, header = false }: { update: DesktopUpdateState; header?: boolean }) {
  const [opening, setOpening] = useState(false);
  const title = `Открыть GitHub Releases в браузере · Установка вручную: ${update.manualAsset}`;
  async function openRelease() {
    setOpening(true);
    try {
      await window.partyvibe.openDesktopRelease();
    } catch {
      useAdeStore.getState().setToast('Не удалось открыть GitHub Releases в браузере.');
    } finally {
      setOpening(false);
    }
  }
  return (
    <button type="button" title={title} aria-label={title} disabled={opening} onClick={() => void openRelease()}
      className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-2.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)] disabled:opacity-50">
      {header ? <span className="tabular max-w-[14vw] truncate">Update · {update.version}</span> : 'GitHub Releases'}
      <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    </button>
  );
}

const DISMISSED_UPDATE_KEY = 'partyvibe:dismissed-update-version';

export function DesktopUpdateToast({ hidden = false }: { hidden?: boolean }) {
  const [update, setUpdate] = useState<DesktopUpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => {
    try {
      return window.sessionStorage.getItem(DISMISSED_UPDATE_KEY);
    } catch {
      return null;
    }
  });
  const latest = useRef<DesktopUpdateState | null>(null);

  useEffect(() => {
    let active = true;
    const receive = (state: DesktopUpdateState) => {
      latest.current = state;
      setUpdate(state);
    };
    const off = window.partyvibe.onDesktopUpdate(receive);
    void window.partyvibe.getDesktopUpdate().then((state) => {
      if (active && !latest.current) receive(state);
    }).catch(() => {});
    return () => {
      active = false;
      off();
    };
  }, []);

  if (hidden) return null;

  const visiblePhases = ['manual', 'available', 'downloading', 'verifying', 'ready', 'installing', 'error'];
  if (!update || !update.version || !visiblePhases.includes(update.phase)) return null;
  const working = ['downloading', 'verifying', 'installing'].includes(update.phase) || busy;
  if (!working && dismissedVersion === update.version) return null;

  const dismiss = () => {
    if (!update.version || working) return;
    setDismissedVersion(update.version);
    try {
      window.sessionStorage.setItem(DISMISSED_UPDATE_KEY, update.version);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  };

  const runUpdateNow = async (force = false) => {
    if (busy) return;
    setBusy(true);
    try {
      if (update.phase === 'error') {
        const checked = await window.partyvibe.checkDesktopUpdate();
        if (checked.phase === 'available' || checked.phase === 'ready') {
          await window.partyvibe.updateDesktopNow(force);
        }
      } else {
        await window.partyvibe.updateDesktopNow(force);
      }
    } catch {
      useAdeStore.getState().setToast('Не удалось запустить обновление. Попробуйте открыть GitHub Releases.');
    } finally {
      setBusy(false);
    }
  };

  const openLog = async () => {
    try {
      const opened = await window.partyvibe.openDesktopUpdateLog();
      if (!opened) useAdeStore.getState().setToast('Файл update.log пока не найден.');
    } catch {
      useAdeStore.getState().setToast('Не удалось открыть лог обновления.');
    }
  };

  const blockedInToast = update.phase === 'ready' && Boolean(update.message);
  const updateMessage = update.message
    ? sanitizeUiErrorText(update.message, { action: 'обновить приложение' })
    : '';

  const titleText =
    update.phase === 'installing'
      ? `Установка v${update.version}…`
      : update.phase === 'verifying'
        ? `Проверка SHA-256 · v${update.version}`
        : update.phase === 'downloading'
          ? `Загрузка v${update.version} · ${update.percent ?? 0}%`
          : update.phase === 'ready'
            ? `Готово к установке · v${update.version}`
            : update.phase === 'error'
              ? `Ошибка обновления до v${update.version}`
              : `Доступно обновление v${update.version}`;

  return (
    <section
      role="status"
      aria-live="polite"
      aria-label="Уведомление об обновлении PartyVibe"
      className="pointer-events-auto w-[min(360px,calc(100vw-2.5rem))] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3.5 text-[12.5px] text-[var(--text-primary)] shadow-2xl"
    >
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
          {working ? (
            <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : update.phase === 'ready' ? (
            <Check className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Download className="h-4 w-4" aria-hidden="true" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold leading-snug text-[var(--text-primary)]">
                {titleText}
              </div>
              <div className="mt-0.5 tabular text-[11.5px] text-[var(--text-secondary)]">
                PartyVibe {update.currentVersion} → {update.version}
              </div>
            </div>
            {!working && (
              <button
                type="button"
                aria-label="Скрыть уведомление об обновлении"
                title="Скрыть до следующей версии"
                onClick={dismiss}
                className="-mt-0.5 -mr-1 shrink-0 rounded p-1 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {(update.phase === 'error' || blockedInToast) && updateMessage && (
            <p className="mt-1.5 text-[11.5px] leading-snug text-[var(--sem-warn)] [overflow-wrap:anywhere]">
              {updateMessage}
            </p>
          )}

          {update.phase === 'downloading' && (
            <progress
              aria-label="Загрузка обновления"
              max={100}
              value={update.percent ?? 0}
              className="mt-2.5 block h-1.5 w-full accent-[var(--accent)]"
            />
          )}

          {!working && (
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              {update.phase === 'manual' ? (
                <GitHubReleaseButton update={update} />
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void runUpdateNow(false)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
                  >
                    {update.phase === 'error' ? 'Повторить' : 'Обновить и перезапустить'}
                  </button>
                  {blockedInToast && update.canForceInstall && (
                    <button
                      type="button"
                      onClick={() => void runUpdateNow(true)}
                      className="rounded-md border border-[var(--sem-warn)]/50 px-2 py-1 text-[11.5px] font-medium text-[var(--sem-warn)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                      title="Завершить активные терминалы и агентов и установить обновление"
                    >
                      Всё равно перезапустить
                    </button>
                  )}
                  {update.phase === 'error' && update.logPath && (
                    <button
                      type="button"
                      onClick={() => void openLog()}
                      className="rounded-md border border-[var(--border-strong)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      title={update.logPath}
                    >
                      Лог
                    </button>
                  )}
                  {update.manualAsset && (
                    <button
                      type="button"
                      onClick={() => void window.partyvibe.openDesktopRelease()}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      title="Открыть GitHub Releases в браузере"
                    >
                      <span>GitHub</span>
                      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function DesktopUpdate({ onDialogChange }: { onDialogChange: (open: boolean) => void }) {
  const [update, setUpdate] = useState<DesktopUpdateState | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<Action | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const latest = useRef<DesktopUpdateState | null>(null);
  const store = useAdeStore();
  const drafts = useUpdateDrafts();

  const receive = useCallback((state: DesktopUpdateState) => {
    latest.current = state;
    setUpdate(state);
    if (state.phase === 'installing') setOpen(true);
    if (['disabled', 'checking', 'idle', 'manual'].includes(state.phase)) setOpen(false);
  }, []);

  useEffect(() => {
    let active = true;
    const off = window.partyvibe.onDesktopUpdate(receive);
    void window.partyvibe.getDesktopUpdate().then(state => {
      // The initial snapshot can arrive after a live state notification.
      if (active && !latest.current) receive(state);
    }).catch(() => { /* The next main-process check can still notify us. */ });
    return () => {
      active = false;
      off();
    };
  }, [receive]);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    // Keep editors inaccessible throughout the install IPC, including re-verification.
    el.showModal();
    onDialogChange(true);
    return () => {
      el.close();
      onDialogChange(false);
    };
  }, [open, onDialogChange]);

  if (!update || ['disabled', 'checking', 'idle'].includes(update.phase)) return null;
  if (update.phase === 'manual') return <GitHubReleaseButton update={update} header />;
  const { phase, version, currentVersion, size, notes, message, percent } = update;
  const installing = phase === 'installing' || pending === 'install';
  const blockers = open && phase === 'ready' ? restartBlockers(store, drafts) : [];
  const loading = phase === 'downloading' || phase === 'verifying' || installing;
  const label = installing ? 'Установка…' : phase === 'downloading' ? `${percent ?? 0}%`
    : phase === 'verifying' ? 'Проверка…' : phase === 'error' ? 'Ошибка' : version;

  async function request(action: Action, force = false) {
    if (busy.current || !update || latest.current !== update) return;
    if (action === 'install' && (update.phase !== 'ready' || !dialog.current?.open || (!force && restartBlockers().length))) return;
    busy.current = true;
    setPending(action);
    try {
      const next = await (action === 'install' ? window.partyvibe.installDesktopUpdate(force)
        : action === 'download' ? window.partyvibe.downloadDesktopUpdate()
        : window.partyvibe.checkDesktopUpdate());
      // Progress events may precede the reply; don't overwrite a newer terminal
      // state (e.g. an installation failure) with a late progress snapshot.
      if (latest.current === update || (inProgress(latest.current) && !inProgress(next))) {
        receive(next);
      }
    } catch {
      receive({ ...update, phase: action === 'install' ? 'ready' : 'error',
        message: 'Не удалось выполнить обновление. Попробуй ещё раз.' });
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-expanded={open}
        title={`Обновление PartyVibe: ${currentVersion} → ${version ?? 'новая версия'}`}
        className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-soft)] px-2.5 py-1 font-medium text-[var(--accent)] hover:bg-[var(--bg-hover)]"
        onClick={() => {
          setOpen(true);
          if (phase === 'available') void request('download');
        }}>
        {loading ? <RefreshCw size={14} className="animate-spin" /> : phase === 'ready'
          ? <Check size={14} /> : <Download size={14} />}
        <span className="tabular max-w-[14vw] truncate">Update · {label}</span>
      </button>
      {open && (
        <dialog ref={dialog} aria-labelledby="desktop-update-title"
          className="app-no-drag m-auto max-h-[85vh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-5 text-[13px] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/60"
          onKeyDown={e => { if (installing && e.key === 'Escape') e.preventDefault(); }}
          onCancel={e => { e.preventDefault(); if (!installing) setOpen(false); }}>
          <div className="flex items-center justify-between">
            <h2 id="desktop-update-title" className="text-[16px] font-semibold">Обновление PartyVibe</h2>
            {!installing && (
              <button type="button" aria-label="Закрыть" onClick={() => setOpen(false)}
                className="rounded p-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                <X size={16} />
              </button>
            )}
          </div>
          <p className="tabular text-[var(--text-secondary)]">
            Установлена {currentVersion}{version && <> → <b className="text-[var(--text-primary)]">{version}</b></>}
            {size && size > 0 ? ` · ${(size / 1048576).toFixed(1)} МБ` : null}
          </p>
          {notes && <p className="max-h-32 overflow-y-auto whitespace-pre-wrap text-[var(--text-secondary)] [overflow-wrap:anywhere]">{notes}</p>}
          <div role="status" className="space-y-2">
            {installing ? 'Подготовка к перезапуску…' : phase === 'downloading' ? (
              <>
                <p className="tabular">Загрузка · {percent ?? 0}%</p>
                <progress aria-label="Загрузка обновления" max={100} value={percent}
                  className="block h-1.5 w-full accent-[var(--accent)]" />
              </>
            ) : phase === 'verifying' ? 'Проверка обновления…'
              : phase === 'ready' ? 'Обновление готово. Установка перезапустит PartyVibe.'
              : phase === 'error' ? 'Ошибка обновления' : 'Доступна новая версия.'}
            {message && !installing && <p className="text-[var(--sem-warn)] [overflow-wrap:anywhere]">{message}</p>}
            {blockers.length > 0 && (
              <ul className="list-disc space-y-1 pl-4 text-[var(--sem-warn)]">
                {blockers.map(reason => <li key={reason}>{reason}</li>)}
              </ul>
            )}
          </div>
          {!installing && (
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)}
                className="rounded-md border border-[var(--border-strong)] px-3 py-2 hover:bg-[var(--bg-elevated)]">
                {loading ? 'Свернуть' : 'Позже'}
              </button>
              {!loading && phase === 'error' && update.logPath && (
                <button type="button" onClick={() => void window.partyvibe.openDesktopUpdateLog()}
                  title={update.logPath}
                  className="rounded-md border border-[var(--border-strong)] px-3 py-2 hover:bg-[var(--bg-elevated)]">
                  Открыть лог
                </button>
              )}
              {!loading && phase === 'ready' && (blockers.length > 0 || Boolean(message)) &&
                (Boolean(update.manualAsset) || Boolean(update.canForceInstall)) && (
                <button type="button" disabled={!!pending}
                  onClick={() => void request('install', true)}
                  className="rounded-md border border-[var(--sem-warn)]/50 px-3 py-2 font-medium text-[var(--sem-warn)] hover:bg-[var(--bg-elevated)] disabled:opacity-40">
                  Всё равно перезапустить и установить
                </button>
              )}
              {!loading && (
                <button type="button" disabled={!!pending || blockers.length > 0}
                  onClick={() => void request(phase === 'ready' ? 'install' : phase === 'error' ? 'check' : 'download')}
                  className="rounded-md bg-[var(--accent)] px-3 py-2 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40">
                  {phase === 'ready' ? 'Перезапустить и установить' : phase === 'error' ? 'Повторить' : 'Скачать'}
                </button>
              )}
            </div>
          )}
        </dialog>
      )}
    </>
  );
}
