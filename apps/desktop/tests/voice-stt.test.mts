import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStateStore } from '../src/daemon/store.ts';
import { transcribeWithOpenAiCompatible, VoiceSttManager } from '../src/daemon/voice-stt.ts';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'partyvibe-voice-stt-'));
}

test('LocalStateStore persists voice dictation settings without exposing raw cloud API key', () => {
  const dir = makeTempDir();
  try {
    const store = new LocalStateStore(dir);
    const initial = store.getVoiceDictationSettings();
    assert.equal(initial.provider, 'tinyasr');
    assert.equal(initial.tinyAsrLanguage, 'auto');
    assert.equal(initial.autoSendAfterDictation, false);
    assert.equal(initial.autoMuteVoiceCall, true);
    assert.equal(initial.hasCloudApiKey, false);

    const updated = store.updateVoiceDictationSettings(
      {
        provider: 'openai_compatible',
        autoSendAfterDictation: true,
        cloudBaseUrl: 'https://api.groq.com/openai/v1',
        cloudModel: 'whisper-large-v3-turbo',
        cloudApiKey: 'gsk_super_secret_key',
      },
      (plain) => `enc:${plain}`,
    );
    assert.equal(updated.provider, 'openai_compatible');
    assert.equal(updated.autoSendAfterDictation, true);
    assert.equal(updated.hasCloudApiKey, true);
    assert.equal('cloudApiKey' in updated, false);
    assert.equal(store.getVoiceDictationRaw().cloudApiKeyEncoded, 'enc:gsk_super_secret_key');

    const cleared = store.updateVoiceDictationSettings({ cloudApiKey: null });
    assert.equal(cleared.hasCloudApiKey, false);
    assert.equal(store.getVoiceDictationRaw().cloudApiKeyEncoded, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VoiceSttManager lists, reads, and deletes local TinyASR assets', () => {
  const dir = makeTempDir();
  try {
    const stt = new VoiceSttManager(dir);
    assert.equal(stt.listAssets().every((a) => !a.installed), true);
    assert.equal(stt.readAsset('wasm'), null);

    const wasmPath = stt.getAssetPath('wasm');
    writeFileSync(wasmPath, Buffer.from([0x00, 0x61, 0x73, 0x6d]));
    const listed = stt.listAssets();
    assert.equal(listed.find((a) => a.id === 'wasm')?.installed, true);
    const bytes = stt.readAsset('wasm');
    assert.ok(bytes);
    assert.deepEqual(Array.from(bytes), [0x00, 0x61, 0x73, 0x6d]);

    const afterDelete = stt.deleteAsset('wasm');
    assert.equal(afterDelete.find((a) => a.id === 'wasm')?.installed, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('transcribeWithOpenAiCompatible validates input and sends multipart request', async () => {
  await assert.rejects(
    () =>
      transcribeWithOpenAiCompatible({
        baseUrl: 'ftp://invalid.example',
        apiKey: 'k',
        model: 'whisper-1',
        audioBytes: new Uint8Array([1, 2, 3]),
        mimeType: 'audio/webm',
      }),
    /http:\/\/ или https:\/\//i,
  );

  await assert.rejects(
    () =>
      transcribeWithOpenAiCompatible({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: '',
        model: 'whisper-1',
        audioBytes: new Uint8Array([1, 2, 3]),
        mimeType: 'audio/webm',
      }),
    /API-ключ/i,
  );

  const origFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedAuth = '';
  let capturedModel = '';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = init?.headers as Record<string, string> | undefined;
    capturedAuth = headers?.Authorization ?? '';
    const form = init?.body as FormData;
    capturedModel = String(form.get('model') ?? '');
    return new Response(JSON.stringify({ text: '  Привет мир  ' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const text = await transcribeWithOpenAiCompatible({
      baseUrl: 'https://api.groq.com/openai/v1/',
      apiKey: 'gsk_test',
      model: 'whisper-large-v3-turbo',
      language: 'ru',
      audioBytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: 'audio/webm',
    });
    assert.equal(text, 'Привет мир');
    assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/audio/transcriptions');
    assert.equal(capturedAuth, 'Bearer gsk_test');
    assert.equal(capturedModel, 'whisper-large-v3-turbo');
  } finally {
    globalThis.fetch = origFetch;
  }
});
