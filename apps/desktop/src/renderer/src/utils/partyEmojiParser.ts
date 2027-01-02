import {
  PARTY_EMOJI_MAX_SOURCE_BYTES,
  type PartyEmoji,
} from '@partyvibe/shared';

export type PartyEmojiSegment =
  | { type: 'text'; text: string }
  | { type: 'emoji'; emoji: PartyEmoji };

const SHORTCODE_RE = /:([a-zA-Z0-9_]{2,32}):/g;
const UNICODE_EMOJI_CLUSTER_RE = /^[\p{Extended_Pictographic}\p{Regional_Indicator}\u200D\uFE0E\uFE0F\p{Emoji_Modifier}]+$/u;
const AUTOCOMPLETE_RE = /(?:^|\s)(:[a-zA-Z0-9_]{1,32})$/;

export function buildPartyEmojiMap(emojis: readonly PartyEmoji[]): Map<string, PartyEmoji> {
  const map = new Map<string, PartyEmoji>();
  for (const emoji of emojis) {
    map.set(emoji.name.toLowerCase(), emoji);
  }
  return map;
}

export function parsePartyEmojiText(
  text: string,
  emojis: readonly PartyEmoji[],
): PartyEmojiSegment[] {
  if (!text) return [];
  if (emojis.length === 0) return [{ type: 'text', text }];

  const map = buildPartyEmojiMap(emojis);
  const segments: PartyEmojiSegment[] = [];
  let lastIndex = 0;

  for (const match of text.matchAll(SHORTCODE_RE)) {
    const full = match[0];
    const name = match[1];
    const idx = match.index ?? 0;
    const found = name ? map.get(name.toLowerCase()) : undefined;
    if (!found) continue;

    if (idx > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, idx) });
    }
    segments.push({ type: 'emoji', emoji: found });
    lastIndex = idx + full.length;
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) });
  }

  return segments.length > 0 ? segments : [{ type: 'text', text }];
}

function splitGraphemes(input: string): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    return Array.from(segmenter.segment(input), (s) => s.segment);
  }
  return Array.from(input);
}

export function isJumboEmojiMessage(
  text: string,
  emojis: readonly PartyEmoji[],
): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  const segments = parsePartyEmojiText(trimmed, emojis);
  let emojiCount = 0;

  for (const seg of segments) {
    if (seg.type === 'emoji') {
      emojiCount += 1;
      if (emojiCount > 3) return false;
      continue;
    }
    const nonSpace = seg.text.replace(/\s+/g, '');
    if (!nonSpace) continue;

    for (const grapheme of splitGraphemes(nonSpace)) {
      if (!UNICODE_EMOJI_CLUSTER_RE.test(grapheme)) {
        return false;
      }
      emojiCount += 1;
      if (emojiCount > 3) return false;
    }
  }

  return emojiCount >= 1 && emojiCount <= 3;
}

export interface EmojiAutocompleteMatch {
  start: number;
  end: number;
  query: string;
}

export function extractEmojiAutocompleteQuery(
  text: string,
  cursorPos: number,
): EmojiAutocompleteMatch | null {
  const safeCursor = Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeCursor);
  const match = AUTOCOMPLETE_RE.exec(before);
  if (!match || !match[1]) return null;
  const token = match[1];
  const start = safeCursor - token.length;
  return {
    start,
    end: safeCursor,
    query: token.slice(1),
  };
}

export function sanitizeEmojiNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '');
  const cleaned = base
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')
    .slice(0, 32);
  return cleaned;
}

export function validateEmojiBytesClient(
  bytes: Uint8Array,
  fileName: string,
  fileSize: number,
): string | null {
  if (fileSize <= 0 || bytes.length === 0) {
    return 'Выбран пустой файл.';
  }
  if (fileSize > PARTY_EMOJI_MAX_SOURCE_BYTES || bytes.length > PARTY_EMOJI_MAX_SOURCE_BYTES) {
    return 'Файл больше 1 МБ. Выберите изображение до 1 МБ.';
  }

  const lowerName = fileName.toLowerCase();
  const headText = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (
    lowerName.endsWith('.svg') ||
    headText.startsWith('<svg') ||
    (headText.startsWith('<?xml') && headText.includes('<svg')) ||
    headText.startsWith('<!doctype svg')
  ) {
    return 'SVG не поддерживается. Используйте GIF, PNG, WebP или APNG.';
  }

  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const isGif =
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61;
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if (!isPng && !isGif && !isWebp) {
    return 'Неподдерживаемый формат. Допустимы GIF, PNG, WebP и APNG.';
  }

  return null;
}
