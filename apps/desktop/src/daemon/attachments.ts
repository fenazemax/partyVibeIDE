import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  ALLOWED_IMAGE_MIME_TYPES,
  isSafeImageDataUrl,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_DATA_URL_BYTES,
  MAX_PARTY_ATTACHMENT_LENGTH,
  type AllowedImageMimeType,
  type PromptImageAttachment,
} from '@partyvibe/shared';

const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;

const EXT_BY_MIME: Record<AllowedImageMimeType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export interface SavedAttachment {
  name: string;
  mimeType: AllowedImageMimeType;
  filePath: string;
  dataUrl: string;
  previewDataUrl: string;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const base = basename(raw).replace(/\.[^.]+$/, '');
  const clean = base
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean && !/^\.+$/.test(clean) ? clean : fallback;
}

function sanitizeChatDir(chatId: string): string {
  const clean = chatId
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return clean || 'default';
}

export function validateAndSaveAttachments(
  baseDir: string,
  chatId: string,
  attachments?: PromptImageAttachment[],
): SavedAttachment[] {
  if (!attachments || attachments.length === 0) return [];
  if (!Array.isArray(attachments)) {
    throw new Error('Некорректный формат вложений');
  }
  if (attachments.length > MAX_IMAGE_ATTACHMENTS) {
    throw new Error(`Максимум ${MAX_IMAGE_ATTACHMENTS} изображений за одно сообщение`);
  }

  const targetDir = join(baseDir, 'attachments', sanitizeChatDir(chatId));
  mkdirSync(targetDir, { recursive: true });

  const saved: SavedAttachment[] = [];
  for (let i = 0; i < attachments.length; i++) {
    const item = attachments[i];
    if (!item || typeof item !== 'object') {
      throw new Error('Некорректное вложение');
    }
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
    const match = DATA_URL_RE.exec(compactDataUrl);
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

    const ext = EXT_BY_MIME[mimeType];
    const safeBase = sanitizeSegment(typeof item.name === 'string' ? item.name : '', `image-${i + 1}`);
    const fileName = `${Date.now()}-${randomUUID().slice(0, 8)}-${safeBase}.${ext}`;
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
      name: `${safeBase}.${ext}`,
      mimeType,
      filePath,
      dataUrl: compactDataUrl,
      previewDataUrl,
    });
  }

  return saved;
}
