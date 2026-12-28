import { useEffect, useMemo, useState } from 'react';
import { Check, Grid3x3, Pencil, Shuffle, Sparkles, X } from 'lucide-react';
import type { PartySpace } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';

export function BingoToggleButton({ space }: { space: PartySpace }) {
  const party = useAdeStore((s) => s.party);
  const bingoOpen = useAdeStore((s) => s.bingoOpen);
  const setBingoOpen = useAdeStore((s) => s.setBingoOpen);
  const partyBingoNew = useAdeStore((s) => s.partyBingoNew);

  const card = space.bingoCard ?? null;
  const checkedCount = card ? card.cells.filter((c) => Boolean(c.checkedBy)).length : 0;
  const hasLine = (card?.completedLines.length ?? 0) > 0;
  const hasHint = card ? card.cells.some((c) => c.hinted && !c.checkedBy) : false;

  const handleClick = () => {
    const next = !bingoOpen;
    setBingoOpen(next);
    if (next && !card && party?.connected) {
      void partyBingoNew();
    }
  };

  return (
    <button
      type="button"
      disabled={!party?.connected}
      onClick={handleClick}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors duration-150 disabled:opacity-40 ${
        bingoOpen
          ? 'border-[var(--accent)]/70 bg-[var(--accent)]/15 text-[var(--text-primary)]'
          : hasLine
            ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
            : 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-hover)]'
      }`}
      title="Бинго вайбкодера 3×3"
    >
      {card?.fullHouse ? (
        <span className="bingo-emoji-animated text-[12px] leading-none" aria-hidden="true">
          🏆
        </span>
      ) : hasLine ? (
        <span className="bingo-emoji-animated text-[12px] leading-none" aria-hidden="true">
          🎉
        </span>
      ) : (
        <Grid3x3 className="h-3 w-3 text-[var(--accent)]" />
      )}
      <span>Бинго</span>
      {card && (
        <span className="tabular text-[10.5px] text-[var(--text-muted)]">{checkedCount}/9</span>
      )}
      {hasHint && !bingoOpen && (
        <span
          className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400"
          title="Есть подсказка от сервера"
        />
      )}
    </button>
  );
}

export function BingoDrawer({ space }: { space: PartySpace }) {
  const party = useAdeStore((s) => s.party);
  const bingoOpen = useAdeStore((s) => s.bingoOpen);
  const setBingoOpen = useAdeStore((s) => s.setBingoOpen);
  const partyBingoNew = useAdeStore((s) => s.partyBingoNew);
  const partyBingoToggle = useAdeStore((s) => s.partyBingoToggle);
  const partyBingoEdit = useAdeStore((s) => s.partyBingoEdit);

  const card = space.bingoCard ?? null;
  const [confirmReset, setConfirmReset] = useState(false);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editText, setEditText] = useState('');
  const [burstKey, setBurstKey] = useState<number>(0);

  const checkedCount = card ? card.cells.filter((c) => Boolean(c.checkedBy)).length : 0;

  const winningCellSet = useMemo(() => {
    const set = new Set<number>();
    if (card) {
      for (const line of card.completedLines) {
        for (const idx of line) set.add(idx);
      }
    }
    return set;
  }, [card]);

  useEffect(() => {
    setConfirmReset(false);
    setEditingIndex(null);
  }, [card?.id]);

  useEffect(() => {
    if (card?.lastBingoAt) {
      setBurstKey(card.lastBingoAt);
    }
  }, [card?.lastBingoAt]);

  if (!bingoOpen) return null;

  const handleRequestNew = () => {
    if (checkedCount > 0 && !confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    void partyBingoNew();
  };

  const commitEdit = () => {
    if (!card || editingIndex === null) return;
    const trimmed = editText.trim();
    if (trimmed) {
      void partyBingoEdit(card.id, editingIndex, trimmed);
    }
    setEditingIndex(null);
    setEditText('');
  };

  return (
    <div className="relative shrink-0 overflow-hidden border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-3.5 py-2.5 text-[12px]">
      {/* Animated celebration burst on new BINGO / Full-House */}
      {burstKey > 0 && (card?.completedLines.length ?? 0) > 0 && (
        <div
          key={burstKey}
          className="pointer-events-none absolute inset-x-0 top-1 flex justify-around text-[16px]"
          aria-hidden="true"
        >
          <span className="bingo-confetti-emoji" style={{ animationDelay: '0ms' }}>
            🎉
          </span>
          <span className="bingo-confetti-emoji" style={{ animationDelay: '120ms' }}>
            ✨
          </span>
          <span className="bingo-confetti-emoji" style={{ animationDelay: '60ms' }}>
            {card?.fullHouse ? '🏆' : '🔥'}
          </span>
          <span className="bingo-confetti-emoji" style={{ animationDelay: '180ms' }}>
            🥳
          </span>
        </div>
      )}

      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {card?.fullHouse ? (
            <span className="bingo-emoji-animated text-[14px] leading-none" aria-hidden="true">
              🏆
            </span>
          ) : (card?.completedLines.length ?? 0) > 0 ? (
            <span className="bingo-emoji-animated text-[14px] leading-none" aria-hidden="true">
              🎉
            </span>
          ) : (
            <Grid3x3 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          )}
          <span className="truncate font-medium text-[var(--text-primary)]">
            {card?.fullHouse
              ? 'Фулл-хаус 9/9!'
              : (card?.completedLines.length ?? 0) > 0
                ? `БИНГО! (${card!.completedLines.length})`
                : 'Бинго вайбкодера'}
          </span>
          {card && (
            <span className="tabular text-[11px] text-[var(--text-muted)]">{checkedCount}/9</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {confirmReset ? (
            <div className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px]">
              <span className="text-amber-300">Сбросить?</span>
              <button
                type="button"
                onClick={handleRequestNew}
                className="font-medium text-white hover:underline"
              >
                Да
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                Нет
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!party?.connected}
              onClick={handleRequestNew}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
              title="Сгенерировать новую карточку 3×3"
            >
              <Shuffle className="h-3 w-3" />
              <span>Новая</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setBingoOpen(false)}
            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            title="Свернуть Бинго"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      {!card ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2 text-[11.5px] text-[var(--text-secondary)]">
          <span>Карточка ещё не создана.</span>
          <button
            type="button"
            disabled={!party?.connected}
            onClick={() => void partyBingoNew()}
            className="rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-40"
          >
            Создать 3×3
          </button>
        </div>
      ) : (
        <div className="mt-2 grid grid-cols-3 gap-1.5">
          {card.cells.map((cell) => {
            const isChecked = Boolean(cell.checkedBy);
            const inWinningLine = winningCellSet.has(cell.index);
            const isEditing = editingIndex === cell.index;

            if (isEditing) {
              return (
                <div
                  key={cell.index}
                  className="flex min-h-[72px] flex-col justify-between gap-1 rounded-md border border-[var(--accent)] bg-[var(--bg-canvas)] p-1.5"
                >
                  <textarea
                    value={editText}
                    maxLength={90}
                    rows={2}
                    autoFocus
                    onChange={(e) => setEditText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        commitEdit();
                      } else if (e.key === 'Escape') {
                        setEditingIndex(null);
                      }
                    }}
                    className="w-full resize-none bg-transparent text-[11px] leading-tight text-[var(--text-primary)] focus:outline-none"
                  />
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingIndex(null)}
                      className="rounded px-1 text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                      Отмена
                    </button>
                    <button
                      type="button"
                      onClick={commitEdit}
                      className="rounded bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-medium text-white"
                    >
                      Ок
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={cell.index}
                className={`group relative flex min-h-[72px] flex-col justify-between rounded-md border p-1.5 text-left transition-colors duration-150 ${
                  inWinningLine
                    ? 'border-emerald-400/80 bg-emerald-500/20 text-[var(--text-primary)]'
                    : isChecked
                      ? 'border-[var(--accent)]/60 bg-[var(--accent)]/15 text-[var(--text-primary)]'
                      : cell.hinted
                        ? 'border-amber-400/70 bg-amber-500/10 text-[var(--text-primary)] hover:bg-amber-500/15'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                }`}
              >
                <button
                  type="button"
                  disabled={!party?.connected}
                  onClick={() => void partyBingoToggle(card.id, cell.index)}
                  title={
                    isChecked
                      ? `Закрыл ${cell.checkedBy!.handle} (клик — снять)`
                      : cell.hinted && cell.hintReason
                        ? `Подсказка: ${cell.hintReason} (клик — отметить)`
                        : 'Клик — отметить клетку'
                  }
                  className="flex flex-1 flex-col justify-between text-left focus:outline-none"
                >
                  <span className="line-clamp-3 pr-3 text-[11px] leading-snug font-medium">
                    {cell.text}
                  </span>

                  <div className="mt-1 flex items-center justify-between gap-1 text-[10px]">
                    {isChecked ? (
                      <span
                        className="inline-flex min-w-0 items-center gap-0.5 truncate font-medium"
                        style={{ color: cell.checkedBy!.avatarColor }}
                      >
                        <Check className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{cell.checkedBy!.handle.split('#')[0]}</span>
                      </span>
                    ) : cell.hinted ? (
                      <span className="inline-flex items-center gap-0.5 text-amber-300">
                        <Sparkles className="h-2.5 w-2.5 animate-pulse" />
                        <span>Случилось?</span>
                      </span>
                    ) : (
                      <span className="text-transparent select-none">.</span>
                    )}
                  </div>
                </button>

                {!isChecked && party?.connected && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingIndex(cell.index);
                      setEditText(cell.text);
                    }}
                    className="absolute top-1 right-1 rounded p-0.5 text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] group-hover:opacity-100"
                    title="Изменить текст клетки"
                  >
                    <Pencil className="h-2.5 w-2.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
