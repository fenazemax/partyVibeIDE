import { BrowserWindow, WebContentsView } from 'electron';
import type { BrowserState } from '@partyvibe/shared';

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function restrictNavigation(event: Electron.Event<{ url: string }>): void {
  if (!isHttpUrl(event.url)) event.preventDefault();
}

export class EmbeddedBrowserManager {
  private view: WebContentsView | null = null;
  private isVisible = false;
  private currentUrl = 'http://localhost:5173';

  constructor(
    private readonly parentWindow: BrowserWindow,
    private readonly cdpPort: number,
    private readonly onStateChange: (state: BrowserState) => void,
  ) {}

  private ensureView(): WebContentsView {
    if (this.view) return this.view;

    const view = new WebContentsView({
      webPreferences: {
        partition: 'partyvibe-preview', // In memory, separate from the IDE session.
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const wc = view.webContents;
    wc.session.setPermissionCheckHandler(() => false);
    wc.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // Covers both the main frame and subframes, including links and location changes.
    wc.on('will-frame-navigate', restrictNavigation);
    wc.on('will-redirect', restrictNavigation);

    this.parentWindow.contentView.addChildView(view);
    view.setVisible(false);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });

    const emitState = () => this.onStateChange(this.getState());
    wc.on('did-start-loading', emitState);
    wc.on('did-stop-loading', emitState);
    wc.on('did-navigate', (_e, url) => {
      if (isHttpUrl(url)) this.currentUrl = url;
      emitState();
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      if (isHttpUrl(url)) this.currentUrl = url;
      emitState();
    });
    wc.on('page-title-updated', emitState);
    wc.on('did-fail-load', emitState);

    this.view = view;
    void view.webContents.loadURL(this.currentUrl).catch(() => {});
    return view;
  }

  getState(): BrowserState {
    if (!this.view || this.view.webContents.isDestroyed()) {
      return {
        url: this.currentUrl,
        title: 'Embedded Browser',
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
        cdpPort: this.cdpPort,
      };
    }

    const wc = this.view.webContents;
    return {
      url: wc.getURL() || this.currentUrl,
      title: wc.getTitle() || 'Embedded Browser',
      isLoading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      cdpPort: this.cdpPort,
    };
  }

  setBounds(rect: { x: number; y: number; width: number; height: number; visible: boolean }): void {
    if (!rect.visible) {
      this.isVisible = false;
      if (this.view) {
        this.view.setVisible(false);
      }
      return;
    }

    const view = this.ensureView();
    this.isVisible = true;
    view.setBounds({
      x: Math.max(0, Math.round(rect.x)),
      y: Math.max(0, Math.round(rect.y)),
      width: Math.max(100, Math.round(rect.width)),
      height: Math.max(100, Math.round(rect.height)),
    });
    view.setVisible(true);
    this.onStateChange(this.getState());
  }

  async navigate(rawUrl: string): Promise<void> {
    if (typeof rawUrl !== 'string') return;
    let url = rawUrl.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) {
      // Preserve bare host:port inputs without rewriting other schemes as HTTPS.
      if (/^[a-z][a-z\d+.-]*:(?!\d+(?:[/?#]|$))/i.test(url)) return;
      const isLocal = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?:[/:?#]|$)/i.test(url);
      url = `${isLocal ? 'http' : 'https'}://${url}`;
    }
    // Programmatic loadURL calls do not emit will-frame-navigate.
    if (!isHttpUrl(url)) return;
    this.currentUrl = url;
    const view = this.ensureView();
    try {
      await view.webContents.loadURL(url);
    } catch {
      // ignore navigation abort / connection refused errors
    }
    this.onStateChange(this.getState());
  }

  goBack(): void {
    if (this.view && this.view.webContents.navigationHistory.canGoBack()) {
      this.view.webContents.navigationHistory.goBack();
    }
  }

  goForward(): void {
    if (this.view && this.view.webContents.navigationHistory.canGoForward()) {
      this.view.webContents.navigationHistory.goForward();
    }
  }

  reload(): void {
    if (this.view) {
      this.view.webContents.reload();
    }
  }

  toggleDevTools(): void {
    if (!this.view) return;
    const wc = this.view.webContents;
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools();
    } else {
      wc.openDevTools({ mode: 'detach' });
    }
  }

  destroy(): void {
    if (this.view) {
      try {
        this.parentWindow.contentView.removeChildView(this.view);
        if (!this.view.webContents.isDestroyed()) {
          this.view.webContents.close();
        }
      } catch {
        // ignore cleanup errors
      }
      this.view = null;
      this.isVisible = false;
    }
  }
}
