export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StreamDisplayInfo {
  id: number;
  label: string;
  bounds: DisplayRect;
  workArea: DisplayRect;
  isPrimary: boolean;
  isCurrent: boolean;
}

export interface StreamWindowState {
  open: boolean;
  fullscreen: boolean;
  alwaysOnTop: boolean;
  displayId: number | null;
}
