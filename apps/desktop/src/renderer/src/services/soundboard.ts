import type { SoundboardSoundId } from '@partyvibe/shared';

export interface SoundboardSoundMeta {
  id: SoundboardSoundId;
  emoji: string;
  label: string;
  file: string;
}

export const SOUNDBOARD_SOUNDS: readonly SoundboardSoundMeta[] = [
  { id: 'drumroll', emoji: '🥁', label: 'Drumroll', file: 'sounds/soundboard/drumroll.mp3' },
  { id: 'sad_trombone', emoji: '🎺', label: 'Sad Trombone', file: 'sounds/soundboard/sad_trombone.mp3' },
  { id: 'airhorn', emoji: '📢', label: 'Airhorn', file: 'sounds/soundboard/airhorn.mp3' },
  { id: 'vine_boom', emoji: '💥', label: 'Vine Boom', file: 'sounds/soundboard/vine_boom.mp3' },
  { id: 'rimshot', emoji: '🪘', label: 'Rimshot', file: 'sounds/soundboard/rimshot.mp3' },
  { id: 'fanfare', emoji: '🎉', label: 'Fanfare', file: 'sounds/soundboard/fanfare.mp3' },
  { id: 'bruh', emoji: '😐', label: 'Bruh', file: 'sounds/soundboard/bruh.mp3' },
  { id: 'applause', emoji: '👏', label: 'Applause', file: 'sounds/soundboard/applause.mp3' },
  { id: 'ping', emoji: '🔔', label: 'Ping', file: 'sounds/soundboard/ping.mp3' },
  { id: 'shutdown', emoji: '🪟', label: 'Shutdown', file: 'sounds/soundboard/shutdown.mp3' },
] as const;

export const SOUNDBOARD_SOUND_BY_ID: Record<SoundboardSoundId, SoundboardSoundMeta> =
  Object.fromEntries(SOUNDBOARD_SOUNDS.map((s) => [s.id, s])) as Record<
    SoundboardSoundId,
    SoundboardSoundMeta
  >;

export const SOUNDBOARD_SOUND_FILES: Record<SoundboardSoundId, string> =
  Object.fromEntries(SOUNDBOARD_SOUNDS.map((s) => [s.id, s.file])) as Record<
    SoundboardSoundId,
    string
  >;

export const SOUNDBOARD_SETTINGS_STORAGE_KEY = 'partyvibe:soundboard:v1';
export const SOUNDBOARD_MAX_POLYPHONY = 2;

export interface SoundboardSettings {
  volume: number;
  muted: boolean;
  hearOutsideVoice: boolean;
  autoSoundsEnabled: boolean;
  autoSoundDone: boolean;
  autoSoundError: boolean;
  autoSoundQuestion: boolean;
}

export const DEFAULT_SOUNDBOARD_SETTINGS: SoundboardSettings = {
  volume: 75,
  muted: false,
  hearOutsideVoice: false,
  autoSoundsEnabled: false,
  autoSoundDone: true,
  autoSoundError: true,
  autoSoundQuestion: true,
};

export function clampVolume(value: unknown, fallback = DEFAULT_SOUNDBOARD_SETTINGS.volume): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function sanitizeSoundboardSettings(raw: unknown): SoundboardSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_SOUNDBOARD_SETTINGS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    volume: clampVolume(obj.volume),
    muted: typeof obj.muted === 'boolean' ? obj.muted : DEFAULT_SOUNDBOARD_SETTINGS.muted,
    hearOutsideVoice:
      typeof obj.hearOutsideVoice === 'boolean'
        ? obj.hearOutsideVoice
        : DEFAULT_SOUNDBOARD_SETTINGS.hearOutsideVoice,
    autoSoundsEnabled:
      typeof obj.autoSoundsEnabled === 'boolean'
        ? obj.autoSoundsEnabled
        : DEFAULT_SOUNDBOARD_SETTINGS.autoSoundsEnabled,
    autoSoundDone:
      typeof obj.autoSoundDone === 'boolean'
        ? obj.autoSoundDone
        : DEFAULT_SOUNDBOARD_SETTINGS.autoSoundDone,
    autoSoundError:
      typeof obj.autoSoundError === 'boolean'
        ? obj.autoSoundError
        : DEFAULT_SOUNDBOARD_SETTINGS.autoSoundError,
    autoSoundQuestion:
      typeof obj.autoSoundQuestion === 'boolean'
        ? obj.autoSoundQuestion
        : DEFAULT_SOUNDBOARD_SETTINGS.autoSoundQuestion,
  };
}

export function loadSoundboardSettings(): SoundboardSettings {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_SOUNDBOARD_SETTINGS };
  try {
    const raw = localStorage.getItem(SOUNDBOARD_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SOUNDBOARD_SETTINGS };
    return sanitizeSoundboardSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SOUNDBOARD_SETTINGS };
  }
}

export function saveSoundboardSettings(settings: SoundboardSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SOUNDBOARD_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

export function shouldPlayIncomingSoundboard(opts: {
  settings: SoundboardSettings;
  voiceDeafened: boolean;
  voiceSpaceId: string | null;
  activeSpaceId: string | null;
  eventSpaceId: string;
}): boolean {
  if (opts.voiceDeafened) return false;
  if (opts.settings.muted || opts.settings.volume <= 0) return false;
  if (opts.voiceSpaceId === opts.eventSpaceId) return true;
  if (opts.settings.hearOutsideVoice && opts.activeSpaceId === opts.eventSpaceId) return true;
  return false;
}

export function resolveAgentAutoSound(
  kind: 'done' | 'error' | 'question',
  settings: SoundboardSettings,
): SoundboardSoundId | null {
  if (!settings.autoSoundsEnabled) return null;
  if (kind === 'done' && settings.autoSoundDone) return 'fanfare';
  if (kind === 'error' && settings.autoSoundError) return 'sad_trombone';
  if (kind === 'question' && settings.autoSoundQuestion) return 'ping';
  return null;
}

export function getSoundboardAssetUrl(soundId: SoundboardSoundId): string {
  const rel = SOUNDBOARD_SOUND_FILES[soundId];
  if (typeof document !== 'undefined' && document.baseURI) {
    try {
      return new URL(rel, document.baseURI).toString();
    } catch {
      // fall through
    }
  }
  return `./${rel}`;
}

interface ActiveAudioInstance {
  audio: HTMLAudioElement;
  ended: boolean;
  fadeTimer?: ReturnType<typeof setInterval>;
}

const preloadedTemplates = new Map<SoundboardSoundId, HTMLAudioElement>();
const activeInstances: ActiveAudioInstance[] = [];
let preloadedAll = false;

export function preloadSoundboardSounds(): void {
  if (preloadedAll || typeof Audio === 'undefined') return;
  preloadedAll = true;
  for (const meta of SOUNDBOARD_SOUNDS) {
    try {
      const el = new Audio(getSoundboardAssetUrl(meta.id));
      el.preload = 'auto';
      preloadedTemplates.set(meta.id, el);
    } catch {
      // ignore environments where Audio construction fails
    }
  }
}

function stopAudioInstance(inst: ActiveAudioInstance, smoothFade: boolean): void {
  if (inst.ended) return;
  inst.ended = true;
  if (inst.fadeTimer !== undefined) {
    clearInterval(inst.fadeTimer);
    inst.fadeTimer = undefined;
  }
  const idx = activeInstances.indexOf(inst);
  if (idx >= 0) activeInstances.splice(idx, 1);

  const finalize = () => {
    try {
      inst.audio.pause();
      inst.audio.currentTime = 0;
    } catch {
      // ignore already stopped
    }
  };

  if (!smoothFade) {
    finalize();
    return;
  }

  try {
    const startVol = inst.audio.volume;
    if (startVol <= 0.02) {
      finalize();
      return;
    }
    let step = 0;
    const steps = 4;
    inst.fadeTimer = setInterval(() => {
      step += 1;
      if (step >= steps) {
        if (inst.fadeTimer !== undefined) {
          clearInterval(inst.fadeTimer);
          inst.fadeTimer = undefined;
        }
        finalize();
      } else {
        try {
          inst.audio.volume = Math.max(0, startVol * (1 - step / steps));
        } catch {
          // ignore
        }
      }
    }, 12);
  } catch {
    finalize();
  }
}

export function playSoundboardSound(
  soundId: SoundboardSoundId,
  volumePercent = DEFAULT_SOUNDBOARD_SETTINGS.volume,
): void {
  const vol = clampVolume(volumePercent);
  if (vol <= 0) return;
  if (typeof Audio === 'undefined') return;
  if (!SOUNDBOARD_SOUND_FILES[soundId]) return;

  if (!preloadedAll) {
    preloadSoundboardSounds();
  }

  // Enforce max polyphony: smoothly fade out oldest overlapping sound(s).
  while (activeInstances.length >= SOUNDBOARD_MAX_POLYPHONY) {
    const oldest = activeInstances.shift();
    if (oldest) stopAudioInstance(oldest, true);
  }

  let audio: HTMLAudioElement;
  try {
    const template = preloadedTemplates.get(soundId);
    audio =
      template && typeof template.cloneNode === 'function'
        ? (template.cloneNode(true) as HTMLAudioElement)
        : new Audio(getSoundboardAssetUrl(soundId));
  } catch {
    return;
  }

  const inst: ActiveAudioInstance = { audio, ended: false };
  activeInstances.push(inst);

  const cleanup = () => {
    if (inst.ended) return;
    inst.ended = true;
    const idx = activeInstances.indexOf(inst);
    if (idx >= 0) activeInstances.splice(idx, 1);
  };

  try {
    audio.volume = Math.max(0, Math.min(1, (vol / 100) * 0.85));
    audio.currentTime = 0;
    audio.addEventListener?.('ended', cleanup, { once: true });
    audio.addEventListener?.('error', cleanup, { once: true });
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      void playPromise.catch(() => cleanup());
    }
  } catch {
    cleanup();
  }
}
