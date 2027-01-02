import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { TITLEBAR_HEIGHT } from '../../../preload/window-chrome';
import { useAdeStore } from '../store/adeStore';
import { applyThemeToDocument, type AppThemeId } from '../themes';
import { PartyChatPanel } from './PartyChatPanel';

export function PartyChatPopout() {
  const {
    setPartySnapshot,
    handlePartyEvent,
    party,
    toast,
    setToast,
    themeId,
    setThemeId,
  } = useAdeStore();

  const [alwaysOnTop, setAlwaysOnTop] = useState(false);
  const [platform, setPlatform] = useState<string>('win32');

  useEffect(() => {
    applyThemeToDocument(themeId);
  }, [themeId]);

  useEffect(() => {
    void window.partyvibe.getSystemInfo().then((info) => {
      setPlatform(info.platform);
    }).catch(() => {});

    void window.partyvibe.partyGetSnapshot().then(({ relayRestart: _r, ...snapshot }) => {
      setPartySnapshot(snapshot);
    }).catch(() => {});

    void window.partyvibe.getPartyChatWindowState?.().then((st) => {
      if (st) setAlwaysOnTop(Boolean(st.alwaysOnTop));
    }).catch(() => {});

    const offSnap = window.partyvibe.onPartySnapshot((snap) => {
      setPartySnapshot(snap);
    });
    const offEv = window.partyvibe.onPartyEvent((msg) => {
      handlePartyEvent(msg);
    });
    const offWinState = window.partyvibe.onPartyChatWindowState?.((st) => {
      setAlwaysOnTop(Boolean(st.alwaysOnTop));
    });
    const offTheme = window.partyvibe.onWindowThemeChanged?.((nextThemeId) => {
      if (nextThemeId) setThemeId(nextThemeId as AppThemeId);
    });

    return () => {
      offSnap();
      offEv();
      offWinState?.();
      offTheme?.();
    };
  }, [setPartySnapshot, handlePartyEvent, setThemeId]);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;

  return (
    <div
      className="flex h-full flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => e.preventDefault()}
    >
      <header
        className={`app-drag flex shrink-0 items-center gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] ${
          platform === 'darwin' ? 'pl-20 pr-3' : 'pl-3'
        }`}
        style={
          platform !== 'darwin'
            ? {
                height: TITLEBAR_HEIGHT,
                paddingRight:
                  'max(140px, calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 12px))',
              }
            : { height: TITLEBAR_HEIGHT }
        }
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
          className="shrink-0"
        >
          <rect x="2" y="2" width="7" height="16" rx="1.5" fill="#e85d2a" />
          <rect x="11" y="2" width="7" height="7" rx="1.5" fill="#f3f1ea" />
          <rect x="11" y="11" width="7" height="7" rx="1.5" fill="#f3f1ea" fillOpacity="0.35" />
        </svg>
        <span className="truncate text-[13px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
          Пати-чат{activeSpace ? ` · ${activeSpace.name}` : ''}
        </span>
      </header>

      <PartyChatPanel
        mode="popout"
        alwaysOnTop={alwaysOnTop}
        onToggleAlwaysOnTop={() => {
          const next = !alwaysOnTop;
          setAlwaysOnTop(next);
          void window.partyvibe.setPartyChatAlwaysOnTop?.(next).catch(() => {});
        }}
        onDockBack={() => {
          void window.partyvibe.closePartyChatWindow?.().catch(() => {});
        }}
      />

      {toast && (
        <div className="pointer-events-none fixed right-3 bottom-3 z-50">
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-auto flex max-w-xs items-center gap-2.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] py-2 pr-2 pl-3 text-[12.5px] text-[var(--text-primary)] shadow-2xl"
          >
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--sem-add)]" />
            <span className="leading-snug">{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="ml-1 shrink-0 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Закрыть"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
