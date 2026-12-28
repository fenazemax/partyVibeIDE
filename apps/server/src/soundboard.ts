import {
  SOUNDBOARD_SPACE_COOLDOWN_MS,
  SOUNDBOARD_USER_COOLDOWN_MS,
} from '@partyvibe/shared';

export type SoundboardRateLimitResult =
  | { ok: true }
  | { ok: false; scope: 'user' | 'space'; retryAfterMs: number; error: string };

export class SoundboardRateLimiter {
  private readonly lastBySpace = new Map<string, number>();
  private readonly lastBySpaceUser = new Map<string, number>();

  constructor(
    private readonly userCooldownMs = SOUNDBOARD_USER_COOLDOWN_MS,
    private readonly spaceCooldownMs = SOUNDBOARD_SPACE_COOLDOWN_MS,
  ) {}

  tryConsume(spaceId: string, userId: string, now = Date.now()): SoundboardRateLimitResult {
    const userKey = `${spaceId}:${userId}`;
    const lastUser = this.lastBySpaceUser.get(userKey);
    if (lastUser !== undefined) {
      const elapsed = now - lastUser;
      if (elapsed < this.userCooldownMs) {
        const retryAfterMs = this.userCooldownMs - elapsed;
        const sec = Math.max(1, Math.ceil(retryAfterMs / 1000));
        return {
          ok: false,
          scope: 'user',
          retryAfterMs,
          error: `Подожди ${sec} с перед следующим звуком`,
        };
      }
    }

    const lastSpace = this.lastBySpace.get(spaceId);
    if (lastSpace !== undefined) {
      const elapsed = now - lastSpace;
      if (elapsed < this.spaceCooldownMs) {
        const retryAfterMs = this.spaceCooldownMs - elapsed;
        return {
          ok: false,
          scope: 'space',
          retryAfterMs,
          error: 'В комнате только что проигрался звук — подожди секунду',
        };
      }
    }

    this.lastBySpace.set(spaceId, now);
    this.lastBySpaceUser.set(userKey, now);
    return { ok: true };
  }

  clearSpace(spaceId: string): void {
    this.lastBySpace.delete(spaceId);
    const prefix = `${spaceId}:`;
    for (const key of this.lastBySpaceUser.keys()) {
      if (key.startsWith(prefix)) this.lastBySpaceUser.delete(key);
    }
  }
}
