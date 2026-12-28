import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_IMAGE_DATA_URL_BYTES,
  MAX_IMAGE_FILE_BYTES,
  MAX_PARTY_ATTACHMENT_LENGTH,
  type AllowedImageMimeType,
  type PromptFileAttachment,
  type PromptImageAttachment,
} from '@partyvibe/shared';

export interface ComposerImageAttachment extends PromptImageAttachment {
  id: string;
  kind?: 'image';
  sizeBytes: number;
}

export interface ComposerFileAttachment extends PromptFileAttachment {
  id: string;
}

export type ComposerAttachment = ComposerImageAttachment | ComposerFileAttachment;

export function isComposerFileAttachment(
  att: ComposerAttachment,
): att is ComposerFileAttachment {
  return att.kind === 'file';
}

export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile: () => File | null;
}

export interface ClipboardDataLike {
  items?: ArrayLike<ClipboardItemLike> | null;
  files?: ArrayLike<File> | null;
  getData?: (format: string) => string;
}

export interface ImageFileLike {
  name?: string;
  type: string;
  size: number;
}

export type ImageValidationResult =
  | { ok: true; mimeType: AllowedImageMimeType }
  | { ok: false; error: string };

export type FileValidationResult =
  | { ok: true }
  | { ok: false; error: string };

export type FileCategory = 'code' | 'pdf' | 'archive' | 'data' | 'doc' | 'file';

const EXT_TO_IMAGE_MIME: Record<string, AllowedImageMimeType> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};

const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'ps1', 'sql',
  'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte', 'dockerfile', 'makefile',
]);
const DATA_EXTS = new Set(['json', 'csv', 'tsv', 'xml', 'yaml', 'yml', 'toml', 'ini', 'env', 'xlsx', 'xls']);
const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar']);
const DOC_EXTS = new Set(['md', 'markdown', 'txt', 'log', 'rtf', 'doc', 'docx', 'odt', 'ppt', 'pptx']);

export function getFileCategory(name: string, mimeType?: string): FileCategory {
  const lowerMime = (mimeType ?? '').toLowerCase();
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf' || lowerMime === 'application/pdf') return 'pdf';
  if (ARCHIVE_EXTS.has(ext) || lowerMime.includes('zip') || lowerMime.includes('archive')) return 'archive';
  if (CODE_EXTS.has(ext) || lowerMime.startsWith('text/x-')) return 'code';
  if (DATA_EXTS.has(ext) || lowerMime === 'application/json' || lowerMime === 'text/csv') return 'data';
  if (DOC_EXTS.has(ext) || lowerMime.startsWith('text/')) return 'doc';
  return 'file';
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 Б';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

export function inferImageMimeType(file: ImageFileLike): string {
  if (file.type && file.type.startsWith('image/')) {
    return file.type.toLowerCase();
  }
  const ext = file.name?.split('.').pop()?.toLowerCase() ?? '';
  return EXT_TO_IMAGE_MIME[ext] ?? file.type ?? '';
}

export function isSupportedImageFile(file: ImageFileLike): boolean {
  const mime = inferImageMimeType(file);
  return (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime);
}

export function validateImageFile(file: ImageFileLike): ImageValidationResult {
  const mime = inferImageMimeType(file);
  if (!(ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    return {
      ok: false,
      error: `Формат ${mime || 'файла'} не поддерживается (нужен PNG, JPEG, WebP или GIF)`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: 'Файл изображения пустой' };
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    const maxMb = Math.round(MAX_IMAGE_FILE_BYTES / (1024 * 1024));
    return { ok: false, error: `Изображение слишком большое (максимум ${maxMb} МБ)` };
  }
  return { ok: true, mimeType: mime as AllowedImageMimeType };
}

export function validateGeneralFile(file: ImageFileLike): FileValidationResult {
  const label = file.name?.trim() || 'файл';
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return { ok: false, error: `Файл «${label}» пустой` };
  }
  if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
    const maxMb = Math.round(MAX_FILE_ATTACHMENT_BYTES / (1024 * 1024));
    return { ok: false, error: `Файл «${label}» слишком большой (максимум ${maxMb} МБ)` };
  }
  return { ok: true };
}

/**
 * Extracts image File objects from a ClipboardEvent's DataTransfer.
 */
export function extractImagesFromClipboard(
  clipboardData: ClipboardDataLike | null | undefined,
): File[] {
  return extractFilesFromClipboard(clipboardData).filter((f) =>
    inferImageMimeType(f).startsWith('image/'),
  );
}

/**
 * Extracts all File objects (images and arbitrary files) from a ClipboardEvent's DataTransfer.
 * Inspects `items` first and falls back to `files` without duplicating entries.
 */
export function extractFilesFromClipboard(
  clipboardData: ClipboardDataLike | null | undefined,
): File[] {
  if (!clipboardData) return [];
  const collected: File[] = [];
  const seen = new Set<string>();
  const seenSizeMime = new Set<string>();

  const pushUnique = (file: File | null | undefined, fromFilesFallback: boolean) => {
    if (!file) return;
    const mime = inferImageMimeType(file) || file.type || 'application/octet-stream';
    const nameKey = (file.name || '').trim().toLowerCase();
    const key = `${nameKey}:${file.size}:${mime}`;
    const sizeMimeKey = `${file.size}:${mime}`;
    if (seen.has(key)) return;
    if (fromFilesFallback && seenSizeMime.has(sizeMimeKey)) return;
    seen.add(key);
    seenSizeMime.add(sizeMimeKey);
    collected.push(file);
  };

  if (clipboardData.items) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (!item || item.kind !== 'file') continue;
      pushUnique(item.getAsFile(), false);
    }
  }

  if (clipboardData.files) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      pushUnique(clipboardData.files[i], true);
    }
  }

  return collected;
}

export function extractImagesFromFileList(files: ArrayLike<File> | null | undefined): File[] {
  if (!files) return [];
  const out: File[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f && inferImageMimeType(f).startsWith('image/')) {
      out.push(f);
    }
  }
  return out;
}

export function extractFilesFromFileList(files: ArrayLike<File> | null | undefined): File[] {
  if (!files) return [];
  const out: File[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (f) out.push(f);
  }
  return out;
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Не удалось прочитать файл'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

function estimateBase64Bytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return dataUrl.length;
  const b64Len = dataUrl.length - comma - 1;
  return Math.floor((b64Len * 3) / 4);
}

async function renderScaledDataUrl(
  bitmap: ImageBitmap,
  maxSide: number,
  preferredMime: AllowedImageMimeType,
  quality: number,
): Promise<{ dataUrl: string; mimeType: AllowedImageMimeType }> {
  const longest = Math.max(bitmap.width, bitmap.height, 1);
  const scale = longest > maxSide ? maxSide / longest : 1;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Не удалось инициализировать canvas');
  ctx.drawImage(bitmap, 0, 0, width, height);

  const outMime: AllowedImageMimeType = preferredMime === 'image/png' ? 'image/png' : 'image/webp';
  let dataUrl = canvas.toDataURL(outMime, quality);
  if (outMime === 'image/webp' && !dataUrl.startsWith('data:image/webp;')) {
    dataUrl = canvas.toDataURL('image/png');
    return { dataUrl, mimeType: 'image/png' };
  }
  if (outMime === 'image/png' && estimateBase64Bytes(dataUrl) > MAX_IMAGE_DATA_URL_BYTES) {
    const webp = canvas.toDataURL('image/webp', 0.86);
    if (webp.startsWith('data:image/webp;')) {
      return { dataUrl: webp, mimeType: 'image/webp' };
    }
    const jpeg = canvas.toDataURL('image/jpeg', 0.86);
    if (jpeg.startsWith('data:image/jpeg;')) {
      return { dataUrl: jpeg, mimeType: 'image/jpeg' };
    }
  }
  return { dataUrl, mimeType: outMime };
}

export async function prepareImageAttachment(file: File): Promise<ComposerImageAttachment> {
  const check = validateImageFile(file);
  if (!check.ok) throw new Error(check.error);
  const mimeType = check.mimeType;

  const fallbackName = `image-${Date.now().toString(36)}.${mimeType.split('/')[1] === 'jpeg' ? 'jpg' : mimeType.split('/')[1]}`;
  const name = file.name?.trim() || fallbackName;

  // Keep animated GIF intact when it already fits within the IPC budget
  if (mimeType === 'image/gif') {
    const rawDataUrl = await readFileAsDataUrl(file);
    if (estimateBase64Bytes(rawDataUrl) <= MAX_IMAGE_DATA_URL_BYTES) {
      let previewDataUrl = rawDataUrl;
      if (rawDataUrl.length > MAX_PARTY_ATTACHMENT_LENGTH) {
        const bitmap = await createImageBitmap(file);
        try {
          const thumb = await renderScaledDataUrl(bitmap, 480, 'image/webp', 0.78);
          previewDataUrl = thumb.dataUrl;
        } finally {
          bitmap.close();
        }
      }
      return {
        id: crypto.randomUUID(),
        kind: 'image',
        name,
        mimeType: 'image/gif',
        dataUrl: rawDataUrl,
        previewDataUrl,
        sizeBytes: estimateBase64Bytes(rawDataUrl),
      };
    }
  }

  const bitmap = await createImageBitmap(file);
  try {
    let main = await renderScaledDataUrl(
      bitmap,
      1600,
      mimeType === 'image/png' && file.size <= 1_500_000 ? 'image/png' : 'image/webp',
      0.86,
    );
    if (estimateBase64Bytes(main.dataUrl) > MAX_IMAGE_DATA_URL_BYTES) {
      main = await renderScaledDataUrl(bitmap, 1280, 'image/webp', 0.78);
    }
    if (estimateBase64Bytes(main.dataUrl) > MAX_IMAGE_DATA_URL_BYTES) {
      throw new Error('Изображение слишком большое даже после сжатия');
    }

    let previewDataUrl = main.dataUrl;
    if (previewDataUrl.length > MAX_PARTY_ATTACHMENT_LENGTH) {
      const thumb = await renderScaledDataUrl(bitmap, 480, 'image/webp', 0.76);
      previewDataUrl = thumb.dataUrl;
      if (previewDataUrl.length > MAX_PARTY_ATTACHMENT_LENGTH) {
        const smaller = await renderScaledDataUrl(bitmap, 320, 'image/webp', 0.68);
        previewDataUrl = smaller.dataUrl;
      }
    }

    return {
      id: crypto.randomUUID(),
      kind: 'image',
      name,
      mimeType: main.mimeType,
      dataUrl: main.dataUrl,
      previewDataUrl,
      sizeBytes: estimateBase64Bytes(main.dataUrl),
    };
  } finally {
    bitmap.close();
  }
}

export async function prepareFileAttachment(file: File): Promise<ComposerFileAttachment> {
  const check = validateGeneralFile(file);
  if (!check.ok) throw new Error(check.error);
  const dataUrl = await readFileAsDataUrl(file);
  const name = file.name?.trim() || `file-${Date.now().toString(36)}`;
  const mimeType = file.type?.trim() || 'application/octet-stream';
  return {
    id: crypto.randomUUID(),
    kind: 'file',
    name,
    mimeType,
    sizeBytes: file.size,
    dataUrl,
  };
}

export async function prepareAttachment(file: File): Promise<ComposerAttachment> {
  if (isSupportedImageFile(file)) {
    return prepareImageAttachment(file);
  }
  return prepareFileAttachment(file);
}
