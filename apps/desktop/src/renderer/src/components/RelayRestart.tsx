import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAdeStore, type RestartPrompt } from '../store/adeStore';

export function RelayRestart({ restart }: { restart: RestartPrompt }) {
  const { requestId, revision, expiresAt, phase, agreed, total, localVote, sending } = restart;
  const [seconds, setSeconds] = useState(() => Math.ceil((expiresAt - Date.now()) / 1000));
  const vote = useAdeStore((s) => s.partyVoteRestart);
  const busy = useAdeStore((s) => s.tuiActivity.busy || Object.values(s.runningChatByWorktree).some(Boolean));
  const approved = phase === 'approved';

  useEffect(() => {
    let timer: number;
    const tick = () => {
      const left = expiresAt - Date.now();
      if (left <= 0) {
        // Expiry is not a vote. Approval can have a new deadline for the same request.
        const current = useAdeStore.getState().relayRestart;
        if (current?.requestId === requestId && current.expiresAt === expiresAt) {
          useAdeStore.setState({ relayRestart: null });
        }
        return;
      }
      setSeconds(Math.ceil(left / 1000));
      timer = window.setTimeout(tick, Math.min(left, 1000));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [requestId, expiresAt]);

  return (
    <div
      role={approved ? 'status' : 'dialog'}
      aria-label="Перезапуск сервера пати"
      aria-describedby="relay-restart-details"
      data-phase={phase}
      onKeyDown={(event) => {
        // Enter intended for a composer must not decide the vote when focus moves.
        if (event.key === 'Enter') event.preventDefault();
      }}
      className="flex shrink-0 items-center gap-4 border-b border-[var(--accent)]/30 bg-[var(--accent-soft)] px-5 py-3 text-[13px]"
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="flex items-center gap-2 text-[14px] font-semibold">
            <RefreshCw className={`size-4 text-[var(--accent)] ${approved ? 'animate-spin' : ''}`} />
            {approved ? 'Сервер пати перезапускается' : 'Перезапустить сервер пати для обновления?'}
          </h2>
          <code title={revision} className="font-mono-code text-[12px] text-[var(--text-secondary)]">
            {revision.slice(0, 12)}
          </code>
          {!approved && <span role="timer" className="tabular">Осталось {seconds} с</span>}
        </div>
        <p id="relay-restart-details" className="mt-1 leading-snug text-[var(--text-secondary)]">
          Перезапустится только сервер. Связь с пати восстановится автоматически. Локальная работа и неотправленный
          текст сохранятся. После подключения черновик для агента будет приватным.
        </p>
        {!approved && (
          <p className="mt-1">
            <span role="status" className="tabular font-medium">
              Согласны: {agreed} из {total}. {localVote === true && 'Ждём остальных. Отправка сообщений и задач приостановлена. '}
              {localVote === false && 'Отправлено «Позже». '}
              {busy && 'Дождись завершения работы агента. '}
            </span>
            Нужно согласие на каждом устройстве. «Позже» или отсутствие ответа отменит перезапуск.
          </p>
        )}
      </div>
      {!approved && (
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" autoFocus disabled={sending || localVote === false} onClick={() => void vote(requestId, false)}
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 hover:bg-[var(--bg-hover)] disabled:opacity-50">
            Позже
          </button>
          <button type="button" disabled={busy || sending || localVote !== undefined} onClick={() => void vote(requestId, true)}
            className="rounded-md bg-[var(--accent)] px-3 py-2 font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-50">
            Разрешить перезапуск
          </button>
        </div>
      )}
    </div>
  );
}
