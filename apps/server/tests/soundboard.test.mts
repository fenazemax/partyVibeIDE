import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SOUNDBOARD_SOUND_IDS,
  SOUNDBOARD_SPACE_COOLDOWN_MS,
  SOUNDBOARD_USER_COOLDOWN_MS,
} from '@partyvibe/shared';
import { parseClientMessage } from '../src/messages.ts';
import { SoundboardRateLimiter } from '../src/soundboard.ts';

test('parseClientMessage validates soundboard.play and rejects unknown sound IDs', () => {
  for (const soundId of SOUNDBOARD_SOUND_IDS) {
    const parsed = parseClientMessage({
      type: 'soundboard.play',
      spaceId: 'space-1',
      soundId,
    });
    assert.deepEqual(parsed, {
      type: 'soundboard.play',
      spaceId: 'space-1',
      soundId,
    });
  }

  assert.equal(
    parseClientMessage({ type: 'soundboard.play', spaceId: 'space-1', soundId: 'unknown_fx' }),
    null,
  );
  assert.equal(
    parseClientMessage({ type: 'soundboard.play', spaceId: '   ', soundId: 'airhorn' }),
    null,
  );
});

test('SoundboardRateLimiter enforces per-user (3s) and per-space (1.5s) cooldowns', () => {
  const limiter = new SoundboardRateLimiter(
    SOUNDBOARD_USER_COOLDOWN_MS,
    SOUNDBOARD_SPACE_COOLDOWN_MS,
  );

  // Initial play succeeds
  assert.deepEqual(limiter.tryConsume('space-1', 'user-a', 10_000), { ok: true });

  // Same user within 3s is rejected with user scope
  const sameUser = limiter.tryConsume('space-1', 'user-a', 11_000);
  assert.equal(sameUser.ok, false);
  if (!sameUser.ok) {
    assert.equal(sameUser.scope, 'user');
    assert.equal(sameUser.retryAfterMs, 2_000);
  }

  // Different user in same space within 1.5s is rejected with space scope
  const otherUserTooSoon = limiter.tryConsume('space-1', 'user-b', 11_000);
  assert.equal(otherUserTooSoon.ok, false);
  if (!otherUserTooSoon.ok) {
    assert.equal(otherUserTooSoon.scope, 'space');
    assert.equal(otherUserTooSoon.retryAfterMs, 500);
  }

  // Different space is completely isolated
  assert.deepEqual(limiter.tryConsume('space-2', 'user-a', 11_000), { ok: true });

  // Different user in space-1 after 1.5s succeeds
  assert.deepEqual(limiter.tryConsume('space-1', 'user-b', 11_500), { ok: true });

  // user-a after 3s since 10_000 AND 1.5s since 11_500 (at 13_000) succeeds
  assert.deepEqual(limiter.tryConsume('space-1', 'user-a', 13_000), { ok: true });

  // clearSpace resets cooldowns for that space only
  limiter.clearSpace('space-1');
  assert.deepEqual(limiter.tryConsume('space-1', 'user-a', 13_100), { ok: true });
});
