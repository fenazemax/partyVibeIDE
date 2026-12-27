import { useState } from 'react';
import { Check, UserPlus, Users, X } from 'lucide-react';
import { useAdeStore } from '../store/adeStore';

interface FriendsSectionProps {
  onGoToPartyLogin?: () => void;
  compact?: boolean;
}

export function FriendsSection({ onGoToPartyLogin, compact = false }: FriendsSectionProps) {
  const {
    party,
    partySendFriendRequest,
    partyRespondFriendRequest,
    partyInviteFriend,
  } = useAdeStore();
  const [friendHandle, setFriendHandle] = useState('');

  if (!party?.user) {
    return (
      <div className="space-y-2.5 text-[13px] text-[var(--text-secondary)]">
        <div className="flex items-center gap-2 text-[var(--text-primary)]">
          <Users className="h-4 w-4 text-[var(--text-muted)]" />
          <span className="font-medium">Друзья доступны после входа в Пати</span>
        </div>
        <p className="text-[12px] text-[var(--text-muted)]">
          Добавляй друзей по <span className="font-mono-code">nick#1234</span>, отслеживай онлайн и приглашай их в пространства.
        </p>
        {onGoToPartyLogin && (
          <button
            type="button"
            onClick={onGoToPartyLogin}
            className="rounded-md bg-[var(--accent)] px-3 py-1.5 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
          >
            Перейти ко входу в Пати
          </button>
        )}
      </div>
    );
  }

  const activeSpace = party.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const onlineCount = party.friends.filter((f) => f.online).length;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-[12px] text-[var(--text-muted)]">
        <span>
          Всего: {party.friends.length} · онлайн: {onlineCount}
        </span>
        {activeSpace && (
          <span className="truncate max-w-[160px]" title={`Текущая комната: ${activeSpace.name}`}>
            Комната: {activeSpace.name}
          </span>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!friendHandle.trim()) return;
          void partySendFriendRequest(friendHandle);
          setFriendHandle('');
        }}
        className="flex gap-1.5"
      >
        <input
          type="text"
          value={friendHandle}
          onChange={(e) => setFriendHandle(e.target.value)}
          placeholder="Добавить nick#1234"
          aria-label="Добавить друга по handle"
          className="min-w-0 flex-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
        />
        <button
          type="submit"
          className="rounded-md border border-[var(--border-strong)] px-2.5 py-1.5 text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Отправить заявку"
          aria-label="Отправить заявку в друзья"
        >
          <UserPlus className="h-3.5 w-3.5" />
        </button>
      </form>

      {party.incomingRequests.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11.5px] font-medium text-[var(--accent)]">
            Входящие заявки ({party.incomingRequests.length})
          </div>
          {party.incomingRequests.map((req) => (
            <div
              key={req.id}
              className="flex items-center justify-between rounded-md bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[13px]"
            >
              <span className="truncate font-mono-code text-[12px] text-[var(--text-primary)]">
                {req.fromUser.handle}
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void partyRespondFriendRequest(req.id, 'accept')}
                  className="rounded p-1 text-[var(--sem-add)] hover:bg-[var(--bg-canvas)]"
                  title="Принять"
                  aria-label={`Принять заявку от ${req.fromUser.handle}`}
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void partyRespondFriendRequest(req.id, 'decline')}
                  className="rounded p-1 text-[var(--sem-del)] hover:bg-[var(--bg-canvas)]"
                  title="Отклонить"
                  aria-label={`Отклонить заявку от ${req.fromUser.handle}`}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className={`${compact ? 'max-h-56' : 'max-h-72'} space-y-1 overflow-y-auto pr-0.5`}>
        {party.friends.length === 0 ? (
          <div className="py-2 text-[12px] text-[var(--text-muted)]">
            Пока нет друзей. Введи <span className="font-mono-code">nick#1234</span> выше, чтобы добавить.
          </div>
        ) : (
          party.friends.map((fr) => {
            const inSpace = activeSpace?.members.some((m) => m.id === fr.id) ?? false;
            return (
              <div
                key={fr.id}
                className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1.5 text-[13px] hover:bg-[var(--bg-hover)]/50"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      fr.online ? 'bg-[var(--sem-add)]' : 'bg-[var(--border-strong)]'
                    }`}
                  />
                  <span className="truncate text-[var(--text-primary)]">{fr.handle}</span>
                </div>
                {activeSpace &&
                  (inSpace ? (
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)]">в комнате</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void partyInviteFriend(activeSpace.id, fr.id)}
                      className="shrink-0 text-[12px] font-medium text-[var(--accent)] hover:underline"
                    >
                      + в пати
                    </button>
                  ))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
