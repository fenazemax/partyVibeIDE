import type { DisplayRect } from '../preload/stream-window';
export type { DisplayRect, StreamDisplayInfo, StreamWindowState } from '../preload/stream-window';

export function isBoundsVisibleOnDisplays(
  bounds: DisplayRect,
  workAreas: DisplayRect[],
): boolean {
  if (
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width < 120 ||
    bounds.height < 80
  ) {
    return false;
  }
  return workAreas.some((workArea) => {
    const overlapX =
      Math.min(bounds.x + bounds.width, workArea.x + workArea.width) -
      Math.max(bounds.x, workArea.x);
    const overlapY =
      Math.min(bounds.y + bounds.height, workArea.y + workArea.height) -
      Math.max(bounds.y, workArea.y);
    return overlapX >= 80 && overlapY >= 60;
  });
}

export function computeCenteredBoundsOnDisplay(
  workArea: DisplayRect,
  preferredWidth = 960,
  preferredHeight = 540,
): DisplayRect {
  const maxW = Math.max(420, Math.floor(workArea.width * 0.9));
  const maxH = Math.max(260, Math.floor(workArea.height * 0.9));
  const width = Math.min(Math.max(420, Math.round(preferredWidth)), maxW);
  const height = Math.min(Math.max(260, Math.round(preferredHeight)), maxH);
  const x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2));
  const y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2));
  return { x, y, width, height };
}
