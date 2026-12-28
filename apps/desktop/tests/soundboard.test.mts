import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SOUNDBOARD_SOUND_IDS } from '@partyvibe/shared';
import {
  DEFAULT_SOUNDBOARD_SETTINGS,
  getSoundboardAssetUrl,
  loadSoundboardSettings,
  playSoundboardSound,
  resolveAgentAutoSound,
  saveSoundboardSettings,
  shouldPlayIncomingSoundboard,
  SOUNDBOARD_MAX_POLYPHONY,
  SOUNDBOARD_SETTINGS_STORAGE_KEY,
  SOUNDBOARD_SOUND_FILES,
  SOUNDBOARD_SOUNDS,
  type SoundboardSettings,
} from '../src/renderer/src/services/soundboard.ts';

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    storage: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
      clear: () => {
        map.clear();
      },
      get length() {
        return map.size;
      },
      key: (index: number) => Array.from(map.keys())[index] ?? null,
    },
  };
}

test('SOUNDBOARD_SOUNDS covers all shared sound IDs', () => {
  assert.deepEqual(
    SOUNDBOARD_SOUNDS.map((s) => s.id),
    [...SOUNDBOARD_SOUND_IDS],
  );
});

test('soundboard settings persist, clamp volume, and recover from corrupt JSON', () => {
  const { map, storage } = createMemoryStorage();
  (globalThis as unknown as Record<string, unknown>).localStorage = storage;

  try {
    assert.deepEqual(loadSoundboardSettings(), DEFAULT_SOUNDBOARD_SETTINGS);

    const custom: SoundboardSettings = {
      volume: 42,
      muted: true,
      hearOutsideVoice: true,
      autoSoundsEnabled: true,
      autoSoundDone: true,
      autoSoundError: false,
      autoSoundQuestion: true,
    };
    saveSoundboardSettings(custom);
    assert.deepEqual(loadSoundboardSettings(), custom);

    map.set(SOUNDBOARD_SETTINGS_STORAGE_KEY, JSON.stringify({ volume: 250, muted: 'bad' }));
    const clamped = loadSoundboardSettings();
    assert.equal(clamped.volume, 100);
    assert.equal(clamped.muted, false);

    map.set(SOUNDBOARD_SETTINGS_STORAGE_KEY, '{broken-json');
    assert.deepEqual(loadSoundboardSettings(), DEFAULT_SOUNDBOARD_SETTINGS);
  } finally {
    delete (globalThis as unknown as Record<string, unknown>).localStorage;
  }
});

test('shouldPlayIncomingSoundboard enforces voice-only default, outside-voice opt-in, deafen and mute', () => {
  const base = { ...DEFAULT_SOUNDBOARD_SETTINGS };

  // In same voice channel -> plays
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: base,
      voiceDeafened: false,
      voiceSpaceId: 'space-1',
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    true,
  );

  // Outside voice by default -> silent
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: base,
      voiceDeafened: false,
      voiceSpaceId: null,
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    false,
  );

  // Outside voice with hearOutsideVoice=true in active space -> plays
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: { ...base, hearOutsideVoice: true },
      voiceDeafened: false,
      voiceSpaceId: null,
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    true,
  );

  // Different space -> silent even with hearOutsideVoice=true
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: { ...base, hearOutsideVoice: true },
      voiceDeafened: false,
      voiceSpaceId: null,
      activeSpaceId: 'space-2',
      eventSpaceId: 'space-1',
    }),
    false,
  );

  // Deafened or muted or volume 0 -> always silent
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: base,
      voiceDeafened: true,
      voiceSpaceId: 'space-1',
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    false,
  );
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: { ...base, muted: true },
      voiceDeafened: false,
      voiceSpaceId: 'space-1',
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    false,
  );
  assert.equal(
    shouldPlayIncomingSoundboard({
      settings: { ...base, volume: 0 },
      voiceDeafened: false,
      voiceSpaceId: 'space-1',
      activeSpaceId: 'space-1',
      eventSpaceId: 'space-1',
    }),
    false,
  );
});

test('resolveAgentAutoSound is opt-in and maps done/error/question without conflicting when disabled', () => {
  assert.equal(resolveAgentAutoSound('done', DEFAULT_SOUNDBOARD_SETTINGS), null);
  assert.equal(resolveAgentAutoSound('error', DEFAULT_SOUNDBOARD_SETTINGS), null);
  assert.equal(resolveAgentAutoSound('question', DEFAULT_SOUNDBOARD_SETTINGS), null);

  const enabled: SoundboardSettings = {
    ...DEFAULT_SOUNDBOARD_SETTINGS,
    autoSoundsEnabled: true,
  };
  assert.equal(resolveAgentAutoSound('done', enabled), 'fanfare');
  assert.equal(resolveAgentAutoSound('error', enabled), 'sad_trombone');
  assert.equal(resolveAgentAutoSound('question', enabled), 'ping');

  const partial: SoundboardSettings = {
    ...enabled,
    autoSoundError: false,
  };
  assert.equal(resolveAgentAutoSound('error', partial), null);
  assert.equal(resolveAgentAutoSound('done', partial), 'fanfare');
});

test('all soundboard IDs map to existing CC0 MP3 assets and CREDITS.md entries', () => {
  const testsDir = dirname(fileURLToPath(import.meta.url));
  const publicDir = join(testsDir, '..', 'src', 'renderer', 'public');
  const creditsPath = join(publicDir, 'sounds', 'soundboard', 'CREDITS.md');

  assert.equal(existsSync(creditsPath), true, 'CREDITS.md must exist');
  const credits = readFileSync(creditsPath, 'utf8');

  let totalBytes = 0;
  for (const id of SOUNDBOARD_SOUND_IDS) {
    const rel = SOUNDBOARD_SOUND_FILES[id];
    assert.ok(rel && rel.endsWith('.mp3'), `missing mp3 mapping for ${id}`);
    assert.ok(getSoundboardAssetUrl(id).endsWith(rel));

    const abs = join(publicDir, rel);
    assert.equal(existsSync(abs), true, `missing audio asset: ${abs}`);
    const size = statSync(abs).size;
    assert.ok(size > 1024, `audio asset too small (${size} bytes): ${abs}`);
    totalBytes += size;

    const head = readFileSync(abs).subarray(0, 3);
    const isId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
    const isMp3Sync = head[0] === 0xff && (head[1]! & 0xe0) === 0xe0;
    assert.ok(isId3 || isMp3Sync, `invalid MP3 header in ${abs}`);

    assert.ok(credits.includes(`\`${id}\``), `CREDITS.md must document ${id}`);
    assert.ok(credits.includes('CC0 1.0'), 'CREDITS.md must specify CC0 1.0 license');
  }
  assert.ok(totalBytes < 1024 * 1024, `total soundboard assets should stay under 1 MB (got ${totalBytes})`);
});

test('playSoundboardSound safely no-ops without Audio and enforces polyphony with Audio', () => {
  // No Audio in Node -> should not throw
  assert.doesNotThrow(() => playSoundboardSound('fanfare', 80));

  const created: Array<{ src: string; volume: number; paused: boolean; played: number }> = [];
  class FakeAudio {
    src: string;
    volume = 1;
    currentTime = 0;
    preload = '';
    paused = true;
    played = 0;
    private listeners = new Map<string, () => void>();
    constructor(src: string) {
      this.src = src;
    }
    cloneNode() {
      const copy = new FakeAudio(this.src);
      created.push(copy);
      return copy;
    }
    addEventListener(ev: string, cb: () => void) {
      this.listeners.set(ev, cb);
    }
    play() {
      this.paused = false;
      this.played += 1;
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  const prevAudio = (globalThis as Record<string, unknown>).Audio;
  (globalThis as Record<string, unknown>).Audio = FakeAudio;
  try {
    playSoundboardSound('ping', 0);
    assert.equal(created.length, 0);

    playSoundboardSound('ping', 100);
    playSoundboardSound('bruh', 50);
    playSoundboardSound('airhorn', 80);
    assert.equal(created.length, SOUNDBOARD_MAX_POLYPHONY + 1);
    assert.equal(created[0]!.played, 1);
    assert.equal(created[1]!.played, 1);
    assert.equal(created[2]!.played, 1);
    assert.ok(Math.abs(created[1]!.volume - 0.5 * 0.85) < 0.001);
  } finally {
    if (prevAudio === undefined) delete (globalThis as Record<string, unknown>).Audio;
    else (globalThis as Record<string, unknown>).Audio = prevAudio;
  }
});
