export interface ReaderRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ReaderViewport {
  width: number;
  height: number;
}

export type ReaderResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const READER_MIN_WIDTH = 400;
export const READER_MIN_HEIGHT = 280;
export const READER_TOP_SAFE_INSET = 42;
export const READER_EDGE_MARGIN = 12;

export function defaultReaderRect(viewport: ReaderViewport): ReaderRect {
  const maxWidth = Math.max(READER_MIN_WIDTH, viewport.width - READER_EDGE_MARGIN * 2);
  const maxHeight = Math.max(
    READER_MIN_HEIGHT,
    viewport.height - READER_TOP_SAFE_INSET - READER_EDGE_MARGIN,
  );
  const width = Math.min(820, Math.max(READER_MIN_WIDTH, Math.round(viewport.width * 0.62)), maxWidth);
  const height = Math.min(620, Math.max(READER_MIN_HEIGHT, Math.round(viewport.height * 0.72)), maxHeight);
  const left = Math.max(READER_EDGE_MARGIN, Math.round((viewport.width - width) / 2));
  const top = Math.max(
    READER_TOP_SAFE_INSET,
    Math.round((viewport.height - height) / 2),
  );
  return clampReaderRect({ left, top, width, height }, viewport);
}

export function clampReaderRect(rect: ReaderRect, viewport: ReaderViewport): ReaderRect {
  const availWidth = Math.max(READER_MIN_WIDTH, viewport.width - READER_EDGE_MARGIN * 2);
  const availHeight = Math.max(
    READER_MIN_HEIGHT,
    viewport.height - READER_TOP_SAFE_INSET - READER_EDGE_MARGIN,
  );
  const width = Math.min(availWidth, Math.max(READER_MIN_WIDTH, Math.round(rect.width)));
  const height = Math.min(availHeight, Math.max(READER_MIN_HEIGHT, Math.round(rect.height)));

  const maxLeft = Math.max(READER_EDGE_MARGIN, viewport.width - width - READER_EDGE_MARGIN);
  const maxTop = Math.max(READER_TOP_SAFE_INSET, viewport.height - height - READER_EDGE_MARGIN);

  const left = Math.min(maxLeft, Math.max(READER_EDGE_MARGIN, Math.round(rect.left)));
  const top = Math.min(maxTop, Math.max(READER_TOP_SAFE_INSET, Math.round(rect.top)));

  return { left, top, width, height };
}

export function resizeReaderRect(
  origin: ReaderRect,
  handle: ReaderResizeHandle,
  dx: number,
  dy: number,
  viewport: ReaderViewport,
): ReaderRect {
  let { left, top, width, height } = origin;
  const right = origin.left + origin.width;
  const bottom = origin.top + origin.height;

  if (handle.includes('e')) {
    width = origin.width + dx;
  }
  if (handle.includes('w')) {
    const nextWidth = Math.max(READER_MIN_WIDTH, origin.width - dx);
    left = right - nextWidth;
    width = nextWidth;
  }
  if (handle.includes('s')) {
    height = origin.height + dy;
  }
  if (handle.includes('n')) {
    const nextHeight = Math.max(READER_MIN_HEIGHT, origin.height - dy);
    top = bottom - nextHeight;
    height = nextHeight;
  }

  return clampReaderRect({ left, top, width, height }, viewport);
}

export function formatReaderQuote(opts: {
  filePath: string;
  selectedText: string;
  startLine?: number;
  endLine?: number;
}): string {
  const cleaned = opts.selectedText.replace(/\r\n?/g, '\n').trim();
  if (!cleaned) return '';

  let lineSuffix = '';
  if (typeof opts.startLine === 'number' && opts.startLine > 0) {
    if (typeof opts.endLine === 'number' && opts.endLine > opts.startLine) {
      lineSuffix = ` (строки ${opts.startLine}–${opts.endLine})`;
    } else {
      lineSuffix = ` (строка ${opts.startLine})`;
    }
  }

  const header = `> Из \`${opts.filePath}\`${lineSuffix}:`;
  const quotedLines = cleaned
    .split('\n')
    .map((line) => (line.length > 0 ? `> ${line}` : '>'))
    .join('\n');
  return `${header}\n${quotedLines}`;
}

export function computeLineRangeForSelection(
  fullContent: string,
  selectedText: string,
): { startLine: number; endLine: number } | undefined {
  const needle = selectedText.replace(/\r\n?/g, '\n').trim();
  if (!needle) return undefined;
  const normalized = fullContent.replace(/\r\n?/g, '\n');
  const idx = normalized.indexOf(needle);
  if (idx === -1) return undefined;
  const startLine = normalized.slice(0, idx).split('\n').length;
  const lineSpan = needle.split('\n').length;
  return { startLine, endLine: startLine + lineSpan - 1 };
}
