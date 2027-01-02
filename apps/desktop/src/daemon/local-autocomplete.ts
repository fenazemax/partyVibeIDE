import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { cpus } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import {
  redactSecrets,
  sensitivePrompt,
  type AutocompleteDownloadProgressEvent,
  type AutocompleteHistoryMessage,
  type AutocompleteModelId,
  type AutocompleteModelStatus,
  type AutocompleteRequest,
  type AutocompleteResult,
  type AutocompleteRuntimeState,
  type AutocompleteRuntimeStatus,
  type AutocompleteSettings,
} from '@partyvibe/shared';

const execFileAsync = promisify(execFile);

export interface AutocompleteModelSpec {
  id: AutocompleteModelId;
  label: string;
  description: string;
  fileName: string;
  sizeMb: number;
  url: string;
  disableThinking: boolean;
}

export const AUTOCOMPLETE_MODELS: readonly AutocompleteModelSpec[] = [
  {
    id: 'qwen3.5-0.8b',
    label: 'Qwen3.5-0.8B',
    description: 'По умолчанию · быстрая и свежая, отличный RU + EN и dev-контекст',
    fileName: 'Qwen3.5-0.8B-Q4_K_M.gguf',
    sizeMb: 508,
    url: 'https://huggingface.co/unsloth/Qwen3.5-0.8B-GGUF/resolve/main/Qwen3.5-0.8B-Q4_K_M.gguf',
    disableThinking: true,
  },
  {
    id: 'qwen3-0.6b',
    label: 'Qwen3-0.6B',
    description: 'Ультралёгкая · минимум RAM, максимальная скорость на CPU',
    fileName: 'Qwen3-0.6B-Q4_K_M.gguf',
    sizeMb: 378,
    url: 'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/main/Qwen3-0.6B-Q4_K_M.gguf',
    disableThinking: true,
  },
  {
    id: 'lfm2.5-1.2b',
    label: 'LFM2.5-1.2B',
    description: 'Liquid AI hybrid · быстрый decode на CPU и стабильный контекст',
    fileName: 'LFM2.5-1.2B-Instruct-Q4_K_M.gguf',
    sizeMb: 697,
    url: 'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/main/LFM2.5-1.2B-Instruct-Q4_K_M.gguf',
    disableThinking: false,
  },
  {
    id: 'qwen3.5-2b',
    label: 'Qwen3.5-2B',
    description: 'Повышенное качество · лучше для Apple Silicon и мощных CPU',
    fileName: 'Qwen3.5-2B-Q4_K_M.gguf',
    sizeMb: 1222,
    url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
    disableThinking: true,
  },
] as const;

const MODEL_MAP = new Map<AutocompleteModelId, AutocompleteModelSpec>(
  AUTOCOMPLETE_MODELS.map((m) => [m.id, m]),
);

const LOCALHOST_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const MAX_HISTORY_MESSAGES = 6;
const MAX_HISTORY_MSG_CHARS = 420;
const MAX_SUGGESTION_CHARS = 180;

const LLAMA_REPO = 'ggml-org/llama.cpp';
const LLAMA_RELEASES_LATEST_URL = `https://github.com/${LLAMA_REPO}/releases/latest`;
const LLAMA_RELEASES_API_URL = `https://api.github.com/repos/${LLAMA_REPO}/releases?per_page=20`;
const LLAMA_BUILD_TAG_RE = /^b\d+$/;
const LLAMA_SAFE_TAG_RE = /^[A-Za-z0-9._-]+$/;

export interface LlamaRuntimeAssetCandidate {
  tag: string;
  assetName: string;
  url: string;
}

export function getLlamaRuntimeAssetNames(
  tag: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string[] {
  if (platform === 'win32') {
    return [`llama-${tag}-bin-win-cpu-x64.zip`];
  }
  if (platform === 'darwin') {
    const macArch = arch === 'arm64' ? 'arm64' : 'x64';
    return [
      `llama-${tag}-bin-macos-${macArch}.tar.gz`,
      `llama-${tag}-bin-macos-${macArch}.zip`,
    ];
  }
  return [`llama-${tag}-bin-ubuntu-x64.tar.gz`, `llama-${tag}-bin-ubuntu-x64.zip`];
}

export function parseLlamaNightlyTag(rawText: string): string | null {
  const firstLine = rawText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine || !LLAMA_SAFE_TAG_RE.test(firstLine)) return null;
  return firstLine;
}

export function selectLlamaReleaseCandidates(
  releases: unknown,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): LlamaRuntimeAssetCandidate[] {
  if (!Array.isArray(releases)) return [];
  const out: LlamaRuntimeAssetCandidate[] = [];
  const seen = new Set<string>();
  for (const release of releases) {
    if (!release || typeof release !== 'object') continue;
    const record = release as Record<string, unknown>;
    if (record.draft === true) continue;
    const tag = typeof record.tag_name === 'string' ? record.tag_name.trim() : '';
    if (!tag || !LLAMA_SAFE_TAG_RE.test(tag)) continue;
    const assets = Array.isArray(record.assets) ? record.assets : [];
    const assetNames = new Set(
      assets
        .map((item) =>
          item && typeof item === 'object' && typeof (item as Record<string, unknown>).name === 'string'
            ? String((item as Record<string, unknown>).name)
            : '',
        )
        .filter(Boolean),
    );
    for (const assetName of getLlamaRuntimeAssetNames(tag, platform, arch)) {
      if (!assetNames.has(assetName)) continue;
      const key = `${tag}/${assetName}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        tag,
        assetName,
        url: `https://github.com/${LLAMA_REPO}/releases/download/${tag}/${assetName}`,
      });
    }
  }
  return out;
}

export function isLocalhostUrl(rawUrl: string): boolean {
  return LOCALHOST_URL_RE.test(rawUrl.trim());
}

export function normalizeChatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!isLocalhostUrl(trimmed)) {
    throw new Error('Разрешены только локальные адреса (http://127.0.0.1 или http://localhost)');
  }
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  if (trimmed.endsWith('/v1')) return `${trimmed}/chat/completions`;
  return `${trimmed}/v1/chat/completions`;
}

export function sanitizeAutocompleteHistory(
  history: AutocompleteHistoryMessage[],
): AutocompleteHistoryMessage[] {
  const recent = history.slice(-MAX_HISTORY_MESSAGES);
  const out: AutocompleteHistoryMessage[] = [];
  for (const item of recent) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant')) continue;
    const raw = typeof item.text === 'string' ? item.text.trim() : '';
    if (!raw) continue;
    const redacted = redactSecrets(raw).replace(/\s+/g, ' ').trim();
    if (!redacted) continue;
    out.push({
      role: item.role,
      text:
        redacted.length > MAX_HISTORY_MSG_CHARS
          ? `${redacted.slice(0, MAX_HISTORY_MSG_CHARS - 1)}…`
          : redacted,
    });
  }
  return out;
}

export interface ChatCompletionMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function buildAutocompleteMessages(
  req: AutocompleteRequest,
  opts?: { disableThinking?: boolean },
): ChatCompletionMessage[] {
  const history = sanitizeAutocompleteHistory(req.history);
  const noThinkSuffix = opts?.disableThinking ? '\n/no_think' : '';
  const historyBlock = history.length
    ? history
        .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
        .join('\n')
    : '(no previous messages)';

  const contextMeta = [
    req.projectName ? `Project: ${redactSecrets(req.projectName)}` : '',
    req.agentName ? `Coding agent: ${req.agentName}` : '',
  ]
    .filter(Boolean)
    .join(' | ');

  if (req.mode === 'next_reply') {
    return [
      {
        role: 'system',
        content:
          'You predict the single most likely short next prompt the developer will send to their coding agent right after the assistant reply. ' +
          'Write in the exact same language as the recent conversation (Russian or English). ' +
          'Return ONLY the suggested prompt text (5-18 words), no quotes, no prefixes, no explanations, no markdown.' +
          noThinkSuffix,
      },
      {
        role: 'user',
        content:
          `${contextMeta ? `${contextMeta}\n` : ''}Recent conversation:\n${historyBlock}\n\nNext user prompt:`,
      },
    ];
  }

  return [
    {
      role: 'system',
      content:
        'You are an inline prompt autocomplete engine inside a developer coding chat. ' +
        'Continue the user partial prompt naturally in the exact same language (Russian or English). ' +
        'Return ONLY the continuation suffix that directly follows the user input. ' +
        'Do NOT repeat the user input. Keep it concise (3-16 words), single line, no quotes, no explanations.' +
        noThinkSuffix,
    },
    {
      role: 'user',
      content:
        `${contextMeta ? `${contextMeta}\n` : ''}Recent conversation:\n${historyBlock}\n\nUser input so far:\n${req.prefix}\n\nContinuation only:`,
    },
  ];
}

export function cleanAutocompleteSuggestion(
  raw: string,
  mode: 'inline' | 'next_reply',
  prefix: string,
): string {
  if (!raw) return '';
  let text = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```[a-z]*\n?/gi, '').replace(/```/g, ''));

  const firstLine = text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .find((line) => line.trim().length > 0);
  if (!firstLine) return '';
  text = firstLine;

  // Strip common chatter labels
  text = text.replace(/^(?:User|Assistant|Next prompt|Continuation|Ответ|Промпт|Продолжение)\s*:\s*/i, '');

  // Strip wrapping quotes
  const trimmed = text.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith('«') && trimmed.endsWith('»') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    text = trimmed.slice(1, -1);
  }

  if (mode === 'inline') {
    const cleanPrefix = prefix;
    const trimmedPrefix = cleanPrefix.trim();
    const candidateTrimmed = text.trimStart();
    if (trimmedPrefix && candidateTrimmed.toLowerCase().startsWith(trimmedPrefix.toLowerCase())) {
      text = candidateTrimmed.slice(trimmedPrefix.length);
    } else if (cleanPrefix && text.toLowerCase().startsWith(cleanPrefix.toLowerCase())) {
      text = text.slice(cleanPrefix.length);
    }

    // If prefix ends with whitespace, strip leading whitespace from continuation
    if (/\s$/.test(cleanPrefix)) {
      text = text.replace(/^\s+/, '');
    } else if (
      text.length > 0 &&
      !/^[\s.,!?;:)\]}\-/]/.test(text) &&
      /[A-Za-zА-Яа-яЁё0-9]$/.test(cleanPrefix)
    ) {
      // Keep as-is if it continues a word or add space? Only preserve leading space if model produced one.
      // Do not force space because the user may be mid-word (e.g. "добав" -> "ить тесты").
    }
    text = text.replace(/\s+$/g, '');
  } else {
    text = text.trim();
  }

  if (!text.trim()) return '';
  if (text.length > MAX_SUGGESTION_CHARS) {
    text = text.slice(0, MAX_SUGGESTION_CHARS).replace(/\s+\S*$/, '').trimEnd();
  }

  if (sensitivePrompt(text)) return '';
  const redacted = redactSecrets(text);
  if (redacted !== text) return '';
  return text;
}

function findFileRecursive(rootDir: string, fileName: string): string | null {
  if (!existsSync(rootDir)) return null;
  const entries = readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === fileName.toLowerCase()) {
      return full;
    }
    if (entry.isDirectory()) {
      const nested = findFileRecursive(full, fileName);
      if (nested) return nested;
    }
  }
  return null;
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to allocate localhost port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export interface LocalAutocompleteManagerOptions {
  fetchImpl?: typeof fetch;
  spawnImpl?: typeof spawn;
  idleMsOverride?: number;
  platform?: NodeJS.Platform;
  arch?: string;
  onStatusChange?: (status: AutocompleteRuntimeStatus) => void;
}

export class LocalAutocompleteManager {
  private readonly baseDir: string;
  private readonly modelsDir: string;
  private readonly runtimeDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly spawnImpl: typeof spawn;
  private readonly idleMsOverride?: number;
  private readonly platform: NodeJS.Platform;
  private readonly arch: string;
  private readonly onStatusChange?: (status: AutocompleteRuntimeStatus) => void;

  private readonly activeDownloads = new Map<'runtime' | AutocompleteModelId, Promise<void>>();
  private serverProc: ChildProcess | null = null;
  private serverPort: number | null = null;
  private loadedModelId: AutocompleteModelId | null = null;
  private runtimeState: AutocompleteRuntimeState = 'unloaded';
  private lastError: string | undefined;
  private lastLatencyMs: number | undefined;
  private lastEngine: AutocompleteSettings['engine'] = 'managed_llama';
  private startPromise: Promise<number> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeAbort: { requestId: string; controller: AbortController } | null = null;

  constructor(userDataDir: string, opts?: LocalAutocompleteManagerOptions) {
    this.baseDir = join(userDataDir, 'autocomplete-models');
    this.modelsDir = join(this.baseDir, 'gguf');
    this.runtimeDir = join(this.baseDir, 'runtime');
    mkdirSync(this.modelsDir, { recursive: true });
    mkdirSync(this.runtimeDir, { recursive: true });
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    this.spawnImpl = opts?.spawnImpl ?? spawn;
    this.idleMsOverride = opts?.idleMsOverride;
    this.platform = opts?.platform ?? process.platform;
    this.arch = opts?.arch ?? process.arch;
    this.onStatusChange = opts?.onStatusChange;
  }

  getModelPath(id: AutocompleteModelId): string {
    const spec = MODEL_MAP.get(id);
    if (!spec) throw new Error(`Unknown autocomplete model: ${id}`);
    return join(this.modelsDir, spec.fileName);
  }

  getRuntimeBinaryPath(): string | null {
    const targetName = this.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
    return findFileRecursive(this.runtimeDir, targetName);
  }

  listModels(): AutocompleteModelStatus[] {
    return AUTOCOMPLETE_MODELS.map((spec) => ({
      id: spec.id,
      label: spec.label,
      description: spec.description,
      fileName: spec.fileName,
      sizeMb: spec.sizeMb,
      installed: existsSync(join(this.modelsDir, spec.fileName)),
    }));
  }

  getStatus(settings?: AutocompleteSettings): AutocompleteRuntimeStatus {
    const engine = settings?.engine ?? this.lastEngine;
    this.lastEngine = engine;
    return {
      state: this.runtimeState,
      engine,
      runtimeInstalled: this.getRuntimeBinaryPath() !== null,
      activeModelId: this.loadedModelId,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(typeof this.lastLatencyMs === 'number' ? { lastLatencyMs: this.lastLatencyMs } : {}),
    };
  }

  private emitStatus() {
    this.onStatusChange?.(this.getStatus());
  }

  private clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdleUnload(settings: AutocompleteSettings) {
    this.clearIdleTimer();
    const ms = this.idleMsOverride ?? settings.idleUnloadMinutes * 60_000;
    this.idleTimer = setTimeout(() => {
      this.unload();
    }, ms);
    if (typeof this.idleTimer.unref === 'function') {
      this.idleTimer.unref();
    }
  }

  cancel(requestId?: string) {
    if (!this.activeAbort) return;
    if (!requestId || this.activeAbort.requestId === requestId) {
      this.activeAbort.controller.abort();
      this.activeAbort = null;
    }
  }

  unload(): AutocompleteRuntimeStatus {
    this.clearIdleTimer();
    this.cancel();
    const proc = this.serverProc;
    this.serverProc = null;
    this.serverPort = null;
    this.loadedModelId = null;
    this.startPromise = null;
    if (proc && !proc.killed) {
      try {
        proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!proc.killed) {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
        }
      }, 1500).unref();
    }
    this.runtimeState = 'unloaded';
    this.emitStatus();
    return this.getStatus();
  }

  deleteModel(id: AutocompleteModelId): AutocompleteModelStatus[] {
    if (this.loadedModelId === id) {
      this.unload();
    }
    const filePath = this.getModelPath(id);
    if (existsSync(filePath)) {
      try {
        unlinkSync(filePath);
      } catch {
        // ignore
      }
    }
    return this.listModels();
  }

  private async streamToFile(
    url: string,
    destPath: string,
    onProgress?: (progress: number) => void,
    errorLabel?: string,
  ): Promise<void> {
    const res = await this.fetchImpl(url, { redirect: 'follow' });
    if (!res.ok) {
      throw new Error(
        errorLabel
          ? `Не удалось скачать ${errorLabel} (HTTP ${res.status})`
          : `Ошибка загрузки (HTTP ${res.status})`,
      );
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

    const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmpPath, Buffer.concat(chunks));
    renameSync(tmpPath, destPath);
    onProgress?.(1);
  }

  async downloadModel(
    id: AutocompleteModelId,
    onProgress?: (ev: AutocompleteDownloadProgressEvent) => void,
  ): Promise<AutocompleteModelStatus[]> {
    const spec = MODEL_MAP.get(id);
    if (!spec) throw new Error(`Unknown autocomplete model: ${id}`);
    const destPath = this.getModelPath(id);
    if (existsSync(destPath)) {
      onProgress?.({ target: id, progress: 1 });
      return this.listModels();
    }

    const existing = this.activeDownloads.get(id);
    if (existing) {
      await existing;
      return this.listModels();
    }

    const promise = (async () => {
      mkdirSync(this.modelsDir, { recursive: true });
      await this.streamToFile(
        spec.url,
        destPath,
        (progress) => {
          onProgress?.({ target: id, progress });
        },
        `модель ${spec.label}: ${spec.fileName}`,
      );
    })();

    this.activeDownloads.set(id, promise);
    try {
      await promise;
    } finally {
      this.activeDownloads.delete(id);
    }
    return this.listModels();
  }

  private async resolvePrimaryLlamaBuildTag(): Promise<string | null> {
    try {
      const res = await this.fetchImpl(LLAMA_RELEASES_LATEST_URL, {
        redirect: 'follow',
      });
      const match = /\/releases\/tag\/([^/?#]+)/.exec(res.url || '');
      const latestTag = match?.[1]?.trim();
      if (!latestTag || !LLAMA_SAFE_TAG_RE.test(latestTag)) return null;
      if (LLAMA_BUILD_TAG_RE.test(latestTag)) return latestTag;

      // Versioned releases (e.g. v1.3.0) contain nightly-tag.txt pointing to the actual bNNNNN build release.
      const nightlyUrl = `https://github.com/${LLAMA_REPO}/releases/download/${latestTag}/nightly-tag.txt`;
      const nightlyRes = await this.fetchImpl(nightlyUrl, { redirect: 'follow' });
      if (nightlyRes.ok) {
        const nightlyTag = parseLlamaNightlyTag(await nightlyRes.text());
        if (nightlyTag) return nightlyTag;
      }
      return null;
    } catch {
      return null;
    }
  }

  private async fetchLlamaReleaseApiCandidates(): Promise<{
    candidates: LlamaRuntimeAssetCandidate[];
    error: Error | null;
  }> {
    try {
      const res = await this.fetchImpl(LLAMA_RELEASES_API_URL, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'PartyVibeIDE',
        },
        redirect: 'follow',
      });
      if (!res.ok) {
        return {
          candidates: [],
          error: new Error(`Не удалось получить список релизов llama.cpp (HTTP ${res.status})`),
        };
      }
      const data: unknown = await res.json();
      return {
        candidates: selectLlamaReleaseCandidates(data, this.platform, this.arch),
        error: null,
      };
    } catch (err) {
      return {
        candidates: [],
        error: err instanceof Error ? err : new Error('Не удалось получить список релизов llama.cpp'),
      };
    }
  }

  async ensureRuntimeDownloaded(
    onProgress?: (ev: AutocompleteDownloadProgressEvent) => void,
  ): Promise<string> {
    const existingBin = this.getRuntimeBinaryPath();
    if (existingBin) {
      onProgress?.({ target: 'runtime', progress: 1 });
      return existingBin;
    }

    const inFlight = this.activeDownloads.get('runtime');
    if (inFlight) {
      await inFlight;
      const resolved = this.getRuntimeBinaryPath();
      if (!resolved) throw new Error('llama-server не найден после загрузки');
      return resolved;
    }

    const promise = (async () => {
      mkdirSync(this.runtimeDir, { recursive: true });

      const triedKeys = new Set<string>();
      let downloadedArchive: string | null = null;
      let lastErr: unknown = null;

      const tryCandidates = async (
        candidates: LlamaRuntimeAssetCandidate[],
      ): Promise<string | null> => {
        for (const candidate of candidates) {
          const key = `${candidate.tag}/${candidate.assetName}`;
          if (triedKeys.has(key)) continue;
          triedKeys.add(key);
          const archivePath = join(this.baseDir, candidate.assetName);
          try {
            await this.streamToFile(
              candidate.url,
              archivePath,
              (progress) => {
                onProgress?.({ target: 'runtime', progress: Math.min(0.9, progress * 0.9) });
              },
              `движок llama.cpp: ${candidate.assetName}`,
            );
            return archivePath;
          } catch (err) {
            lastErr = err;
            if (existsSync(archivePath)) {
              try {
                unlinkSync(archivePath);
              } catch {
                // ignore
              }
            }
          }
        }
        return null;
      };

      const primaryTag = await this.resolvePrimaryLlamaBuildTag();
      if (primaryTag) {
        const primaryCandidates: LlamaRuntimeAssetCandidate[] = getLlamaRuntimeAssetNames(
          primaryTag,
          this.platform,
          this.arch,
        ).map((assetName) => ({
          tag: primaryTag,
          assetName,
          url: `https://github.com/${LLAMA_REPO}/releases/download/${primaryTag}/${assetName}`,
        }));
        downloadedArchive = await tryCandidates(primaryCandidates);
      }

      if (!downloadedArchive) {
        const { candidates: apiCandidates, error: apiErr } =
          await this.fetchLlamaReleaseApiCandidates();
        if (apiCandidates.length > 0) {
          downloadedArchive = await tryCandidates(apiCandidates);
        } else if (!lastErr && apiErr) {
          lastErr = apiErr;
        }
      }

      if (!downloadedArchive) {
        const isIntelMac = this.platform === 'darwin' && this.arch !== 'arm64';
        if (isIntelMac) {
          const prefix =
            lastErr instanceof Error
              ? `${lastErr.message}. `
              : 'Не удалось скачать движок llama.cpp: ';
          throw new Error(
            `${prefix}Готовые сборки llama.cpp для macOS Intel (x64) недоступны в последних релизах — используй внешний localhost-сервер (Ollama / LM Studio).`,
          );
        }
        throw lastErr instanceof Error
          ? lastErr
          : new Error(
              'Не удалось скачать движок llama.cpp: подходящий архив для текущей платформы не найден в последних релизах',
            );
      }

      const stageDir = join(this.baseDir, `runtime-stage-${Date.now()}`);
      mkdirSync(stageDir, { recursive: true });
      try {
        try {
          // Run tar from the archive directory with relative paths so GNU tar on Windows
          // does not treat the drive letter as a remote host.
          const archiveDir = dirname(downloadedArchive);
          await execFileAsync(
            'tar',
            ['-xf', basename(downloadedArchive), '-C', basename(stageDir)],
            { cwd: archiveDir },
          );
        } catch (tarErr) {
          if (process.platform === 'win32' && downloadedArchive.endsWith('.zip')) {
            await execFileAsync('powershell.exe', [
              '-NoProfile',
              '-Command',
              `Expand-Archive -LiteralPath '${downloadedArchive.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`,
            ]);
          } else {
            throw tarErr;
          }
        }

        rmSync(this.runtimeDir, { recursive: true, force: true });
        renameSync(stageDir, this.runtimeDir);
      } finally {
        if (existsSync(downloadedArchive)) {
          try {
            unlinkSync(downloadedArchive);
          } catch {
            // ignore
          }
        }
        if (existsSync(stageDir)) {
          rmSync(stageDir, { recursive: true, force: true });
        }
      }

      const binPath = this.getRuntimeBinaryPath();
      if (!binPath) {
        throw new Error('Архив llama.cpp не содержит бинарник llama-server');
      }
      if (process.platform !== 'win32') {
        try {
          chmodSync(binPath, 0o755);
        } catch {
          // ignore
        }
      }
      onProgress?.({ target: 'runtime', progress: 1 });
    })();

    this.activeDownloads.set('runtime', promise);
    try {
      await promise;
    } finally {
      this.activeDownloads.delete('runtime');
    }

    const binPath = this.getRuntimeBinaryPath();
    if (!binPath) throw new Error('llama-server не найден после распаковки');
    this.emitStatus();
    return binPath;
  }

  private async ensureManagedServer(settings: AutocompleteSettings): Promise<number> {
    if (
      this.serverProc &&
      !this.serverProc.killed &&
      this.serverPort &&
      this.loadedModelId === settings.modelId &&
      this.runtimeState === 'ready'
    ) {
      return this.serverPort;
    }

    if (this.startPromise && this.loadedModelId === settings.modelId) {
      return this.startPromise;
    }

    this.unload();

    const binPath = this.getRuntimeBinaryPath();
    if (!binPath) {
      throw new Error('Движок llama.cpp ещё не скачан — загрузи модель в Настройках → Автокомплит');
    }
    const modelPath = this.getModelPath(settings.modelId);
    if (!existsSync(modelPath)) {
      throw new Error(`Модель ${settings.modelId} не скачана`);
    }

    this.runtimeState = 'starting';
    this.loadedModelId = settings.modelId;
    this.lastError = undefined;
    this.lastEngine = 'managed_llama';
    this.emitStatus();

    const startTask = (async () => {
      const port = await pickFreePort();
      const threads = Math.max(2, Math.min(8, Math.floor(cpus().length / 2) || 2));
      const args = [
        '--model',
        modelPath,
        '--host',
        '127.0.0.1',
        '--port',
        String(port),
        '--ctx-size',
        '2048',
        '--threads',
        String(threads),
        '--parallel',
        '1',
        '--no-webui',
      ];

      const proc = this.spawnImpl(binPath, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      this.serverProc = proc;
      this.serverPort = port;

      let stderrTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });

      let exitedEarly: string | null = null;
      proc.once('exit', (code, signal) => {
        exitedEarly = `llama-server завершился (code=${code ?? 'null'}, signal=${signal ?? 'none'})`;
        if (this.serverProc === proc) {
          this.serverProc = null;
          this.serverPort = null;
          this.loadedModelId = null;
          this.clearIdleTimer();
          this.runtimeState = 'unloaded';
          this.emitStatus();
        }
      });

      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (exitedEarly) {
          throw new Error(stderrTail.trim() ? `${exitedEarly}: ${stderrTail.trim()}` : exitedEarly);
        }
        try {
          const healthRes = await this.fetchImpl(`http://127.0.0.1:${port}/health`);
          if (healthRes.ok) {
            this.runtimeState = 'ready';
            this.lastError = undefined;
            this.emitStatus();
            return port;
          }
        } catch {
          // still starting
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      this.unload();
      throw new Error('Таймаут запуска локального сервера llama.cpp');
    })();

    this.startPromise = startTask;
    try {
      return await startTask;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.runtimeState = 'error';
      this.emitStatus();
      throw err;
    } finally {
      if (this.startPromise === startTask) {
        this.startPromise = null;
      }
    }
  }

  async complete(
    settings: AutocompleteSettings,
    req: AutocompleteRequest,
  ): Promise<AutocompleteResult> {
    this.lastEngine = settings.engine;

    if (!settings.enabled) {
      return { requestId: req.requestId, suggestion: '', latencyMs: 0 };
    }
    if (req.mode === 'inline' && !settings.inlineEnabled) {
      return { requestId: req.requestId, suggestion: '', latencyMs: 0 };
    }
    if (req.mode === 'next_reply' && !settings.postResponseEnabled) {
      return { requestId: req.requestId, suggestion: '', latencyMs: 0 };
    }
    if (req.mode === 'inline' && (!req.prefix.trim() || sensitivePrompt(req.prefix))) {
      return { requestId: req.requestId, suggestion: '', latencyMs: 0 };
    }

    // Cancel any previous in-flight completion request
    this.cancel();
    const controller = new AbortController();
    this.activeAbort = { requestId: req.requestId, controller };

    const startedAt = Date.now();
    try {
      let endpoint: string;
      let modelName: string;
      let disableThinking = true;

      if (settings.engine === 'managed_llama') {
        const port = await this.ensureManagedServer(settings);
        endpoint = `http://127.0.0.1:${port}/v1/chat/completions`;
        const spec = MODEL_MAP.get(settings.modelId);
        modelName = spec?.fileName ?? settings.modelId;
        disableThinking = spec?.disableThinking ?? true;
        this.scheduleIdleUnload(settings);
      } else {
        endpoint = normalizeChatCompletionsUrl(settings.externalBaseUrl);
        modelName = settings.externalModel.trim() || 'qwen3:0.6b';
        disableThinking = /qwen3/i.test(modelName);
      }

      const messages = buildAutocompleteMessages(req, { disableThinking });
      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: modelName,
          messages,
          max_tokens: req.mode === 'next_reply' ? 40 : 32,
          temperature: req.mode === 'next_reply' ? 0.35 : 0.2,
          top_p: 0.9,
          stream: false,
          stop: ['\n\n', '\r\n\r\n'],
        }),
      });

      if (!res.ok) {
        const bodyText = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`Локальный автокомплит HTTP ${res.status}: ${bodyText || res.statusText}`);
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string }; text?: string }>;
      };
      const rawContent =
        json.choices?.[0]?.message?.content ?? json.choices?.[0]?.text ?? '';
      const suggestion = cleanAutocompleteSuggestion(rawContent, req.mode, req.prefix);
      const latencyMs = Date.now() - startedAt;
      this.lastLatencyMs = latencyMs;
      this.lastError = undefined;
      if (settings.engine === 'external_localhost') {
        this.runtimeState = 'ready';
      }
      this.emitStatus();
      return { requestId: req.requestId, suggestion, latencyMs };
    } catch (err) {
      if (controller.signal.aborted) {
        return {
          requestId: req.requestId,
          suggestion: '',
          latencyMs: Date.now() - startedAt,
          cancelled: true,
        };
      }
      this.lastError = err instanceof Error ? err.message : String(err);
      this.runtimeState = 'error';
      this.emitStatus();
      throw err;
    } finally {
      if (this.activeAbort?.requestId === req.requestId) {
        this.activeAbort = null;
      }
    }
  }

  async testConnection(settings: AutocompleteSettings): Promise<{
    ok: boolean;
    latencyMs: number;
    sample: string;
  }> {
    const testSettings: AutocompleteSettings = {
      ...settings,
      enabled: true,
      inlineEnabled: true,
    };
    const res = await this.complete(testSettings, {
      requestId: `test-${Date.now()}`,
      mode: 'inline',
      prefix: 'Запусти тесты и проверь',
      history: [
        { role: 'user', text: 'Исправь баг в парсере' },
        { role: 'assistant', text: 'Исправил парсер и обновил обработку ошибок.' },
      ],
    });
    if (!settings.enabled && settings.engine === 'managed_llama') {
      this.unload();
    }
    return {
      ok: true,
      latencyMs: res.latencyMs,
      sample: res.suggestion,
    };
  }
}
