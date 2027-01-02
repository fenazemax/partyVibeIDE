import { base64ToUint8 } from './audioRecorder';

export type RecentEmojiEntry =
  | { kind: 'custom'; id: string; name: string; spaceId: string }
  | { kind: 'standard'; char: string; shortcode: string };

interface CachedEmojiMedia {
  blobUrl: string;
  staticFrameUrl: string | null;
}

const mediaCache = new Map<string, CachedEmojiMedia>();
const inFlight = new Map<string, Promise<CachedEmojiMedia>>();
const RECENT_STORAGE_KEY = 'partyvibe.recentEmojis.v1';
const MAX_RECENT_EMOJIS = 24;

function cacheKey(spaceId: string, emojiId: string): string {
  return `${spaceId}:${emojiId}`;
}

function captureFirstFrame(blobUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = Math.max(1, img.naturalWidth || 64);
        const h = Math.max(1, img.naturalHeight || 64);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = blobUrl;
  });
}

export function getCachedPartyEmojiMedia(
  spaceId: string,
  emojiId: string,
): CachedEmojiMedia | null {
  return mediaCache.get(cacheKey(spaceId, emojiId)) ?? null;
}

export function loadPartyEmojiMedia(
  spaceId: string,
  emojiId: string,
  animated: boolean,
): Promise<CachedEmojiMedia> {
  const key = cacheKey(spaceId, emojiId);
  const existing = mediaCache.get(key);
  if (existing) return Promise.resolve(existing);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const task = (async () => {
    const res = await window.partyvibe.partyFetchEmoji(spaceId, emojiId);
    const bytes = base64ToUint8(res.imageBase64);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blobUrl = URL.createObjectURL(new Blob([copy], { type: res.mimeType || 'image/webp' }));
    const staticFrameUrl = animated ? await captureFirstFrame(blobUrl) : null;
    const entry: CachedEmojiMedia = { blobUrl, staticFrameUrl };
    mediaCache.set(key, entry);
    return entry;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, task);
  return task;
}

export function evictPartyEmojiMedia(spaceId: string, emojiId: string): void {
  const key = cacheKey(spaceId, emojiId);
  const existing = mediaCache.get(key);
  if (existing) {
    URL.revokeObjectURL(existing.blobUrl);
    mediaCache.delete(key);
  }
}

export function loadRecentEmojis(): RecentEmojiEntry[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RecentEmojiEntry =>
        Boolean(item) &&
        typeof item === 'object' &&
        (((item as RecentEmojiEntry).kind === 'custom' &&
          typeof (item as { id?: unknown }).id === 'string' &&
          typeof (item as { name?: unknown }).name === 'string' &&
          typeof (item as { spaceId?: unknown }).spaceId === 'string') ||
          ((item as RecentEmojiEntry).kind === 'standard' &&
            typeof (item as { char?: unknown }).char === 'string' &&
            typeof (item as { shortcode?: unknown }).shortcode === 'string')),
    );
  } catch {
    return [];
  }
}

export function recordRecentEmoji(entry: RecentEmojiEntry): RecentEmojiEntry[] {
  const prev = loadRecentEmojis();
  const filtered = prev.filter((item) => {
    if (entry.kind === 'custom' && item.kind === 'custom') {
      return !(item.id === entry.id && item.spaceId === entry.spaceId);
    }
    if (entry.kind === 'standard' && item.kind === 'standard') {
      return item.char !== entry.char;
    }
    return true;
  });
  const next = [entry, ...filtered].slice(0, MAX_RECENT_EMOJIS);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  return next;
}
