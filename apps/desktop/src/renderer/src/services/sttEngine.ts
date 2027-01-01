import type { TinyAsrAssetId, TinyAsrLanguage } from '@partyvibe/shared';
import { decodeAudioToPcm16k } from './audioRecorder';

const TINYASR_WORKER_SOURCE = `
let ex = null;
let MEM = null;
let modelPtr = 0;
let lidPtr = 0;
let lidLangs = [];

const mem = () => new Uint8Array(MEM.buffer);
function readCstr(p) {
  if (!p) return '';
  const m = mem();
  let e = p;
  while (m[e]) e++;
  return new TextDecoder().decode(m.slice(p, e));
}
function putBytes(b) {
  const p = ex.tinyasr_alloc(b.length);
  mem().set(b, p);
  return [p, b.length];
}
function putCstr(s) {
  return putBytes(new TextEncoder().encode(s + '\\0'));
}
function freeBuf([p, n]) {
  ex.tinyasr_dealloc(p, n);
}
function withPcm(a, fn) {
  const p = ex.tinyasr_alloc(a.length * 4);
  new Float32Array(MEM.buffer, p, a.length).set(a);
  try {
    return fn(p);
  } finally {
    ex.tinyasr_dealloc(p, a.length * 4);
  }
}

onmessage = async (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'init') {
      const mod = new WebAssembly.Module(msg.wasm);
      ex = new WebAssembly.Instance(mod, { env: { now: () => performance.now() / 1000 } }).exports;
      MEM = ex.memory;
      const a = putBytes(new Uint8Array(msg.model));
      const v = putBytes(new Uint8Array(msg.vad));
      const err = ex.tinyasr_alloc(256);
      mem()[err] = 0;
      modelPtr = ex.tinyasr_load(a[0], a[1], v[0], v[1], err, 256);
      freeBuf(a);
      freeBuf(v);
      const errText = readCstr(err);
      ex.tinyasr_dealloc(err, 256);
      if (!modelPtr) throw new Error(errText || 'Не удалось загрузить модель TinyASR');

      if (msg.tinylid && ex.tinylid_load) {
        const b = new Uint8Array(msg.tinylid);
        const lp = ex.tinylid_alloc(b.length);
        mem().set(b, lp);
        lidPtr = ex.tinylid_load(lp, b.length);
        ex.tinylid_dealloc(lp, b.length);
        if (lidPtr) {
          const n = ex.tinylid_num_languages(lidPtr);
          lidLangs = [];
          for (let i = 0; i < n; i++) lidLangs.push(readCstr(ex.tinylid_language(lidPtr, i)));
        }
      }
      postMessage({ type: 'ready', id: msg.id });
    } else if (msg.type === 'transcribe') {
      const pcm = msg.pcm;
      let lang = msg.lang;
      if (lang === 'auto') {
        lang = 'ru';
        if (lidPtr && lidLangs.length > 0) {
          const slice = pcm.length > 16000 * 15 ? pcm.subarray(0, 16000 * 15) : pcm;
          const a = ex.tinylid_alloc(slice.length * 4);
          const o = ex.tinylid_alloc(lidLangs.length * 4);
          new Float32Array(MEM.buffer, a, slice.length).set(slice);
          const rc = ex.tinylid_predict(lidPtr, a, slice.length, 16000, 0, o);
          const probs = new Float32Array(MEM.buffer, o, lidLangs.length).slice();
          ex.tinylid_dealloc(a, slice.length * 4);
          ex.tinylid_dealloc(o, lidLangs.length * 4);
          if (rc === 0) {
            const supported = ['ru', 'en', 'uk'];
            let bestLang = 'ru';
            let bestProb = 0;
            for (const code of supported) {
              const idx = lidLangs.indexOf(code);
              if (idx >= 0 && probs[idx] > bestProb) {
                bestProb = probs[idx];
                bestLang = code;
              }
            }
            if (bestProb >= 0.35) lang = bestLang;
          }
        }
      }

      const l = putCstr(lang);
      const err = ex.tinyasr_alloc(512);
      mem()[err] = 0;
      const f = ex.tinyasr_file_new(modelPtr, l[0], 1, err, 512);
      const errText = readCstr(err);
      freeBuf(l);
      ex.tinyasr_dealloc(err, 512);
      if (!f) throw new Error(errText || 'Не удалось запустить TinyASR');

      const parts = [];
      const drain = () => {
        for (let r; (r = ex.tinyasr_file_next(f)); ) {
          const raw = readCstr(r);
          if (!raw) continue;
          try {
            const words = JSON.parse(raw);
            if (Array.isArray(words)) {
              for (const w of words) {
                if (w && typeof w.text === 'string') parts.push(w.text);
                else if (typeof w === 'string') parts.push(w);
              }
            }
          } catch {
            parts.push(raw);
          }
        }
      };

      for (let off = 0; off < pcm.length; off += 80000) {
        const ch = pcm.subarray(off, Math.min(off + 80000, pcm.length));
        withPcm(ch, (p) => ex.tinyasr_file_push(f, p, ch.length));
        drain();
      }
      ex.tinyasr_file_finish(f);
      drain();
      ex.tinyasr_file_free(f);

      const text = parts.join(' ').replace(/\\s+([.,!?;:])/g, '$1').replace(/\\s+/g, ' ').trim();
      postMessage({ type: 'result', id: msg.id, text, lang });
    }
  } catch {
    postMessage({ type: 'error', id: msg.id, error: 'Ошибка распознавания речи TinyASR' });
  }
};
`;

let workerInstance: Worker | null = null;
let workerReadyPromise: Promise<Worker> | null = null;
let workerHasLid = false;
let reqSeq = 1;

function callWorker<T>(worker: Worker, payload: Record<string, unknown>, transfers: Transferable[] = []): Promise<T> {
  const id = reqSeq++;
  return new Promise<T>((resolve, reject) => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.data?.id !== id) return;
      cleanup();
      if (ev.data.type === 'error') {
        reject(new Error(ev.data.error || 'TinyASR worker error'));
      } else {
        resolve(ev.data as T);
      }
    };
    const onError = (ev: ErrorEvent) => {
      cleanup();
      reject(new Error(ev.message || 'TinyASR worker crashed'));
    };
    const cleanup = () => {
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
    };
    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    worker.postMessage({ ...payload, id }, transfers);
  });
}

export function disposeTinyAsrWorker(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  workerReadyPromise = null;
  workerHasLid = false;
}

async function ensureTinyAsrWorker(
  needLid: boolean,
  onStatus?: (status: string) => void,
): Promise<Worker> {
  if (workerReadyPromise && (!needLid || workerHasLid)) {
    return workerReadyPromise;
  }

  const requiredAssets: TinyAsrAssetId[] = needLid
    ? ['wasm', 'vad', 'en-ru-uk', 'tinylid']
    : ['wasm', 'vad', 'en-ru-uk'];

  const currentAssets = await window.partyvibe.sttListAssets();
  const missing = requiredAssets.filter(
    (id) => !currentAssets.find((a) => a.id === id)?.installed,
  );

  if (missing.length > 0) {
    onStatus?.('Загрузка локальной модели TinyASR…');
    const unsub = window.partyvibe.onSttDownloadProgress((ev) => {
      const pct = Math.round(ev.progress * 100);
      onStatus?.(`Загрузка ${ev.assetId}… ${pct}%`);
    });
    try {
      await window.partyvibe.sttDownloadAssets(missing);
    } finally {
      unsub();
    }
  }

  if (workerInstance && needLid && !workerHasLid) {
    disposeTinyAsrWorker();
  }

  const initPromise = (async () => {
    onStatus?.('Инициализация TinyASR…');
    const [wasm, vad, model, tinylid] = await Promise.all([
      window.partyvibe.sttReadAsset('wasm'),
      window.partyvibe.sttReadAsset('vad'),
      window.partyvibe.sttReadAsset('en-ru-uk'),
      needLid ? window.partyvibe.sttReadAsset('tinylid') : Promise.resolve(null),
    ]);

    if (!wasm || !vad || !model) {
      throw new Error('Локальные файлы TinyASR не найдены. Скачай модель в настройках.');
    }

    const blobUrl = URL.createObjectURL(
      new Blob([TINYASR_WORKER_SOURCE], { type: 'text/javascript' }),
    );
    const worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);

    const wasmBuf = wasm.slice().buffer;
    const vadBuf = vad.slice().buffer;
    const modelBuf = model.slice().buffer;
    const lidBuf = tinylid ? tinylid.slice().buffer : null;

    const transfers: Transferable[] = [wasmBuf, vadBuf, modelBuf];
    if (lidBuf) transfers.push(lidBuf);

    await callWorker(
      worker,
      { type: 'init', wasm: wasmBuf, vad: vadBuf, model: modelBuf, tinylid: lidBuf },
      transfers,
    );

    workerInstance = worker;
    workerHasLid = Boolean(lidBuf);
    return worker;
  })();

  workerReadyPromise = initPromise;
  try {
    return await initPromise;
  } catch (err) {
    workerReadyPromise = null;
    throw err;
  }
}

export async function transcribeAudio(
  bytes: Uint8Array,
  mimeType: string,
  onStatus?: (status: string) => void,
): Promise<string> {
  const settings = await window.partyvibe.sttGetSettings();

  if (settings.provider === 'openai_compatible') {
    onStatus?.('Расшифровка через API…');
    const res = await window.partyvibe.sttTranscribeCloud({
      audioBytes: bytes,
      mimeType,
      language: settings.cloudLanguage,
    });
    return res.text.trim();
  }

  const lang: TinyAsrLanguage = settings.tinyAsrLanguage || 'auto';
  const worker = await ensureTinyAsrWorker(lang === 'auto', onStatus);

  onStatus?.('Расшифровка речи…');
  const pcm = await decodeAudioToPcm16k(bytes);
  const res = await callWorker<{ text: string; lang: string }>(
    worker,
    { type: 'transcribe', pcm, lang },
    [pcm.buffer],
  );
  return res.text.trim();
}
