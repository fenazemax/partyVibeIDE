import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Mic, MicOff, PhoneOff, Shield, UserMinus, Volume2, VolumeX } from 'lucide-react';
import type { AssignableSpaceRole, SpaceRole } from '@partyvibe/shared';

export interface AudioContextMenuPosition {
  x: number;
  y: number;
}

export interface AudioContextMenuModeration {
  targetRole: SpaceRole;
  canModerateVoice: boolean;
  inVoice: boolean;
  serverMuted: boolean;
  assignableRoles: AssignableSpaceRole[];
  canKickFromSpace: boolean;
  onToggleServerMute?: () => void;
  onVoiceKick?: () => void;
  onSetRole?: (role: AssignableSpaceRole) => void;
  onKickFromSpace?: () => void;
}

const ROLE_LABELS: Record<SpaceRole, string> = {
  owner: 'Овнер',
  admin: 'Админ',
  moderator: 'Модер',
  member: 'Участник',
};

interface AudioContextMenuProps {
  open: boolean;
  position: AudioContextMenuPosition | null;
  title: string;
  volume: number;
  muted: boolean;
  showAudioControls?: boolean;
  muteLabel?: string;
  unmuteLabel?: string;
  moderation?: AudioContextMenuModeration | null;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onClose: () => void;
}

const MENU_WIDTH = 236;
const MENU_MARGIN = 10;

export function AudioContextMenu({
  open,
  position,
  title,
  volume,
  muted,
  showAudioControls = true,
  muteLabel = 'Выключить звук',
  unmuteLabel = 'Включить звук',
  moderation = null,
  onVolumeChange,
  onToggleMute,
  onClose,
}: AudioContextMenuProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const sliderId = useId();
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;

    if (open && position) {
      const estWidth = el.offsetWidth || MENU_WIDTH;
      const estHeight = el.offsetHeight || 148;
      const maxLeft = Math.max(MENU_MARGIN, window.innerWidth - estWidth - MENU_MARGIN);
      const maxTop = Math.max(MENU_MARGIN, window.innerHeight - estHeight - MENU_MARGIN);
      setCoords({
        left: Math.min(Math.max(MENU_MARGIN, position.x), maxLeft),
        top: Math.min(Math.max(MENU_MARGIN, position.y), maxTop),
      });

      if (!el.matches(':popover-open')) {
        try {
          el.showPopover();
        } catch {
          // ignore if already open or unsupported
        }
      }

      // Re-clamp after layout once popover is in the top layer
      requestAnimationFrame(() => {
        if (!popoverRef.current) return;
        const rect = popoverRef.current.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const clampedLeft = Math.min(
          Math.max(MENU_MARGIN, position.x),
          Math.max(MENU_MARGIN, window.innerWidth - rect.width - MENU_MARGIN),
        );
        const clampedTop = Math.min(
          Math.max(MENU_MARGIN, position.y),
          Math.max(MENU_MARGIN, window.innerHeight - rect.height - MENU_MARGIN),
        );
        setCoords({ left: clampedLeft, top: clampedTop });
        sliderRef.current?.focus({ preventScroll: true });
      });
    } else if (el.matches(':popover-open')) {
      try {
        el.hidePopover();
      } catch {
        // ignore
      }
    }
  }, [open, position]);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const handleToggle = (ev: Event) => {
      const toggleEv = ev as ToggleEvent;
      if (toggleEv.newState === 'closed') {
        onClose();
      }
    };
    el.addEventListener('toggle', handleToggle);
    return () => el.removeEventListener('toggle', handleToggle);
  }, [onClose]);

  const sliderStyle = {
    '--attr-min': 0,
    '--attr-max': 100,
    '--control-value': volume,
  } as CSSProperties;

  return (
    <div
      ref={popoverRef}
      popover="auto"
      aria-label={`Настройки звука: ${title}`}
      style={{ left: `${coords.left}px`, top: `${coords.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="audio-popover fixed w-[236px]"
    >
      <div className="overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] px-3 py-2">
          <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
            {title}
          </div>
          {moderation && (
            <span className="shrink-0 rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
              {ROLE_LABELS[moderation.targetRole]}
            </span>
          )}
        </div>

        {showAudioControls && (
          <>
            <div className="px-3 py-2.5">
              <div className="mb-1 flex items-center justify-between gap-2 text-[12px]">
                <label htmlFor={sliderId} className="text-[var(--text-secondary)]">
                  Громкость
                </label>
                <div className="flex items-center gap-2">
                  {volume !== 100 && (
                    <button
                      type="button"
                      onClick={() => onVolumeChange(100)}
                      className="text-[11px] text-[var(--text-muted)] transition-colors duration-150 hover:text-[var(--text-primary)]"
                      title="Сбросить на 100%"
                    >
                      Сбросить
                    </button>
                  )}
                  <span
                    className={`tabular font-mono-code text-[12px] ${
                      muted ? 'text-[var(--text-muted)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {volume}%
                  </span>
                </div>
              </div>

              <input
                ref={sliderRef}
                id={sliderId}
                type="range"
                min={0}
                max={100}
                step={1}
                value={volume}
                aria-valuetext={`${volume}%${muted ? ', звук выключен' : ''}`}
                data-muted={muted ? 'true' : 'false'}
                style={sliderStyle}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  onVolumeChange(next);
                  if (muted && next > 0) {
                    onToggleMute();
                  }
                }}
                onDoubleClick={() => onVolumeChange(100)}
                className="audio-slider"
              />
            </div>

            <div className="border-t border-[var(--border-hairline)] p-1">
              <button
                type="button"
                onClick={onToggleMute}
                className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150 hover:bg-[var(--bg-hover)] ${
                  muted ? 'text-[var(--sem-del)]' : 'text-[var(--text-primary)]'
                }`}
              >
                {muted ? (
                  <Volume2 className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <VolumeX className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]" />
                )}
                <span>{muted ? unmuteLabel : muteLabel}</span>
              </button>
            </div>
          </>
        )}

        {moderation &&
          (moderation.canModerateVoice ||
            moderation.assignableRoles.length > 0 ||
            moderation.canKickFromSpace) && (
            <>
              {moderation.canModerateVoice && (
                <div className="border-t border-[var(--border-hairline)] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      moderation.onToggleServerMute?.();
                      onClose();
                    }}
                    className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors duration-150 hover:bg-[var(--bg-hover)] ${
                      moderation.serverMuted ? 'text-[var(--sem-add)]' : 'text-[var(--text-primary)]'
                    }`}
                  >
                    {moderation.serverMuted ? (
                      <Mic className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <MicOff className="h-3.5 w-3.5 shrink-0 text-[var(--sem-warn)]" />
                    )}
                    <span>
                      {moderation.serverMuted ? 'Снять серверный мут' : 'Замутить в войсе'}
                    </span>
                  </button>
                  {moderation.inVoice && (
                    <button
                      type="button"
                      onClick={() => {
                        moderation.onVoiceKick?.();
                        onClose();
                      }}
                      className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-[var(--sem-warn)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                    >
                      <PhoneOff className="h-3.5 w-3.5 shrink-0" />
                      <span>Выгнать из войса</span>
                    </button>
                  )}
                </div>
              )}

              {moderation.assignableRoles.length > 0 && (
                <div className="border-t border-[var(--border-hairline)] px-2.5 py-2">
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                    <Shield className="h-3 w-3" />
                    <span>Роль в пространстве</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {moderation.assignableRoles.map((role) => {
                      const active = moderation.targetRole === role;
                      return (
                        <button
                          key={role}
                          type="button"
                          disabled={active}
                          onClick={() => {
                            moderation.onSetRole?.(role);
                            onClose();
                          }}
                          className={`rounded-md px-2 py-1 text-[11.5px] font-medium transition-colors duration-150 ${
                            active
                              ? 'bg-[var(--accent)]/20 text-[var(--accent)]'
                              : 'bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          {ROLE_LABELS[role]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {moderation.canKickFromSpace && (
                <div className="border-t border-[var(--border-hairline)] p-1">
                  <button
                    type="button"
                    onClick={() => {
                      moderation.onKickFromSpace?.();
                      onClose();
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-[var(--sem-del)] transition-colors duration-150 hover:bg-[var(--sem-del)]/15"
                  >
                    <UserMinus className="h-3.5 w-3.5 shrink-0" />
                    <span>Удалить из пространства</span>
                  </button>
                </div>
              )}
            </>
          )}
      </div>
    </div>
  );
}
