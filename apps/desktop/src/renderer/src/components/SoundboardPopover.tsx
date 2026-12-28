import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { useAdeStore } from '../store/adeStore';
import {
  playSoundboardSound,
  SOUNDBOARD_SOUND_BY_ID,
  SOUNDBOARD_SOUNDS,
} from '../services/soundboard';

interface SoundboardPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRect?: { left: number; bottom: number } | null;
}

export function SoundboardPopover({ open, onClose, anchorRect }: SoundboardPopoverProps) {
  const settings = useAdeStore((s) => s.soundboardSettings);
  const updateSettings = useAdeStore((s) => s.updateSoundboardSettings);
  const partyPlaySoundboard = useAdeStore((s) => s.partyPlaySoundboard);
  const cooldownUntil = useAdeStore((s) => s.soundboardCooldownUntil);
  const spaceCooldownUntil = useAdeStore((s) => s.soundboardSpaceCooldownUntil);
  const voiceSpaceId = useAdeStore((s) => s.voiceSpaceId);
  const activeSpaceId = useAdeStore((s) => s.party?.activeSpaceId ?? null);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const activeCooldownUntil = Math.max(cooldownUntil, spaceCooldownUntil);
  const remainingMs = Math.max(0, activeCooldownUntil - now);

  useEffect(() => {
    if (!open || remainingMs <= 0) return;
    const id = window.setInterval(() => {
      const next = Date.now();
      setNow(next);
      if (next >= activeCooldownUntil) {
        window.clearInterval(id);
      }
    }, 120);
    return () => window.clearInterval(id);
  }, [open, activeCooldownUntil, remainingMs]);

  useEffect(() => {
    if (open) setNow(Date.now());
  }, [open, activeCooldownUntil]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (popoverRef.current && target && !popoverRef.current.contains(target)) {
        // Ignore clicks on the toggle button itself (it handles toggling)
        if ((target as HTMLElement).closest?.('[data-soundboard-trigger="true"]')) return;
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const canSend = Boolean(voiceSpaceId || activeSpaceId);
  const onCooldown = remainingMs > 0;
  const left = anchorRect ? Math.max(10, Math.min(anchorRect.left, window.innerWidth - 316)) : 16;
  const bottom = anchorRect ? Math.max(16, anchorRect.bottom) : 56;

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Soundboard"
      style={{ left: `${left}px`, bottom: `${bottom}px` }}
      className="fixed z-50 w-[304px] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] p-3 shadow-2xl"
    >
      {/* Header: Title + Quick Mute + Close */}
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">Soundboard</span>
          {onCooldown && (
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono-code text-[10.5px] tabular text-[var(--text-muted)]">
              {(remainingMs / 1000).toFixed(1)}s
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => updateSettings({ muted: !settings.muted })}
            className={`rounded p-1 transition-colors duration-150 ${
              settings.muted
                ? 'bg-[var(--sem-del)]/15 text-[var(--sem-del)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            }`}
            title={settings.muted ? 'Включить звук Soundboard' : 'Замьютить Soundboard'}
            aria-label={settings.muted ? 'Включить звук Soundboard' : 'Замьютить Soundboard'}
          >
            {settings.muted ? (
              <VolumeX className="h-3.5 w-3.5" />
            ) : (
              <Volume2 className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть Soundboard"
            className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Volume slider */}
      <div className="mb-2.5 flex items-center gap-2">
        <span className="text-[11.5px] text-[var(--text-secondary)]">Громкость</span>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={settings.volume}
          aria-label="Громкость Soundboard"
          onChange={(e) => {
            const next = Number(e.target.value);
            updateSettings({ volume: next, ...(settings.muted && next > 0 ? { muted: false } : {}) });
          }}
          className="h-1.5 flex-1 cursor-pointer accent-[var(--accent)]"
        />
        <span className="w-8 text-right font-mono-code text-[11.5px] tabular text-[var(--text-muted)]">
          {settings.muted ? '0%' : `${settings.volume}%`}
        </span>
      </div>

      {/* 2x5 Sound Grid */}
      <div className="grid grid-cols-2 gap-1.5">
        {SOUNDBOARD_SOUNDS.map((sound) => (
          <button
            key={sound.id}
            type="button"
            disabled={!canSend && false}
            onClick={(e) => {
              if (e.shiftKey) {
                playSoundboardSound(sound.id, Math.max(settings.volume, 50));
                return;
              }
              if (onCooldown || !canSend) return;
              partyPlaySoundboard(sound.id);
            }}
            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-[12.5px] transition-colors duration-150 ${
              onCooldown || !canSend
                ? 'cursor-not-allowed border-[var(--border-hairline)] bg-[var(--bg-canvas)]/40 text-[var(--text-muted)] opacity-60'
                : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-elevated)] active:scale-[0.98]'
            }`}
            title="Клик — в комнату · Shift+клик — предпросмотр"
          >
            <span className="text-[15px] leading-none" aria-hidden="true">
              {sound.emoji}
            </span>
            <span className="truncate font-medium">{sound.label}</span>
          </button>
        ))}
      </div>

      {/* Footer: Shift preview hint + Quick Auto-sounds toggle */}
      <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] pt-2">
        <span className="text-[10.5px] text-[var(--text-muted)]">Shift+клик: тест</span>
        <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
          <input
            type="checkbox"
            checked={settings.autoSoundsEnabled}
            onChange={(e) => updateSettings({ autoSoundsEnabled: e.target.checked })}
            className="accent-[var(--accent)]"
          />
          <Sparkles className="h-3 w-3 text-[var(--accent)]" />
          <span>Авто-звуки агента</span>
        </label>
      </div>
    </div>,
    document.body,
  );
}

export function SoundboardFloatingPill() {
  const lastEvent = useAdeStore((s) => s.soundboardLastEvent);
  const voiceSpaceId = useAdeStore((s) => s.voiceSpaceId);
  const activeSpaceId = useAdeStore((s) => s.party?.activeSpaceId ?? null);
  const settings = useAdeStore((s) => s.soundboardSettings);

  if (!lastEvent) return null;
  if (lastEvent.spaceId !== voiceSpaceId && (!settings.hearOutsideVoice || lastEvent.spaceId !== activeSpaceId)) {
    return null;
  }
  const meta = SOUNDBOARD_SOUND_BY_ID[lastEvent.soundId];
  if (!meta) return null;
  const shortName = lastEvent.senderHandle.split('#')[0] ?? lastEvent.senderHandle;

  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 px-3 py-1.5 text-[12.5px] shadow-xl backdrop-blur"
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: lastEvent.avatarColor }}
      />
      <span className="max-w-[120px] truncate font-medium text-[var(--text-primary)]">
        {shortName}
      </span>
      <span className="text-[var(--text-muted)]">·</span>
      <span className="flex items-center gap-1 text-[var(--text-secondary)]">
        <span aria-hidden="true">{meta.emoji}</span>
        <span>{meta.label}</span>
      </span>
    </div>
  );
}
