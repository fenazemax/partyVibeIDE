import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  CornerDownLeft,
  ExternalLink,
  Paperclip,
  Pin,
  PinOff,
  Radio,
} from 'lucide-react';
import {
  formatDisplayHandle,
  MAX_PARTY_CHAT_ATTACHMENTS,
  MAX_VOICE_NOTE_DURATION_MS,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { useUpdateDraft } from '../store/updateDrafts';
import { PinnedActivity } from './PartyThreads';
import { PredictionPanel } from './PredictionWidget';
import { BingoDrawer } from './BingoWidget';
import { ChallengeWheelDrawer } from './ChallengeWheelWidget';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { PartyChatMessageText } from './PartyChatMessageText';
import { PartyChatAttachments } from './PartyChatAttachments';
import {
  buildPendingPartyFiles,
  PartyChatComposer,
  type PendingPartyFile,
} from './PartyChatComposer';
import { MicAudioRecorder, uint8ToBase64, type RecordedAudio } from '../services/audioRecorder';
import { extractFilesFromFileList } from '../utils/imageAttachments';
import { formatUiError } from '../utils/errors';
import { flatIconButton, flatToolbarButton } from '../utils/flatControls';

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
  const [pendingFilesByRoom, setPendingFilesByRoom] = useState<Record<string, PendingPartyFile[]>>(
    {},
  );
  const [fileError, setFileError] = useState<string | null>(null);
  const [isUploadingFiles, setIsUploadingFiles] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const pendingFilesRef = useRef(pendingFilesByRoom);
  pendingFilesRef.current = pendingFilesByRoom;

  useUpdateDraft(
    'party',
    Object.values(chatDrafts).some(Boolean) ||
      Object.values(pendingFilesByRoom).some((list) => list.length > 0) ||
      isUploadingFiles,
  );
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const [voiceNoteState, setVoiceNoteState] = useState<'idle' | 'recording' | 'uploading'>('idle');
  const [voiceElapsedMs, setVoiceElapsedMs] = useState(0);
  const [voiceBars, setVoiceBars] = useState<number[]>(() => Array.from({ length: 20 }, () => 0.08));
  const voiceRecorderRef = useRef<MicAudioRecorder | null>(null);

  const activeSpace = party?.spaces.find((s) => s.id === party.activeSpaceId) ?? null;
  const spaceEmojis = useMemo(() => activeSpace?.emojis ?? [], [activeSpace?.emojis]);
  const room = `${party?.serverUrl}:${party?.user?.id}:${activeSpace?.id}`;
  const chatInput = chatDrafts[room] ?? '';
  const pendingFiles = pendingFilesByRoom[room] ?? [];
  const setChatInput = (value: string) => setChatDrafts((prev) => ({ ...prev, [room]: value }));

  const addPendingFiles = (incoming: File[]) => {
    if (!activeSpace || !party?.connected || isUploadingFiles) return;
    const current = pendingFilesRef.current[room] ?? [];
    const { added, errors } = buildPendingPartyFiles(current.length, incoming);
    if (errors.length > 0) {
      setFileError(errors.join('. '));
    } else {
      setFileError(null);
    }
    if (added.length === 0) return;
    setPendingFilesByRoom((prev) => ({
      ...prev,
      [room]: [...(prev[room] ?? []), ...added],
    }));
  };

  const removePendingFile = (id: string) => {
    setPendingFilesByRoom((prev) => {
      const current = prev[room] ?? [];
      const target = current.find((item) => item.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      const next = current.filter((item) => item.id !== id);
      return { ...prev, [room]: next };
    });
  };

  const clearPendingFiles = () => {
    setPendingFilesByRoom((prev) => {
      const current = prev[room] ?? [];
      for (const item of current) {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      return { ...prev, [room]: [] };
    });
  };

  useEffect(() => {
    setFileError(null);
    dragDepthRef.current = 0;
    setDragOver(false);
  }, [room]);

  useEffect(() => {
    return () => {
      if (voiceRecorderRef.current) {
        voiceRecorderRef.current.cancel();
        voiceRecorderRef.current = null;
      }
      for (const list of Object.values(pendingFilesRef.current)) {
        for (const item of list) {
          if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        }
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
    if (voiceRecorderRef.current) {
      voiceRecorderRef.current.cancel();
      voiceRecorderRef.current = null;
    }
    setVoiceNoteState('idle');
    setVoiceElapsedMs(0);
  };

  const hasDraggedFiles = (e: DragEvent<HTMLDivElement>): boolean =>
    Array.from(e.dataTransfer?.types ?? []).includes('Files');

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!activeSpace || !party?.connected || isUploadingFiles || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!activeSpace || !party?.connected || isUploadingFiles || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    if (!activeSpace || !party?.connected || isUploadingFiles) return;
    const files = extractFilesFromFileList(e.dataTransfer?.files);
    if (files.length > 0) addPendingFiles(files);
  };

  const activeSpaceLiveStreams = (activeSpace?.worktrees ?? []).filter(
    (w) => w.streamInfo?.active && w.isOnline && w.ownerId !== party?.user?.id,
  );

  const lastChatMessageId = activeSpace?.chatMessages.at(-1)?.id;

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [lastChatMessageId]);

  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col bg-[var(--bg-canvas)]"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {dragOver && (
        <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-elevated)]/95 p-4 text-center">
          <Paperclip className="size-6 text-[var(--accent)]" />
          <div className="text-[13px] font-semibold text-[var(--text-primary)]">
            Отпустите файлы, чтобы прикрепить
          </div>
          <div className="text-[12px] text-[var(--text-muted)]">
            До {MAX_PARTY_CHAT_ATTACHMENTS} файлов, максимум 10 МБ каждый
          </div>
        </div>
      )}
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
              className={`${flatToolbarButton(false)} text-[11.5px]`}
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
                  className={flatIconButton(alwaysOnTop)}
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
                  className={`${flatToolbarButton(false)} text-[11.5px]`}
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
              className={flatToolbarButton(false)}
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
                    <PartyChatMessageText text={m.text} emojis={spaceEmojis} />
                  )}
                  {m.voiceNote && (
                    <VoiceNotePlayer spaceId={activeSpace.id} voiceNote={m.voiceNote} />
                  )}
                  {m.attachments && m.attachments.length > 0 && (
                    <PartyChatAttachments spaceId={activeSpace.id} attachments={m.attachments} />
                  )}
                </div>
              ))
            )}
            <div ref={chatBottomRef} />
          </div>

          <PartyChatComposer
            space={activeSpace}
            currentUserId={party?.user?.id ?? null}
            spaceId={activeSpace.id}
            spaceName={activeSpace.name}
            connected={Boolean(party?.connected)}
            chatInput={chatInput}
            onChatInputChange={setChatInput}
            pendingFiles={pendingFiles}
            onAddFiles={addPendingFiles}
            onRemoveFile={removePendingFile}
            onClearFiles={clearPendingFiles}
            fileError={fileError}
            onDismissFileError={() => setFileError(null)}
            onFileError={(msg) => setFileError(msg)}
            onUploadingChange={setIsUploadingFiles}
            voiceNoteState={voiceNoteState}
            voiceElapsedMs={voiceElapsedMs}
            voiceBars={voiceBars}
            onStartVoiceRecording={() => void startVoiceNoteRecording()}
            onStopVoiceRecording={() => void stopAndSendVoiceNote()}
            onCancelVoiceRecording={cancelVoiceNoteRecording}
            onSendText={(text) => partySendChat(text)}
          />
        </>
      )}
    </div>
  );
}
