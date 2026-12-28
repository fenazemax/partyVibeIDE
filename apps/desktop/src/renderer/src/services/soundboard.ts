import type { SoundboardSoundId } from '@partyvibe/shared';

export interface SoundboardSoundMeta {
  id: SoundboardSoundId;
  emoji: string;
  label: string;
}

export const SOUNDBOARD_SOUNDS: readonly SoundboardSoundMeta[] = [
  { id: 'drumroll', emoji: '🥁', label: 'Drumroll' },
  { id: 'sad_trombone', emoji: '🎺', label: 'Sad Trombone' },
  { id: 'airhorn', emoji: '📢', label: 'Airhorn' },
  { id: 'vine_boom', emoji: '💥', label: 'Vine Boom' },
  { id: 'rimshot', emoji: '🪘', label: 'Rimshot' },
  { id: 'fanfare', emoji: '🎉', label: 'Fanfare' },
  { id: 'bruh', emoji: '😐', label: 'Bruh' },
  { id: 'applause', emoji: '👏', label: 'Applause' },
  { id: 'ping', emoji: '🔔', label: 'Ping' },
  { id: 'shutdown', emoji: '🪟', label: 'Shutdown' },
] as const;

export const SOUNDBOARD_SOUND_BY_ID: Record<SoundboardSoundId, SoundboardSoundMeta> =
  Object.fromEntries(SOUNDBOARD_SOUNDS.map((s) => [s.id, s])) as Record<
    SoundboardSoundId,
    SoundboardSoundMeta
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

interface ActiveVoiceInstance {
  gain: GainNode;
  stop: () => void;
  ended: boolean;
}

let audioCtx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
const activeInstances: ActiveVoiceInstance[] = [];

function getAudioEngine(): { ctx: AudioContext; master: GainNode } | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx || audioCtx.state === 'closed') {
    try {
      audioCtx = new Ctor();
      masterGain = audioCtx.createGain();
      masterGain.connect(audioCtx.destination);
      noiseBuffer = null;
    } catch {
      return null;
    }
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return masterGain ? { ctx: audioCtx, master: masterGain } : null;
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) return noiseBuffer;
  const len = Math.floor(ctx.sampleRate * 1.5);
  const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < len; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buffer;
  return buffer;
}

function fadeOutAndStop(inst: ActiveVoiceInstance, ctx: AudioContext): void {
  if (inst.ended) return;
  inst.ended = true;
  try {
    const now = ctx.currentTime;
    inst.gain.gain.cancelScheduledValues(now);
    inst.gain.gain.setValueAtTime(Math.max(0.0001, inst.gain.gain.value), now);
    inst.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
    setTimeout(() => {
      try {
        inst.stop();
        inst.gain.disconnect();
      } catch {
        // ignore already stopped
      }
    }, 55);
  } catch {
    try {
      inst.stop();
    } catch {
      // ignore
    }
  }
}

export function playSoundboardSound(
  soundId: SoundboardSoundId,
  volumePercent = DEFAULT_SOUNDBOARD_SETTINGS.volume,
): void {
  const vol = clampVolume(volumePercent);
  if (vol <= 0) return;
  const engine = getAudioEngine();
  if (!engine) return;
  const { ctx, master } = engine;

  master.gain.setValueAtTime((vol / 100) * 0.65, ctx.currentTime);

  // Enforce max polyphony: smoothly fade out oldest overlapping sound(s).
  while (activeInstances.length >= SOUNDBOARD_MAX_POLYPHONY) {
    const oldest = activeInstances.shift();
    if (oldest) fadeOutAndStop(oldest, ctx);
  }

  const instGain = ctx.createGain();
  instGain.gain.setValueAtTime(1, ctx.currentTime);
  instGain.connect(master);

  const stopCallbacks: Array<() => void> = [];
  const registerNode = (node: AudioScheduledSourceNode) => {
    stopCallbacks.push(() => {
      try {
        node.stop();
      } catch {
        // already stopped
      }
    });
  };

  const now = ctx.currentTime + 0.01;
  let duration = 0.8;

  const tone = (
    type: OscillatorType,
    freqStart: number,
    startOffset: number,
    len: number,
    peakGain: number,
    freqEnd?: number,
    filterHz?: number,
  ) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    const t0 = now + startOffset;
    const t1 = t0 + len;
    osc.frequency.setValueAtTime(freqStart, t0);
    if (freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t1);
    }
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peakGain, t0 + Math.min(0.015, len * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t1);
    if (filterHz) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(filterHz, t0);
      osc.connect(f);
      f.connect(g);
    } else {
      osc.connect(g);
    }
    g.connect(instGain);
    osc.start(t0);
    osc.stop(t1 + 0.02);
    registerNode(osc);
    duration = Math.max(duration, startOffset + len + 0.05);
  };

  const noiseHit = (
    startOffset: number,
    len: number,
    peakGain: number,
    filterType: BiquadFilterType,
    freq: number,
    q = 1.2,
  ) => {
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now + startOffset);
    filter.Q.setValueAtTime(q, now + startOffset);
    const g = ctx.createGain();
    const t0 = now + startOffset;
    const t1 = t0 + len;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(peakGain, t0 + Math.min(0.01, len * 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, t1);
    src.connect(filter);
    filter.connect(g);
    g.connect(instGain);
    src.start(t0);
    src.stop(t1 + 0.02);
    registerNode(src);
    duration = Math.max(duration, startOffset + len + 0.05);
  };

  try {
    switch (soundId) {
      case 'drumroll': {
        for (let i = 0; i < 14; i++) {
          const t = i * 0.065;
          const amp = 0.08 + (i / 14) * 0.22;
          noiseHit(t, 0.055, amp, 'bandpass', 1400 + i * 40, 1.5);
          tone('triangle', 165, t, 0.045, amp * 0.5, 110);
        }
        noiseHit(0.95, 0.45, 0.34, 'highpass', 3200, 0.7);
        tone('sine', 120, 0.95, 0.22, 0.35, 55);
        break;
      }
      case 'sad_trombone': {
        const notes: Array<[number, number, number]> = [
          [293.66, 0.0, 0.26],
          [277.18, 0.29, 0.26],
          [261.63, 0.58, 0.26],
          [246.94, 0.87, 0.55],
        ];
        for (let i = 0; i < notes.length; i++) {
          const [f, st, len] = notes[i]!;
          tone('sawtooth', f, st, len, 0.22, i === 3 ? f * 0.92 : f * 0.98, 950);
          tone('triangle', f * 0.5, st, len, 0.14, i === 3 ? f * 0.46 : f * 0.49);
        }
        break;
      }
      case 'airhorn': {
        const blasts: Array<[number, number]> = [
          [0.0, 0.14],
          [0.18, 0.14],
          [0.36, 0.52],
        ];
        for (const [st, len] of blasts) {
          tone('sawtooth', 440, st, len, 0.18, 444, 2400);
          tone('sawtooth', 446, st, len, 0.16, 442, 2400);
          tone('sawtooth', 554.37, st, len, 0.14, 550, 2200);
        }
        break;
      }
      case 'vine_boom': {
        tone('sine', 130, 0.0, 0.65, 0.55, 32);
        tone('triangle', 95, 0.0, 0.35, 0.3, 28);
        noiseHit(0.0, 0.12, 0.38, 'lowpass', 340, 0.9);
        break;
      }
      case 'rimshot': {
        tone('sine', 180, 0.0, 0.11, 0.35, 95);
        noiseHit(0.0, 0.06, 0.2, 'bandpass', 1200, 1.5);
        tone('sine', 135, 0.14, 0.14, 0.38, 72);
        noiseHit(0.32, 0.42, 0.3, 'highpass', 4200, 0.8);
        break;
      }
      case 'fanfare': {
        tone('triangle', 523.25, 0.0, 0.12, 0.24);
        tone('triangle', 659.25, 0.11, 0.12, 0.24);
        tone('triangle', 783.99, 0.22, 0.14, 0.25);
        tone('sawtooth', 1046.5, 0.34, 0.48, 0.18, 1046.5, 2800);
        tone('triangle', 523.25, 0.34, 0.48, 0.18);
        tone('triangle', 783.99, 0.34, 0.48, 0.15);
        break;
      }
      case 'bruh': {
        tone('sawtooth', 185, 0.0, 0.36, 0.28, 92, 520);
        tone('triangle', 120, 0.02, 0.38, 0.24, 68, 420);
        break;
      }
      case 'applause': {
        for (let i = 0; i < 16; i++) {
          const t = i * 0.055 + (i % 3) * 0.012;
          const amp = 0.12 + Math.sin((i / 16) * Math.PI) * 0.18;
          noiseHit(t, 0.08, amp, 'bandpass', 1100 + (i % 4) * 350, 1.8);
        }
        break;
      }
      case 'ping': {
        tone('sine', 880, 0.0, 0.36, 0.22);
        tone('sine', 1318.5, 0.01, 0.32, 0.12);
        break;
      }
      case 'shutdown': {
        const notes: Array<[number, number, number]> = [
          [830.61, 0.0, 0.22],
          [622.25, 0.2, 0.22],
          [415.3, 0.4, 0.24],
          [466.16, 0.62, 0.5],
        ];
        for (const [f, st, len] of notes) {
          tone('sine', f, st, len, 0.22);
          tone('triangle', f * 0.5, st, len, 0.1);
        }
        break;
      }
    }
  } catch {
    // ignore audio scheduling failures
  }

  const inst: ActiveVoiceInstance = {
    gain: instGain,
    ended: false,
    stop: () => {
      for (const fn of stopCallbacks) fn();
    },
  };
  activeInstances.push(inst);

  setTimeout(() => {
    const idx = activeInstances.indexOf(inst);
    if (idx !== -1) activeInstances.splice(idx, 1);
    if (!inst.ended) {
      inst.ended = true;
      try {
        instGain.disconnect();
      } catch {
        // ignore
      }
    }
  }, Math.ceil(duration * 1000) + 120);
}
