import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  File,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  RefreshCw,
} from 'lucide-react';
import {
  PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
  type PartyChatAttachment,
} from '@partyvibe/shared';
import { useAdeStore } from '../store/adeStore';
import { formatFileSize, getFileCategory } from '../utils/imageAttachments';
import {
  isPartyChatAttachmentExpired,
  isPartyChatImageAttachment,
} from '../utils/partyChatFiles';
import { formatUiError } from '../utils/errors';
import { flatIconButton, flatToolbarButton } from '../utils/flatControls';
import { MediaLightboxModal, type LightboxMediaItem } from './MediaLightboxModal';

const MAX_CACHED_IMAGE_URLS = 80;
const imageObjectUrlCache = new Map<string, string>();
const inflightImageFetches = new Map<
  string,
  Promise<{ ok: true; url: string } | { ok: false; expired: boolean; error: string }>
>();

function cacheImageUrl(key: string, url: string): void {
  if (imageObjectUrlCache.has(key)) {
    imageObjectUrlCache.delete(key);
  }
  imageObjectUrlCache.set(key, url);
  while (imageObjectUrlCache.size > MAX_CACHED_IMAGE_URLS) {
    const oldestKey = imageObjectUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = imageObjectUrlCache.get(oldestKey);
    imageObjectUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

async function fetchPartyImageObjectUrl(
  spaceId: string,
  att: PartyChatAttachment,
): Promise<{ ok: true; url: string } | { ok: false; expired: boolean; error: string }> {
  const key = `${spaceId}:${att.id}`;
  const cached = imageObjectUrlCache.get(key);
  if (cached) return { ok: true, url: cached };

  const existing = inflightImageFetches.get(key);
  if (existing) return existing;

  const task = (async () => {
    try {
      const res = await window.partyvibe.partyFetchChatFile(spaceId, att.id);
      if (!res.ok) {
        return { ok: false as const, expired: res.expired, error: res.error };
      }
      const copy = new Uint8Array(res.bytes.byteLength);
      copy.set(res.bytes);
      const safeMime =
        res.mimeType && res.mimeType.startsWith('image/') && !res.mimeType.includes('svg')
          ? res.mimeType
          : att.mimeType;
      const url = URL.createObjectURL(new Blob([copy], { type: safeMime }));
      cacheImageUrl(key, url);
      return { ok: true as const, url };
    } catch (err) {
      return {
        ok: false as const,
        expired: false,
        error: formatUiError(err, { action: 'загрузить изображение' }),
      };
    } finally {
      inflightImageFetches.delete(key);
    }
  })();

  inflightImageFetches.set(key, task);
  return task;
}

function FileCategoryIcon({ name, mimeType }: { name: string; mimeType: string }) {
  const category = getFileCategory(name, mimeType);
  if (category === 'archive') return <FileArchive className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'code') return <FileCode className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'data') return <FileSpreadsheet className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  if (category === 'doc' || category === 'pdf') {
    return <FileText className="size-4 shrink-0 text-[var(--text-secondary)]" />;
  }
  return <File className="size-4 shrink-0 text-[var(--text-secondary)]" />;
}

function ExpiredAttachmentRow({ name }: { name: string }) {
  return (
    <div className="flex items-center gap-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-rail)] px-2.5 py-2 text-[12px] text-[var(--text-muted)]">
      <Clock className="size-3.5 shrink-0 text-[var(--text-muted)]" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[var(--text-secondary)]">{name}</div>
        <div>{PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE}</div>
      </div>
    </div>
  );
}

interface ImageAttachmentCardProps {
  spaceId: string;
  attachment: PartyChatAttachment;
  onExpired: (fileId: string) => void;
  onOpenLightbox: () => void;
  onDownload: () => void;
  downloading: boolean;
}

function ImageAttachmentCard({
  spaceId,
  attachment,
  onExpired,
  onOpenLightbox,
  onDownload,
  downloading,
}: ImageAttachmentCardProps) {
  const cacheKey = `${spaceId}:${attachment.id}`;
  const [src, setSrc] = useState<string | null>(() => imageObjectUrlCache.get(cacheKey) ?? null);
  const [loading, setLoading] = useState(!imageObjectUrlCache.has(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    if (src) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchPartyImageObjectUrl(spaceId, attachment).then((res) => {
      if (cancelled) return;
      setLoading(false);
      if (res.ok) {
        setSrc(res.url);
      } else if (res.expired) {
        onExpired(attachment.id);
      } else {
        setError(res.error);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [spaceId, attachment, src, retryToken, onExpired]);

  return (
    <div className="max-w-[260px] overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
      {src ? (
        <button
          type="button"
          onClick={onOpenLightbox}
          className="group relative block w-full bg-[var(--bg-canvas)] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          aria-label={`Открыть изображение ${attachment.name} на весь экран`}
        >
          <img
            src={src}
            alt={attachment.name}
            className="max-h-48 w-full object-cover"
          />
          <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded bg-[var(--bg-canvas)]/85 px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <Maximize2 className="size-3" />
            Открыть
          </span>
        </button>
      ) : loading ? (
        <div className="flex h-28 w-full items-center justify-center gap-2 bg-[var(--bg-canvas)] text-[12px] text-[var(--text-muted)]">
          <Loader2 className="size-4 animate-spin text-[var(--accent)]" />
          <span>Загрузка…</span>
        </div>
      ) : (
        <div className="flex h-24 flex-col items-center justify-center gap-1.5 bg-[var(--bg-canvas)] px-3 text-center text-[12px] text-[var(--text-muted)]">
          <ImageIcon className="size-4 text-[var(--text-muted)]" />
          <span className="line-clamp-2">{error || 'Не удалось загрузить превью'}</span>
          <button
            type="button"
            onClick={() => setRetryToken((n) => n + 1)}
            className={flatToolbarButton(false)}
          >
            <RefreshCw className="size-3" />
            Повторить
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-2.5 py-1.5">
        <div className="min-w-0">
          <div className="truncate text-[12px] font-medium text-[var(--text-primary)]" title={attachment.name}>
            {attachment.name}
          </div>
          <div className="font-mono-code tabular text-[11px] text-[var(--text-muted)]">
            {formatFileSize(attachment.sizeBytes)}
          </div>
        </div>
        <button
          type="button"
          onClick={onDownload}
          disabled={downloading}
          className={`${flatIconButton(false)} shrink-0`}
          title="Скачать файл"
          aria-label={`Скачать ${attachment.name}`}
        >
          {downloading ? (
            <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" />
          ) : (
            <Download className="size-3.5" />
          )}
        </button>
      </div>
    </div>
  );
}

interface FileAttachmentCardProps {
  attachment: PartyChatAttachment;
  downloading: boolean;
  onDownload: () => void;
}

function FileAttachmentCard({
  attachment,
  downloading,
  onDownload,
}: FileAttachmentCardProps) {
  const [previewExpanded, setPreviewExpanded] = useState(true);
  const preview = attachment.textPreview;

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)]">
      <div className="flex items-center gap-2.5 px-2.5 py-2">
        <FileCategoryIcon name={attachment.name} mimeType={attachment.mimeType} />
        <div className="min-w-0 flex-1">
          <div
            className="truncate text-[12.5px] font-medium text-[var(--text-primary)]"
            title={attachment.name}
          >
            {attachment.name}
          </div>
          <div className="font-mono-code tabular text-[11px] text-[var(--text-muted)]">
            {formatFileSize(attachment.sizeBytes)}
          </div>
        </div>
        <button
          type="button"
          onClick={onDownload}
          disabled={downloading}
          className={`${flatToolbarButton(false)} shrink-0`}
          title="Скачать файл"
        >
          {downloading ? (
            <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" />
          ) : (
            <Download className="size-3.5" />
          )}
          <span>Скачать</span>
        </button>
      </div>

      {preview && (
        <div className="border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
          <button
            type="button"
            onClick={() => setPreviewExpanded((v) => !v)}
            className="flex w-full items-center gap-1 px-2.5 py-1 text-left text-[11px] font-medium text-[var(--text-muted)] transition-colors duration-150 hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
          >
            {previewExpanded ? (
              <ChevronDown className="size-3 shrink-0" />
            ) : (
              <ChevronRight className="size-3 shrink-0" />
            )}
            <span>Превью</span>
          </button>
          {previewExpanded && (
            <pre className="max-h-28 overflow-x-auto overflow-y-auto px-2.5 pb-2 font-mono-code text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--text-secondary)]">
              {preview}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

interface PartyChatAttachmentsProps {
  spaceId: string;
  attachments: PartyChatAttachment[];
}

export function PartyChatAttachments({
  spaceId,
  attachments,
}: PartyChatAttachmentsProps) {
  const [expiredIds, setExpiredIds] = useState<Record<string, true>>({});
  const [downloadingIds, setDownloadingIds] = useState<Record<string, true>>({});
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const markExpired = useCallback((fileId: string) => {
    setExpiredIds((prev) => (prev[fileId] ? prev : { ...prev, [fileId]: true }));
  }, []);

  const liveImages = useMemo(
    () =>
      attachments.filter(
        (att) =>
          !isPartyChatAttachmentExpired(att) &&
          !expiredIds[att.id] &&
          isPartyChatImageAttachment(att),
      ),
    [attachments, expiredIds],
  );

  const lightboxItems: LightboxMediaItem[] = useMemo(
    () =>
      liveImages.map((att) => {
        const cached = imageObjectUrlCache.get(`${spaceId}:${att.id}`);
        return {
          id: att.id,
          kind: 'image',
          name: att.name,
          sizeBytes: att.sizeBytes,
          src: cached,
          loadSrc: async () => {
            const res = await fetchPartyImageObjectUrl(spaceId, att);
            if (!res.ok) {
              if (res.expired) markExpired(att.id);
              throw new Error(res.error);
            }
            return { src: res.url, name: att.name, sizeBytes: att.sizeBytes };
          },
        };
      }),
    [liveImages, spaceId, markExpired],
  );

  const handleDownload = async (att: PartyChatAttachment) => {
    if (downloadingIds[att.id]) return;
    setDownloadingIds((prev) => ({ ...prev, [att.id]: true }));
    try {
      const res = await window.partyvibe.partySaveChatFile({
        spaceId,
        fileId: att.id,
        fileName: att.name,
      });
      if (!res.ok) {
        if (res.canceled) return;
        if (res.expired) {
          markExpired(att.id);
          useAdeStore.getState().setToast(PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE);
          return;
        }
        useAdeStore
          .getState()
          .setToast(res.error || 'Не удалось скачать файл');
        return;
      }
      useAdeStore.getState().setToast(`Файл сохранён: ${att.name}`);
    } catch (err) {
      useAdeStore
        .getState()
        .setToast(formatUiError(err, { action: 'скачать файл' }));
    } finally {
      setDownloadingIds((prev) => {
        const next = { ...prev };
        delete next[att.id];
        return next;
      });
    }
  };

  if (attachments.length === 0) return null;

  return (
    <div className="mt-1.5 space-y-1.5">
      {attachments.map((att) => {
        if (isPartyChatAttachmentExpired(att) || expiredIds[att.id]) {
          return <ExpiredAttachmentRow key={att.id} name={att.name} />;
        }

        if (isPartyChatImageAttachment(att)) {
          const imgIdx = liveImages.findIndex((item) => item.id === att.id);
          return (
            <ImageAttachmentCard
              key={att.id}
              spaceId={spaceId}
              attachment={att}
              onExpired={markExpired}
              onOpenLightbox={() => {
                if (imgIdx >= 0) setLightboxIndex(imgIdx);
              }}
              onDownload={() => void handleDownload(att)}
              downloading={Boolean(downloadingIds[att.id])}
            />
          );
        }

        return (
          <FileAttachmentCard
            key={att.id}
            attachment={att}
            downloading={Boolean(downloadingIds[att.id])}
            onDownload={() => void handleDownload(att)}
          />
        );
      })}

      {lightboxIndex !== null && lightboxItems.length > 0 && (
        <MediaLightboxModal
          items={lightboxItems}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  );
}
