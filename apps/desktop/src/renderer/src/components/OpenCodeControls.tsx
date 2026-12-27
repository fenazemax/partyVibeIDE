import { useEffect, useRef, useState } from 'react';
import type { WorktreeInfo } from '@partyvibe/shared';
import type { OpenCodeSessionAction } from '../../../preload/collaboration';
import { useAdeStore } from '../store/adeStore';

interface ControlsProps {
  worktree: WorktreeInfo;
  prompt: string;
  setPrompt: (value: string) => void;
  busy: boolean;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}

type Commands = Awaited<ReturnType<typeof window.partyvibe.openCodeCommands>>;
type Sessions = Awaited<ReturnType<typeof window.partyvibe.openCodeSessions>>;
const button = 'rounded-md px-2 py-1 text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40';
const field = 'min-w-0 flex-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none';

export function OpenCodeControls({ worktree, prompt, setPrompt, busy, inputRef }: ControlsProps) {
  const [browser, setBrowser] = useState(false);
  const [picker, setPicker] = useState<boolean>();
  const [commands, setCommands] = useState<Commands | null>(null);
  const [error, setError] = useState('');
  const prefix = /^\/(?!\/)(\S*)$/.exec(prompt.trimStart())?.[1];
  const visible = picker ?? (prefix !== undefined);
  const matches = commands?.filter(({ name }) => name.toLowerCase().startsWith(prefix?.toLowerCase() ?? ''));

  useEffect(() => setPicker(undefined), [prompt]);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    setCommands(null);
    setError('');
    void window.partyvibe.openCodeCommands(worktree.path).then(
      (items) => { if (live) setCommands(items); },
      (err) => { if (live) setError(String(err)); },
    );
    return () => { live = false; };
  }, [visible, worktree.path]);

  function insert(name: string) {
    setPrompt(`/${name} ${prefix === undefined ? prompt : ''}`);
    setPicker(false);
    inputRef.current?.focus();
  }

  useEffect(() => {
    const input = inputRef.current;
    if (!visible || !input) return;
    function keydown(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (event.key === 'Escape') setPicker(false);
      if (event.key === 'Tab' && !event.shiftKey && matches?.length === 1) {
        event.preventDefault();
        insert(matches[0].name);
      }
    }
    input.addEventListener('keydown', keydown);
    return () => input.removeEventListener('keydown', keydown);
  }, [visible, inputRef, matches, insert]);

  return (
    <div className="mb-1.5 text-[12px]">
      <div className="flex flex-wrap items-center gap-1">
        <button type="button" className={button} aria-haspopup="dialog" onClick={() => setBrowser(true)}>
          Сессии OpenCode
        </button>
        <button type="button" className={button} aria-expanded={visible} onClick={() => setPicker(!visible)}>
          / Команды
        </button>
        {visible && <span className="text-[var(--text-muted)]">// — отправить как текст</span>}
      </div>
      {visible && (
        <div className="my-1 max-h-28 overflow-y-auto rounded-md bg-[var(--bg-canvas)] p-1">
          {error ? <div role="alert" className="break-words text-[var(--sem-warn)]">{error}</div>
            : !matches ? 'Загрузка команд…' : !matches.length ? 'Команды не найдены' : matches.map(({ name, description }) => (
              <button key={name} type="button" title={description} onClick={() => insert(name)}
                className={`${button} flex w-full items-center gap-2 text-left`}>
                <span className="font-mono-code shrink-0 text-[var(--accent-hover)]">/{name}</span>
                <span className="truncate">{description}</span>
              </button>
            ))}
        </div>
      )}
      {browser && <SessionBrowser key={worktree.path} worktree={worktree} busy={busy} close={() => setBrowser(false)} />}
    </div>
  );
}

function SessionBrowser({ worktree, busy, close }: Pick<ControlsProps, 'worktree' | 'busy'> & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<Sessions | null>(null);
  const [rename, setRename] = useState<{ id: string; title: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    let live = true;
    setRows(null);
    setRename(undefined);
    setError('');
    const timer = setTimeout(() => {
      void window.partyvibe.openCodeSessions(worktree.path, archived, search.trim()).then(
        (items) => { if (live) setRows(items); },
        (err) => { if (live) { setError(String(err)); setRows([]); } },
      );
    }, search ? 200 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [worktree.path, archived, search, revision]);

  async function manage(action: OpenCodeSessionAction['action'], row: Sessions[number]) {
    if (busy || pending || row.busy) return;
    const chatId = action === 'resume' || action === 'fork' ? `sess_${crypto.randomUUID()}` : undefined;
    const currentChat = useAdeStore.getState().activeSessionIdByWorktree[worktree.id];
    setPending(true);
    setError('');
    try {
      await window.partyvibe.manageOpenCodeSession(worktree.path, {
        action, sessionId: row.id, ...(chatId && { chatId }), ...(action === 'rename' && { title: rename?.title.trim() }),
      });
      if (!chatId) {
        setRevision((value) => value + 1);
        return;
      }
      const state = useAdeStore.getState();
      if (!dialog.current || state.activeRemoteWorktree || state.activeWorktree?.id !== worktree.id ||
          state.activeWorktree.path !== worktree.path || state.selectedAgent !== 'opencode' ||
          state.activeSessionIdByWorktree[worktree.id] !== currentChat) {
        // Drop only the unused local binding, never the native session.
        await window.partyvibe.newOpenCodeSession(chatId);
        return;
      }
      state.attachOpenCodeChat(worktree, chatId, action === 'fork' ? `Копия · ${row.title}` : row.title);
      close();
    } catch (err) {
      setError(String(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-label="Сессии OpenCode" onCancel={(e) => { e.preventDefault(); if (!pending) close(); }}
      className="m-auto w-[min(92vw,620px)] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-4 text-[13px] text-[var(--text-primary)] shadow-2xl backdrop:bg-black/65">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="truncate text-[15px] font-semibold" title={worktree.path}>Сессии OpenCode · {worktree.name}</h2>
        <button type="button" className={button} disabled={pending} onClick={close}>Закрыть</button>
      </div>
      <p className="mb-3 text-[var(--text-secondary)]">Продолжение и копия откроются в новом приватном чате.</p>
      <div className="mb-2 flex gap-1.5">
        <input type="search" autoFocus placeholder="Поиск по названию" aria-label="Поиск по названию" className={field}
          disabled={pending} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" disabled={pending} aria-pressed={archived} className={`${button} aria-pressed:bg-[var(--accent-soft)]`}
          onClick={() => setArchived(!archived)}>Архив</button>
        <button type="button" disabled={pending} className={button} onClick={() => setRevision(revision + 1)}>Обновить</button>
        <button type="button" disabled={pending || busy} className={button}
          onClick={() => { close(); void useAdeStore.getState().createChatSession(worktree); }}>+ Новый чат</button>
      </div>
      {error && <div role="alert" className="py-2 break-words text-[var(--sem-warn)]">{error}</div>}
      <div className="max-h-[55vh] divide-y divide-[var(--border-hairline)] overflow-y-auto" aria-busy={pending || !rows}>
        {!rows ? 'Загрузка…' : !rows.length && !error ? 'Сессии не найдены' : rows.map((row) => {
          const disabled = pending || busy || row.busy;
          return (
            <div key={row.id} className="flex items-center gap-1 py-2">
              {rename?.id === row.id ? (
                <form className="flex w-full gap-1" onSubmit={(e) => { e.preventDefault(); void manage('rename', row); }}>
                  <input className={field} autoFocus aria-label="Название сессии" value={rename.title} disabled={disabled}
                    onChange={(e) => setRename({ id: row.id, title: e.target.value })} />
                  <button className={button} disabled={disabled || !rename.title.trim()}>Сохранить</button>
                  <button type="button" className={button} disabled={pending} onClick={() => setRename(undefined)}>Отмена</button>
                </form>
              ) : (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="truncate" title={row.title}>{row.title}</div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {new Date(row.updated).toLocaleString('ru-RU')}{row.busy && ' · Занята'}
                    </div>
                  </div>
                  {archived ? (
                    <button type="button" className={button} disabled={disabled} onClick={() => void manage('restore', row)}>Восстановить</button>
                  ) : (
                    <>
                      <button type="button" className={button} disabled={disabled} onClick={() => void manage('resume', row)}>Продолжить</button>
                      <button type="button" className={button} disabled={disabled} onClick={() => void manage('fork', row)}>Копия</button>
                      <button type="button" className={button} disabled={disabled} onClick={() => setRename(row)}>Переименовать</button>
                      <button type="button" className={button} disabled={disabled} onClick={() => void manage('archive', row)}>В архив</button>
                    </>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </dialog>
  );
}
