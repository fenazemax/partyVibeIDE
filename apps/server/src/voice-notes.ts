import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  MAX_VOICE_NOTE_BYTES,
  MAX_VOICE_NOTE_DURATION_MS,
  type PartyVoiceNote,
} from '@partyvibe/shared';

export const VOICE_NOTE_TTL_MS = 24 * 60 * 60 * 1000; // 24h
const ALLOWED_MIME_PREFIXES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav'];
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;

export function isValidVoiceNoteId(id: string): boolean {
  return /^vn_[a-f0-9]{16,32}$/.test(id);
}

export function sanitizeMimeType(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().slice(0, 80);
  if (!ALLOWED_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    return null;
  }
  return normalized;
}

export function sanitizeWaveform(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (let i = 0; i < Math.min(raw.length, 48); i++) {
    const val = Number(raw[i]);
    if (!Number.isFinite(val)) {
      out.push(0.08);
    } else {
      out.push(Math.round(Math.max(0.04, Math.min(1, val)) * 100) / 100);
    }
  }
  return out;
}

export class VoiceNoteStore {
  private readonly rootDir: string;

  constructor(dataDir: string) {
    this.rootDir = join(dataDir, 'voice-notes');
    mkdirSync(this.rootDir, { recursive: true });
  }

  private getFilePath(spaceId: string, noteId: string): string | null {
    if (!SAFE_ID_RE.test(spaceId) || !isValidVoiceNoteId(noteId)) return null;
    return join(this.rootDir, spaceId, `${noteId}.bin`);
  }

  saveNote(
    spaceId: string,
    input: {
      audioBase64: unknown;
      mimeType: unknown;
      durationMs: unknown;
      waveform?: unknown;
    },
  ): { ok: true; voiceNote: PartyVoiceNote } | { ok: false; status: number; error: string } {
    if (!SAFE_ID_RE.test(spaceId)) {
      return { ok: false, status: 400, error: 'Invalid spaceId' };
    }
    const mimeType = sanitizeMimeType(input.mimeType);
    if (!mimeType) {
      return { ok: false, status: 400, error: 'Unsupported audio MIME type' };
    }
    const durationMs = Number(input.durationMs);
    if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > MAX_VOICE_NOTE_DURATION_MS + 5_000) {
      return { ok: false, status: 400, error: `Voice note duration must be 1..${MAX_VOICE_NOTE_DURATION_MS / 1000}s` };
    }
    if (typeof input.audioBase64 !== 'string' || input.audioBase64.length === 0) {
      return { ok: false, status: 400, error: 'Missing audio payload' };
    }
    const cleanBase64 = input.audioBase64.includes(',')
      ? input.audioBase64.slice(input.audioBase64.indexOf(',') + 1)
      : input.audioBase64;
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > MAX_VOICE_NOTE_BYTES) {
      return {
        ok: false,
        status: 413,
        error: `Voice note size must be <= ${Math.round(MAX_VOICE_NOTE_BYTES / 1024)} KB`,
      };
    }

    const id = `vn_${randomBytes(10).toString('hex')}`;
    const spaceDir = join(this.rootDir, spaceId);
    mkdirSync(spaceDir, { recursive: true });
    const filePath = join(spaceDir, `${id}.bin`);
    writeFileSync(filePath, buffer, { mode: 0o600 });

    return {
      ok: true,
      voiceNote: {
        id,
        durationMs: Math.round(durationMs),
        mimeType,
        sizeBytes: buffer.length,
        waveform: sanitizeWaveform(input.waveform),
      },
    };
  }

  readNote(spaceId: string, noteId: string, now = Date.now()): Buffer | null {
    const filePath = this.getFilePath(spaceId, noteId);
    if (!filePath || !existsSync(filePath)) return null;
    try {
      const st = statSync(filePath);
      if (now - st.mtimeMs > VOICE_NOTE_TTL_MS) {
        try { unlinkSync(filePath); } catch { /* ignore */ }
        return null;
      }
      return readFileSync(filePath);
    } catch {
      return null;
    }
  }

  deleteNote(spaceId: string, noteId: string): void {
    const filePath = this.getFilePath(spaceId, noteId);
    if (!filePath) return;
    try {
      if (existsSync(filePath)) unlinkSync(filePath);
    } catch {
      // ignore cleanup failures
    }
  }

  cleanupExpired(activeNoteIds: Set<string>, now = Date.now()): number {
    let removed = 0;
    if (!existsSync(this.rootDir)) return removed;
    try {
      for (const spaceEntry of readdirSync(this.rootDir, { withFileTypes: true })) {
        if (!spaceEntry.isDirectory()) continue;
        const spaceDir = join(this.rootDir, spaceEntry.name);
        for (const fileEntry of readdirSync(spaceDir, { withFileTypes: true })) {
          if (!fileEntry.isFile() || !fileEntry.name.endsWith('.bin')) continue;
          const noteId = fileEntry.name.slice(0, -4);
          const fullPath = join(spaceDir, fileEntry.name);
          try {
            const st = statSync(fullPath);
            const expired = now - st.mtimeMs > VOICE_NOTE_TTL_MS;
            const orphaned = !activeNoteIds.has(noteId);
            if (expired || orphaned) {
              unlinkSync(fullPath);
              removed++;
            }
          } catch {
            // ignore per-file errors
          }
        }
      }
    } catch {
      // ignore root scan errors
    }
    return removed;
  }
}
