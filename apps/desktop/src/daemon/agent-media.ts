import { randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  AGENT_MEDIA_RPC_CHUNK_BYTES,
  CollaborationIdSchema,
  inferAgentMediaFromPath,
  isSafeImageDataUrl,
  isSecretFile,
  MAX_AGENT_IMAGE_BYTES,
  MAX_AGENT_MEDIA_PREVIEW_LENGTH,
  MAX_AGENT_VIDEO_BYTES,
  type AgentMediaKind,
  type AllowedAgentMediaMimeType,
  type MediaReadRpcResult,
} from '@partyvibe/shared';
import { worktreeFilePath } from './fs-service';
import { isPathInside } from './process-utils';

export interface RegisteredAgentMedia {
  mediaId: string;
  worktreeId: string;
  sessionId: string;
  kind: AgentMediaKind;
  name: string;
  mimeType: AllowedAgentMediaMimeType;
  sizeBytes: number;
  filePath: string;
  caption?: string;
  relPath?: string;
  createdAt: number;
}

export interface SavedAgentMedia extends RegisteredAgentMedia {
  previewDataUrl?: string;
}

export interface ResolvedAgentMedia {
  kind: AgentMediaKind;
  name: string;
  mimeType: AllowedAgentMediaMimeType;
  sizeBytes: number;
  filePath: string;
}

export type ImagePreviewGenerator = (
  filePath: string,
  mimeType: AllowedAgentMediaMimeType,
) => string | undefined;

const MAX_INDEX_ENTRIES = 2000;

/**
 * Inspects leading file bytes to verify the binary payload matches a supported image or video format.
 */
export function detectMediaMimeFromBytes(header: Buffer): AllowedAgentMediaMimeType | null {
  if (header.length >= 8) {
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    ) {
      return 'image/png';
    }
  }
  if (header.length >= 3) {
    // JPEG: FF D8 FF
    if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
      return 'image/jpeg';
    }
  }
  if (header.length >= 6) {
    // GIF87a / GIF89a
    const sig = header.subarray(0, 6).toString('ascii');
    if (sig === 'GIF87a' || sig === 'GIF89a') {
      return 'image/gif';
    }
  }
  if (header.length >= 12) {
    // WebP: RIFF....WEBP
    if (
      header.subarray(0, 4).toString('ascii') === 'RIFF' &&
      header.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
  }
  if (header.length >= 4) {
    // WebM / Matroska EBML: 1A 45 DF A3
    if (header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3) {
      return 'video/webm';
    }
  }
  if (header.length >= 12) {
    // ISO BMFF (MP4 / QuickTime MOV): ....ftyp<brand>
    if (header.subarray(4, 8).toString('ascii') === 'ftyp') {
      const brand = header.subarray(8, 12).toString('ascii');
      if (brand === 'qt  ') return 'video/quicktime';
      return 'video/mp4';
    }
  }
  return null;
}

function readHeaderBytes(filePath: string, count = 32): Buffer {
  const fd = openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(count);
    const bytesRead = readSync(fd, buf, 0, count, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    closeSync(fd);
  }
}

function isCompatibleMime(
  inferred: AllowedAgentMediaMimeType,
  detected: AllowedAgentMediaMimeType | null,
): boolean {
  if (!detected) return false;
  if (inferred === detected) return true;
  // Many .mov files carry mp4-compatible ftyp brands and vice versa.
  if (
    (inferred === 'video/quicktime' && detected === 'video/mp4') ||
    (inferred === 'video/mp4' && detected === 'video/quicktime')
  ) {
    return true;
  }
  return false;
}

function sanitizeDirSegment(raw: string): string {
  const clean = raw
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || 'default';
}

function sanitizeFileName(raw: string, fallbackBase: string): string {
  const leaf = basename(raw || '').replace(/[\0\r\n]/g, '').trim();
  if (!leaf || leaf === '.' || leaf === '..') return fallbackBase;
  const rawExt = extname(leaf);
  const cleanExt = rawExt.replace(/[^a-zA-Z0-9.]+/g, '').slice(0, 16);
  const stemRaw = rawExt ? leaf.slice(0, -rawExt.length) : leaf;
  const cleanStem = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  const stem = cleanStem && !/^\.+$/.test(cleanStem) ? cleanStem : fallbackBase;
  return cleanExt && cleanExt !== '.' ? `${stem}${cleanExt}` : stem;
}

function maxBytesForKind(kind: AgentMediaKind): number {
  return kind === 'image' ? MAX_AGENT_IMAGE_BYTES : MAX_AGENT_VIDEO_BYTES;
}

function formatLimitMb(bytes: number): number {
  return Math.round(bytes / (1024 * 1024));
}

function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+/, '');
}

export class AgentMediaStore {
  private readonly rootDir: string;
  private readonly indexPath: string;
  private readonly items = new Map<string, RegisteredAgentMedia>();
  private readonly createImagePreview?: ImagePreviewGenerator;

  constructor(baseDir: string, options?: { createImagePreview?: ImagePreviewGenerator }) {
    this.rootDir = resolve(join(baseDir, 'agent-media'));
    this.indexPath = join(this.rootDir, 'index.json');
    this.createImagePreview = options?.createImagePreview;
    this.loadIndex();
  }

  private loadIndex(): void {
    try {
      if (!existsSync(this.indexPath)) return;
      const raw = readFileSync(this.indexPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (const entry of parsed) {
        if (
          entry &&
          typeof entry === 'object' &&
          typeof entry.mediaId === 'string' &&
          CollaborationIdSchema.safeParse(entry.mediaId).success &&
          typeof entry.worktreeId === 'string' &&
          typeof entry.sessionId === 'string' &&
          (entry.kind === 'image' || entry.kind === 'video') &&
          typeof entry.name === 'string' &&
          typeof entry.mimeType === 'string' &&
          typeof entry.sizeBytes === 'number' &&
          typeof entry.filePath === 'string' &&
          isPathInside(resolve(entry.filePath), this.rootDir)
        ) {
          this.items.set(entry.mediaId, entry as RegisteredAgentMedia);
        }
      }
    } catch {
      // Ignore corrupt index on startup; new writes will recreate it cleanly.
    }
  }

  private persistIndex(): void {
    mkdirSync(this.rootDir, { recursive: true });
    while (this.items.size > MAX_INDEX_ENTRIES) {
      const oldestKey = this.items.keys().next().value;
      if (!oldestKey) break;
      this.items.delete(oldestKey);
    }
    const tmpPath = `${this.indexPath}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(Array.from(this.items.values())), 'utf8');
    renameSync(tmpPath, this.indexPath);
  }

  private buildPreviewDataUrl(
    filePath: string,
    kind: AgentMediaKind,
    mimeType: AllowedAgentMediaMimeType,
    sizeBytes: number,
  ): string | undefined {
    if (kind !== 'image') return undefined;

    // Small images can be embedded directly as data URL without re-encoding.
    if (sizeBytes <= 85 * 1024) {
      try {
        const b64 = readFileSync(filePath).toString('base64');
        const direct = `data:${mimeType};base64,${b64}`;
        if (isSafeImageDataUrl(direct) && direct.length <= MAX_AGENT_MEDIA_PREVIEW_LENGTH) {
          return direct;
        }
      } catch {
        // Fallback to generator below.
      }
    }

    if (this.createImagePreview) {
      try {
        const generated = this.createImagePreview(filePath, mimeType);
        if (
          generated &&
          isSafeImageDataUrl(generated) &&
          generated.length <= MAX_AGENT_MEDIA_PREVIEW_LENGTH
        ) {
          return generated;
        }
      } catch {
        // Preview is optional; full image is still served locally and via media.read RPC.
      }
    }

    return undefined;
  }

  saveAgentMedia(params: {
    worktreeId: string;
    worktreePath?: string;
    sessionId: string;
    rawPath: string;
    caption?: string;
  }): SavedAgentMedia {
    const trimmed = params.rawPath.trim().replace(/^["']|["']$/g, '');
    if (!trimmed || trimmed.includes('\0')) {
      throw new Error('Укажите корректный путь к медиафайлу');
    }

    const resolvedPath = isAbsolute(trimmed)
      ? resolve(trimmed)
      : params.worktreePath
        ? resolve(params.worktreePath, trimmed)
        : resolve(trimmed);

    const st = lstatSync(resolvedPath, { throwIfNoEntry: false });
    if (!st) {
      throw new Error(`Файл не найден: ${trimmed}`);
    }
    if (st.isSymbolicLink()) {
      throw new Error('Символические ссылки не поддерживаются для отправки медиа');
    }
    if (!st.isFile()) {
      throw new Error(`Можно отправлять только обычные файлы: ${basename(resolvedPath)}`);
    }

    const displayName = basename(resolvedPath);
    if (isSecretFile(displayName)) {
      throw new Error(`Файл «${displayName}» заблокирован политикой безопасности`);
    }

    let relPath: string | undefined;
    if (params.worktreePath) {
      const normRoot = resolve(params.worktreePath);
      if (isPathInside(resolvedPath, normRoot)) {
        relPath = normalizeRelPath(relative(normRoot, resolvedPath));
        if (isSecretFile(relPath)) {
          throw new Error(`Файл «${relPath}» заблокирован политикой безопасности`);
        }
      }
    }

    const inferred = inferAgentMediaFromPath(resolvedPath);
    if (!inferred) {
      throw new Error(
        `Неподдерживаемый формат файла «${displayName}» (разрешены PNG, JPEG, WebP, GIF, MP4, WebM, MOV)`,
      );
    }

    if (st.size <= 0) {
      throw new Error(`Файл «${displayName}» пустой`);
    }
    const maxBytes = maxBytesForKind(inferred.kind);
    if (st.size > maxBytes) {
      throw new Error(
        `Файл «${displayName}» превышает лимит ${formatLimitMb(maxBytes)} МБ для ${inferred.kind === 'image' ? 'изображений' : 'видео'}`,
      );
    }

    const detectedMime = detectMediaMimeFromBytes(readHeaderBytes(resolvedPath));
    if (!isCompatibleMime(inferred.mimeType, detectedMime)) {
      throw new Error(`Содержимое файла «${displayName}» не соответствует формату ${inferred.mimeType}`);
    }

    const mediaId = `med_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const targetDir = join(this.rootDir, sanitizeDirSegment(params.sessionId));
    mkdirSync(targetDir, { recursive: true });
    const safeName = sanitizeFileName(displayName, inferred.kind);
    const fileName = `${Date.now()}-${mediaId.slice(4, 12)}-${safeName}`;
    const storedPath = join(targetDir, fileName);
    copyFileSync(resolvedPath, storedPath);

    const caption = params.caption?.trim() ? params.caption.trim().slice(0, 500) : undefined;
    const record: RegisteredAgentMedia = {
      mediaId,
      worktreeId: params.worktreeId,
      sessionId: params.sessionId,
      kind: inferred.kind,
      name: displayName,
      mimeType: inferred.mimeType,
      sizeBytes: st.size,
      filePath: storedPath,
      ...(caption ? { caption } : {}),
      ...(relPath ? { relPath } : {}),
      createdAt: Date.now(),
    };
    this.items.set(mediaId, record);
    this.persistIndex();

    const previewDataUrl = this.buildPreviewDataUrl(
      storedPath,
      record.kind,
      record.mimeType,
      record.sizeBytes,
    );

    return {
      ...record,
      ...(previewDataUrl ? { previewDataUrl } : {}),
    };
  }

  resolveRegisteredMedia(mediaId: string, expectedWorktreeId?: string): ResolvedAgentMedia {
    if (!CollaborationIdSchema.safeParse(mediaId).success) {
      throw new Error('Некорректный идентификатор медиа');
    }
    const entry = this.items.get(mediaId);
    if (!entry) {
      throw new Error('Медиафайл не найден');
    }
    if (expectedWorktreeId && entry.worktreeId !== expectedWorktreeId) {
      throw new Error('Нет доступа к медиафайлу из другого worktree');
    }
    const resolvedPath = resolve(entry.filePath);
    if (!isPathInside(resolvedPath, this.rootDir)) {
      throw new Error('Недопустимый путь к медиафайлу');
    }
    const st = lstatSync(resolvedPath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Медиафайл больше недоступен на диске');
    }
    return {
      kind: entry.kind,
      name: entry.name,
      mimeType: entry.mimeType,
      sizeBytes: st.size,
      filePath: resolvedPath,
    };
  }

  resolveWorktreeMedia(worktreePath: string, relPath: string): ResolvedAgentMedia {
    const cleanRel = normalizeRelPath(relPath.trim());
    if (!cleanRel) {
      throw new Error('Пустой путь к медиафайлу');
    }
    if (isSecretFile(cleanRel)) {
      throw new Error('Доступ к файлу запрещён политикой безопасности');
    }
    const targetPath = worktreeFilePath(worktreePath, cleanRel);
    const st = lstatSync(targetPath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      throw new Error('Медиафайл не найден в worktree');
    }
    const inferred = inferAgentMediaFromPath(cleanRel);
    if (!inferred) {
      throw new Error('Неподдерживаемый формат медиафайла');
    }
    if (st.size <= 0) {
      throw new Error('Медиафайл пустой');
    }
    const maxBytes = maxBytesForKind(inferred.kind);
    if (st.size > maxBytes) {
      throw new Error(`Медиафайл превышает лимит ${formatLimitMb(maxBytes)} МБ`);
    }
    const detectedMime = detectMediaMimeFromBytes(readHeaderBytes(targetPath));
    if (!isCompatibleMime(inferred.mimeType, detectedMime)) {
      throw new Error('Содержимое файла не соответствует разрешённому медиаформату');
    }
    return {
      kind: inferred.kind,
      name: basename(targetPath),
      mimeType: inferred.mimeType,
      sizeBytes: st.size,
      filePath: targetPath,
    };
  }

  readMediaChunk(
    media: ResolvedAgentMedia,
    rawOffset = 0,
    rawLength = AGENT_MEDIA_RPC_CHUNK_BYTES,
  ): MediaReadRpcResult {
    const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
    const requested = Number.isFinite(rawLength)
      ? Math.max(1, Math.floor(rawLength))
      : AGENT_MEDIA_RPC_CHUNK_BYTES;
    const length = Math.min(requested, AGENT_MEDIA_RPC_CHUNK_BYTES);

    if (offset > media.sizeBytes) {
      throw new Error('Смещение выходит за пределы файла');
    }

    const toRead = Math.min(length, Math.max(0, media.sizeBytes - offset));
    const buf = Buffer.alloc(toRead);
    if (toRead > 0) {
      const fd = openSync(media.filePath, 'r');
      try {
        const bytesRead = readSync(fd, buf, 0, toRead, offset);
        const slice = bytesRead === toRead ? buf : buf.subarray(0, bytesRead);
        return {
          kind: media.kind,
          name: media.name,
          mimeType: media.mimeType,
          sizeBytes: media.sizeBytes,
          offset,
          chunkBase64: slice.toString('base64'),
          hasMore: offset + bytesRead < media.sizeBytes,
        };
      } finally {
        closeSync(fd);
      }
    }

    return {
      kind: media.kind,
      name: media.name,
      mimeType: media.mimeType,
      sizeBytes: media.sizeBytes,
      offset,
      chunkBase64: '',
      hasMore: false,
    };
  }
}
