import { useEffect, useRef, useState } from 'react';
import { FileText, Loader2, Pause, Play } from 'lucide-react';
import type { PartyVoiceNote } from '@partyvibe/shared';
import { base64ToUint8 } from '../services/audioRecorder';
import { transcribeAudio } from '../services/sttEngine';
import { formatVoiceDuration } from './VoiceRecordingBar';
import { formatUiError } from '../utils/errors';

interface VoiceNotePlayerProps {
  spaceId: string;
  voiceNote: PartyVoiceNote;
}

const PLAYBACK_RATES = [1, 1.5, 2] as const;

export function VoiceNotePlayer({ spaceId, voiceNote }: VoiceNotePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioBytesRef = useRef<{ bytes: Uint8Array; mimeType: string } | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  const [loadingAudio, setLoadingAudio] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(voiceNote.durationMs);
  const [rateIdx, setRateIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [transcribing, setTranscribing] = useState(false);
  const [transcribeStatus, setTranscribeStatus] = useState('');
  const [transcript, setTranscript] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
      }
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  const ensureLoaded = async (): Promise<{
    bytes: Uint8Array;
    mimeType: string;
    url: string;
  }> => {
    if (audioBytesRef.current && blobUrlRef.current) {
      return { ...audioBytesRef.current, url: blobUrlRef.current };
    }
    setLoadingAudio(true);
    setError(null);
    try {
      const res = await window.partyvibe.partyFetchVoiceNote(spaceId, voiceNote.id);
      const bytes = base64ToUint8(res.audioBase64);
      const mimeType = res.mimeType || voiceNote.mimeType || 'audio/webm';
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy], { type: mimeType }));
      audioBytesRef.current = { bytes, mimeType };
      blobUrlRef.current = url;
      return { bytes, mimeType, url };
    } finally {
      setLoadingAudio(false);
    }
  };

  const togglePlay = async () => {
    if (playing && audioRef.current) {
      audioRef.current.pause();
      setPlaying(false);
      return;
    }
    try {
      const { url } = await ensureLoaded();
      let audio = audioRef.current;
      if (!audio) {
        audio = new Audio();
        audioRef.current = audio;
        audio.addEventListener('timeupdate', () => {
          setCurrentTimeMs(audio!.currentTime * 1000);
        });
        audio.addEventListener('loadedmetadata', () => {
          if (Number.isFinite(audio!.duration) && audio!.duration > 0) {
            setDurationMs(Math.round(audio!.duration * 1000));
          }
        });
        audio.addEventListener('ended', () => {
          setPlaying(false);
          setCurrentTimeMs(0);
        });
        audio.addEventListener('pause', () => {
          setPlaying(false);
        });
      }
      if (audio.src !== url) {
        audio.src = url;
      }
      audio.playbackRate = PLAYBACK_RATES[rateIdx]!;
      await audio.play();
      setPlaying(true);
    } catch (err) {
      setError(formatUiError(err, { action: 'воспроизвести голосовое' }));
      setPlaying(false);
    }
  };

  const cycleRate = () => {
    const nextIdx = (rateIdx + 1) % PLAYBACK_RATES.length;
    setRateIdx(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = PLAYBACK_RATES[nextIdx]!;
    }
  };

  const seekByRatio = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    const targetMs = clamped * durationMs;
    setCurrentTimeMs(targetMs);
    if (audioRef.current && Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0) {
      audioRef.current.currentTime = clamped * audioRef.current.duration;
    }
  };

  const handleTranscribe = async () => {
    if (transcribing) return;
    setTranscribing(true);
    setTranscribeStatus('Загрузка аудио…');
    setError(null);
    try {
      const { bytes, mimeType } = await ensureLoaded();
      const text = await transcribeAudio(bytes, mimeType, (st) => setTranscribeStatus(st));
      setTranscript(text || 'Речь не распознана');
    } catch (err) {
      setError(formatUiError(err, { action: 'расшифровать голосовое' }));
    } finally {
      setTranscribing(false);
      setTranscribeStatus('');
    }
  };

  const bars =
    voiceNote.waveform.length > 0
      ? voiceNote.waveform
      : Array.from({ length: 28 }, (_, i) => 0.25 + ((i * 19) % 55) / 100);
  const progress = durationMs > 0 ? Math.min(1, currentTimeMs / durationMs) : 0;

  return (
    <div className="mt-1 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void togglePlay()}
          disabled={loadingAudio}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-50"
          aria-label={playing ? 'Пауза' : 'Воспроизвести голосовое'}
        >
          {loadingAudio ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : playing ? (
            <Pause className="h-3.5 w-3.5" />
          ) : (
            <Play className="h-3.5 w-3.5 translate-x-[0.5px]" />
          )}
        </button>

        <div
          className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-[2px]"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            if (rect.width > 0) {
              seekByRatio((e.clientX - rect.left) / rect.width);
            }
          }}
          role="slider"
          aria-label="Позиция воспроизведения"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationMs / 1000)}
          aria-valuenow={Math.round(currentTimeMs / 1000)}
          tabIndex={0}
        >
          {bars.map((val, idx) => {
            const barRatio = (idx + 0.5) / bars.length;
            const active = barRatio <= progress;
            const pct = Math.max(16, Math.min(100, Math.round(val * 100)));
            return (
              <span
                key={idx}
                style={{ height: `${pct}%` }}
                className={`flex-1 rounded-full transition-colors duration-100 ${
                  active ? 'bg-[var(--accent)]' : 'bg-[var(--text-muted)]/35'
                }`}
              />
            );
          })}
        </div>

        <span className="shrink-0 text-[11px] font-medium text-[var(--text-muted)] tabular-nums">
          {formatVoiceDuration(playing || currentTimeMs > 0 ? currentTimeMs : durationMs)}
        </span>

        <button
          type="button"
          onClick={cycleRate}
          className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] tabular-nums transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          title="Скорость воспроизведения"
        >
          {PLAYBACK_RATES[rateIdx]}x
        </button>

        <button
          type="button"
          onClick={() => void handleTranscribe()}
          disabled={transcribing}
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-50"
          title="Расшифровать голосовое локально"
          aria-label="Расшифровать голосовое"
        >
          {transcribing ? (
            <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
          ) : (
            <FileText className="h-3 w-3" />
          )}
        </button>
      </div>

      {transcribing && transcribeStatus && (
        <div className="border-t border-[var(--border-hairline)] pt-1.5 text-[11.5px] text-[var(--text-muted)]">
          {transcribeStatus}
        </div>
      )}

      {transcript !== null && !transcribing && (
        <div className="border-t border-[var(--border-hairline)] pt-1.5 text-[12.5px] leading-relaxed text-[var(--text-secondary)]">
          {transcript}
        </div>
      )}

      {error && (
        <div className="text-[11.5px] text-[var(--sem-del)]">{error}</div>
      )}
    </div>
  );
}
