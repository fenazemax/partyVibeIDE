/**
 * Shared desktop window chrome dimensions so Electron's Windows titleBarOverlay
 * and the renderer <header> always stay in sync across themes and DPI scales.
 */
export const TITLEBAR_HEIGHT = 40;
export const TITLEBAR_OVERLAY_HEIGHT = TITLEBAR_HEIGHT - 1;
