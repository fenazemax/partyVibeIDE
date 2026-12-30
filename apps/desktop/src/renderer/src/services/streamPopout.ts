import type { StreamDisplayInfo, StreamWindowState } from '../../../preload/stream-window';
import { streamManager } from './streamManager';
import { useAdeStore } from '../store/adeStore';

export interface StreamPopoutOpenOptions {
  stream: MediaStream;
  title: string;
  displayId?: number;
  fullscreen?: boolean;
}

const SVG_ATTRS =
  'width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;flex-shrink:0;"';

const ICON_VOLUME_ON = `<svg ${SVG_ATTRS}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_VOLUME_OFF = `<svg ${SVG_ATTRS}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>`;
const ICON_MONITOR = `<svg ${SVG_ATTRS}><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
const ICON_PIN = `<svg ${SVG_ATTRS}><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>`;
const ICON_MAXIMIZE = `<svg ${SVG_ATTRS}><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>`;
const ICON_MINIMIZE = `<svg ${SVG_ATTRS}><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`;

type PopoutListener = (open: boolean) => void;

class StreamPopoutController {
  private win: Window | null = null;
  private video: HTMLVideoElement | null = null;
  private bar: HTMLDivElement | null = null;
  private labelEl: HTMLSpanElement | null = null;
  private muteBtn: HTMLButtonElement | null = null;
  private pinBtn: HTMLButtonElement | null = null;
  private fsBtn: HTMLButtonElement | null = null;
  private monitorWrap: HTMLDivElement | null = null;
  private monitorSelect: HTMLSelectElement | null = null;
  private hideTimer: number | null = null;
  private pointerOverBar = false;
  private currentStream: MediaStream | null = null;
  private windowState: StreamWindowState = {
    open: false,
    fullscreen: false,
    alwaysOnTop: false,
    displayId: null,
  };
  private unsubscribeWindowState: (() => void) | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private listeners = new Set<PopoutListener>();

  isOpen(): boolean {
    return Boolean(this.win && !this.win.closed);
  }

  subscribe(listener: PopoutListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const open = this.isOpen();
    for (const listener of this.listeners) {
      listener(open);
    }
  }

  private ensureSubscriptions(): void {
    if (!this.unsubscribeWindowState && window.partyvibe?.onStreamWindowState) {
      this.unsubscribeWindowState = window.partyvibe.onStreamWindowState((state) => {
        this.windowState = state;
        this.applyWindowStateUi();
        if (state.open) {
          void this.refreshDisplays();
        }
      });
    }
    if (!this.unsubscribeStore) {
      this.unsubscribeStore = useAdeStore.subscribe(() => {
        if (this.video) {
          streamManager.applyAudioSettings(this.video);
          this.updateAudioButton();
        }
      });
    }
  }

  open(opts: StreamPopoutOpenOptions): boolean {
    this.ensureSubscriptions();
    this.currentStream = opts.stream;

    const alreadyOpen = this.isOpen();
    if (alreadyOpen && this.win) {
      this.updateStream(opts.stream, opts.title);
      this.win.focus();
      if (opts.displayId !== undefined || opts.fullscreen !== undefined) {
        void window.partyvibe
          ?.moveStreamWindowToDisplay?.({
            displayId: opts.displayId,
            fullscreen: opts.fullscreen,
          })
          .catch(() => {});
      }
      return true;
    }

    const win = window.open(
      'about:blank',
      'partyvibe-stream-popout',
      'width=960,height=540,resizable=yes',
    );
    if (!win) {
      return false;
    }

    this.win = win;
    this.buildDom(win, opts.stream, opts.title);
    this.notify();

    // Give Electron did-create-window a brief tick to attach the BrowserWindow handle
    window.setTimeout(() => {
      if (!this.isOpen()) return;
      void this.refreshDisplays();
      if (opts.displayId !== undefined || opts.fullscreen !== undefined) {
        void window.partyvibe
          ?.moveStreamWindowToDisplay?.({
            displayId: opts.displayId,
            fullscreen: opts.fullscreen,
          })
          .catch(() => {});
      } else {
        void window.partyvibe
          ?.getStreamWindowState?.()
          .then((st) => {
            this.windowState = st;
            this.applyWindowStateUi();
          })
          .catch(() => {});
      }
    }, 60);

    return true;
  }

  updateStream(stream: MediaStream, title?: string): void {
    this.currentStream = stream;
    if (this.video) {
      if (this.video.srcObject !== stream) {
        this.video.srcObject = stream;
      }
      streamManager.applyAudioSettings(this.video);
      void this.video.play().catch(() => {});
    }
    if (title && this.win && !this.win.closed) {
      this.win.document.title = `${title} · PartyVibe Stream`;
      if (this.labelEl) this.labelEl.textContent = title;
    }
    this.updateAudioButton();
  }

  focus(): void {
    if (this.win && !this.win.closed) {
      this.win.focus();
    }
  }

  close(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    const target = this.win;
    this.cleanupRefs();
    if (target && !target.closed) {
      target.close();
    }
    this.notify();
  }

  private cleanupRefs(): void {
    this.win = null;
    this.video = null;
    this.bar = null;
    this.labelEl = null;
    this.muteBtn = null;
    this.pinBtn = null;
    this.fsBtn = null;
    this.monitorWrap = null;
    this.monitorSelect = null;
    this.pointerOverBar = false;
    this.windowState = { open: false, fullscreen: false, alwaysOnTop: false, displayId: null };
  }

  private buildDom(win: Window, stream: MediaStream, title: string): void {
    const doc = win.document;
    doc.title = `${title} · PartyVibe Stream`;
    doc.body.innerHTML = '';
    doc.body.style.cssText =
      'margin:0;background:#000;overflow:hidden;position:relative;display:flex;flex-direction:column;height:100vh;width:100vw;font-family:system-ui,-apple-system,sans-serif;color:#f3f1ea;user-select:none;';

    const bar = doc.createElement('div');
    bar.style.cssText =
      'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 12px;background:rgba(20,21,19,0.94);border-bottom:1px solid rgba(255,255,255,0.12);font-size:12.5px;flex-shrink:0;z-index:20;backdrop-filter:blur(8px);transition:opacity 180ms ease, transform 180ms ease;';

    const left = doc.createElement('div');
    left.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';

    const liveDot = doc.createElement('span');
    liveDot.style.cssText =
      'width:7px;height:7px;border-radius:999px;background:#34d399;flex-shrink:0;box-shadow:0 0 8px rgba(52,211,153,0.65);';

    const label = doc.createElement('span');
    label.textContent = title;
    label.style.cssText =
      'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:500;color:#f3f1ea;';

    left.appendChild(liveDot);
    left.appendChild(label);

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;align-items:center;gap:6px;flex-shrink:0;';

    const makeBtn = (btnTitle: string): HTMLButtonElement => {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.title = btnTitle;
      btn.style.cssText =
        'display:inline-flex;align-items:center;gap:5px;background:#222420;color:#f3f1ea;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:4px 8px;font-size:12px;cursor:pointer;line-height:1.2;transition:background 120ms ease,border-color 120ms ease;';
      btn.addEventListener('mouseenter', () => {
        btn.style.background = '#2e312b';
      });
      btn.addEventListener('mouseleave', () => {
        btn.style.background = btn.dataset.active === '1' ? '#2c362c' : '#222420';
      });
      return btn;
    };

    const muteBtn = makeBtn('Включить/выключить звук');
    muteBtn.addEventListener('click', () => {
      useAdeStore.getState().toggleStreamMute();
      if (this.video) streamManager.applyAudioSettings(this.video);
      this.updateAudioButton();
    });

    const monitorWrap = doc.createElement('div');
    monitorWrap.style.cssText =
      'display:none;align-items:center;gap:5px;background:#222420;border:1px solid rgba(255,255,255,0.14);border-radius:6px;padding:3px 7px;color:#d6d3c9;';
    const monitorIcon = doc.createElement('span');
    monitorIcon.innerHTML = ICON_MONITOR;
    monitorIcon.style.cssText = 'display:inline-flex;align-items:center;color:#b8b4aa;';

    const monitorSelect = doc.createElement('select');
    monitorSelect.title = 'Перенести стрим на другой монитор';
    monitorSelect.style.cssText =
      'background:transparent;color:#f3f1ea;border:none;outline:none;font-size:12px;cursor:pointer;max-width:170px;';
    monitorSelect.addEventListener('change', () => {
      const nextId = Number.parseInt(monitorSelect.value, 10);
      if (!Number.isFinite(nextId)) return;
      void window.partyvibe
        ?.moveStreamWindowToDisplay?.({
          displayId: nextId,
          fullscreen: this.windowState.fullscreen,
        })
        .catch(() => {});
    });
    monitorWrap.appendChild(monitorIcon);
    monitorWrap.appendChild(monitorSelect);

    const pinBtn = makeBtn('Поверх всех окон');
    pinBtn.innerHTML = `${ICON_PIN}<span>Поверх</span>`;
    pinBtn.addEventListener('click', () => {
      void window.partyvibe
        ?.setStreamWindowAlwaysOnTop?.(!this.windowState.alwaysOnTop)
        .catch(() => {});
    });

    const fsBtn = makeBtn('На весь экран (F или двойной клик)');
    fsBtn.innerHTML = `${ICON_MAXIMIZE}<span>Во весь экран</span>`;
    const toggleFullscreen = () => {
      void window.partyvibe
        ?.setStreamWindowFullscreen?.(!this.windowState.fullscreen)
        .catch(() => {});
    };
    fsBtn.addEventListener('click', toggleFullscreen);

    const backBtn = makeBtn('Вернуть стрим в PiP');
    backBtn.textContent = 'В PiP';
    backBtn.style.background = 'transparent';
    backBtn.style.color = '#b8b4aa';
    backBtn.addEventListener('click', () => this.close());

    actions.appendChild(muteBtn);
    actions.appendChild(monitorWrap);
    actions.appendChild(pinBtn);
    actions.appendChild(fsBtn);
    actions.appendChild(backBtn);
    bar.appendChild(left);
    bar.appendChild(actions);

    const stage = doc.createElement('div');
    stage.style.cssText =
      'flex:1;min-height:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#000;overflow:hidden;';

    const video = doc.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.controls = false;
    video.disablePictureInPicture = true;
    video.style.cssText = 'width:100%;height:100%;object-fit:contain;background:#000;display:block;';
    video.srcObject = stream;
    streamManager.applyAudioSettings(video);

    // Live stream must never stay paused (blocks Space / OS media pause key)
    video.addEventListener('pause', () => {
      if (this.currentStream?.active && this.win && !this.win.closed) {
        void video.play().catch(() => {});
      }
    });
    video.addEventListener('dblclick', toggleFullscreen);

    stage.appendChild(video);
    doc.body.appendChild(bar);
    doc.body.appendChild(stage);
    void video.play().catch(() => {});

    bar.addEventListener('mouseenter', () => {
      this.pointerOverBar = true;
      this.showBarTemporarily(false);
    });
    bar.addEventListener('mouseleave', () => {
      this.pointerOverBar = false;
      if (this.windowState.fullscreen) {
        this.scheduleBarHide();
      }
    });

    win.addEventListener('mousemove', (e: MouseEvent) => {
      if (!this.windowState.fullscreen) return;
      if (e.clientY <= 72 || this.pointerOverBar) {
        this.showBarTemporarily(!this.pointerOverBar);
      }
    });

    win.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.windowState.fullscreen) {
        e.preventDefault();
        void window.partyvibe?.setStreamWindowFullscreen?.(false).catch(() => {});
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault();
      }
    });

    win.addEventListener('beforeunload', () => {
      if (this.hideTimer !== null) {
        window.clearTimeout(this.hideTimer);
        this.hideTimer = null;
      }
      this.cleanupRefs();
      this.notify();
    });

    this.bar = bar;
    this.labelEl = label;
    this.muteBtn = muteBtn;
    this.pinBtn = pinBtn;
    this.fsBtn = fsBtn;
    this.monitorWrap = monitorWrap;
    this.monitorSelect = monitorSelect;
    this.video = video;

    this.updateAudioButton();
    this.applyWindowStateUi();
  }

  private updateAudioButton(): void {
    if (!this.muteBtn) return;
    const { streamMuted, streamVolume } = useAdeStore.getState();
    const muted = streamMuted || streamVolume === 0;
    this.muteBtn.innerHTML = muted
      ? `${ICON_VOLUME_OFF}<span>Без звука</span>`
      : `${ICON_VOLUME_ON}<span>${streamVolume}%</span>`;
    this.muteBtn.style.color = muted ? '#f87171' : '#f3f1ea';
  }

  private applyWindowStateUi(): void {
    if (this.pinBtn) {
      const pinned = this.windowState.alwaysOnTop;
      this.pinBtn.dataset.active = pinned ? '1' : '0';
      this.pinBtn.style.background = pinned ? '#2c362c' : '#222420';
      this.pinBtn.style.borderColor = pinned ? 'rgba(94,234,158,0.55)' : 'rgba(255,255,255,0.14)';
      this.pinBtn.style.color = pinned ? '#86efac' : '#f3f1ea';
    }

    if (this.fsBtn) {
      const fs = this.windowState.fullscreen;
      this.fsBtn.innerHTML = fs
        ? `${ICON_MINIMIZE}<span>Окно</span>`
        : `${ICON_MAXIMIZE}<span>Во весь экран</span>`;
    }

    if (this.bar) {
      if (this.windowState.fullscreen) {
        this.bar.style.position = 'absolute';
        this.bar.style.top = '0';
        this.bar.style.left = '0';
        this.bar.style.right = '0';
        this.bar.style.borderBottom = '1px solid rgba(255,255,255,0.1)';
        this.showBarTemporarily(true);
      } else {
        if (this.hideTimer !== null) {
          window.clearTimeout(this.hideTimer);
          this.hideTimer = null;
        }
        this.bar.style.position = 'relative';
        this.bar.style.opacity = '1';
        this.bar.style.transform = 'translateY(0)';
        this.bar.style.pointerEvents = 'auto';
      }
    }
  }

  private showBarTemporarily(autoHide: boolean): void {
    if (!this.bar) return;
    this.bar.style.opacity = '1';
    this.bar.style.transform = 'translateY(0)';
    this.bar.style.pointerEvents = 'auto';
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (autoHide && this.windowState.fullscreen) {
      this.scheduleBarHide();
    }
  }

  private scheduleBarHide(): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
    }
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = null;
      if (!this.bar || !this.windowState.fullscreen || this.pointerOverBar) return;
      this.bar.style.opacity = '0';
      this.bar.style.transform = 'translateY(-100%)';
      this.bar.style.pointerEvents = 'none';
    }, 2000);
  }

  private async refreshDisplays(): Promise<void> {
    if (!this.monitorWrap || !this.monitorSelect || !window.partyvibe?.listStreamDisplays) return;
    try {
      const displays: StreamDisplayInfo[] = await window.partyvibe.listStreamDisplays();
      if (!this.monitorWrap || !this.monitorSelect) return;
      if (displays.length <= 1) {
        this.monitorWrap.style.display = 'none';
        return;
      }
      this.monitorWrap.style.display = 'inline-flex';
      this.monitorSelect.innerHTML = '';
      for (const d of displays) {
        const opt = this.win!.document.createElement('option');
        opt.value = String(d.id);
        opt.textContent = `${d.label} (${d.bounds.width}×${d.bounds.height})`;
        opt.style.background = '#1a1c19';
        opt.style.color = '#f3f1ea';
        if (d.id === this.windowState.displayId || (this.windowState.displayId === null && d.isCurrent)) {
          opt.selected = true;
        }
        this.monitorSelect.appendChild(opt);
      }
    } catch {
      // Ignore display query errors
    }
  }
}

export const streamPopout = new StreamPopoutController();
