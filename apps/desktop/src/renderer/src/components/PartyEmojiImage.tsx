import { useEffect, useState } from 'react';
import type { PartyEmoji } from '@partyvibe/shared';
import {
  getCachedPartyEmojiMedia,
  loadPartyEmojiMedia,
} from '../services/partyEmojiCache';

interface PartyEmojiImageProps {
  emoji: PartyEmoji;
  size: 'inline' | 'jumbo' | 'picker';
  className?: string;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (ev: MediaQueryListEvent) => setReduced(ev.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

const SIZE_CLASSES: Record<PartyEmojiImageProps['size'], string> = {
  inline: 'h-5 w-5 align-text-bottom',
  jumbo: 'h-10 w-10 align-middle',
  picker: 'h-7 w-7',
};

export function PartyEmojiImage({ emoji, size, className = '' }: PartyEmojiImageProps) {
  const reducedMotion = usePrefersReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [media, setMedia] = useState(() =>
    getCachedPartyEmojiMedia(emoji.spaceId, emoji.id),
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const cached = getCachedPartyEmojiMedia(emoji.spaceId, emoji.id);
    if (cached) {
      setMedia(cached);
      setFailed(false);
      return;
    }
    setFailed(false);
    void loadPartyEmojiMedia(emoji.spaceId, emoji.id, emoji.animated)
      .then((loaded) => {
        if (!cancelled) setMedia(loaded);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [emoji.spaceId, emoji.id, emoji.animated]);

  const shortcode = `:${emoji.name}:`;

  if (failed) {
    return (
      <span className="font-mono-code text-[12px] text-[var(--text-secondary)]" title={shortcode}>
        {shortcode}
      </span>
    );
  }

  if (!media) {
    return (
      <span
        className={`inline-block rounded bg-[var(--bg-hover)] ${SIZE_CLASSES[size]} ${className}`}
        title={shortcode}
        aria-label={shortcode}
      />
    );
  }

  const shouldPause = reducedMotion && emoji.animated && !hovered && Boolean(media.staticFrameUrl);
  const src = shouldPause && media.staticFrameUrl ? media.staticFrameUrl : media.blobUrl;

  return (
    <img
      src={src}
      alt={shortcode}
      title={shortcode}
      draggable={false}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`inline-block shrink-0 object-contain select-none ${SIZE_CLASSES[size]} ${className}`}
    />
  );
}
