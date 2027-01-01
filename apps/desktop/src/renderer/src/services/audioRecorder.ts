import { voiceManager } from './voiceManager';

export interface RecordedAudio {
  blob: Blob;
  bytes: Uint8Array;
  mimeType: string;
  durationMs: number;
  waveform: number[];
}

export interface RecorderOptions {
  maxDurationMs?: number;
  autoMuteVoiceCall?: boolean;
  onLevel?: (level: number, bars: number[], elapsedMs: number) => void;
  onAutoStop?: (result: RecordedAudio) => void;
  onError?: (err: unknown) => void;
}

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

function pickSupportedMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return 'audio/webm';
  for (const mime of PREFERRED_MIME_TYPES) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return '';
}

export function downsampleWaveform(samples: number[], targetBars = 36): number[] {
  if (samples.length === 0) return Array.from({ length: Math.min(24, targetBars) }, () => 0.12);
  if (samples.length <= targetBars) {
    return samples.map((v) => Math.round(Math.max(0.06, Math.min(1, v)) * 100) / 100);
  }
  const out: number[] = [];
  const step = samples.length / targetBars;
  for (let i = 0; i < targetBars; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let peak = 0;
    for (let j = start; j < end && j < samples.length; j++) {
      if (samples[j]! > peak) peak = samples[j]!;
    }
    out.push(Math.round(Math.max(0.06, Math.min(1, peak)) * 100) / 100);
  }
  return out;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function decodeAudioToPcm16k(bytes: Uint8Array): Promise<Float32Array> {
  const tmp = new AudioContext();
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const decoded = await tmp.decodeAudioData(copy.buffer);
    const targetLength = Math.max(1, Math.ceil(decoded.duration * 16000));
    const offline = new OfflineAudioContext(1, targetLength, 16000);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    await tmp.close().catch(() => {});
  }
}

export class MicAudioRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private chunks: Blob[] = [];
  private levelHistory: number[] = [];
  private liveBars: number[] = Array.from({ length: 24 }, () => 0.08);
  private sampleTimer: ReturnType<typeof setInterval> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = 0;
  private mimeType = 'audio/webm';
  private releaseVoicePause: (() => void) | null = null;
  private stopped = false;

  async start(opts: RecorderOptions = {}): Promise<void> {
    this.stopped = false;
    this.chunks = [];
    this.levelHistory = [];
    this.liveBars = Array.from({ length: 24 }, () => 0.08);

    const perm = await window.partyvibe.ensureMicPermission().catch(() => ({ granted: true, status: 'granted' }));
    if (!perm.granted) {
      throw new Error('Нет доступа к микрофону. Разреши доступ в настройках системы.');
    }

    const inputDeviceId = voiceManager.getInputDeviceId();
    const constraints: MediaStreamConstraints = {
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        ...(inputDeviceId ? { deviceId: { exact: inputDeviceId } } : {}),
      },
      video: false,
    };

    try {
      this.stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      if (inputDeviceId) {
        // Fallback to OS default microphone if the selected device was unplugged.
        this.stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
      } else {
        throw err;
      }
    }

    if (this.stopped) {
      this.cleanup();
      return;
    }

    if (opts.autoMuteVoiceCall !== false) {
      this.releaseVoicePause = voiceManager.acquireRecordingPause();
    }

    const chosenMime = pickSupportedMimeType();
    this.mimeType = chosenMime || 'audio/webm';
    const recorder = chosenMime
      ? new MediaRecorder(this.stream, { mimeType: chosenMime, audioBitsPerSecond: 48_000 })
      : new MediaRecorder(this.stream);
    this.recorder = recorder;
    this.mimeType = recorder.mimeType || this.mimeType;

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    try {
      this.audioCtx = new AudioContext();
      const source = this.audioCtx.createMediaStreamSource(this.stream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 256;
      source.connect(this.analyser);
    } catch {
      // Waveform visualization is optional; recording still works without AnalyserNode.
    }

    this.startedAt = Date.now();
    recorder.start(150);

    const timeBuf = this.analyser ? new Uint8Array(this.analyser.fftSize) : null;
    this.sampleTimer = setInterval(() => {
      if (this.stopped) return;
      let rms = 0.08;
      if (this.analyser && timeBuf) {
        this.analyser.getByteTimeDomainData(timeBuf);
        let sum = 0;
        for (let i = 0; i < timeBuf.length; i++) {
          const v = (timeBuf[i]! - 128) / 128;
          sum += v * v;
        }
        rms = Math.min(1, Math.sqrt(sum / timeBuf.length) * 3.2);
      }
      const level = Math.max(0.06, Math.min(1, rms));
      this.levelHistory.push(level);
      this.liveBars = [...this.liveBars.slice(1), level];
      opts.onLevel?.(level, this.liveBars, Date.now() - this.startedAt);
    }, 80);

    const maxMs = opts.maxDurationMs ?? 180_000;
    this.maxTimer = setTimeout(() => {
      void this.stop()
        .then((res) => opts.onAutoStop?.(res))
        .catch((cause) => opts.onError?.(cause));
    }, maxMs);
  }

  async stop(): Promise<RecordedAudio> {
    if (this.stopped) {
      throw new Error('Запись уже остановлена');
    }
    this.stopped = true;
    const durationMs = Math.max(200, Date.now() - this.startedAt);
    const recorder = this.recorder;

    if (!recorder || recorder.state === 'inactive') {
      this.cleanup();
      throw new Error('Запись не активна');
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        resolve(new Blob(this.chunks, { type: this.mimeType || 'audio/webm' }));
      };
      recorder.onerror = () => {
        reject(new Error('Ошибка записи аудио'));
      };
      try {
        recorder.stop();
      } catch (cause) {
        reject(cause);
      }
    });

    const waveform = downsampleWaveform(this.levelHistory, 36);
    const mimeType = blob.type || this.mimeType || 'audio/webm';
    this.cleanup();

    const arrBuf = await blob.arrayBuffer();
    return {
      blob,
      bytes: new Uint8Array(arrBuf),
      mimeType,
      durationMs,
      waveform,
    };
  }

  cancel(): void {
    this.stopped = true;
    try {
      if (this.recorder && this.recorder.state !== 'inactive') {
        this.recorder.onstop = null;
        this.recorder.onerror = null;
        this.recorder.stop();
      }
    } catch {
      // ignore
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.analyser = null;
    this.recorder = null;
    if (this.releaseVoicePause) {
      const release = this.releaseVoicePause;
      this.releaseVoicePause = null;
      release();
    }
  }
}
