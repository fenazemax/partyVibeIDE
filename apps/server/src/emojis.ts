import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import sharp, { type Sharp } from 'sharp';
import {
  PARTY_EMOJI_MAX_DIMENSION,
  PARTY_EMOJI_MAX_OUTPUT_BYTES,
  PARTY_EMOJI_MAX_SOURCE_BYTES,
} from '@partyvibe/shared';

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const EMOJI_ID_RE = /^emj_[a-f0-9]{16,32}$/;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF87A_SIG = Buffer.from('GIF87a', 'ascii');
const GIF89A_SIG = Buffer.from('GIF89a', 'ascii');
const RIFF_SIG = Buffer.from('RIFF', 'ascii');
const WEBP_SIG = Buffer.from('WEBP', 'ascii');

const MAX_APNG_FRAMES = 240;
const MAX_APNG_CANVAS_PIXELS = 4096 * 4096;
const MAX_APNG_TOTAL_RGBA_BYTES = 128 * 1024 * 1024;

export type DetectedEmojiFormat = 'gif' | 'png' | 'webp' | 'svg' | null;

export function isValidPartyEmojiId(id: string): boolean {
  return EMOJI_ID_RE.test(id);
}

export function makePartyEmojiId(): string {
  return `emj_${randomBytes(10).toString('hex')}`;
}

export function detectImageFormatByMagicBytes(buf: Buffer): DetectedEmojiFormat {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) {
    return 'png';
  }
  if (
    buf.length >= 6 &&
    (buf.subarray(0, 6).equals(GIF87A_SIG) || buf.subarray(0, 6).equals(GIF89A_SIG))
  ) {
    return 'gif';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).equals(RIFF_SIG) &&
    buf.subarray(8, 12).equals(WEBP_SIG)
  ) {
    return 'webp';
  }

  // Explicitly detect SVG so we can return a clear rejection message.
  const head = buf
    .subarray(0, Math.min(buf.length, 512))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  if (
    head.startsWith('<svg') ||
    (head.startsWith('<?xml') && head.includes('<svg')) ||
    (head.startsWith('<!doctype svg'))
  ) {
    return 'svg';
  }

  return null;
}

interface PngChunk {
  type: string;
  data: Buffer;
}

function parsePngChunks(buf: Buffer): PngChunk[] | null {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const chunks: PngChunk[] = [];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) return null;
    chunks.push({ type, data: buf.subarray(dataStart, dataEnd) });
    offset = dataEnd + 4;
    if (type === 'IEND') break;
  }
  return chunks;
}

export function isApngBuffer(buf: Buffer): boolean {
  const chunks = parsePngChunks(buf);
  if (!chunks) return false;
  const actl = chunks.find((c) => c.type === 'acTL');
  if (!actl || actl.data.length < 8) return false;
  const numFrames = actl.data.readUInt32BE(0);
  return numFrames > 1;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildPngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.allocUnsafe(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, 'ascii');
  data.copy(out, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  out.writeUInt32BE(crc, 8 + data.length);
  return out;
}

const ANCILLARY_TYPES = new Set(['PLTE', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'bKGD']);

interface ApngFrameSpec {
  width: number;
  height: number;
  xOffset: number;
  yOffset: number;
  delayMs: number;
  disposeOp: number;
  blendOp: number;
  idatParts: Buffer[];
}

async function decodeApngFrames(buf: Buffer): Promise<{
  frames: Buffer[];
  width: number;
  height: number;
  delays: number[];
  loop: number;
}> {
  const chunks = parsePngChunks(buf);
  if (!chunks) throw new Error('Invalid PNG structure');
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  const actl = chunks.find((c) => c.type === 'acTL');
  if (!ihdr || ihdr.data.length < 13 || !actl || actl.data.length < 8) {
    throw new Error('Missing APNG header chunks');
  }

  const canvasW = ihdr.data.readUInt32BE(0);
  const canvasH = ihdr.data.readUInt32BE(4);
  const ihdrRest = ihdr.data.subarray(8, 13);
  const loop = actl.data.readUInt32BE(4);

  if (canvasW === 0 || canvasH === 0 || canvasW * canvasH > MAX_APNG_CANVAS_PIXELS) {
    throw new Error('APNG dimensions out of bounds');
  }

  const ancillary = chunks
    .filter((c) => ANCILLARY_TYPES.has(c.type))
    .map((c) => buildPngChunk(c.type, c.data));
  const iendChunk = buildPngChunk('IEND', Buffer.alloc(0));

  const frames: ApngFrameSpec[] = [];
  let current: ApngFrameSpec | null = null;

  for (const chunk of chunks) {
    if (chunk.type === 'fcTL' && chunk.data.length >= 26) {
      if (frames.length >= MAX_APNG_FRAMES) {
        throw new Error('APNG has too many frames');
      }
      const frameW = chunk.data.readUInt32BE(4);
      const frameH = chunk.data.readUInt32BE(8);
      const xOffset = chunk.data.readUInt32BE(12);
      const yOffset = chunk.data.readUInt32BE(16);
      const delayNum = chunk.data.readUInt16BE(20);
      const delayDenRaw = chunk.data.readUInt16BE(22);
      const delayDen = delayDenRaw === 0 ? 100 : delayDenRaw;
      const disposeOp = chunk.data.readUInt8(24);
      const blendOp = chunk.data.readUInt8(25);
      const delayMs = Math.max(10, Math.round((delayNum / delayDen) * 1000));
      current = {
        width: frameW,
        height: frameH,
        xOffset,
        yOffset,
        delayMs,
        disposeOp,
        blendOp,
        idatParts: [],
      };
      frames.push(current);
    } else if (chunk.type === 'IDAT' && current) {
      current.idatParts.push(chunk.data);
    } else if (chunk.type === 'fdAT' && current && chunk.data.length > 4) {
      current.idatParts.push(chunk.data.subarray(4));
    }
  }

  if (frames.length < 2) {
    throw new Error('APNG does not contain multiple frames');
  }
  if (canvasW * canvasH * 4 * frames.length > MAX_APNG_TOTAL_RGBA_BYTES) {
    throw new Error('APNG decoded frame buffer exceeds memory limit');
  }

  const canvas = Buffer.alloc(canvasW * canvasH * 4);
  const renderedFrames: Buffer[] = [];
  const delays: number[] = [];

  for (const frame of frames) {
    if (
      frame.width === 0 ||
      frame.height === 0 ||
      frame.xOffset + frame.width > canvasW ||
      frame.yOffset + frame.height > canvasH ||
      frame.idatParts.length === 0
    ) {
      throw new Error('Invalid APNG frame geometry');
    }

    const frameIhdr = Buffer.allocUnsafe(13);
    frameIhdr.writeUInt32BE(frame.width, 0);
    frameIhdr.writeUInt32BE(frame.height, 4);
    ihdrRest.copy(frameIhdr, 8);

    const framePng = Buffer.concat([
      PNG_SIG,
      buildPngChunk('IHDR', frameIhdr),
      ...ancillary,
      ...frame.idatParts.map((part) => buildPngChunk('IDAT', part)),
      iendChunk,
    ]);

    const rgba = await sharp(framePng).ensureAlpha().raw().toBuffer();
    const prevCanvas = frame.disposeOp === 2 ? Buffer.from(canvas) : null;

    for (let y = 0; y < frame.height; y++) {
      for (let x = 0; x < frame.width; x++) {
        const srcIdx = (y * frame.width + x) * 4;
        const dstIdx = ((frame.yOffset + y) * canvasW + (frame.xOffset + x)) * 4;
        const sr = rgba[srcIdx]!;
        const sg = rgba[srcIdx + 1]!;
        const sb = rgba[srcIdx + 2]!;
        const sa = rgba[srcIdx + 3]!;

        if (frame.blendOp === 0 || sa === 255) {
          canvas[dstIdx] = sr;
          canvas[dstIdx + 1] = sg;
          canvas[dstIdx + 2] = sb;
          canvas[dstIdx + 3] = sa;
        } else if (sa > 0) {
          const da = canvas[dstIdx + 3]!;
          const srcA = sa / 255;
          const dstA = da / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 0) {
            canvas[dstIdx] = Math.round((sr * srcA + canvas[dstIdx]! * dstA * (1 - srcA)) / outA);
            canvas[dstIdx + 1] = Math.round(
              (sg * srcA + canvas[dstIdx + 1]! * dstA * (1 - srcA)) / outA,
            );
            canvas[dstIdx + 2] = Math.round(
              (sb * srcA + canvas[dstIdx + 2]! * dstA * (1 - srcA)) / outA,
            );
            canvas[dstIdx + 3] = Math.round(outA * 255);
          }
        }
      }
    }

    renderedFrames.push(Buffer.from(canvas));
    delays.push(frame.delayMs);

    if (frame.disposeOp === 1) {
      for (let y = 0; y < frame.height; y++) {
        const rowStart = ((frame.yOffset + y) * canvasW + frame.xOffset) * 4;
        canvas.fill(0, rowStart, rowStart + frame.width * 4);
      }
    } else if (frame.disposeOp === 2 && prevCanvas) {
      prevCanvas.copy(canvas);
    }
  }

  return {
    frames: renderedFrames,
    width: canvasW,
    height: canvasH,
    delays,
    loop,
  };
}

export type EmojiConvertResult =
  | {
      ok: true;
      buffer: Buffer;
      animated: boolean;
      width: number;
      height: number;
      sizeBytes: number;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

async function encodeWithinBudget(
  buildPipeline: (maxDim: number) => Promise<Sharp> | Sharp,
  webpBaseOpts: { delay?: number[]; loop?: number },
): Promise<Buffer | null> {
  const attempts: Array<{ maxDim: number; quality: number }> = [
    { maxDim: PARTY_EMOJI_MAX_DIMENSION, quality: 82 },
    { maxDim: PARTY_EMOJI_MAX_DIMENSION, quality: 66 },
    { maxDim: PARTY_EMOJI_MAX_DIMENSION, quality: 50 },
    { maxDim: PARTY_EMOJI_MAX_DIMENSION, quality: 34 },
    { maxDim: 96, quality: 45 },
    { maxDim: 64, quality: 35 },
  ];
  for (const { maxDim, quality } of attempts) {
    const pipeline = await buildPipeline(maxDim);
    const out = await pipeline
      .webp({
        quality,
        effort: 4,
        ...(webpBaseOpts.loop !== undefined ? { loop: webpBaseOpts.loop } : {}),
        ...(webpBaseOpts.delay !== undefined ? { delay: webpBaseOpts.delay } : {}),
      })
      .toBuffer();
    if (out.length <= PARTY_EMOJI_MAX_OUTPUT_BYTES) {
      return out;
    }
  }
  return null;
}

export async function convertEmojiToWebp(sourceBuf: Buffer): Promise<EmojiConvertResult> {
  if (sourceBuf.length === 0) {
    return { ok: false, status: 400, error: 'Пустой файл изображения' };
  }
  if (sourceBuf.length > PARTY_EMOJI_MAX_SOURCE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: 'Файл превышает лимит 1 МБ',
    };
  }

  const format = detectImageFormatByMagicBytes(sourceBuf);
  if (format === 'svg') {
    return {
      ok: false,
      status: 400,
      error: 'SVG не поддерживается. Используйте GIF, PNG, WebP или APNG.',
    };
  }
  if (!format) {
    return {
      ok: false,
      status: 400,
      error: 'Неподдерживаемый формат файла. Допустимы GIF, PNG, WebP и APNG.',
    };
  }

  try {
    let encoded: Buffer | null = null;
    if (format === 'png' && isApngBuffer(sourceBuf)) {
      const apng = await decodeApngFrames(sourceBuf);
      const resizedCache = new Map<number, { strip: Buffer; width: number; height: number }>();
      encoded = await encodeWithinBudget(
        async (maxDim) => {
          let cached = resizedCache.get(maxDim);
          if (!cached) {
            const scale = Math.min(maxDim / apng.width, maxDim / apng.height, 1);
            const targetW = Math.max(1, Math.round(apng.width * scale));
            const targetH = Math.max(1, Math.round(apng.height * scale));
            const resizedFrames = await Promise.all(
              apng.frames.map((frame) =>
                sharp(frame, { raw: { width: apng.width, height: apng.height, channels: 4 } })
                  .resize(targetW, targetH, { fit: 'fill' })
                  .raw()
                  .toBuffer(),
              ),
            );
            cached = {
              strip: Buffer.concat(resizedFrames),
              width: targetW,
              height: targetH,
            };
            resizedCache.set(maxDim, cached);
          }
          return sharp(cached.strip, {
            raw: {
              width: cached.width,
              height: cached.height * apng.frames.length,
              channels: 4,
              pageHeight: cached.height,
            },
          });
        },
        { delay: apng.delays, loop: apng.loop },
      );
    } else {
      const meta = await sharp(sourceBuf, {
        animated: true,
        limitInputPixels: 16_777_216,
      }).metadata();
      const srcW = meta.width ?? PARTY_EMOJI_MAX_DIMENSION;
      const srcH = meta.pageHeight ?? meta.height ?? PARTY_EMOJI_MAX_DIMENSION;
      const isAnimated = (meta.pages ?? 1) > 1;
      encoded = await encodeWithinBudget(
        (maxDim) => {
          const scale = Math.min(maxDim / srcW, maxDim / srcH, 1);
          const targetW = Math.max(1, Math.round(srcW * scale));
          const targetH = Math.max(1, Math.round(srcH * scale));
          return sharp(sourceBuf, {
            animated: isAnimated,
            limitInputPixels: 16_777_216,
          }).resize(targetW, targetH, { fit: 'inside', withoutEnlargement: true });
        },
        isAnimated ? { loop: meta.loop ?? 0 } : {},
      );
    }

    if (!encoded) {
      return {
        ok: false,
        status: 413,
        error: 'Смайлик превышает 256 КБ даже после сжатия',
      };
    }

    const outMeta = await sharp(encoded, { animated: true }).metadata();
    const width = outMeta.width ?? PARTY_EMOJI_MAX_DIMENSION;
    const height = outMeta.pageHeight ?? outMeta.height ?? PARTY_EMOJI_MAX_DIMENSION;
    const animated = (outMeta.pages ?? 1) > 1;

    return {
      ok: true,
      buffer: encoded,
      animated,
      width,
      height,
      sizeBytes: encoded.length,
    };
  } catch {
    return {
      ok: false,
      status: 400,
      error: 'Не удалось обработать изображение. Проверьте, что файл не повреждён.',
    };
  }
}

export class PartyEmojiStore {
  private readonly rootDir: string;

  constructor(dataDir: string) {
    this.rootDir = join(dataDir, 'party-emojis');
    mkdirSync(this.rootDir, { recursive: true });
  }

  private getFilePath(spaceId: string, emojiId: string): string | null {
    if (!SAFE_ID_RE.test(spaceId) || !isValidPartyEmojiId(emojiId)) return null;
    return join(this.rootDir, spaceId, `${emojiId}.webp`);
  }

  saveEmojiFile(spaceId: string, emojiId: string, buffer: Buffer): boolean {
    const filePath = this.getFilePath(spaceId, emojiId);
    if (!filePath) return false;
    mkdirSync(join(this.rootDir, spaceId), { recursive: true });
    writeFileSync(filePath, buffer, { mode: 0o600 });
    return true;
  }

  readEmojiFile(spaceId: string, emojiId: string): Buffer | null {
    const filePath = this.getFilePath(spaceId, emojiId);
    if (!filePath || !existsSync(filePath)) return null;
    try {
      return readFileSync(filePath);
    } catch {
      return null;
    }
  }

  deleteEmojiFile(spaceId: string, emojiId: string): void {
    const filePath = this.getFilePath(spaceId, emojiId);
    if (!filePath) return;
    try {
      if (existsSync(filePath)) unlinkSync(filePath);
    } catch {
      // ignore cleanup failures
    }
  }

  deleteSpaceEmojis(spaceId: string): void {
    if (!SAFE_ID_RE.test(spaceId)) return;
    const spaceDir = join(this.rootDir, spaceId);
    try {
      if (existsSync(spaceDir)) rmSync(spaceDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}
