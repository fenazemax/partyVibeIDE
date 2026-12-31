import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { TinyAsrAssetId, TinyAsrModelStatus } from '@partyvibe/shared';

interface TinyAsrAssetSpec {
  id: TinyAsrAssetId;
  fileName: string;
  label: string;
  sizeMb: number;
  url: string;
  gzipped: boolean;
}

export const TINYASR_ASSETS: readonly TinyAsrAssetSpec[] = [
  {
    id: 'wasm',
    fileName: 'tinyasr.wasm',
    label: 'TinyASR WASM движок',
    sizeMb: 1.6,
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/main/web/tinyasr.wasm',
    gzipped: false,
  },
  {
    id: 'vad',
    fileName: 'silero_vad.onnx',
    label: 'Silero VAD (детектор речи)',
    sizeMb: 1.9,
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/main/models/silero_vad.onnx.gz',
    gzipped: true,
  },
  {
    id: 'en-ru-uk',
    fileName: 'en-ru-uk.tzf',
    label: 'Пакет Русский + English + Українська',
    sizeMb: 33.4,
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/main/models/en-ru-uk.tzf.gz',
    gzipped: true,
  },
  {
    id: 'tinylid',
    fileName: 'tinylid.bin',
    label: 'TinyLID (автоопределение языка)',
    sizeMb: 3.9,
    url: 'https://raw.githubusercontent.com/dkaraush/tinyasr/main/models/tinylid.bin.gz',
    gzipped: true,
  },
] as const;

const ASSET_MAP = new Map<TinyAsrAssetId, TinyAsrAssetSpec>(
  TINYASR_ASSETS.map((a) => [a.id, a]),
);

export class VoiceSttManager {
  private readonly modelsDir: string;
  private readonly activeDownloads = new Map<TinyAsrAssetId, Promise<void>>();

  constructor(userDataDir: string) {
    this.modelsDir = join(userDataDir, 'stt-models');
    mkdirSync(this.modelsDir, { recursive: true });
  }

  getAssetPath(id: TinyAsrAssetId): string {
    const spec = ASSET_MAP.get(id);
    if (!spec) throw new Error(`Unknown TinyASR asset: ${id}`);
    return join(this.modelsDir, spec.fileName);
  }

  listAssets(): TinyAsrModelStatus[] {
    return TINYASR_ASSETS.map((spec) => ({
      id: spec.id,
      fileName: spec.fileName,
      label: spec.label,
      sizeMb: spec.sizeMb,
      installed: existsSync(join(this.modelsDir, spec.fileName)),
    }));
  }

  readAsset(id: TinyAsrAssetId): Uint8Array | null {
    const filePath = this.getAssetPath(id);
    if (!existsSync(filePath)) return null;
    const buf = readFileSync(filePath);
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  deleteAsset(id: TinyAsrAssetId): TinyAsrModelStatus[] {
    const filePath = this.getAssetPath(id);
    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath);
      } catch {
        // ignore
      }
    }
    return this.listAssets();
  }

  async downloadAsset(
    id: TinyAsrAssetId,
    onProgress?: (progress: number) => void,
  ): Promise<void> {
    const spec = ASSET_MAP.get(id);
    if (!spec) throw new Error(`Unknown TinyASR asset: ${id}`);
    const destPath = join(this.modelsDir, spec.fileName);
    if (existsSync(destPath)) {
      onProgress?.(1);
      return;
    }

    const existing = this.activeDownloads.get(id);
    if (existing) return existing;

    const promise = (async () => {
      mkdirSync(this.modelsDir, { recursive: true });
      const res = await fetch(spec.url);
      if (!res.ok) {
        throw new Error(`Не удалось скачать ${spec.fileName} (HTTP ${res.status})`);
      }

      const total = Number(res.headers.get('content-length') || 0);
      const chunks: Uint8Array[] = [];
      let received = 0;

      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            if (total > 0) {
              onProgress?.(Math.min(0.95, received / total));
            }
          }
        }
      } else {
        const arr = new Uint8Array(await res.arrayBuffer());
        chunks.push(arr);
        received = arr.byteLength;
      }

      const raw = Buffer.concat(chunks);
      const payload =
        spec.gzipped && raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b
          ? gunzipSync(raw)
          : raw;

      const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmpPath, payload);
      renameSync(tmpPath, destPath);
      onProgress?.(1);
    })();

    this.activeDownloads.set(id, promise);
    try {
      await promise;
    } finally {
      this.activeDownloads.delete(id);
    }
  }

  async downloadAssets(
    ids: TinyAsrAssetId[],
    onProgress?: (event: { assetId: TinyAsrAssetId; progress: number }) => void,
  ): Promise<TinyAsrModelStatus[]> {
    const unique = Array.from(new Set(ids));
    for (const id of unique) {
      await this.downloadAsset(id, (progress) => onProgress?.({ assetId: id, progress }));
    }
    return this.listAssets();
  }
}

export async function transcribeWithOpenAiCompatible(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  language?: string;
  audioBytes: Uint8Array;
  mimeType: string;
}): Promise<string> {
  const baseUrl = opts.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(baseUrl)) {
    throw new Error('Укажи корректный URL OpenAI-совместимого API (http:// или https://)');
  }
  const model = opts.model.trim() || 'whisper-large-v3-turbo';
  const apiKey = opts.apiKey.trim();
  const isLocalhost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(baseUrl);
  if (!apiKey && !isLocalhost) {
    throw new Error('Не задан API-ключ для облачного STT');
  }

  const ext = opts.mimeType.includes('wav')
    ? 'wav'
    : opts.mimeType.includes('ogg')
      ? 'ogg'
      : opts.mimeType.includes('mp4')
        ? 'm4a'
        : 'webm';
  const form = new FormData();
  const copy = new Uint8Array(opts.audioBytes.byteLength);
  copy.set(opts.audioBytes);
  form.append('file', new Blob([copy], { type: opts.mimeType || 'audio/webm' }), `audio.${ext}`);
  form.append('model', model);
  if (opts.language && opts.language.trim() && opts.language.trim() !== 'auto') {
    form.append('language', opts.language.trim());
  }

  const endpoint = baseUrl.endsWith('/audio/transcriptions')
    ? baseUrl
    : `${baseUrl}/audio/transcriptions`;

  const headers: Record<string, string> = {};
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form,
  });

  if (!res.ok) {
    const bodyText = (await res.text().catch(() => '')).slice(0, 300);
    throw new Error(`Ошибка STT API (HTTP ${res.status}): ${bodyText || res.statusText}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as { text?: unknown };
    return typeof json.text === 'string' ? json.text.trim() : '';
  }
  return (await res.text()).trim();
}
