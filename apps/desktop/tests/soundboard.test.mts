import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SOUNDBOARD_SOUND_IDS } from '@partyvibe/shared';
import {
  DEFAULT_SOUNDBOARD_SETTINGS,
  loadSoundboardSettings,
  resolveAgentAutoSound,
  saveSoundboardSettings,
  shouldPlayIncomingSoundboard,
  SOUNDBOARD_SETTINGS_STORAGE_KEY,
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
