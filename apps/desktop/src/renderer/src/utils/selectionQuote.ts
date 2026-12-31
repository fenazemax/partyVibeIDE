export const MAX_SELECTION_QUOTE_CHARS = 4000;
export const QUOTE_POPOVER_TOP_SAFE_INSET = 44;

export interface SelectionAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface QuotePopoverPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

export function normalizeSelectedText(
  raw: string,
  maxChars = MAX_SELECTION_QUOTE_CHARS,
): string {
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return '';
  if (maxChars > 0 && normalized.length > maxChars) {
    return `${normalized.slice(0, maxChars).trimEnd()}…`;
  }
  return normalized;
}

export function formatSelectionQuoteMessage(
  selectedText: string,
  comment?: string,
  maxChars = MAX_SELECTION_QUOTE_CHARS,
): string {
  const quoteBody = normalizeSelectedText(selectedText, maxChars);
  if (!quoteBody) return '';

  const blockquote = quoteBody
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');

  const trimmedComment = comment?.trim() ?? '';
  if (!trimmedComment) {
    return blockquote;
  }
  return `${blockquote}\n\n${trimmedComment}`;
}

export function appendQuoteToDraft(currentDraft: string, quoteMessage: string): string {
  const cleanedQuote = quoteMessage.trim();
  if (!cleanedQuote) return currentDraft;
  if (!currentDraft.trim()) {
    return `${cleanedQuote}\n`;
  }
  return `${currentDraft.replace(/\s+$/, '')}\n\n${cleanedQuote}\n`;
}

export function computeQuotePopoverPosition(
  anchor: SelectionAnchorRect,
  viewport: { width: number; height: number },
  popoverSize: { width: number; height: number },
  margin = 12,
  gap = 8,
): QuotePopoverPosition {
  const centerX = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(margin, viewport.width - popoverSize.width - margin);
  const left = Math.min(maxLeft, Math.max(margin, Math.round(centerX - popoverSize.width / 2)));

  const aboveTop = Math.round(anchor.top - popoverSize.height - gap);
  const belowTop = Math.round(anchor.bottom + gap);
  const maxTop = Math.max(
    QUOTE_POPOVER_TOP_SAFE_INSET,
    viewport.height - popoverSize.height - margin,
  );

  if (aboveTop >= QUOTE_POPOVER_TOP_SAFE_INSET) {
    return {
      left,
      top: Math.min(maxTop, aboveTop),
      placement: 'above',
    };
  }

  if (belowTop + popoverSize.height <= viewport.height - margin) {
    return {
      left,
      top: Math.max(QUOTE_POPOVER_TOP_SAFE_INSET, belowTop),
      placement: 'below',
    };
  }

  const spaceAbove = anchor.top - QUOTE_POPOVER_TOP_SAFE_INSET;
  const spaceBelow = viewport.height - margin - anchor.bottom;
  if (spaceBelow >= spaceAbove) {
    return {
      left,
      top: Math.min(maxTop, Math.max(QUOTE_POPOVER_TOP_SAFE_INSET, belowTop)),
      placement: 'below',
    };
  }

  return {
    left,
    top: Math.min(maxTop, Math.max(QUOTE_POPOVER_TOP_SAFE_INSET, aboveTop)),
    placement: 'above',
  };
}
