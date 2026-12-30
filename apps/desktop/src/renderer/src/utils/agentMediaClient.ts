import { AGENT_MEDIA_RPC_CHUNK_BYTES, type AllowedAgentMediaMimeType } from '@partyvibe/shared';

export interface LoadedRemoteMedia {
  url: string;
  name: string;
  mimeType: AllowedAgentMediaMimeType;
  sizeBytes: number;
}

const MAX_CACHED_BLOBS = 40;
const blobCache = new Map<string, LoadedRemoteMedia>();
const inFlight = new Map<string, Promise<LoadedRemoteMedia>>();

export function buildLocalAgentMediaUrl(mediaId: string): string {
  return `partyvibe-media://item/${encodeURIComponent(mediaId)}`;
}

export function buildLocalWorktreeMediaUrl(worktreeId: string, relPath: string): string {
  const encodedPath = relPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `partyvibe-media://worktree/${encodeURIComponent(worktreeId)}/${encodedPath}`;
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function cacheKey(targetWorktreeId: string, ref: { mediaId?: string; relPath?: string }): string {
  return `${targetWorktreeId}:${ref.mediaId ? `id:${ref.mediaId}` : `rel:${ref.relPath ?? ''}`}`;
}

export function getCachedRemoteMedia(
  targetWorktreeId: string,
  ref: { mediaId?: string; relPath?: string },
): LoadedRemoteMedia | undefined {
  const key = cacheKey(targetWorktreeId, ref);
  const existing = blobCache.get(key);
  if (existing) {
    // Refresh LRU order
    blobCache.delete(key);
    blobCache.set(key, existing);
  }
  return existing;
}

export async function loadRemoteAgentMedia(
  targetWorktreeId: string,
  ref: { mediaId?: string; relPath?: string },
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<LoadedRemoteMedia> {
  const key = cacheKey(targetWorktreeId, ref);
  const cached = getCachedRemoteMedia(targetWorktreeId, ref);
  if (cached) return cached;

  const existingPromise = inFlight.get(key);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let offset = 0;
    let totalBytes = 0;
    let mimeType: AllowedAgentMediaMimeType = 'image/png';
    let name = ref.relPath?.split('/').pop() || 'media';

    while (true) {
      const res = await window.partyvibe.partyRemoteReadMedia({
        targetWorktreeId,
        ...(ref.mediaId ? { mediaId: ref.mediaId } : {}),
        ...(ref.relPath ? { relPath: ref.relPath } : {}),
        offset,
        length: AGENT_MEDIA_RPC_CHUNK_BYTES,
      });
      totalBytes = res.sizeBytes;
      mimeType = res.mimeType;
      name = res.name;
      if (res.chunkBase64) {
        const bytes = decodeBase64ToBytes(res.chunkBase64);
        chunks.push(bytes);
        offset += bytes.byteLength;
      }
      onProgress?.(offset, totalBytes);
      if (!res.hasMore || offset >= totalBytes) break;
    }

    const blob = new Blob(chunks, { type: mimeType });
    const url = URL.createObjectURL(blob);
    const entry: LoadedRemoteMedia = { url, name, mimeType, sizeBytes: totalBytes };

    while (blobCache.size >= MAX_CACHED_BLOBS) {
      const oldestKey = blobCache.keys().next().value;
      if (!oldestKey) break;
      const oldest = blobCache.get(oldestKey);
      if (oldest) URL.revokeObjectURL(oldest.url);
      blobCache.delete(oldestKey);
    }
    blobCache.set(key, entry);
    return entry;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, promise);
  return promise;
}
