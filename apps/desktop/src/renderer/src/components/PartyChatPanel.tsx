import { useEffect, useRef, useState } from 'react';
import {
  CornerDownLeft,
  ExternalLink,
  Mic,
  Pin,
  PinOff,
  Radio,
  Send,
} from 'lucide-react';
import { formatDisplayHandle, MAX_VOICE_NOTE_DURATION_MS } from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { useUpdateDraft } from '../store/updateDrafts';
import { PinnedActivity } from './PartyThreads';
import { PredictionPanel } from './PredictionWidget';
import { BingoDrawer } from './BingoWidget';
import { ChallengeWheelDrawer } from './ChallengeWheelWidget';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { VoiceRecordingBar } from './VoiceRecordingBar';
import { MicAudioRecorder, uint8ToBase64, type RecordedAudio } from '../services/audioRecorder';
import { formatUiError } from '../utils/errors';

export interface PartyChatPanelProps {
  mode: 'sidebar' | 'popout';
  alwaysOnTop?: boolean;
  onPopout?: () => void;
  onDockBack?: () => void;
  onToggleAlwaysOnTop?: () => void;
}

export function PartyChatPanel({
  mode,
  alwaysOnTop = false,
  onPopout,
  onDockBack,
  onToggleAlwaysOnTop,
}: PartyChatPanelProps) {
  const {
    party,
    partySendChat,
    watchRemoteStream,
    setSidebarSection,
  } = useAdeStore();

  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  useUpdateDraft('party', Object.values(chatDrafts).some(Boolean));
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const [voiceNoteState, setVoiceNoteState] = useState<'idle' | 'recording' | 'uploading'>('idle');
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [voiceBars, setVoiceBars] = useState<number[]>(() => Array.from({ length: 20 }, () => 0.08));
  const voiceRecorderRef = useRef<MicAudioRecorder | null>(null);
  const voicePttAtRef = useRef<number | null>(null);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const room = `${party?.serverUrl}:${party?.user?.id}:${activeSpace?.id}`;
  const chatInput = chatDrafts[room] ?? '';
  const setChatInput = (value: string) => setChatDrafts((prev) => ({ ...prev, [room]: value }));

  useEffect(() => {
    return () => {
      if (voiceRecorderRef.current) {
        voiceRecorderRef.current.cancel();
        voiceRecorderRef.current = null;
      }
    };
  }, []);

  const uploadVoiceNote = async (spaceId: string, recorded: RecordedAudio) => {
    setVoiceNoteState('uploading');
    try {
      const audioBase64 = uint8ToBase64(recorded.bytes);
      await window.partyvibe.partySendVoiceNote({
        spaceId,
        audioBase64,
        mimeType: recorded.mimeType,
        durationMs: recorded.durationMs,
        waveform: recorded.waveform,
      });
    } catch (err) {
      useAdeStore
        .getState()
        .setToast(formatUiError(err, { action: 'отправить голосовое в Пати' }));
    } finally {
      setVoiceNoteState('idle');
      setVoiceElapsedMs(0);
    }
  };

  const startVoiceNoteRecording = async () => {
    if (!activeSpace || !party?.connected || voiceNoteState !== 'idle') return;
    const spaceId = activeSpace.id;
    const recorder = new MicAudioRecorder();
    voiceRecorderRef.current = recorder;
    try {
      const settings = await window.partyvibe.sttGetSettings().catch(() => null);
      setVoiceElapsedMs(0);
      setVoiceBars(Array.from({ length: 20 }, () => 0.08));
      setVoiceNoteState('recording');
      await recorder.start({
        maxDurationMs: MAX_VOICE_NOTE_DURATION_MS,
        autoMuteVoiceCall: settings?.autoMuteVoiceCall ?? true,
        onLevel: (_level, bars, elapsedMs) => {
          setVoiceBars(bars.slice(-20));
          setVoiceElapsedMs(elapsedMs);
        },
        onAutoStop: (recorded) => {
          voiceRecorderRef.current = null;
          void uploadVoiceNote(spaceId, recorded);
        },
        onError: (err) => {
          voiceRecorderRef.current = null;
          setVoiceNoteState('idle');
          useAdeStore
            .getState()
            .setToast(formatUiError(err, { action: 'записать голосовое' }));
        },
      });
    } catch (err) {
      recorder.cancel();
      voiceRecorderRef.current = null;
      setVoiceNoteState('idle');
      useAdeStore
        .getState()
        .setToast(formatUiError(err, { action: 'включить микрофон' }));
    }
  };

  const stopAndSendVoiceNote = async () => {
    const recorder = voiceRecorderRef.current;
    if (!recorder || !activeSpace) return;
    voiceRecorderRef.current = null;
    try {
      const recorded = await recorder.stop();
      await uploadVoiceNote(activeSpace.id, recorded);
    } catch (err) {
      setVoiceNoteState('idle');
      useAdeStore
        .getState()
        .setToast(formatUiError(err, { action: 'отправить голосовое' }));
    }
  };

  const cancelVoiceNoteRecording = () => {
    voicePttAtRef.current = null;
    if (voiceRecorderRef.current) {
      voiceRecorderRef.current.cancel();
      voiceRecorderRef.current = null;
    }
    setVoiceNoteState('idle');
    setVoiceElapsedMs(0);
  };

  const activeSpaceLiveStreams = (activeSpace?.worktrees ?? []).filter(
    (w) => w.streamInfo?.active && w.isOnline && w.ownerId !== party?.user?.id,
  );

  const lastChatMessageId = activeSpace?.chatMessages.at(-1)?.id;

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lastChatMessageId]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg-canvas)]">
      {/* Compact Party Chat Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/80 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              party?.connected ? 'bg-[var(--sem-add)]' : 'bg-[var(--sem-warn)]'
            }`}
          />
          <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
            {activeSpace ? activeSpace.name : 'Пати-чат'}
          </span>
          {activeSpace && (
            <span className="shrink-0 tabular text-[11.5px] text-[var(--text-muted)]">
              {activeSpace.members.length}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {mode === 'sidebar' && onPopout && (
            <button
              type="button"
              onClick={onPopout}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              title="Вынести Пати-чат в отдельное окно (можно перенести на другой монитор)"
              aria-label="Вынести Пати-чат в отдельное окно"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">В окно</span>
            </button>
          )}
          {mode === 'popout' && (
            <>
              {onToggleAlwaysOnTop && (
                <button
                  type="button"
                  onClick={onToggleAlwaysOnTop}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] transition-colors duration-150 ${
                    alwaysOnTop
                      ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                  }`}
                  title={alwaysOnTop ? 'Открепить поверх всех окон' : 'Закрепить поверх всех окон'}
                  aria-label="Поверх всех окон"
                  aria-pressed={alwaysOnTop}
                >
                  {alwaysOnTop ? <Pin className="h-3.5 w-3.5" /> : <PinOff className="h-3.5 w-3.5" />}
                </button>
              )}
              {onDockBack && (
                <button
                  type="button"
                  onClick={onDockBack}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  title="Вернуть чат в левый сайдбар IDE"
                  aria-label="Вернуть в IDE"
                >
                  <CornerDownLeft className="h-3.5 w-3.5" />
                  <span>В IDE</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {!activeSpace ? (
        <div className="flex flex-1 flex-col items-start gap-2.5 p-5 text-[13px] text-[var(--text-secondary)]">
          <p className="leading-relaxed">
            Войди в пространство Пати, чтобы общаться с друзьями, запускать ставки, бинго и колесо.
          </p>
          {mode === 'sidebar' && (
            <button
              type="button"
              onClick={() => setSidebarSection('party')}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-hover)]"
            >
              Открыть вкладку «Пати»
            </button>
          )}
        </div>
      ) : (
        <>
          {activeSpaceLiveStreams.length > 0 && (
            <div className="shrink-0 space-y-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)]/70 px-3.5 py-2.5">
              <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--accent)]">
                <Radio className="h-3.5 w-3.5 animate-pulse" />
                <span>Активные стримы ({activeSpaceLiveStreams.length})</span>
              </div>
              {activeSpaceLiveStreams.map((wt) => {
                const streamLabel = `${wt.ownerHandle.split('#')[0]} · ${wt.streamInfo!.title}`;
                return (
                  <div
                    key={wt.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-[var(--accent)]/30 bg-[var(--bg-elevated)]/70 px-2.5 py-1.5 text-[12.5px]"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[var(--text-primary)]">
                        {streamLabel}
                      </div>
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {wt.projectName} ({wt.branch}) · {wt.streamInfo!.quality}
                      </div>
                    </div>
                    {mode === 'sidebar' && (
                      <button
                        type="button"
                        onClick={() => watchRemoteStream(wt.id, streamLabel, true)}
                        className="shrink-0 rounded-md bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-medium text-white transition-colors duration-150 hover:bg-[var(--accent-hover)]"
                      >
                        Смотреть
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <PredictionPanel space={activeSpace} />
          <BingoDrawer space={activeSpace} />
          <ChallengeWheelDrawer space={activeSpace} />
          {mode === 'sidebar' && <PinnedActivity />}

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3.5 py-3.5">
            {activeSpace.chatMessages.length === 0 ? (
              <div className="text-[13px] text-[var(--text-muted)]">
                Чат пространства «{activeSpace.name}» пуст. Напиши что-нибудь друзьям.
              </div>
            ) : (
              activeSpace.chatMessages.map((m) => (
                <div key={m.id} className="space-y-0.5 text-[13px]">
                  <div className="flex items-baseline gap-2">
                    <span className="font-semibold" style={{ color: m.authorColor }}>
                      {formatDisplayHandle(m.authorHandle, Boolean(party?.user?.anonymousMode))}
                    </span>
                    <span className="tabular text-[11px] text-[var(--text-muted)]">
                      {new Date(m.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  {m.text && (
                    <div className="leading-relaxed whitespace-pre-wrap break-words text-[var(--text-primary)]">
                      {m.text}
                    </div>
                  )}
                  {m.voiceNote && (
                    <VoiceNotePlayer spaceId={activeSpace.id} voiceNote={m.voiceNote} />
                  )}
                </div>
              ))
            )}
            <div ref={chatBottomRef} />
          </div>

          {voiceNoteState !== 'idle' ? (
            <div className="shrink-0 border-t border-[var(--border-hairline)] p-2.5">
              <VoiceRecordingBar
                compact
                mode={voiceNoteState === 'uploading' ? 'processing' : 'recording'}
                elapsedMs={voiceElapsedMs}
                maxDurationMs={MAX_VOICE_NOTE_DURATION_MS}
                bars={voiceBars}
                statusText="Отправка голосового…"
                confirmLabel="Отправить"
                confirmVariant="send"
                onCancel={cancelVoiceNoteRecording}
                onConfirm={() => void stopAndSendVoiceNote()}
              />
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!chatInput.trim() || !party?.connected) return;
                void partySendChat(chatInput)
                  .then(() =>
                    setChatDrafts((prev) =>
                      prev[room] === chatInput ? { ...prev, [room]: '' } : prev,
                    ),
                  )
                  .catch((err) =>
                    useAdeStore
                      .getState()
                      .setToast(formatUiError(err, { action: 'отправить сообщение в Пати' })),
                  );
              }}
              className="flex shrink-0 gap-2 border-t border-[var(--border-hairline)] p-3"
            >
              <input
                type="text"
                value={chatInput}
                maxLength={2000}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={
                  party?.connected ? `Написать в ${activeSpace.name}...` : 'Ожидание подключения…'
                }
                className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
              <button
                type="button"
                disabled={!party?.connected}
                onPointerDown={(e) => {
                  if (e.button !== 0) return;
                  voicePttAtRef.current = Date.now();
                  void startVoiceNoteRecording();
                }}
                onPointerUp={() => {
                  if (voicePttAtRef.current !== null) {
                    const heldMs = Date.now() - voicePttAtRef.current;
                    voicePttAtRef.current = null;
                    if (heldMs >= 280) {
                      void stopAndSendVoiceNote();
                    }
                  }
                }}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                title="Записать голосовое сообщение (клик или удержание, до 60 сек)"
                aria-label="Записать голосовое сообщение"
              >
                <Mic className="h-4 w-4" />
              </button>
              <button
                type="submit"
                disabled={!chatInput.trim() || !party?.connected}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-35"
                aria-label="Отправить сообщение"
              >
                <Send className="h-4 w-4" />
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
