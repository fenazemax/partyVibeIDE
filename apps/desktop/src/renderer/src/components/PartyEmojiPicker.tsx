import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Coffee,
  Gamepad2,
  Hand,
  Leaf,
  Loader2,
  Plus,
  Search,
  Smile,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  canDeletePartyEmoji,
  isValidPartyEmojiName,
  PARTY_EMOJI_MAX_PER_SPACE,
  type PartyEmoji,
  type PartySpace,
} from '@partyvibe/shared';
import {
  STANDARD_EMOJI_CATEGORIES,
  STANDARD_EMOJIS,
  type StandardEmojiCategoryId,
  type StandardEmojiItem,
} from '../data/standardEmojis';
import {
  loadRecentEmojis,
  recordRecentEmoji,
  type RecentEmojiEntry,
} from '../services/partyEmojiCache';
import { uint8ToBase64 } from '../services/audioRecorder';
import {
  sanitizeEmojiNameFromFile,
  validateEmojiBytesClient,
} from '../utils/partyEmojiParser';
import {
  FLAT_TABLIST,
  flatIconButton,
  flatTabButton,
  flatToolbarButton,
} from '../utils/flatControls';
import { formatUiError } from '../utils/errors';
import { PartyEmojiImage } from './PartyEmojiImage';

type PickerTab = 'party' | 'recent' | 'standard';

interface PartyEmojiPickerProps {
  space: PartySpace;
  currentUserId: string | null;
  connected: boolean;
  onInsertText: (text: string) => void;
  onClose: () => void;
}

const CATEGORY_ICON: Record<StandardEmojiCategoryId, typeof Smile> = {
  smileys: Smile,
  gestures: Hand,
  nature: Leaf,
  food: Coffee,
  activities: Gamepad2,
  symbols: Sparkles,
};

export function PartyEmojiPicker({
  space,
  currentUserId,
  connected,
  onInsertText,
  onClose,
}: PartyEmojiPickerProps) {
  const emojis = useMemo(() => space.emojis ?? [], [space.emojis]);
  const [tab, setTab] = useState<PickerTab>('party');
  const [category, setCategory] = useState<StandardEmojiCategoryId>('smileys');
  const [search, setSearch] = useState('');
  const [recent, setRecent] = useState<RecentEmojiEntry[]>(() => loadRecentEmojis());

  // Upload flow state
  const [adding, setAdding] = useState(false);
  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: number;
    base64: string;
    previewUrl: string;
  } | null>(null);
  const [emojiName, setEmojiName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (selectedFile?.previewUrl) {
        URL.revokeObjectURL(selectedFile.previewUrl);
      }
    };
  }, [selectedFile]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (adding) {
          setAdding(false);
        } else {
          onClose();
        }
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [adding, onClose]);

  const query = search.trim().toLowerCase();

  const filteredCustom = useMemo(() => {
    if (!query) return emojis;
    return emojis.filter((e) => e.name.toLowerCase().includes(query));
  }, [emojis, query]);

  const filteredStandard = useMemo(() => {
    if (!query) {
      return STANDARD_EMOJIS.filter((item) => item.category === category);
    }
    return STANDARD_EMOJIS.filter(
      (item) =>
        item.shortcode.toLowerCase().includes(query) ||
        item.keywords.some((kw) => kw.toLowerCase().includes(query)),
    );
  }, [category, query]);

  const emojiById = useMemo(() => {
    const map = new Map<string, PartyEmoji>();
    for (const e of emojis) map.set(e.id, e);
    return map;
  }, [emojis]);

  const resolvedRecent = useMemo(() => {
    return recent
      .map((entry) => {
        if (entry.kind === 'custom') {
          if (entry.spaceId !== space.id) return null;
          const live = emojiById.get(entry.id);
          return live ? { kind: 'custom' as const, emoji: live } : null;
        }
        return { kind: 'standard' as const, char: entry.char, shortcode: entry.shortcode };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
  }, [recent, space.id, emojiById]);

  const nameValidationError = useMemo(() => {
    const trimmed = emojiName.trim();
    if (!trimmed) return null;
    if (!isValidPartyEmojiName(trimmed)) {
      return '2–32 символа: латиница, цифры и _.';
    }
    const lower = trimmed.toLowerCase();
    if (emojis.some((e) => e.name.toLowerCase() === lower)) {
      return `Имя :${trimmed}: уже занято в этой пати.`;
    }
    if (emojis.length >= PARTY_EMOJI_MAX_PER_SPACE) {
      return `Достигнут лимит (${PARTY_EMOJI_MAX_PER_SPACE} смайликов).`;
    }
    return null;
  }, [emojiName, emojis]);

  const handlePickCustom = (emoji: PartyEmoji) => {
    setRecent(
      recordRecentEmoji({
        kind: 'custom',
        id: emoji.id,
        name: emoji.name,
        spaceId: emoji.spaceId,
      }),
    );
    onInsertText(`:${emoji.name}: `);
  };

  const handlePickStandard = (item: Pick<StandardEmojiItem, 'char' | 'shortcode'>) => {
    setRecent(
      recordRecentEmoji({
        kind: 'standard',
        char: item.char,
        shortcode: item.shortcode,
      }),
    );
    onInsertText(item.char);
  };

  const handleFileChange = async (file: File | null) => {
    setSubmitError(null);
    setFileError(null);
    if (selectedFile?.previewUrl) {
      URL.revokeObjectURL(selectedFile.previewUrl);
      setSelectedFile(null);
    }
    if (!file) return;

    const bytes = new Uint8Array(await file.arrayBuffer());
    const validationErr = validateEmojiBytesClient(bytes, file.name, file.size);
    if (validationErr) {
      setFileError(validationErr);
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    const base64 = uint8ToBase64(bytes);
    setSelectedFile({
      name: file.name,
      size: file.size,
      base64,
      previewUrl,
    });
    if (!emojiName.trim()) {
      const suggested = sanitizeEmojiNameFromFile(file.name);
      if (suggested) setEmojiName(suggested);
    }
  };

  const resetAddForm = () => {
    if (selectedFile?.previewUrl) {
      URL.revokeObjectURL(selectedFile.previewUrl);
    }
    setSelectedFile(null);
    setEmojiName('');
    setFileError(null);
    setSubmitError(null);
    setAdding(false);
  };

  const handleUploadSubmit = async () => {
    if (!selectedFile || !connected || uploading) return;
    const trimmed = emojiName.trim();
    if (!trimmed) {
      setSubmitError('Укажите имя смайлика.');
      return;
    }
    if (nameValidationError) {
      setSubmitError(nameValidationError);
      return;
    }
    setUploading(true);
    setSubmitError(null);
    try {
      await window.partyvibe.partyUploadEmoji({
        spaceId: space.id,
        name: trimmed,
        imageBase64: selectedFile.base64,
      });
      resetAddForm();
      setTab('party');
    } catch (err) {
      setSubmitError(formatUiError(err, { action: 'добавить смайлик' }));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteEmoji = async (emoji: PartyEmoji) => {
    if (!connected || deletingId) return;
    setDeletingId(emoji.id);
    try {
      await window.partyvibe.partyDeleteEmoji(space.id, emoji.id);
    } catch (err) {
      setSubmitError(formatUiError(err, { action: 'удалить смайлик' }));
    } finally {
      setDeletingId(null);
    }
  };

  const atLimit = emojis.length >= PARTY_EMOJI_MAX_PER_SPACE;

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Смайлики"
      className="absolute right-3 bottom-full z-40 mb-2 flex w-80 max-w-[calc(100vw-24px)] flex-col rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] p-3 shadow-2xl"
    >
      {/* Header tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-hairline)] pb-2">
        <div role="tablist" aria-label="Разделы смайликов" className={FLAT_TABLIST}>
          <button
            type="button"
            role="tab"
            aria-selected={!adding && tab === 'party'}
            onClick={() => {
              setAdding(false);
              setTab('party');
            }}
            className={flatTabButton(!adding && tab === 'party')}
          >
            Пати
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!adding && tab === 'recent'}
            onClick={() => {
              setAdding(false);
              setTab('recent');
            }}
            className={flatTabButton(!adding && tab === 'recent')}
            title="Недавние"
          >
            <Clock className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!adding && tab === 'standard'}
            onClick={() => {
              setAdding(false);
              setTab('standard');
            }}
            className={flatTabButton(!adding && tab === 'standard')}
          >
            Эмодзи
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          className={flatIconButton(false)}
          aria-label="Закрыть панель смайликов"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {adding ? (
        <div className="mt-2.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
              Новый смайлик пати
            </span>
            <span className="tabular text-[11px] text-[var(--text-muted)]">
              {emojis.length}/{PARTY_EMOJI_MAX_PER_SPACE}
            </span>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/gif,image/png,image/webp,.gif,.png,.webp,.apng"
            className="hidden"
            onChange={(e) => {
              void handleFileChange(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex h-9 w-full items-center justify-center gap-2 rounded-md border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 text-[12px] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Upload className="h-3.5 w-3.5" />
            <span className="truncate">
              {selectedFile ? selectedFile.name : 'Выбрать GIF, PNG, WebP или APNG (до 1 МБ)'}
            </span>
          </button>

          {fileError && (
            <div role="alert" className="text-[11.5px] text-[var(--sem-del)]">
              {fileError}
            </div>
          )}

          <div className="space-y-1">
            <label
              htmlFor="party-emoji-name-input"
              className="block text-[11px] font-medium text-[var(--text-secondary)]"
            >
              Имя (:имя:)
            </label>
            <input
              id="party-emoji-name-input"
              type="text"
              value={emojiName}
              maxLength={32}
              onChange={(e) => {
                setEmojiName(e.target.value);
                setSubmitError(null);
              }}
              placeholder="party_parrot"
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 font-mono-code text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
            {nameValidationError && (
              <div role="alert" className="text-[11.5px] text-[var(--sem-del)]">
                {nameValidationError}
              </div>
            )}
          </div>

          {selectedFile && (
            <div className="space-y-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2.5">
              <div className="text-[11px] font-medium text-[var(--text-muted)]">
                Превью в строке чата
              </div>
              <div className="flex items-center gap-1 text-[13px] text-[var(--text-primary)]">
                <span>Отличный фикс</span>
                <img
                  src={selectedFile.previewUrl}
                  alt={emojiName ? `:${emojiName}:` : 'Превью'}
                  className="inline-block h-5 w-5 shrink-0 object-contain"
                />
                <span>погнали!</span>
              </div>
              <div className="flex items-center gap-2 border-t border-[var(--border-hairline)] pt-2">
                <img
                  src={selectedFile.previewUrl}
                  alt={emojiName ? `:${emojiName}:` : 'Крупное превью'}
                  className="h-10 w-10 shrink-0 object-contain"
                />
                <span className="truncate font-mono-code text-[11.5px] text-[var(--text-secondary)]">
                  :{emojiName.trim() || 'имя'}:
                </span>
              </div>
            </div>
          )}

          {submitError && (
            <div role="alert" className="text-[11.5px] text-[var(--sem-del)]">
              {submitError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={resetAddForm}
              className={flatToolbarButton(false)}
              disabled={uploading}
            >
              Назад
            </button>
            <button
              type="button"
              onClick={() => void handleUploadSubmit()}
              disabled={
                !connected ||
                !selectedFile ||
                !emojiName.trim() ||
                Boolean(fileError) ||
                Boolean(nameValidationError) ||
                uploading
              }
              className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[var(--accent)] px-3 text-[12px] font-medium text-[var(--accent-fg)] transition-colors duration-150 hover:bg-[var(--accent-hover)] disabled:opacity-40"
            >
              {uploading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Добавить</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Search */}
          <div className="relative mt-2">
            <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск смайликов..."
              aria-label="Поиск смайликов"
              className="h-7 w-full rounded-md border border-[var(--border-hairline)] bg-[var(--bg-canvas)] pr-2 pl-7 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
            />
          </div>

          {/* Search results across both custom & standard */}
          {query ? (
            <div className="mt-2 max-h-64 space-y-2.5 overflow-y-auto pr-0.5">
              {filteredCustom.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    Пати
                  </div>
                  <div className="grid grid-cols-7 gap-1">
                    {filteredCustom.map((emoji) => (
                      <button
                        key={emoji.id}
                        type="button"
                        onClick={() => handlePickCustom(emoji)}
                        className="flex h-9 w-9 items-center justify-center rounded-md transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                        title={`:${emoji.name}:`}
                        aria-label={`:${emoji.name}:`}
                      >
                        <PartyEmojiImage emoji={emoji} size="picker" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {filteredStandard.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                    Эмодзи
                  </div>
                  <div className="grid grid-cols-8 gap-0.5">
                    {filteredStandard.map((item) => (
                      <button
                        key={item.shortcode}
                        type="button"
                        onClick={() => handlePickStandard(item)}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[18px] leading-none transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                        title={`:${item.shortcode}:`}
                        aria-label={`:${item.shortcode}:`}
                      >
                        {item.char}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {filteredCustom.length === 0 && filteredStandard.length === 0 && (
                <div className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Ничего не найдено
                </div>
              )}
            </div>
          ) : tab === 'party' ? (
            <div className="mt-2 max-h-64 space-y-2 overflow-y-auto pr-0.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-muted)]">
                  Смайлики пати ({emojis.length}/{PARTY_EMOJI_MAX_PER_SPACE})
                </span>
                <button
                  type="button"
                  disabled={!connected || atLimit}
                  onClick={() => {
                    setFileError(null);
                    setSubmitError(null);
                    setAdding(true);
                  }}
                  className={flatToolbarButton(false)}
                  title={
                    atLimit
                      ? `Лимит ${PARTY_EMOJI_MAX_PER_SPACE} смайликов на пати`
                      : 'Добавить свой смайлик'
                  }
                  aria-label="Добавить свой смайлик"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Добавить</span>
                </button>
              </div>

              {emojis.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-6 text-center text-[12px] text-[var(--text-muted)]">
                  <span>В этой пати ещё нет своих смайликов.</span>
                  <button
                    type="button"
                    disabled={!connected}
                    onClick={() => setAdding(true)}
                    className={flatToolbarButton(true)}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Загрузить первый смайлик</span>
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-6 gap-1">
                  {emojis.map((emoji) => {
                    const canDelete =
                      Boolean(currentUserId) &&
                      canDeletePartyEmoji(space.ownerId, emoji.createdById, currentUserId!);
                    return (
                      <div key={emoji.id} className="group relative">
                        <button
                          type="button"
                          onClick={() => handlePickCustom(emoji)}
                          className="flex h-10 w-10 items-center justify-center rounded-md transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                          title={`:${emoji.name}:`}
                          aria-label={`:${emoji.name}:`}
                        >
                          <PartyEmojiImage emoji={emoji} size="picker" />
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            disabled={deletingId === emoji.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteEmoji(emoji);
                            }}
                            className="absolute -top-1 -right-1 hidden h-4 w-4 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[var(--text-muted)] transition-colors duration-150 group-hover:flex hover:text-[var(--sem-del)]"
                            title={`Удалить :${emoji.name}:`}
                            aria-label={`Удалить :${emoji.name}:`}
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!atLimit && (
                    <button
                      type="button"
                      disabled={!connected}
                      onClick={() => setAdding(true)}
                      className="flex h-10 w-10 items-center justify-center rounded-md border border-dashed border-[var(--border-strong)] text-[var(--text-secondary)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      title="Добавить свой смайлик"
                      aria-label="Добавить свой смайлик"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  )}
                </div>
              )}
              {submitError && (
                <div role="alert" className="text-[11.5px] text-[var(--sem-del)]">
                  {submitError}
                </div>
              )}
            </div>
          ) : tab === 'recent' ? (
            <div className="mt-2 max-h-64 overflow-y-auto pr-0.5">
              {resolvedRecent.length === 0 ? (
                <div className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                  Недавних смайликов пока нет
                </div>
              ) : (
                <div className="grid grid-cols-7 gap-1">
                  {resolvedRecent.map((item, idx) =>
                    item.kind === 'custom' ? (
                      <button
                        key={`rc:${item.emoji.id}:${idx}`}
                        type="button"
                        onClick={() => handlePickCustom(item.emoji)}
                        className="flex h-9 w-9 items-center justify-center rounded-md transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                        title={`:${item.emoji.name}:`}
                        aria-label={`:${item.emoji.name}:`}
                      >
                        <PartyEmojiImage emoji={item.emoji} size="picker" />
                      </button>
                    ) : (
                      <button
                        key={`rs:${item.shortcode}:${idx}`}
                        type="button"
                        onClick={() => handlePickStandard(item)}
                        className="flex h-9 w-9 items-center justify-center rounded-md text-[19px] leading-none transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                        title={`:${item.shortcode}:`}
                        aria-label={`:${item.shortcode}:`}
                      >
                        {item.char}
                      </button>
                    ),
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <div className="border-b border-[var(--border-hairline)] pb-1.5">
                <div
                  role="tablist"
                  aria-label="Категории эмодзи"
                  className="flex items-center justify-between gap-0.5"
                >
                  {STANDARD_EMOJI_CATEGORIES.map((cat) => {
                    const Icon = CATEGORY_ICON[cat.id];
                    const active = category === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setCategory(cat.id)}
                        className={flatIconButton(active)}
                        title={cat.label}
                        aria-label={cat.label}
                      >
                        <Icon className="h-3.5 w-3.5" />
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="grid max-h-52 grid-cols-8 gap-0.5 overflow-y-auto pr-0.5">
                {filteredStandard.map((item) => (
                  <button
                    key={item.shortcode}
                    type="button"
                    onClick={() => handlePickStandard(item)}
                    className="flex h-8 w-8 items-center justify-center rounded-md text-[18px] leading-none transition-colors duration-150 hover:bg-[var(--bg-hover)]"
                    title={`:${item.shortcode}:`}
                    aria-label={`:${item.shortcode}:`}
                  >
                    {item.char}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
