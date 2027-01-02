import type { PartyEmoji } from '@partyvibe/shared';
import {
  isJumboEmojiMessage,
  parsePartyEmojiText,
} from '../utils/partyEmojiParser';
import { PartyEmojiImage } from './PartyEmojiImage';

interface PartyChatMessageTextProps {
  text: string;
  emojis: readonly PartyEmoji[];
}

export function PartyChatMessageText({ text, emojis }: PartyChatMessageTextProps) {
  const jumbo = isJumboEmojiMessage(text, emojis);
  const segments = parsePartyEmojiText(text, emojis);

  if (jumbo) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-1.5 leading-none">
        {segments.map((seg, idx) =>
          seg.type === 'emoji' ? (
            <PartyEmojiImage key={`${seg.emoji.id}-${idx}`} emoji={seg.emoji} size="jumbo" />
          ) : (
            <span key={idx} className="text-[32px] leading-none">
              {seg.text.trim()}
            </span>
          ),
        )}
      </div>
    );
  }

  return (
    <div className="leading-relaxed whitespace-pre-wrap break-words text-[var(--text-primary)]">
      {segments.map((seg, idx) =>
        seg.type === 'emoji' ? (
          <PartyEmojiImage
            key={`${seg.emoji.id}-${idx}`}
            emoji={seg.emoji}
            size="inline"
            className="mx-0.5"
          />
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </div>
  );
}
