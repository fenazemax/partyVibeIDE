import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PartyServerStore } from '../src/store.js';
import { VOICE_NOTE_TTL_MS, VoiceNoteStore } from '../src/voice-notes.js';

function makeTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'partyvibe-voice-notes-'));
}

test('VoiceNoteStore validates mime, duration, size, and waveform', () => {
  const dir = makeTempDir();
  try {
    const notes = new VoiceNoteStore(dir);
    const sampleB64 = Buffer.from('fake-opus-bytes-1234').toString('base64');

    const badMime = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'text/plain',
      durationMs: 3000,
    });
    assert.equal(badMime.ok, false);

    const tooLong = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 120_000,
    });
    assert.equal(tooLong.ok, false);

    const tooBig = notes.saveNote('sp_1', {
      audioBase64: Buffer.alloc(1_300_000, 1).toString('base64'),
      mimeType: 'audio/webm',
      durationMs: 5000,
    });
    assert.equal(tooBig.ok, false);
    if (!tooBig.ok) assert.equal(tooBig.status, 413);

    const ok = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 4200,
      waveform: [-1, 0.5, 2.5, Number.NaN],
    });
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.voiceNote.durationMs, 4200);
      assert.deepEqual(ok.voiceNote.waveform, [0.04, 0.5, 1, 0.08]);
      const read = notes.readNote('sp_1', ok.voiceNote.id);
      assert.ok(read);
      assert.equal(read.toString('utf8'), 'fake-opus-bytes-1234');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('VoiceNoteStore expires old files and removes orphans during cleanup', () => {
  const dir = makeTempDir();
  try {
    const notes = new VoiceNoteStore(dir);
    const sampleB64 = Buffer.from('opus-audio').toString('base64');

    const keep = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'audio/webm',
      durationMs: 1500,
    });
    const orphan = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'audio/webm',
      durationMs: 1500,
    });
    const expired = notes.saveNote('sp_1', {
      audioBase64: sampleB64,
      mimeType: 'audio/webm',
      durationMs: 1500,
    });
    assert.ok(keep.ok && orphan.ok && expired.ok);

    const oldDate = new Date(Date.now() - VOICE_NOTE_TTL_MS - 60_000);
    utimesSync(join(dir, 'voice-notes', 'sp_1', `${expired.voiceNote.id}.bin`), oldDate, oldDate);

    const removed = notes.cleanupExpired(new Set([keep.voiceNote.id, expired.voiceNote.id]));
    assert.equal(removed, 2);
    assert.ok(notes.readNote('sp_1', keep.voiceNote.id));
    assert.equal(notes.readNote('sp_1', orphan.voiceNote.id), null);
    assert.equal(notes.readNote('sp_1', expired.voiceNote.id), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PartyServerStore supports voiceNote chat messages and invokes eviction callback past 200 msgs', () => {
  const dir = makeTempDir();
  try {
    const store = new PartyServerStore(dir);
    const login = store.loginOrRegister('alice');
    assert.equal(login.ok, true);
    if (!login.ok) return;
    const space = store.createSpace(login.user.id, 'Voice Room');

    const voiceMsg = store.addPartyChatMessage(space.id, login.user.id, '', {
      id: 'vn_0123456789abcdef0123',
      durationMs: 3200,
      mimeType: 'audio/webm',
      sizeBytes: 1234,
      waveform: [0.2, 0.8, 0.4],
    });
    assert.ok(voiceMsg);
    assert.equal(voiceMsg.text, '');
    assert.equal(voiceMsg.voiceNote?.id, 'vn_0123456789abcdef0123');
    assert.ok(store.findVoiceNoteMessage(space.id, 'vn_0123456789abcdef0123'));
    assert.equal(store.getActiveVoiceNoteIds().has('vn_0123456789abcdef0123'), true);

    const evictedIds: string[] = [];
    for (let i = 0; i < 200; i++) {
      store.addPartyChatMessage(space.id, login.user.id, `msg ${i}`, undefined, (evicted) => {
        if (evicted.voiceNote) evictedIds.push(evicted.voiceNote.id);
      });
    }
    assert.deepEqual(evictedIds, ['vn_0123456789abcdef0123']);
    assert.equal(store.findVoiceNoteMessage(space.id, 'vn_0123456789abcdef0123'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
