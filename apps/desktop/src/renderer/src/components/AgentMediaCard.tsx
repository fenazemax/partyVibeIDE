import { useEffect, useMemo, useState } from 'react';
import { Film, Image as ImageIcon, Play, RefreshCw, WifiOff } from 'lucide-react';
import type { AgentMediaKind } from '@partyvibe/shared';
import {
  buildLocalAgentMediaUrl,
  buildLocalWorktreeMediaUrl,
  getCachedRemoteMedia,
  loadRemoteAgentMedia,
} from '../utils/agentMediaClient';
import { formatFileSize } from '../utils/imageAttachments';

export interface AgentMediaContext {
  localWorktreeId?: string;
  localWorktreePath?: string;
  remoteWorktreeId?: string;
  remoteIsOnline?: boolean;
}

export interface AgentMediaDescriptor {
  id: string;
  kind: AgentMediaKind;
  name: string;
  caption?: string;
  sizeBytes?: number;
  mediaId?: string;
  relPath?: string;
  previewDataUrl?: string;
}

interface AgentMediaCardProps {
  media: AgentMediaDescriptor;
  context?: AgentMediaContext;
  onOpen: () => void;
}

export function AgentMediaCard({ media, context, onOpen }: AgentMediaCardProps) {
  const isRemote = Boolean(context?.remoteWorktreeId);
  const remoteOffline = isRemote && context?.remoteIsOnline === false;
  const remoteRef = useMemo(
    () => (media.mediaId ? { mediaId: media.mediaId } : { relPath: media.relPath }),
    [media.mediaId, media.relPath],
  );

  const localSrc = !isRemote
    ? media.mediaId
      ? buildLocalAgentMediaUrl(media.mediaId)
      : context?.localWorktreeId && media.relPath
        ? buildLocalWorktreeMediaUrl(context.localWorktreeId, media.relPath)
        : null
    : null;

  const cachedRemote =
    isRemote && context?.remoteWorktreeId
      ? getCachedRemoteMedia(context.remoteWorktreeId, remoteRef)
      : undefined;

  const [remoteSrc, setRemoteSrc] = useState<string | null>(cachedRemote?.url ?? null);
  const [remoteSize, setRemoteSize] = useState<number | undefined>(
    cachedRemote?.sizeBytes ?? media.sizeBytes,
  );
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // Auto-load remote images that have no embedded previewDataUrl (e.g. Markdown images) while owner is online
  useEffect(() => {
    if (
      !isRemote ||
      !context?.remoteWorktreeId ||
      media.kind !== 'image' ||
      media.previewDataUrl ||
      remoteSrc ||
      remoteOffline
    ) {
      return;
    }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void loadRemoteAgentMedia(context.remoteWorktreeId, remoteRef)
      .then((loaded) => {
        if (cancelled) return;
        setRemoteSrc(loaded.url);
        setRemoteSize(loaded.sizeBytes);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    isRemote,
    context?.remoteWorktreeId,
    media.kind,
    media.previewDataUrl,
    remoteRef,
    remoteOffline,
    remoteSrc,
  ]);

  const effectiveImageSrc = localSrc ?? remoteSrc ?? media.previewDataUrl ?? null;
  const effectiveSize = remoteSize ?? media.sizeBytes;
  const label = media.caption || media.name;

  if (media.kind === 'video') {
    return (
      <div className="my-1.5 inline-block max-w-full align-top">
        <button
          type="button"
          onClick={onOpen}
          className="group relative flex w-full max-w-[360px] flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] text-left transition-colors hover:border-[var(--accent)]"
          title={`Открыть видео: ${media.name}`}
        >
          <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-black/75">
            {localSrc && !failed ? (
              <video
                src={`${localSrc}#t=0.1`}
                preload="metadata"
                muted
                playsInline
                onError={() => setFailed(true)}
                className="h-full w-full object-cover opacity-85 transition-opacity group-hover:opacity-100"
              />
            ) : (
              <div className="flex flex-col items-center gap-1.5 text-[var(--text-muted)]">
                {remoteOffline ? (
                  <WifiOff className="h-6 w-6 opacity-75" />
                ) : (
                  <Film className="h-7 w-7 opacity-75" />
                )}
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 transition-colors group-hover:bg-black/15">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white shadow-lg ring-1 ring-white/20 transition-transform group-hover:scale-105">
                <Play className="ml-0.5 h-5 w-5 fill-current" />
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12px]">
            <div className="min-w-0">
              <div className="truncate font-medium text-[var(--text-primary)]">{label}</div>
              <div className="text-[11px] text-[var(--text-muted)]">
                {remoteOffline
                  ? 'Владелец офлайн · медиа недоступно'
                  : effectiveSize !== undefined
                    ? `Видео · ${formatFileSize(effectiveSize)} · Нажать для просмотра`
                    : 'Видео · Нажать для просмотра'}
              </div>
            </div>
          </div>
        </button>
      </div>
    );
  }

  // Image card
  return (
    <div className="my-1.5 inline-block max-w-full align-top">
      <button
        type="button"
        onClick={onOpen}
        className="group relative flex max-w-full flex-col overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--bg-rail)] text-left transition-colors hover:border-[var(--accent)]"
        title={`Открыть изображение: ${media.name}`}
      >
        {effectiveImageSrc && !failed ? (
          <img
            src={effectiveImageSrc}
            alt={label}
            loading="lazy"
            onError={() => setFailed(true)}
            className="max-h-[320px] max-w-full bg-[var(--bg-canvas)] object-contain"
          />
        ) : (
          <div className="flex h-28 w-56 flex-col items-center justify-center gap-1.5 bg-[var(--bg-canvas)] px-4 text-center text-[12px] text-[var(--text-muted)]">
            {loading ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin text-[var(--accent)]" />
                <span>Загрузка изображения…</span>
              </>
            ) : remoteOffline ? (
              <>
                <WifiOff className="h-4 w-4" />
                <span>Владелец офлайн</span>
              </>
            ) : (
              <>
                <ImageIcon className="h-4 w-4" />
                <span className="truncate max-w-full">{media.name}</span>
              </>
            )}
          </div>
        )}
        {(media.caption || effectiveSize !== undefined) && (
          <div className="flex items-center justify-between gap-2 border-t border-[var(--border-hairline)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
            <span className="truncate">{media.caption || media.name}</span>
            {effectiveSize !== undefined && (
              <span className="shrink-0 tabular text-[var(--text-muted)]">
                {formatFileSize(effectiveSize)}
              </span>
            )}
          </div>
        )}
      </button>
    </div>
  );
}
