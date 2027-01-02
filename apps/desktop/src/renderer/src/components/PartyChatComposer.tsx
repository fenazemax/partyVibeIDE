import { useEffect, useMemo, useRef, useState, type ClipboardEvent } from 'react';
import {
  AlertCircle,
  Check,
  File,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  Loader2,
  Mic,
  Paperclip,
  Send,
  Smile,
  X,
} from 'lucide-react';
import {
  MAX_PARTY_CHAT_ATTACHMENTS,
  MAX_VOICE_NOTE_DURATION_MS,
  type PartyFileUploadProgressEvent,
  type PartySpace,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import {
  extractFilesFromClipboard,
  extractFilesFromFileList,
  formatFileSize,
  getFileCategory,
} from '../utils/imageAttachments';
import {
  computeUploadPercent,
  isPartyChatImageAttachment,
  selectPartyChatFiles,
} from '../utils/partyChatFiles';
import { formatUiError } from '../utils/errors';
import { flatIconButton } from '../utils/flatControls';
import { PartyEmojiAutocomplete, type EmojiAutocompleteSuggestion } from './PartyEmojiAutocomplete';
import { PartyEmojiPicker } from './PartyEmojiPicker';
import { STANDARD_EMOJIS } from '../data/standardEmojis';
import { recordRecentEmoji } from '../services/partyEmojiCache';
import { extractEmojiAutocompleteQuery } from '../utils/partyEmojiParser';
import { VoiceRecordingBar } from './VoiceRecordingBar';

export interface PendingPartyFile {
  id: string;
  file: File;
  name: string;
  mimeType: string;
  sizeBytes: number;
  filePath?: string;
  previewUrl?: string;
  isImage: boolean;
}

interface UploadState {
  activeFileId: string;
  activeUploadId: string;
  loadedBytes: number;
  totalBytes: number;
  completedIds: Record<string, true>;
}

export interface PartyChatComposerProps {
  space: PartySpace;
  currentUserId: string | null;
  spaceId: string;
  spaceName: string;
  connected: boolean;
  chatInput: string;
  onChatInputChange: (value: string) => void;
  pendingFiles: PendingPartyFile[];
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  onClearFiles: () => void;
  fileError: string | null;
  onDismissFileError: () => void;
  onFileError: (error: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
  voiceNoteState: 'idle' | 'recording' | 'uploading';
  voiceElapsedMs: number;
  voiceBars: number[];
  onStartVoiceRecording: () => void;
  onStopVoiceRecording: () => void;
  onCancelVoiceRecording: () => void;
  onSendText: (text: string) => Promise<void>;
}

function PendingFileIcon({ name, mimeType }: { name: string; mimeType: string }) {
  const category = getFileCategory(name, mimeType);
  if (category === 'archive') return <FileArchive className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'code') return <FileCode className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'data') return <FileSpreadsheet className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'doc' || category === 'pdf') {
    return <FileText className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  }
  return <File className="size-4 shrink-0 text-[var(--text-secondary)]" />;
}

export function buildPendingPartyFiles(
  existingCount: number,
  incoming: File[],
): { added: PendingPartyFile[]; errors: string[] } {
  const { accepted, errors } = selectPartyChatFiles(existingCount, incoming);
  const added: PendingPartyFile[] = accepted.map((file) => {
    const fallbackExt = file.type?.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
    const name = file.name?.trim() || `clipboard-${Date.now().toString(36)}.${fallbackExt}`;
    const mimeType = file.type?.trim() || 'application/octet-stream';
    const isImage = isPartyChatImageAttachment({ name, mimeType });
    let filePath: string | undefined;
    try {
      const resolved = window.partyvibe.getPathForFile?.(file);
      if (resolved && resolved.trim()) filePath = resolved.trim();
    } catch {
      filePath = undefined;
    }
    const previewUrl = isImage ? URL.createObjectURL(file) : undefined;
    return {
      id: crypto.randomUUID(),
      file,
      name,
      mimeType,
      sizeBytes: file.size,
      filePath,
      previewUrl,
      isImage,
    };
  });
  return { added, errors };
}

export function PartyChatComposer({
  space,
  currentUserId,
  spaceId,
  spaceName,
  connected,
  chatInput,
  onChatInputChange,
  pendingFiles,
  onAddFiles,
  onRemoveFile,
  onClearFiles,
  fileError,
  onDismissFileError,
  onFileError,
  onUploadingChange,
  voiceNoteState,
  voiceElapsedMs,
  voiceBars,
  onStartVoiceRecording,
  onStopVoiceRecording,
  onCancelVoiceRecording,
  onSendText,
}: PartyChatComposerProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const voicePttAtRef = useRef<number | null>(null);
  const cancelledRef = useRef(false);
  const activeUploadIdRef = useRef<string | null>(null);
  const uploadedIdsRef = useRef<string[]>([]);

  const [uploadState, setUploadState] = useState<UploadState | null>(null);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const [autocompleteIndex, setAutocompleteIndex] = useState(0);
  const [autocompleteDismissedAt, setAutocompleteDismissedAt] = useState<string | null>(null);
  const uploading = uploadState !== null;
  const spaceEmojis = useMemo(() => space.emojis ?? [], [space.emojis]);

  const autocompleteMatch = useMemo(() => {
    const match = extractEmojiAutocompleteQuery(chatInput, cursorPos);
    if (!match) return null;
    if (autocompleteDismissedAt === `${match.start}:${match.query}`) return null;
    return match;
  }, [chatInput, cursorPos, autocompleteDismissedAt]);

  const autocompleteItems = useMemo<EmojiAutocompleteSuggestion[]>(() => {
    if (!autocompleteMatch) return [];
    const q = autocompleteMatch.query.toLowerCase();
    const custom: EmojiAutocompleteSuggestion[] = spaceEmojis
      .filter((e) => e.name.toLowerCase().includes(q))
      .slice(0, 8)
      .map((emoji) => ({ kind: 'custom', emoji }));
    const standard: EmojiAutocompleteSuggestion[] = STANDARD_EMOJIS.filter(
      (item) =>
        item.shortcode.toLowerCase().includes(q) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(q)),
    )
      .slice(0, Math.max(0, 10 - custom.length))
      .map((item) => ({ kind: 'standard', item }));
    return [...custom, ...standard];
  }, [autocompleteMatch, spaceEmojis]);

  useEffect(() => {
    setAutocompleteIndex(0);
  }, [autocompleteMatch?.query, autocompleteMatch?.start]);

  const insertAtCursor = (snippet: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? chatInput.length;
    const end = input?.selectionEnd ?? chatInput.length;
    const next = `${chatInput.slice(0, start)}${snippet}${chatInput.slice(end)}`;
    const nextCursor = start + snippet.length;
    onChatInputChange(next.slice(0, 2000));
    setCursorPos(Math.min(nextCursor, 2000));
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  const applyAutocompleteItem = (item: EmojiAutocompleteSuggestion) => {
    if (!autocompleteMatch) return;
    const replacement =
      item.kind === 'custom' ? `:${item.emoji.name}: ` : `${item.item.char} `;
    if (item.kind === 'custom') {
      recordRecentEmoji({
        kind: 'custom',
        id: item.emoji.id,
        name: item.emoji.name,
        spaceId: item.emoji.spaceId,
      });
    } else {
      recordRecentEmoji({
        kind: 'standard',
        char: item.item.char,
        shortcode: item.item.shortcode,
      });
    }
    const next = `${chatInput.slice(0, autocompleteMatch.start)}${replacement}${chatInput.slice(autocompleteMatch.end)}`;
    const nextCursor = autocompleteMatch.start + replacement.length;
    onChatInputChange(next.slice(0, 2000));
    setCursorPos(Math.min(nextCursor, 2000));
    setAutocompleteDismissedAt(null);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(nextCursor, nextCursor);
    });
  };

  useEffect(() => {
    onUploadingChange?.(uploading);
  }, [uploading, onUploadingChange]);

  useEffect(() => {
    const offProgress = window.partyvibe.onPartyFileUploadProgress?.(
      (ev: PartyFileUploadProgressEvent) => {
        setUploadState((prev) => {
          if (!prev || prev.activeUploadId !== ev.uploadId) return prev;
          return {
            ...prev,
            loadedBytes: ev.loadedBytes,
            totalBytes: ev.totalBytes,
          };
        });
      },
    );
    return () => {
      offProgress?.();
    };
  }, []);

  const handleCancelUpload = () => {
    cancelledRef.current = true;
    const uploadId = activeUploadIdRef.current;
    if (uploadId) {
      void window.partyvibe.partyCancelChatFileUpload(uploadId).catch(() => {});
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    if (!connected || uploading) return;
    const files = extractFilesFromClipboard(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    onAddFiles(files);
  };

  const handleSubmit = async () => {
    if (!connected || uploading) return;
    const trimmed = chatInput.trim();
    if (!trimmed && pendingFiles.length === 0) return;
    setEmojiPickerOpen(false);

    onDismissFileError();

    if (pendingFiles.length === 0) {
      try {
        await onSendText(chatInput);
        onChatInputChange('');
      } catch (err) {
        useAdeStore
          .getState()
          .setToast(formatUiError(err, { action: 'отправить сообщение в Пати' }));
      }
      return;
    }

    cancelledRef.current = false;
    uploadedIdsRef.current = [];
    const filesSnapshot = [...pendingFiles];
    const completedIds: Record<string, true> = {};

    try {
      for (const item of filesSnapshot) {
        if (cancelledRef.current) {
          throw new Error('Загрузка отменена');
        }
        const uploadId = crypto.randomUUID();
        activeUploadIdRef.current = uploadId;
        setUploadState({
          activeFileId: item.id,
          activeUploadId: uploadId,
          loadedBytes: 0,
          totalBytes: item.sizeBytes,
          completedIds: { ...completedIds },
        });

        let bytes: Uint8Array | undefined;
        if (!item.filePath) {
          bytes = new Uint8Array(await item.file.arrayBuffer());
        }
        if (cancelledRef.current) {
          throw new Error('Загрузка отменена');
        }

        const uploaded = await window.partyvibe.partyUploadChatFile({
          uploadId,
          spaceId,
          fileName: item.name,
          mimeType: item.mimeType,
          ...(item.filePath ? { filePath: item.filePath } : { bytes }),
        });

        uploadedIdsRef.current.push(uploaded.id);
        completedIds[item.id] = true;
        setUploadState((prev) =>
          prev
            ? {
                ...prev,
                loadedBytes: item.sizeBytes,
                completedIds: { ...completedIds },
              }
            : prev,
        );
      }

      if (cancelledRef.current) {
        throw new Error('Загрузка отменена');
      }

      await window.partyvibe.partySendChatWithAttachments({
        spaceId,
        text: trimmed,
        attachmentIds: uploadedIdsRef.current,
      });

      uploadedIdsRef.current = [];
      onClearFiles();
      onChatInputChange('');
    } catch (err) {
      const cleanupIds = [...uploadedIdsRef.current];
      uploadedIdsRef.current = [];
      for (const fileId of cleanupIds) {
        void window.partyvibe.partyDeletePendingChatFile(spaceId, fileId).catch(() => {});
      }
      if (cancelledRef.current) {
        useAdeStore.getState().setToast('Загрузка файлов отменена');
      } else {
        const msg = formatUiError(err, { action: 'отправить файлы в Пати' });
        onFileError(msg);
      }
    } finally {
      activeUploadIdRef.current = null;
      setUploadState(null);
    }
  };

  if (voiceNoteState !== 'idle') {
    return (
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
          onCancel={onCancelVoiceRecording}
          onConfirm={onStopVoiceRecording}
        />
      </div>
    );
  }

  const canSend = connected && !uploading && Boolean(chatInput.trim() || pendingFiles.length > 0);

  return (
    <div className="shrink-0 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
      {fileError && (
        <div
          role="alert"
          className="flex items-start gap-2 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-2 text-[12px] text-[var(--sem-del)]"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 leading-snug">{fileError}</span>
          <button
            type="button"
            onClick={onDismissFileError}
            className="shrink-0 rounded p-0.5 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            aria-label="Скрыть ошибку"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {pendingFiles.length > 0 && (
        <div className="space-y-1.5 border-b border-[var(--border-hairline)] bg-[var(--bg-rail)] px-3 py-2">
          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span className="tabular">
              Вложения: {pendingFiles.length} / {MAX_PARTY_CHAT_ATTACHMENTS}
            </span>
            {uploading ? (
              <button
                type="button"
                onClick={handleCancelUpload}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-[var(--sem-del)] transition-colors duration-150 hover:bg-[var(--bg-hover)]"
              >
                <X className="size-3" />
                Отмена
              </button>
            ) : (
              <button
                type="button"
                onClick={onClearFiles}
                className="rounded px-1.5 py-0.5 text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                Очистить
              </button>
            )}
          </div>

          <div className="space-y-1">
            {pendingFiles.map((item) => {
              const isCurrent = uploadState?.activeFileId === item.id;
              const isDone = Boolean(uploadState?.completedIds[item.id]);
              const pct = isCurrent
                ? computeUploadPercent(uploadState.loadedBytes, uploadState.totalBytes)
                : isDone
                  ? 100
                  : 0;

              return (
                <div
                  key={item.id}
                  className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1.5"
                >
                  <div className="flex items-center gap-2">
                    {item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="size-8 shrink-0 rounded border border-[var(--border-hairline)] object-cover"
                      />
                    ) : (
                      <div className="flex size-8 shrink-0 items-center justify-center rounded border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
                        <PendingFileIcon name={item.name} mimeType={item.mimeType} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div
                        className="truncate text-[12px] font-medium text-[var(--text-primary)]"
                        title={item.name}
                      >
                        {item.name}
                      </div>
                      <div className="flex items-center gap-2 font-mono-code tabular text-[11px] text-[var(--text-muted)]">
                        <span>{formatFileSize(item.sizeBytes)}</span>
                        {isCurrent && (
                          <span className="text-[var(--accent)]">Загрузка {pct}%</span>
                        )}
                        {isDone && (
                          <span className="inline-flex items-center gap-0.5 text-[var(--sem-add)]">
                            <Check className="size-3" />
                            Загружен
                          </span>
                        )}
                      </div>
                    </div>
                    {!uploading && (
                      <button
                        type="button"
                        onClick={() => onRemoveFile(item.id)}
                        className={`${flatIconButton(false)} shrink-0`}
                        title="Убрать файл"
                        aria-label={`Убрать файл ${item.name}`}
                      >
                        <X className="size-3.5" />
                      </button>
                    )}
                  </div>

                  {isCurrent && (
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-[var(--bg-hover)]">
                      <div
                        className="h-full bg-[var(--accent)] transition-[width] duration-150"
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className="relative flex items-center gap-1.5 p-3"
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = extractFilesFromFileList(e.target.files);
            if (files.length > 0) onAddFiles(files);
            e.target.value = '';
          }}
        />
        <button
          type="button"
          disabled={!connected || uploading || pendingFiles.length >= MAX_PARTY_CHAT_ATTACHMENTS}
          onClick={() => fileInputRef.current?.click()}
          className={`${flatIconButton(pendingFiles.length > 0)} h-9 w-9 shrink-0`}
          title="Прикрепить файлы (до 5 шт., до 10 МБ каждый)"
          aria-label="Прикрепить файлы"
        >
          <Paperclip className="size-4" />
        </button>

        {autocompleteItems.length > 0 && (
          <PartyEmojiAutocomplete
            items={autocompleteItems}
            activeIndex={autocompleteIndex}
            onSelect={applyAutocompleteItem}
            onHoverIndex={setAutocompleteIndex}
          />
        )}
        {emojiPickerOpen && (
          <PartyEmojiPicker
            space={space}
            currentUserId={currentUserId}
            connected={connected}
            onInsertText={(snippet) => insertAtCursor(snippet)}
            onClose={() => setEmojiPickerOpen(false)}
          />
        )}
        <input
          ref={inputRef}
          type="text"
          value={chatInput}
          maxLength={2000}
          disabled={uploading}
          onChange={(e) => {
            onChatInputChange(e.target.value);
            setCursorPos(e.target.selectionStart ?? e.target.value.length);
            setAutocompleteDismissedAt(null);
          }}
          onClick={(e) => setCursorPos(e.currentTarget.selectionStart ?? chatInput.length)}
          onKeyUp={(e) => setCursorPos(e.currentTarget.selectionStart ?? chatInput.length)}
          onKeyDown={(e) => {
            if (autocompleteItems.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setAutocompleteIndex((prev) => (prev + 1) % autocompleteItems.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setAutocompleteIndex(
                  (prev) => (prev - 1 + autocompleteItems.length) % autocompleteItems.length,
                );
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                const picked = autocompleteItems[autocompleteIndex];
                if (picked) {
                  e.preventDefault();
                  applyAutocompleteItem(picked);
                  return;
                }
              }
              if (e.key === 'Escape' && autocompleteMatch) {
                e.preventDefault();
                setAutocompleteDismissedAt(`${autocompleteMatch.start}:${autocompleteMatch.query}`);
                return;
              }
            }
          }}
          onPaste={handlePaste}
          placeholder={
            connected ? `Написать в ${spaceName}...` : 'Ожидание подключения…'
          }
          className="min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none disabled:opacity-60"
        />

        <button
          type="button"
          onClick={() => setEmojiPickerOpen((prev) => !prev)}
          className={`${flatIconButton(emojiPickerOpen)} h-9 w-9 shrink-0`}
          title="Смайлики"
          aria-label="Смайлики"
          aria-expanded={emojiPickerOpen}
        >
          <Smile className="size-4" />
        </button>

        <button
          type="button"
          disabled={!connected || uploading || pendingFiles.length > 0}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            voicePttAtRef.current = Date.now();
            onStartVoiceRecording();
          }}
          onPointerUp={() => {
            if (voicePttAtRef.current !== null) {
              const heldMs = Date.now() - voicePttAtRef.current;
              voicePttAtRef.current = null;
              if (heldMs >= 280) {
                onStopVoiceRecording();
              }
            }
          }}
          className={`${flatIconButton(false)} h-9 w-9 shrink-0`}
          title="Записать голосовое сообщение (клик или удержание, до 60 сек)"
          aria-label="Записать голосовое сообщение"
        >
          <Mic className="size-4" />
        </button>

        <button
          type="submit"
          disabled={!canSend}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-35"
          aria-label="Отправить сообщение"
        >
          {uploading ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
        </button>
      </form>
    </div>
  );
}
