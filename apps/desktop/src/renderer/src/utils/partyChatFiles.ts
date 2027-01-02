import {
  isPartyChatImageMime,
  MAX_PARTY_CHAT_ATTACHMENTS,
  MAX_PARTY_CHAT_FILE_BYTES,
  type PartyChatAttachment,
} from '@partyvibe/shared';
import { formatFileSize } from './imageAttachments';

export interface PartyChatFileLike {
  name?: string;
  size: number;
  type?: string;
}

export type PartyChatFileValidation =
  | { ok: true }
  | { ok: false; error: string };

const SAFE_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);

export function isPartyChatImageAttachment(att: { name: string; mimeType?: string }): boolean {
  const mime = (att.mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/svg+xml' || mime.includes('svg') || mime.includes('html')) {
    return false;
  }
  if (mime && isPartyChatImageMime(mime)) {
    return true;
  }
  if (!mime || mime === 'application/octet-stream') {
    const ext = att.name.split('.').pop()?.toLowerCase() ?? '';
    return SAFE_IMAGE_EXTS.has(ext);
  }
  return false;
}

export function validatePartyChatFile(file: PartyChatFileLike): PartyChatFileValidation {
  const label = file.name?.trim() || 'файл';
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: `Файл «${label}» пустой` };
  }
  if (file.size > MAX_PARTY_CHAT_FILE_BYTES) {
    const maxMb = Math.round(MAX_PARTY_CHAT_FILE_BYTES / (1024 * 1024));
    return {
      ok: false,
      error: `Файл «${label}» (${formatFileSize(file.size)}) превышает лимит ${maxMb} МБ`,
    };
  }
  return { ok: true };
}

export function selectPartyChatFiles<T extends PartyChatFileLike>(
  existingCount: number,
  incoming: T[],
): { accepted: T[]; errors: string[] } {
  const accepted: T[] = [];
  const errors: string[] = [];
  let remaining = Math.max(0, MAX_PARTY_CHAT_ATTACHMENTS - existingCount);
  let hitLimit = false;

  for (const file of incoming) {
    const check = validatePartyChatFile(file);
    if (!check.ok) {
      errors.push(check.error);
      continue;
    }
    if (remaining <= 0) {
      hitLimit = true;
      continue;
    }
    accepted.push(file);
    remaining -= 1;
  }

  if (hitLimit) {
    errors.push(`Максимум ${MAX_PARTY_CHAT_ATTACHMENTS} файлов в одном сообщении`);
  }

  return { accepted, errors };
}

export function isPartyChatAttachmentExpired(
  att: Pick<PartyChatAttachment, 'expired' | 'expiresAt'>,
  now?: number,
): boolean {
  if (att.expired) return true;
  if (now !== undefined && Number.isFinite(att.expiresAt) && now >= att.expiresAt) return true;
  return false;
}

export function computeUploadPercent(loadedBytes: number, totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  if (!Number.isFinite(loadedBytes) || loadedBytes <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((loadedBytes / totalBytes) * 100)));
}
