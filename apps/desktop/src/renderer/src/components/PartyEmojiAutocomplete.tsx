import type { PartyEmoji } from '@partyvibe/shared';
import type { StandardEmojiItem } from '../data/standardEmojis';
import { PartyEmojiImage } from './PartyEmojiImage';

export type EmojiAutocompleteSuggestion =
  | { kind: 'custom'; emoji: PartyEmoji }
  | { kind: 'standard'; item: StandardEmojiItem };

interface PartyEmojiAutocompleteProps {
  items: EmojiAutocompleteSuggestion[];
  activeIndex: number;
  onSelect: (item: EmojiAutocompleteSuggestion) => void;
  onHoverIndex: (index: number) => void;
}

export function PartyEmojiAutocomplete({
  items,
  activeIndex,
  onSelect,
  onHoverIndex,
}: PartyEmojiAutocompleteProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="listbox"
      aria-label="Автокомплит смайликов"
      className="absolute right-3 bottom-full left-3 z-30 mb-1.5 max-h-56 overflow-y-auto rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-1.5 shadow-2xl"
    >
      {items.map((item, idx) => {
        const active = idx === activeIndex;
        const key = item.kind === 'custom' ? `c:${item.emoji.id}` : `s:${item.item.shortcode}`;
        return (
          <button
            key={key}
            type="button"
            role="option"
            aria-selected={active}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(item);
            }}
            onMouseEnter={() => onHoverIndex(idx)}
            className={`flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[12.5px] transition-colors duration-150 ${
              active
                ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
          >
            <span className="flex h-5 w-5 shrink-0 items-center justify-center">
              {item.kind === 'custom' ? (
                <PartyEmojiImage emoji={item.emoji} size="inline" />
              ) : (
                <span className="text-[16px] leading-none">{item.item.char}</span>
              )}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono-code text-[12px]">
              :{item.kind === 'custom' ? item.emoji.name : item.item.shortcode}:
            </span>
            {item.kind === 'custom' && (
              <span className="shrink-0 text-[11px] text-[var(--text-muted)]">Пати</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
