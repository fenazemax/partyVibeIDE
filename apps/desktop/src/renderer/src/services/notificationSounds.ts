export interface SoundTone {
  freq: number;
  start: number;
  duration: number;
  gain: number;
}

export const NOTIFICATION_SOUND_PATTERNS = {
  voiceJoin: [
    { freq: 440, start: 0, duration: 0.11, gain: 0.075 },
    { freq: 659.25, start: 0.11, duration: 0.16, gain: 0.075 },
  ],
  voiceLeave: [
    { freq: 659.25, start: 0, duration: 0.11, gain: 0.075 },
    { freq: 440, start: 0.11, duration: 0.18, gain: 0.075 },
  ],
  agentDone: [
    { freq: 523.25, start: 0, duration: 0.09, gain: 0.07 },
    { freq: 659.25, start: 0.11, duration: 0.09, gain: 0.07 },
    { freq: 783.99, start: 0.22, duration: 0.16, gain: 0.07 },
  ],
  agentQuestion: [
    { freq: 987.77, start: 0, duration: 0.08, gain: 0.08 },
    { freq: 987.77, start: 0.16, duration: 0.12, gain: 0.075 },
  ],
} as const satisfies Record<string, readonly SoundTone[]>;

export type NotificationSoundName = keyof typeof NOTIFICATION_SOUND_PATTERNS;

let audioContext: AudioContext | null = null;
let nextStartTime = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ??
    (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioContext || audioContext.state === 'closed') {
    try {
      audioContext = new Ctor();
      nextStartTime = 0;
    } catch {
      return null;
    }
  }
  if (audioContext.state === 'suspended') {
    void audioContext.resume().catch(() => {});
  }
  return audioContext;
}

export function unlockNotificationSounds(): void {
  const context = getAudioContext();
  if (context?.state === 'suspended') {
    void context.resume().catch(() => {});
  }
}

export function playNotificationSound(name: NotificationSoundName): void {
  const context = getAudioContext();
  if (!context) return;
  const pattern = NOTIFICATION_SOUND_PATTERNS[name];
  const totalDuration = pattern.reduce((max, tone) => Math.max(max, tone.start + tone.duration), 0);
  const now = context.currentTime;
  const start = Math.max(now + 0.01, nextStartTime);
  // Too many simultaneous events should not pile up stale sounds or overlap.
  if (start - now > 1.5) return;
  nextStartTime = start + totalDuration + 0.03;

  for (const tone of pattern) {
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const toneStart = start + tone.start;
      const toneEnd = toneStart + tone.duration;
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(tone.freq, toneStart);
      gain.gain.setValueAtTime(0.0001, toneStart);
      gain.gain.linearRampToValueAtTime(tone.gain, toneStart + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, toneEnd);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(toneStart);
      oscillator.stop(toneEnd + 0.02);
    } catch {
      // Audio output may be unavailable or interrupted.
    }
  }
}

export function playVoiceJoin(): void {
  playNotificationSound('voiceJoin');
}

export function playVoiceLeave(): void {
  playNotificationSound('voiceLeave');
}

export function playAgentDone(): void {
  playNotificationSound('agentDone');
}

export function playAgentQuestion(): void {
  playNotificationSound('agentQuestion');
}
