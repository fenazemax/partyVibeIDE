export interface PipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export type PipResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const PIP_MIN_WIDTH = 280;
export const PIP_DEFAULT_WIDTH = 380;
export const PIP_MARGIN = 12;
export const PIP_HEADER_HEIGHT = 36;
export const PIP_DEFAULT_ASPECT = 16 / 9;

export function normalizeAspectRatio(aspectRatio?: number): number {
  if (!aspectRatio || !Number.isFinite(aspectRatio)) return PIP_DEFAULT_ASPECT;
  return Math.min(3.5, Math.max(0.5, aspectRatio));
}

export function computePipHeightForWidth(
  width: number,
  aspectRatio = PIP_DEFAULT_ASPECT,
  headerHeight = PIP_HEADER_HEIGHT,
): number {
  const safeAspect = normalizeAspectRatio(aspectRatio);
  return Math.round(width / safeAspect + headerHeight);
}

export function computeMaxPipWidth(
  viewport: ViewportSize,
  aspectRatio = PIP_DEFAULT_ASPECT,
  headerHeight = PIP_HEADER_HEIGHT,
): number {
  const safeAspect = normalizeAspectRatio(aspectRatio);
  const maxByW = Math.max(PIP_MIN_WIDTH, viewport.width - PIP_MARGIN * 2);
  const availVideoH = Math.max(120, viewport.height - PIP_MARGIN * 2 - headerHeight);
  const maxByH = Math.floor(availVideoH * safeAspect);
  return Math.max(PIP_MIN_WIDTH, Math.min(maxByW, maxByH));
}

export function defaultPipRect(
  viewport: ViewportSize,
  aspectRatio = PIP_DEFAULT_ASPECT,
  headerHeight = PIP_HEADER_HEIGHT,
): PipRect {
  const maxW = computeMaxPipWidth(viewport, aspectRatio, headerHeight);
  const width = Math.min(PIP_DEFAULT_WIDTH, maxW);
  const height = computePipHeightForWidth(width, aspectRatio, headerHeight);
  return clampPipRect(
    {
      left: viewport.width - width - 24,
      top: viewport.height - height - 24,
      width,
      height,
    },
    viewport,
    aspectRatio,
    headerHeight,
  );
}

export function clampPipRect(
  rect: PipRect,
  viewport: ViewportSize,
  aspectRatio = PIP_DEFAULT_ASPECT,
  headerHeight = PIP_HEADER_HEIGHT,
): PipRect {
  const safeAspect = normalizeAspectRatio(aspectRatio);
  const maxW = computeMaxPipWidth(viewport, safeAspect, headerHeight);
  const width = Math.min(Math.max(PIP_MIN_WIDTH, Math.round(rect.width)), maxW);
  const height = computePipHeightForWidth(width, safeAspect, headerHeight);
  const maxLeft = Math.max(PIP_MARGIN, viewport.width - PIP_MARGIN - width);
  const maxTop = Math.max(PIP_MARGIN, viewport.height - PIP_MARGIN - height);
  const left = Math.min(Math.max(PIP_MARGIN, Math.round(rect.left)), maxLeft);
  const top = Math.min(Math.max(PIP_MARGIN, Math.round(rect.top)), maxTop);
  return { left, top, width, height };
}

export function resizePipRect(
  origin: PipRect,
  handle: PipResizeHandle,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  aspectRatio = PIP_DEFAULT_ASPECT,
  headerHeight = PIP_HEADER_HEIGHT,
): PipRect {
  const safeAspect = normalizeAspectRatio(aspectRatio);
  const maxW = computeMaxPipWidth(viewport, safeAspect, headerHeight);
  const originRight = origin.left + origin.width;
  const originBottom = origin.top + origin.height;
  const originVideoH = Math.max(1, origin.height - headerHeight);

  let targetWidth = origin.width;
  if (handle === 'e' || handle === 'w') {
    const deltaW = handle === 'e' ? dx : -dx;
    targetWidth = origin.width + deltaW;
  } else if (handle === 'n' || handle === 's') {
    const deltaH = handle === 's' ? dy : -dy;
    const nextVideoH = Math.max(1, originVideoH + deltaH);
    targetWidth = nextVideoH * safeAspect;
  } else {
    const deltaW = handle.includes('e') ? dx : -dx;
    const deltaH = handle.includes('s') ? dy : -dy;
    const widthFromW = origin.width + deltaW;
    const widthFromH = Math.max(1, originVideoH + deltaH) * safeAspect;
    // Choose whichever axis changed more relative to the origin
    targetWidth =
      Math.abs(widthFromW - origin.width) >= Math.abs(widthFromH - origin.width)
        ? widthFromW
        : widthFromH;
  }

  // Respect anchored edges when capping width inside viewport
  let maxAllowedWidth = maxW;
  if (handle.includes('w')) {
    maxAllowedWidth = Math.min(maxAllowedWidth, originRight - PIP_MARGIN);
  } else if (handle.includes('e')) {
    maxAllowedWidth = Math.min(maxAllowedWidth, viewport.width - PIP_MARGIN - origin.left);
  }
  if (handle.includes('n')) {
    const availH = Math.max(1, originBottom - PIP_MARGIN - headerHeight);
    maxAllowedWidth = Math.min(maxAllowedWidth, Math.floor(availH * safeAspect));
  } else if (handle.includes('s')) {
    const availH = Math.max(1, viewport.height - PIP_MARGIN - origin.top - headerHeight);
    maxAllowedWidth = Math.min(maxAllowedWidth, Math.floor(availH * safeAspect));
  }

  const width = Math.min(
    Math.max(PIP_MIN_WIDTH, Math.round(targetWidth)),
    Math.max(PIP_MIN_WIDTH, maxAllowedWidth),
  );
  const height = computePipHeightForWidth(width, safeAspect, headerHeight);

  let left = origin.left;
  let top = origin.top;

  if (handle.includes('w')) {
    left = originRight - width;
  } else if (handle === 'n' || handle === 's') {
    left = origin.left + Math.round((origin.width - width) / 2);
  }

  if (handle.includes('n')) {
    top = originBottom - height;
  } else if (handle === 'e' || handle === 'w') {
    top = origin.top + Math.round((origin.height - height) / 2);
  }

  return clampPipRect({ left, top, width, height }, viewport, safeAspect, headerHeight);
}
