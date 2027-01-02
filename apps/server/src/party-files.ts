import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type ReadStream,
} from 'node:fs';
import { extname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import {
  DEFAULT_PARTY_FILE_TTL_MS,
  DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES,
  MAX_PARTY_CHAT_FILE_BYTES,
  PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
  type PartyChatAttachment,
} from '@partyvibe/shared';

const SAFE_SPACE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const PARTY_FILE_ID_RE = /^pf_[a-f0-9]{20,40}$/;
const MIME_RE = /^[a-z0-9][a-z0-9.+-]{0,60}\/[a-z0-9][a-z0-9.+-]{0,80}$/;
const DEFAULT_CLEANUP_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes
const DEFAULT_PENDING_GRACE_MS = 10 * 60 * 1000; // 10 minutes
const TEXT_PREVIEW_SAMPLE_BYTES = 2048;
const TEXT_PREVIEW_MAX_LINES = 6;
const TEXT_PREVIEW_MAX_CHARS = 400;

const DANGEROUS_WEB_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'text/ecmascript',
  'application/ecmascript',
  'text/xml',
  'application/xml',
]);

const DANGEROUS_WEB_EXTS = new Set([
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
  '.js',
  '.mjs',
  '.cjs',
  '.xml',
]);

const EXT_TO_SAFE_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.pdf': 'application/pdf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.ts': 'text/plain',
  '.tsx': 'text/plain',
  '.py': 'text/plain',
  '.rs': 'text/plain',
  '.go': 'text/plain',
  '.css': 'text/css',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
};

const TEXT_PREVIEW_EXTS = new Set([
  '.txt',
  '.log',
  '.md',
  '.markdown',
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.csv',
  '.tsv',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.rb',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.ps1',
  '.sql',
  '.css',
  '.scss',
  '.less',
  '.vue',
  '.svelte',
  '.diff',
  '.patch',
  '.xml',
  '.html',
  '.htm',
]);

export interface PartyFileConfig {
  ttlMs: number;
  maxFileBytes: number;
  maxSpaceBytes: number;
  cleanupIntervalMs: number;
}

export interface StoredPartyFileMeta extends PartyChatAttachment {
  spaceId: string;
  uploaderId: string;
}

export interface PartyFileStoreOptions {
  ttlMs?: number;
  maxFileBytes?: number;
  maxSpaceBytes?: number;
  now?: () => number;
}

function parsePositiveInt(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  const val = Number(raw.trim());
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.floor(val);
}

export function resolvePartyFileConfig(env: NodeJS.ProcessEnv = process.env): PartyFileConfig {
  const ttlFromMs = parsePositiveInt(env.PARTYVIBE_PARTY_FILE_TTL_MS);
  const ttlFromDays = parsePositiveInt(env.PARTYVIBE_PARTY_FILE_TTL_DAYS);
  const ttlMs =
    ttlFromMs ??
    (ttlFromDays !== null ? ttlFromDays * 24 * 60 * 60 * 1000 : DEFAULT_PARTY_FILE_TTL_MS);

  const maxSpaceBytes =
    parsePositiveInt(env.PARTYVIBE_PARTY_SPACE_QUOTA_BYTES) ??
    DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES;

  const cleanupIntervalMs =
    parsePositiveInt(env.PARTYVIBE_PARTY_FILE_CLEANUP_INTERVAL_MS) ??
    DEFAULT_CLEANUP_INTERVAL_MS;

  return {
    ttlMs,
    maxFileBytes: MAX_PARTY_CHAT_FILE_BYTES,
    maxSpaceBytes,
    cleanupIntervalMs,
  };
}

export function isValidPartyFileId(id: string): boolean {
  return PARTY_FILE_ID_RE.test(id);
}

export function sanitizeAttachmentFileName(raw: unknown): string {
  if (typeof raw !== 'string') return 'file';
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const stripped = decoded
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[\\/]+/g, '_')
    .replace(/^\.+/, '')
    .trim();
  const collapsed = stripped.replace(/\s+/g, ' ').slice(0, 180).trim();
  return collapsed || 'file';
}

export function sanitizeUploadMimeType(raw: unknown, fileName: string): string {
  const ext = extname(fileName).toLowerCase();
  if (typeof raw === 'string') {
    const base = raw.split(';')[0]?.trim().toLowerCase() ?? '';
    const normalized = base === 'image/jpg' ? 'image/jpeg' : base;
    if (normalized && normalized !== 'application/octet-stream' && MIME_RE.test(normalized)) {
      return normalized;
    }
  }
  return EXT_TO_SAFE_MIME[ext] ?? 'application/octet-stream';
}

export function getSafeDownloadContentType(mimeType: string, fileName: string): string {
  const clean = mimeType.split(';')[0]?.trim().toLowerCase() ?? 'application/octet-stream';
  const ext = extname(fileName).toLowerCase();
  if (
    DANGEROUS_WEB_MIMES.has(clean) ||
    DANGEROUS_WEB_EXTS.has(ext) ||
    clean.includes('html') ||
    clean.includes('svg') ||
    clean.includes('script')
  ) {
    return 'application/octet-stream';
  }
  if (!MIME_RE.test(clean)) return 'application/octet-stream';
  return clean;
}

export function buildAttachmentContentDisposition(fileName: string): string {
  const safeName = sanitizeAttachmentFileName(fileName);
  const asciiFallback =
    safeName
      .replace(/[^\x20-\x7e]/g, '_')
      .replace(/["\\;\r\n]/g, '_')
      .trim() || 'file';
  const encodedUtf8 = encodeURIComponent(safeName).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export function extractTextPreview(
  sample: Buffer,
  fileName: string,
  mimeType: string,
): string | undefined {
  if (sample.length === 0) return undefined;
  const ext = extname(fileName).toLowerCase();
  const baseName = fileName.toLowerCase();
  const cleanMime = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
  const looksTextual =
    TEXT_PREVIEW_EXTS.has(ext) ||
    baseName === 'makefile' ||
    baseName === 'dockerfile' ||
    (cleanMime.startsWith('text/') && cleanMime !== 'text/html') ||
    cleanMime === 'application/json';
  if (!looksTextual) return undefined;

  // Reject binary payloads containing NUL bytes
  if (sample.includes(0)) return undefined;

  const decoded = sample.toString('utf8').replace(/\r\n?/g, '\n');
  const lines = decoded.split('\n').slice(0, TEXT_PREVIEW_MAX_LINES);
  const joined = lines.join('\n').trimEnd();
  if (!joined.trim()) return undefined;
  return joined.length > TEXT_PREVIEW_MAX_CHARS
    ? `${joined.slice(0, TEXT_PREVIEW_MAX_CHARS)}…`
    : joined;
}

function toPublicAttachment(meta: StoredPartyFileMeta): PartyChatAttachment {
  return {
    id: meta.id,
    name: meta.name,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
    createdAt: meta.createdAt,
    expiresAt: meta.expiresAt,
    ...(meta.textPreview ? { textPreview: meta.textPreview } : {}),
  };
}

function closeWriteStream(ws: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve) => {
    if (ws.closed) {
      resolve();
      return;
    }
    ws.once('close', () => resolve());
    ws.destroy();
  });
}

function finishWriteStream(ws: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      ws.off('close', onClose);
      reject(err);
    };
    const onClose = () => {
      ws.off('error', onError);
      resolve();
    };
    ws.once('error', onError);
    ws.once('close', onClose);
    ws.end();
  });
}

export class PartyFileStore {
  private readonly rootDir: string;
  readonly ttlMs: number;
  readonly maxFileBytes: number;
  readonly maxSpaceBytes: number;
  private readonly now: () => number;
  private readonly inFlightBytesBySpace = new Map<string, number>();

  constructor(dataDir: string, options?: PartyFileStoreOptions) {
    this.rootDir = join(dataDir, 'party-files');
    this.ttlMs = options?.ttlMs ?? DEFAULT_PARTY_FILE_TTL_MS;
    this.maxFileBytes = options?.maxFileBytes ?? MAX_PARTY_CHAT_FILE_BYTES;
    this.maxSpaceBytes = options?.maxSpaceBytes ?? DEFAULT_PARTY_SPACE_FILES_QUOTA_BYTES;
    this.now = options?.now ?? Date.now;
    mkdirSync(this.rootDir, { recursive: true });
  }

  private getSpaceDir(spaceId: string): string | null {
    if (!SAFE_SPACE_ID_RE.test(spaceId)) return null;
    return join(this.rootDir, spaceId);
  }

  private getFilePaths(
    spaceId: string,
    fileId: string,
  ): { binPath: string; metaPath: string } | null {
    const spaceDir = this.getSpaceDir(spaceId);
    if (!spaceDir || !isValidPartyFileId(fileId)) return null;
    return {
      binPath: join(spaceDir, `${fileId}.bin`),
      metaPath: join(spaceDir, `${fileId}.meta.json`),
    };
  }

  private readMetaFile(metaPath: string): StoredPartyFileMeta | null {
    if (!existsSync(metaPath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(metaPath, 'utf8')) as Partial<StoredPartyFileMeta>;
      if (
        typeof parsed.id !== 'string' ||
        typeof parsed.spaceId !== 'string' ||
        typeof parsed.uploaderId !== 'string' ||
        typeof parsed.name !== 'string' ||
        typeof parsed.mimeType !== 'string' ||
        typeof parsed.sizeBytes !== 'number' ||
        typeof parsed.createdAt !== 'number' ||
        typeof parsed.expiresAt !== 'number'
      ) {
        return null;
      }
      return parsed as StoredPartyFileMeta;
    } catch {
      return null;
    }
  }

  private removeEntryFiles(binPath: string, metaPath: string): boolean {
    let removed = false;
    for (const p of [binPath, metaPath]) {
      try {
        if (existsSync(p)) {
          unlinkSync(p);
          removed = true;
        }
      } catch {
        // ignore per-file cleanup error
      }
    }
    return removed;
  }

  private cleanupExpiredInSpace(spaceId: string, now: number): number {
    const spaceDir = this.getSpaceDir(spaceId);
    if (!spaceDir || !existsSync(spaceDir)) return 0;
    let removed = 0;
    try {
      for (const entry of readdirSync(spaceDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
        const fileId = entry.name.slice(0, -4);
        const binPath = join(spaceDir, entry.name);
        const metaPath = join(spaceDir, `${fileId}.meta.json`);
        try {
          const meta = this.readMetaFile(metaPath);
          const st = statSync(binPath);
          const expired = meta
            ? now >= meta.expiresAt || now - st.mtimeMs >= this.ttlMs
            : now - st.mtimeMs >= this.ttlMs;
          if (expired) {
            if (this.removeEntryFiles(binPath, metaPath)) removed++;
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    return removed;
  }

  getSpaceUsageBytes(spaceId: string, now = this.now()): number {
    const spaceDir = this.getSpaceDir(spaceId);
    if (!spaceDir || !existsSync(spaceDir)) return 0;
    let total = 0;
    try {
      for (const entry of readdirSync(spaceDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
        const fileId = entry.name.slice(0, -4);
        const binPath = join(spaceDir, entry.name);
        const metaPath = join(spaceDir, `${fileId}.meta.json`);
        try {
          const meta = this.readMetaFile(metaPath);
          const st = statSync(binPath);
          const expired = meta
            ? now >= meta.expiresAt || now - st.mtimeMs >= this.ttlMs
            : now - st.mtimeMs >= this.ttlMs;
          if (!expired) total += st.size;
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
    return total;
  }

  getMetadata(spaceId: string, fileId: string): StoredPartyFileMeta | null {
    const paths = this.getFilePaths(spaceId, fileId);
    if (!paths) return null;
    return this.readMetaFile(paths.metaPath);
  }

  hasLiveFile(spaceId: string, fileId: string, now = this.now()): boolean {
    const paths = this.getFilePaths(spaceId, fileId);
    if (!paths || !existsSync(paths.binPath)) return false;
    try {
      const meta = this.readMetaFile(paths.metaPath);
      const st = statSync(paths.binPath);
      if (meta && (now >= meta.expiresAt || now - st.mtimeMs >= this.ttlMs)) {
        return false;
      }
      if (!meta && now - st.mtimeMs >= this.ttlMs) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  async saveStream(
    spaceId: string,
    uploaderId: string,
    stream: Readable,
    opts: {
      fileName: unknown;
      mimeType?: unknown;
      declaredLength?: number;
      now?: number;
    },
  ): Promise<{ ok: true; attachment: PartyChatAttachment } | { ok: false; status: number; error: string }> {
    const spaceDir = this.getSpaceDir(spaceId);
    if (!spaceDir || !uploaderId.trim()) {
      return { ok: false, status: 400, error: 'Некорректное пространство или пользователь' };
    }

    const now = opts.now ?? this.now();
    this.cleanupExpiredInSpace(spaceId, now);

    const declared =
      typeof opts.declaredLength === 'number' && Number.isFinite(opts.declaredLength)
        ? opts.declaredLength
        : undefined;

    if (declared !== undefined && declared <= 0) {
      return { ok: false, status: 400, error: 'Пустой файл нельзя загрузить' };
    }
    if (declared !== undefined && declared > this.maxFileBytes) {
      const maxMb = Math.round(this.maxFileBytes / (1024 * 1024));
      return {
        ok: false,
        status: 413,
        error: `Файл превышает максимальный размер (${maxMb} МБ)`,
      };
    }

    const usedBytes = this.getSpaceUsageBytes(spaceId, now);
    const inFlightBefore = this.inFlightBytesBySpace.get(spaceId) ?? 0;
    if (declared !== undefined && usedBytes + inFlightBefore + declared > this.maxSpaceBytes) {
      const quotaMb = Math.round(this.maxSpaceBytes / (1024 * 1024));
      return {
        ok: false,
        status: 413,
        error: `Превышен общий лимит файлов пати (${quotaMb} МБ)`,
      };
    }

    const fileName = sanitizeAttachmentFileName(opts.fileName);
    const mimeType = sanitizeUploadMimeType(opts.mimeType, fileName);
    const fileId = `pf_${randomBytes(12).toString('hex')}`;
    mkdirSync(spaceDir, { recursive: true });
    const binPath = join(spaceDir, `${fileId}.bin`);
    const metaPath = join(spaceDir, `${fileId}.meta.json`);
    const tmpPath = join(spaceDir, `${fileId}.bin.tmp`);

    const writeStream = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
    const sampleChunks: Buffer[] = [];
    let sampleLen = 0;
    let bytesWritten = 0;
    let trackedInFlight = 0;

    const addInFlight = (delta: number) => {
      if (delta === 0) return;
      trackedInFlight += delta;
      const next = (this.inFlightBytesBySpace.get(spaceId) ?? 0) + delta;
      if (next <= 0) this.inFlightBytesBySpace.delete(spaceId);
      else this.inFlightBytesBySpace.set(spaceId, next);
    };

    const fail = async (status: number, error: string) => {
      stream.destroy();
      await closeWriteStream(writeStream);
      try {
        if (existsSync(tmpPath)) unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      return { ok: false as const, status, error };
    };

    try {
      for await (const rawChunk of stream) {
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
        if (chunk.length === 0) continue;

        bytesWritten += chunk.length;
        addInFlight(chunk.length);

        if (bytesWritten > this.maxFileBytes) {
          const maxMb = Math.round(this.maxFileBytes / (1024 * 1024));
          return await fail(413, `Файл превышает максимальный размер (${maxMb} МБ)`);
        }

        const otherInFlight = (this.inFlightBytesBySpace.get(spaceId) ?? 0) - trackedInFlight;
        if (usedBytes + otherInFlight + bytesWritten > this.maxSpaceBytes) {
          const quotaMb = Math.round(this.maxSpaceBytes / (1024 * 1024));
          return await fail(413, `Превышен общий лимит файлов пати (${quotaMb} МБ)`);
        }

        if (sampleLen < TEXT_PREVIEW_SAMPLE_BYTES) {
          const remaining = TEXT_PREVIEW_SAMPLE_BYTES - sampleLen;
          const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
          sampleChunks.push(slice);
          sampleLen += slice.length;
        }

        if (!writeStream.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              writeStream.off('error', onError);
              resolve();
            };
            const onError = (err: Error) => {
              writeStream.off('drain', onDrain);
              reject(err);
            };
            writeStream.once('drain', onDrain);
            writeStream.once('error', onError);
          });
        }
      }

      if (bytesWritten === 0) {
        return await fail(400, 'Пустой файл нельзя загрузить');
      }

      await finishWriteStream(writeStream);
      renameSync(tmpPath, binPath);

      const sampleBuffer = sampleLen > 0 ? Buffer.concat(sampleChunks, sampleLen) : Buffer.alloc(0);
      const textPreview = extractTextPreview(sampleBuffer, fileName, mimeType);
      const createdAt = now;
      const expiresAt = createdAt + this.ttlMs;
      const meta: StoredPartyFileMeta = {
        id: fileId,
        spaceId,
        uploaderId,
        name: fileName,
        mimeType,
        sizeBytes: bytesWritten,
        createdAt,
        expiresAt,
        ...(textPreview ? { textPreview } : {}),
      };
      const metaTmp = `${metaPath}.tmp`;
      writeFileSync(metaTmp, JSON.stringify(meta), { mode: 0o600 });
      renameSync(metaTmp, metaPath);

      return { ok: true, attachment: toPublicAttachment(meta) };
    } catch {
      return await fail(400, 'Загрузка файла прервана');
    } finally {
      addInFlight(-trackedInFlight);
    }
  }

  openDownload(
    spaceId: string,
    fileId: string,
    now = this.now(),
  ):
    | {
        ok: true;
        meta: StoredPartyFileMeta;
        stream: ReadStream;
        safeContentType: string;
        contentDisposition: string;
      }
    | { ok: false; status: 404 | 410; error: string; expired?: boolean } {
    const paths = this.getFilePaths(spaceId, fileId);
    if (!paths || !existsSync(paths.binPath)) {
      return { ok: false, status: 404, error: 'Файл не найден' };
    }
    const meta = this.readMetaFile(paths.metaPath);
    let st;
    try {
      st = statSync(paths.binPath);
    } catch {
      return { ok: false, status: 404, error: 'Файл не найден' };
    }
    const expired = meta
      ? now >= meta.expiresAt || now - st.mtimeMs >= this.ttlMs
      : now - st.mtimeMs >= this.ttlMs;
    if (expired) {
      this.removeEntryFiles(paths.binPath, paths.metaPath);
      return {
        ok: false,
        status: 410,
        error: PARTY_CHAT_ATTACHMENT_EXPIRED_MESSAGE,
        expired: true,
      };
    }

    const effectiveMeta: StoredPartyFileMeta = meta ?? {
      id: fileId,
      spaceId,
      uploaderId: '',
      name: 'file',
      mimeType: 'application/octet-stream',
      sizeBytes: st.size,
      createdAt: Math.round(st.mtimeMs),
      expiresAt: Math.round(st.mtimeMs) + this.ttlMs,
    };

    return {
      ok: true,
      meta: effectiveMeta,
      stream: createReadStream(paths.binPath),
      safeContentType: getSafeDownloadContentType(effectiveMeta.mimeType, effectiveMeta.name),
      contentDisposition: buildAttachmentContentDisposition(effectiveMeta.name),
    };
  }

  deleteFile(spaceId: string, fileId: string): boolean {
    const paths = this.getFilePaths(spaceId, fileId);
    if (!paths) return false;
    return this.removeEntryFiles(paths.binPath, paths.metaPath);
  }

  deleteSpaceFiles(spaceId: string): void {
    const spaceDir = this.getSpaceDir(spaceId);
    if (!spaceDir || !existsSync(spaceDir)) return;
    try {
      rmSync(spaceDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  cleanupExpired(
    activeFileIds: Set<string>,
    now = this.now(),
    pendingGraceMs = DEFAULT_PENDING_GRACE_MS,
  ): { removedFiles: number; expiredIds: string[] } {
    let removedFiles = 0;
    const expiredIds: string[] = [];
    if (!existsSync(this.rootDir)) return { removedFiles, expiredIds };

    try {
      for (const spaceEntry of readdirSync(this.rootDir, { withFileTypes: true })) {
        if (!spaceEntry.isDirectory()) continue;
        const spaceDir = join(this.rootDir, spaceEntry.name);
        for (const fileEntry of readdirSync(spaceDir, { withFileTypes: true })) {
          if (!fileEntry.isFile()) continue;
          const fullPath = join(spaceDir, fileEntry.name);

          if (fileEntry.name.endsWith('.tmp')) {
            try {
              const st = statSync(fullPath);
              if (now - st.mtimeMs >= pendingGraceMs) {
                unlinkSync(fullPath);
              }
            } catch {
              // ignore
            }
            continue;
          }

          if (!fileEntry.name.endsWith('.bin')) continue;
          const fileId = fileEntry.name.slice(0, -4);
          const metaPath = join(spaceDir, `${fileId}.meta.json`);
          try {
            const meta = this.readMetaFile(metaPath);
            const st = statSync(fullPath);
            const createdAt = meta?.createdAt ?? st.mtimeMs;
            const expired = meta
              ? now >= meta.expiresAt || now - st.mtimeMs >= this.ttlMs
              : now - st.mtimeMs >= this.ttlMs;
            const orphaned = !activeFileIds.has(fileId) && now - createdAt >= pendingGraceMs;
            if (expired || orphaned) {
              if (this.removeEntryFiles(fullPath, metaPath)) {
                removedFiles++;
                if (expired) expiredIds.push(fileId);
              }
            }
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore root scan errors
    }

    return { removedFiles, expiredIds };
  }
}
