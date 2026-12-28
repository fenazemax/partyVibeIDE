import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, isAbsolute, join, resolve } from 'node:path';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  isPromptFileAttachment,
  isSafeImageDataUrl,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_IMAGE_DATA_URL_BYTES,
  MAX_PARTY_ATTACHMENT_LENGTH,
  MAX_PROMPT_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENTS_BYTES,
  type AllowedImageMimeType,
  type PromptAttachment,
  type UserMessageFileAttachment,
} from '@partyvibe/shared';
import { isPathInside } from './process-utils';

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
const GENERIC_DATA_URL_RE = /^data:([^;,]*)(?:;[^;,]*)*;base64,([A-Za-z0-9+/=]*)$/;

const EXT_BY_IMAGE_MIME: Record<AllowedImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.json': 'application/json',
  '.csv': 'text/csv',
  '.xml': 'application/xml',
  '.yaml': 'text/yaml',
  '.yml': 'text/yaml',
  '.toml': 'application/toml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.cjs': 'text/javascript',
  '.ts': 'text/typescript',
  '.tsx': 'text/typescript',
  '.jsx': 'text/javascript',
  '.py': 'text/x-python',
  '.rs': 'text/x-rust',
  '.go': 'text/x-go',
  '.java': 'text/x-java',
  '.c': 'text/x-c',
  '.h': 'text/x-c',
  '.cpp': 'text/x-c++',
  '.cs': 'text/x-csharp',
  '.sh': 'text/x-shellscript',
  '.ps1': 'text/plain',
  '.sql': 'text/x-sql',
  '.log': 'text/plain',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.7z': 'application/x-7z-compressed',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export interface SavedAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mimeType: string;
  sizeBytes: number;
  filePath: string;
  dataUrl?: string;
  previewDataUrl?: string;
}

export function inferMimeTypeFromName(fileName: string, providedMime?: string): string {
  const trimmed = (providedMime ?? '').trim().toLowerCase();
  if (trimmed && trimmed !== 'application/octet-stream') return trimmed;
  const ext = extname(fileName).toLowerCase();
  return MIME_BY_EXT[ext] ?? (trimmed || 'application/octet-stream');
}

function sanitizeSegment(raw: string, fallback: string): string {
  const base = basename(raw).replace(/\.[^.]+$/, '');
  const clean = base
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean && !/^\.+$/.test(clean) ? clean : fallback;
}

function sanitizeFileName(raw: string, fallbackBase: string): string {
  const leaf = basename(raw || '').replace(/[\0\r\n]/g, '').trim();
  if (!leaf || leaf === '.' || leaf === '..') return fallbackBase;
  const rawExt = extname(leaf);
  const cleanExt = rawExt
    .replace(/[^a-zA-Z0-9.]+/g, '')
    .slice(0, 16);
  const stemRaw = rawExt ? leaf.slice(0, -rawExt.length) : leaf;
  const cleanStem = stemRaw
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 56);
  const stem = cleanStem && !/^\.+$/.test(cleanStem) ? cleanStem : fallbackBase;
  return cleanExt && cleanExt !== '.' ? `${stem}${cleanExt}` : stem;
}

function sanitizeChatDir(chatId: string): string {
  const clean = chatId
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || 'default';
}

export function isPathInsideAttachmentsDir(baseDir: string, targetPath: string): boolean {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const root = resolve(join(baseDir, 'attachments'));
  return isPathInside(resolve(targetPath), root);
}

export function splitSavedAttachmentsForEvent(attachments?: SavedAttachment[]): {
  imagePreviews: string[];
  fileAttachments: UserMessageFileAttachment[];
} {
  const imagePreviews: string[] = [];
  const fileAttachments: UserMessageFileAttachment[] = [];
  for (const att of attachments ?? []) {
    if (att.kind === 'image' && att.previewDataUrl) {
      imagePreviews.push(att.previewDataUrl);
    } else {
      fileAttachments.push({
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        filePath: att.filePath,
      });
    }
  }
  return { imagePreviews, fileAttachments };
}

export function saveLocalFileAttachment(
  baseDir: string,
  scopeId: string,
  rawPath: string,
  cwd?: string,
): SavedAttachment {
  const trimmed = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Укажите корректный путь к файлу');
  }
  const resolvedPath = isAbsolute(trimmed)
    ? resolve(trimmed)
    : cwd
      ? resolve(cwd, trimmed)
      : resolve(trimmed);

  let stat;
  try {
    stat = statSync(resolvedPath);
  } catch {
    throw new Error(`Файл не найден: ${trimmed}`);
  }
  if (stat.isDirectory()) {
    throw new Error(`Нельзя прикрепить папку: ${basename(resolvedPath)}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Можно прикреплять только обычные файлы: ${basename(resolvedPath)}`);
  }
  if (stat.size <= 0) {
    throw new Error(`Файл «${basename(resolvedPath)}» пустой`);
  }
  if (stat.size > MAX_FILE_ATTACHMENT_BYTES) {
    const maxMb = Math.round(MAX_FILE_ATTACHMENT_BYTES / (1024 * 1024));
    throw new Error(`Файл «${basename(resolvedPath)}» превышает лимит ${maxMb} МБ`);
  }

  const targetDir = join(baseDir, 'attachments', sanitizeChatDir(scopeId));
  mkdirSync(targetDir, { recursive: true });

  const id = randomUUID();
  const displayName = basename(resolvedPath);
  const safeName = sanitizeFileName(displayName, 'file');
  const fileName = `${Date.now()}-${id.slice(0, 8)}-${safeName}`;
  const filePath = join(targetDir, fileName);
  copyFileSync(resolvedPath, filePath);

  const mimeType = inferMimeTypeFromName(displayName);
  const isImage = (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mimeType);

  return {
    id,
    kind: isImage ? 'image' : 'file',
    name: displayName,
    mimeType,
    sizeBytes: stat.size,
    filePath,
  };
}

export function validateAndSaveAttachments(
  baseDir: string,
  chatId: string,
  attachments?: PromptAttachment[],
): SavedAttachment[] {
  if (!attachments || attachments.length === 0) return [];
  if (!Array.isArray(attachments)) {
    throw new Error('Некорректный формат вложений');
  }
  if (attachments.length > MAX_PROMPT_ATTACHMENTS) {
    throw new Error(`Максимум ${MAX_PROMPT_ATTACHMENTS} вложений за одно сообщение`);
  }

  const targetDir = join(baseDir, 'attachments', sanitizeChatDir(chatId));
  mkdirSync(targetDir, { recursive: true });

  const saved: SavedAttachment[] = [];
  let totalBytes = 0;

  for (let i = 0; i < attachments.length; i++) {
    const item = attachments[i];
    if (!item || typeof item !== 'object') {
      throw new Error('Некорректное вложение');
    }

    if (isPromptFileAttachment(item)) {
      const id = randomUUID();
      if (typeof item.filePath === 'string' && item.filePath.trim()) {
        const localSaved = saveLocalFileAttachment(baseDir, chatId, item.filePath);
        totalBytes += localSaved.sizeBytes;
        if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
          const maxTotalMb = Math.round(MAX_TOTAL_ATTACHMENTS_BYTES / (1024 * 1024));
          throw new Error(`Суммарный размер вложений превышает ${maxTotalMb} МБ`);
        }
        saved.push({
          ...localSaved,
          kind: 'file',
          name: item.name?.trim() || localSaved.name,
          mimeType: inferMimeTypeFromName(item.name || localSaved.name, item.mimeType),
        });
        continue;
      }

      if (typeof item.dataUrl !== 'string') {
        throw new Error(`Отсутствуют данные файла «${item.name || `file-${i + 1}`}»`);
      }
      const compactDataUrl = item.dataUrl.replace(/\s+/g, '');
      const match = GENERIC_DATA_URL_RE.exec(compactDataUrl);
      if (!match) {
        throw new Error(`Некорректные данные файла «${item.name || `file-${i + 1}`}»`);
      }
      const b64 = match[2]!;
      if (b64.length % 4 !== 0) {
        throw new Error(`Повреждённые base64-данные файла «${item.name || `file-${i + 1}`}»`);
      }
      const buffer = Buffer.from(b64, 'base64');
      if (buffer.length === 0) {
        throw new Error(`Файл «${item.name || `file-${i + 1}`}» пустой`);
      }
      if (buffer.length > MAX_FILE_ATTACHMENT_BYTES) {
        const maxMb = Math.round(MAX_FILE_ATTACHMENT_BYTES / (1024 * 1024));
        throw new Error(`Файл «${item.name || `file-${i + 1}`}» превышает лимит ${maxMb} МБ`);
      }
      totalBytes += buffer.length;
      if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
        const maxTotalMb = Math.round(MAX_TOTAL_ATTACHMENTS_BYTES / (1024 * 1024));
        throw new Error(`Суммарный размер вложений превышает ${maxTotalMb} МБ`);
      }

      const displayName = basename((item.name || '').replace(/[\0\r\n]/g, '').trim()) || `file-${i + 1}`;
      const safeName = sanitizeFileName(displayName, `file-${i + 1}`);
      const fileName = `${Date.now()}-${id.slice(0, 8)}-${safeName}`;
      const filePath = join(targetDir, fileName);
      writeFileSync(filePath, buffer);

      const mimeType = inferMimeTypeFromName(displayName, item.mimeType || match[1]);
      saved.push({
        id,
        kind: 'file',
        name: displayName,
        mimeType,
        sizeBytes: buffer.length,
        filePath,
      });
      continue;
    }

    // Image attachment
    if (
      typeof item.mimeType !== 'string' ||
      !(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(item.mimeType)
    ) {
      throw new Error(`Неподдерживаемый формат изображения: ${String(item.mimeType)}`);
    }
    const mimeType = item.mimeType as AllowedImageMimeType;
    if (typeof item.dataUrl !== 'string') {
      throw new Error('Отсутствуют данные изображения');
    }
    const compactDataUrl = item.dataUrl.replace(/\s+/g, '');
    const match = IMAGE_DATA_URL_RE.exec(compactDataUrl);
    if (!match || match[1] !== mimeType) {
      throw new Error('Некорректные данные изображения (ожидается base64 data URL)');
    }
    const b64 = match[2]!;
    if (b64.length % 4 !== 0) {
      throw new Error('Повреждённые base64-данные изображения');
    }
    const buffer = Buffer.from(b64, 'base64');
    if (buffer.length === 0) {
      throw new Error('Пустой файл изображения');
    }
    if (buffer.length > MAX_IMAGE_DATA_URL_BYTES) {
      throw new Error('Изображение превышает допустимый размер после сжатия');
    }
    totalBytes += buffer.length;
    if (totalBytes > MAX_TOTAL_ATTACHMENTS_BYTES) {
      const maxTotalMb = Math.round(MAX_TOTAL_ATTACHMENTS_BYTES / (1024 * 1024));
      throw new Error(`Суммарный размер вложений превышает ${maxTotalMb} МБ`);
    }

    const id = randomUUID();
    const ext = EXT_BY_IMAGE_MIME[mimeType];
    const safeBase = sanitizeSegment(typeof item.name === 'string' ? item.name : '', `image-${i + 1}`);
    const fileName = `${Date.now()}-${id.slice(0, 8)}-${safeBase}.${ext}`;
    const filePath = join(targetDir, fileName);
    writeFileSync(filePath, buffer);

    const candidatePreview =
      typeof item.previewDataUrl === 'string'
        ? item.previewDataUrl.replace(/\s+/g, '')
        : compactDataUrl;
    const previewDataUrl =
      isSafeImageDataUrl(candidatePreview) && candidatePreview.length <= MAX_PARTY_ATTACHMENT_LENGTH
        ? candidatePreview
        : isSafeImageDataUrl(compactDataUrl) && compactDataUrl.length <= MAX_PARTY_ATTACHMENT_LENGTH
          ? compactDataUrl
          : compactDataUrl;

    saved.push({
      id,
      kind: 'image',
      name: `${safeBase}.${ext}`,
      mimeType,
      sizeBytes: buffer.length,
      filePath,
      dataUrl: compactDataUrl,
      previewDataUrl,
    });
  }

  return saved;
}
