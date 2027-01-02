import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import {
  closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  canAssignSpaceRole,
  canDeletePartyEmoji,
  canKickFromSpace,
  canModerateVoice,
  formatDisplayHandle,
  getSpaceRole,
  isSecretFile,
  isValidPartyEmojiName,
  PARTY_EMOJI_MAX_PER_SPACE,
  redactSecrets,
  sanitizeReviewText,
  type AgentEvent,
  type AgentStatus,
  type AgentType,
  type AssignableSpaceRole,
  type DiffFileSummary,
  type FriendRequestItem,
  type PartyChatAttachment,
  type PartyChatMessage,
  type PartyEmoji,
  type PartyVoiceNote,
  type PartySpace,
  type PartyThread,
  type PartyUser,
  type PublishedWorktreePayload,
  type RemoteWorktree,
  type ReviewCommentMeta,
  type SessionMode,
  type SharedPort,
  type SideComment,
  type SpaceRole,
  type StreamInfo,
  type WatcherActivity,
  type WorktreeActivityByMode,
  type WorktreeVisibility,
  type WorktreeWatcher,
} from '@partyvibe/shared';

interface StoredUser {
  id: string;
  username: string;
  tag: string;
  avatarColor: string;
  avatarVersion?: number;
  avatarMime?: string;
  statusText?: string;
  passwordHash?: string;
  anonymousMode?: boolean;
  anonymousName?: string;
  createdAt: number;
}

interface StoredFriendRequest {
  id: string;
  fromUserId: string;
  toUserId: string;
  status: 'pending' | 'accepted' | 'declined';
  createdAt: number;
}

interface StoredSpace {
  id: string;
  name: string;
  inviteCode: string;
  ownerId: string;
  memberIds: string[];
  roles?: Record<string, AssignableSpaceRole>;
  voiceMutedIds?: string[];
  createdAt: number;
}

interface StoredWorktree {
  id: string;
  localId: string;
  spaceId: string;
  projectKey?: string;
  projectName: string;
  name: string;
  branch: string;
  ownerId: string;
  visibility: WorktreeVisibility;
  agentStatus: AgentStatus;
  agentType?: AgentType;
  diffSummary: DiffFileSummary[];
  sharedPorts?: SharedPort[];
  whitelistedScripts?: string[];
  cachedEvents: AgentEvent[];
  lastActivityByMode?: WorktreeActivityByMode;
  lastSeenAt: number;
}

interface DbSchema {
  users: StoredUser[];
  friendRequests: StoredFriendRequest[];
  spaces: StoredSpace[];
  worktrees: StoredWorktree[];
  chatMessages: PartyChatMessage[];
  sideComments: SideComment[];
  partyEmojis: PartyEmoji[];
}

export const CACHED_EVENT_LIMIT = 500;

const LOW_PRIORITY_EVICTION_TYPES = new Set<AgentEvent['type']>([
  'status',
  'thinking',
  'tool_call',
  'tool_result',
  'todo_list',
  'background_tasks',
  'pty_chunk',
]);

function trimCachedEvents(events: AgentEvent[], limit = CACHED_EVENT_LIMIT): AgentEvent[] {
  if (events.length <= limit) return events;
  let excess = events.length - limit;
  const keep: AgentEvent[] = [];
  for (const ev of events) {
    if (excess > 0 && LOW_PRIORITY_EVICTION_TYPES.has(ev.type)) {
      excess--;
      continue;
    }
    keep.push(ev);
  }
  return keep.length > limit ? keep.slice(-limit) : keep;
}

// The history is the only thread index: eviction and visibility changes remove
// a thread as soon as its last event disappears.
export function cachedThreads(events: AgentEvent[]): PartyThread[] {
  const threads = new Map<string, PartyThread>();
  for (let i = events.length - 1; i >= 0; i--) {
    const thread = events[i]?.thread;
    if (thread && !threads.has(thread.id)) threads.set(thread.id, thread);
  }
  return [...threads.values()];
}

const AVATAR_COLORS = [
  '#e85d2a',
  '#38c172',
  '#3b82f6',
  '#d9a036',
  '#ec4899',
  '#14b8a6',
  '#f97316',
];

const ANON_ADJECTIVES = [
  'Silent', 'Neon', 'Velvet', 'Cosmic', 'Lunar', 'Pixel', 'Amber', 'Frost',
  'Solar', 'Echo', 'Cobalt', 'Misty', 'Swift', 'Shadow', 'Crystal', 'Crimson',
];
const ANON_NOUNS = [
  'Fox', 'Otter', 'Lynx', 'Badger', 'Wolf', 'Owl', 'Hawk', 'Panda',
  'Mink', 'Raven', 'Hare', 'Seal', 'Falcon', 'Puma', 'Crane', 'Viper',
];

export function generateAnonymousName(exclude?: string): string {
  for (let attempt = 0; attempt < 16; attempt++) {
    const adj = ANON_ADJECTIVES[Math.floor(Math.random() * ANON_ADJECTIVES.length)]!;
    const noun = ANON_NOUNS[Math.floor(Math.random() * ANON_NOUNS.length)]!;
    const candidate = `${adj}${noun}`;
    if (candidate !== exclude) return candidate;
  }
  return `Ghost${Math.floor(100 + Math.random() * 900)}`;
}

function writePrivateFile(path: string, contents: string, mode: 'replace' | 'create'): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, contents, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (mode === 'create') {
      // Publish a complete key without replacing one created by a concurrent startup.
      linkSync(temp, path);
      unlinkSync(temp);
    } else {
      renameSync(temp, path);
    }
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Preserve the original write/publication failure.
    }
    throw error;
  }
}

function loadServerSecret(dataDir: string): string {
  const configured = process.env.PARTYVIBE_SECRET;
  if (configured?.trim()) return configured;

  const path = join(dataDir, 'partyvibe-server.key');
  let file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) {
    try {
      writePrivateFile(path, randomBytes(32).toString('hex'), 'create');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    file = lstatSync(path);
  }
  if (!file.isFile() || (process.platform !== 'win32' && (file.mode & 0o077) !== 0)) {
    throw new Error(`Expected a private regular file (mode 0600) at ${path}`);
  }
  const key = readFileSync(path, 'utf8');
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error(`Invalid relay signing key at ${path}`);
  return key;
}

// The relay constructs one store before using the standalone HTTP/WS token helpers.
let activeSecret: string | undefined;

function tokenSecret(): string {
  activeSecret ??= loadServerSecret(process.env.PARTYVIBE_DATA_DIR ?? join(process.cwd(), 'data'));
  return activeSecret;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

function makeInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let part = '';
  for (let i = 0; i < 4; i++) {
    part += chars[Math.floor(Math.random() * chars.length)];
  }
  return `VIBE-${part}`;
}

export function signToken(userId: string): string {
  return signWithSecret(userId, tokenSecret());
}

function signWithSecret(userId: string, secret: string): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, iat: Date.now() })).toString('base64url');
  const sig = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expected = createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
    };
    return parsed.uid ?? null;
  } catch {
    return null;
  }
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const [salt, expectedHex] = stored.split(':');
  if (!salt || !expectedHex) return false;
  const actual = scryptSync(password, salt, 32);
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export class PartyServerStore {
  // A persisted publication is only live while its publishing connection is active.
  private readonly publishers = new Map<string, object>();

  unpublish(connection: object): void {
    for (const [id, publisher] of this.publishers) {
      if (publisher === connection) this.publishers.delete(id);
    }
  }

  isPublished(id: string): boolean {
    return this.publishers.has(id);
  }

  hasActiveAgent(): boolean {
    return this.db.worktrees.some((wt) => this.isPublished(wt.id) && wt.visibility === 'party' &&
      wt.agentStatus !== 'idle' && wt.agentStatus !== 'error');
  }

  publisher(id: string): object | undefined {
    return this.publishers.get(id);
  }

  private readonly filePath: string;
  private readonly avatarsDir: string;
  readonly #secret: string;
  private db: DbSchema;
  private queuedSave?: NodeJS.Timeout;
  private unsaved = false;

  constructor(dataDir: string) {
    this.filePath = join(dataDir, 'partyvibe-server.json');
    this.avatarsDir = join(dataDir, 'avatars');
    this.db = this.load();
    this.#secret = loadServerSecret(dataDir);
    activeSecret = this.#secret;
    // Older relays assigned the same id to a worktree shared in several spaces.
    const seen = new Set<string>();
    for (const wt of this.db.worktrees) {
      if (seen.has(wt.id)) wt.id = `wt:${wt.ownerId}:${wt.spaceId}:${wt.localId}`;
      seen.add(wt.id);
      wt.cachedEvents = wt.visibility === 'party' ? wt.cachedEvents.slice(-CACHED_EVENT_LIMIT) : [];
    }
  }

  private load(): DbSchema {
    const defaults: DbSchema = {
      users: [],
      friendRequests: [],
      spaces: [],
      worktrees: [],
      chatMessages: [],
      sideComments: [],
      partyEmojis: [],
    };
    const file = lstatSync(this.filePath, { throwIfNoEntry: false });
    if (!file) return defaults;
    if (!file.isFile()) throw new Error(`Expected a regular database file at ${this.filePath}`);

    const bytes = readFileSync(this.filePath);
    let parsed: Partial<DbSchema>;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new Error(`Invalid JSON in ${this.filePath}. Repair or move the file before restarting.`);
    }
    const tables = Object.keys(defaults) as (keyof DbSchema)[];
    if (
      !parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      !tables.some((key) => Object.hasOwn(parsed, key))
    ) {
      throw new Error(`Invalid database in ${this.filePath}. Repair or move the file before restarting.`);
    }

    // Older files may omit collections. Never silently reset a malformed one.
    const db = { ...defaults, ...parsed };
    for (const key of tables) {
      const rows = db[key];
      if (!Array.isArray(rows) || !rows.every((row) => typeof row?.id === 'string')) {
        throw new Error(`Invalid ${key} in ${this.filePath}. Repair or move the file before restarting.`);
      }
    }
    if (
      db.users.some((u) =>
        typeof u.username !== 'string' || typeof u.tag !== 'string' ||
        (u.passwordHash !== undefined && typeof u.passwordHash !== 'string'),
      ) ||
      db.spaces.some((s) =>
        typeof s.inviteCode !== 'string' || !Array.isArray(s.memberIds) ||
        !s.memberIds.every((id) => typeof id === 'string'),
      ) ||
      db.worktrees.some((w) => !Array.isArray(w.cachedEvents))
    ) {
      throw new Error(`Invalid records in ${this.filePath}. Repair or move the file before restarting.`);
    }
    return db;
  }

  private save(): void {
    clearTimeout(this.queuedSave);
    this.queuedSave = undefined;
    // The timer may already be cleared when a disk write fails. Preserve the
    // obligation to save until the atomic replacement actually succeeds.
    this.unsaved = true;
    writePrivateFile(this.filePath, JSON.stringify(this.db, null, 2), 'replace');
    this.unsaved = false;
  }

  flushPendingSave(): void {
    if (this.queuedSave || this.unsaved) this.save();
  }

  getPublicHandle(u: StoredUser, viewerAnonymous = false): string {
    if (u.anonymousMode && u.anonymousName) return u.anonymousName;
    return viewerAnonymous ? u.username : `${u.username}#${u.tag}`;
  }

  toPublicUser(
    u: StoredUser,
    onlineUserIds: Set<string>,
    activeWorktreeByUser: Map<string, string | null>,
    opts?: { viewerAnonymous?: boolean; isSelf?: boolean },
  ): PartyUser {
    const isAnon = Boolean(u.anonymousMode && u.anonymousName);
    const hideTag = isAnon || Boolean(opts?.viewerAnonymous);
    const displayName = isAnon ? u.anonymousName! : u.username;
    return {
      id: u.id,
      username: displayName,
      tag: hideTag ? '' : u.tag,
      handle: hideTag ? displayName : `${displayName}#${u.tag}`,
      avatarColor: u.avatarColor,
      avatarUrl: u.avatarVersion ? `/avatars/${u.id}?v=${u.avatarVersion}` : null,
      statusText: u.statusText ?? null,
      hasPassword: Boolean(u.passwordHash),
      ...(isAnon ? { anonymousMode: true, anonymousName: u.anonymousName } : {}),
      ...(opts?.isSelf
        ? {
            anonymousMode: Boolean(u.anonymousMode),
            anonymousName: u.anonymousName ?? null,
            realUsername: u.username,
          }
        : {}),
      online: onlineUserIds.has(u.id),
      activeWorktreeId: activeWorktreeByUser.get(u.id) ?? null,
    };
  }

  getAvatarFile(userId: string): { buffer: Buffer; mime: string } | null {
    const user = this.getUserById(userId);
    if (!user || !user.avatarVersion) return null;
    const p = join(this.avatarsDir, `${userId}.bin`);
    if (!existsSync(p)) return null;
    return {
      buffer: readFileSync(p),
      mime: user.avatarMime || 'image/webp',
    };
  }

  updateProfile(
    userId: string,
    patch: {
      username?: string;
      statusText?: string;
      avatarColor?: string;
      password?: string;
      avatarDataUrl?: string | null;
      anonymousMode?: boolean;
      regenerateAnonymousName?: boolean;
    },
  ): { ok: boolean; error?: string } {
    const user = this.getUserById(userId);
    if (!user) return { ok: false, error: 'Пользователь не найден' };

    if (typeof patch.username === 'string' && patch.username.trim()) {
      const cleanName = patch.username
        .trim()
        .replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '')
        .slice(0, 24);
      if (cleanName) user.username = cleanName;
    }

    if (typeof patch.statusText === 'string') {
      user.statusText = patch.statusText.trim().slice(0, 80);
    }

    if (typeof patch.avatarColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.avatarColor)) {
      user.avatarColor = patch.avatarColor;
    }

    if (typeof patch.password === 'string' && patch.password.trim().length > 0) {
      user.passwordHash = hashPassword(patch.password.trim());
    }

    if (typeof patch.anonymousMode === 'boolean') {
      user.anonymousMode = patch.anonymousMode;
      if (patch.anonymousMode && (!user.anonymousName || patch.regenerateAnonymousName)) {
        user.anonymousName = generateAnonymousName(user.anonymousName);
      }
    } else if (patch.regenerateAnonymousName) {
      user.anonymousName = generateAnonymousName(user.anonymousName);
    }

    if (patch.avatarDataUrl === null) {
      user.avatarVersion = undefined;
      user.avatarMime = undefined;
    } else if (typeof patch.avatarDataUrl === 'string' && patch.avatarDataUrl.startsWith('data:image/')) {
      const m = patch.avatarDataUrl.match(/^data:(image\/(?:webp|png|jpeg|jpg));base64,(.+)$/);
      if (!m) return { ok: false, error: 'Неподдерживаемый формат аватарки' };
      const mime = m[1] === 'image/jpg' ? 'image/jpeg' : m[1]!;
      const buf = Buffer.from(m[2]!, 'base64');
      if (buf.length > 100 * 1024) {
        return { ok: false, error: 'Аватарка слишком большая (макс. 100 КБ)' };
      }
      mkdirSync(this.avatarsDir, { recursive: true });
      writeFileSync(join(this.avatarsDir, `${userId}.bin`), buf);
      user.avatarMime = mime;
      user.avatarVersion = (user.avatarVersion ?? 0) + 1;
    }

    this.save();
    return { ok: true };
  }

  getUserById(userId: string): StoredUser | null {
    return this.db.users.find((u) => u.id === userId) ?? null;
  }

  findUserByHandle(rawHandle: string): StoredUser | null {
    const clean = rawHandle.trim().toLowerCase();
    return (
      this.db.users.find((u) => `${u.username}#${u.tag}`.toLowerCase() === clean) ?? null
    );
  }

  loginOrRegister(
    username: string,
    password?: string,
  ): { ok: true; user: StoredUser; token: string } | { ok: false; error: string } {
    const cleanName =
      username
        .trim()
        .replace(/[^a-zA-Z0-9а-яА-ЯёЁ_-]+/g, '')
        .slice(0, 24) || 'viber';

    // If user passed "nick#1234", re-login into that existing user
    if (username.includes('#')) {
      const existing = this.findUserByHandle(username);
      if (existing) {
        if (existing.passwordHash) {
          if (!password || !verifyPassword(password.trim(), existing.passwordHash)) {
            return { ok: false, error: 'Неверный пароль для этого аккаунта' };
          }
        }
        return { ok: true, user: existing, token: signWithSecret(existing.id, this.#secret) };
      }
      return { ok: false, error: `Аккаунт "${username}" не найден` };
    }

    // Prevent duplicate users: if an account with the same username already exists, log into it
    const existingByName = this.db.users.find(
      (u) => u.username.toLowerCase() === cleanName.toLowerCase(),
    );
    if (existingByName) {
      if (existingByName.passwordHash) {
        if (!password || !verifyPassword(password.trim(), existingByName.passwordHash)) {
          return {
            ok: false,
            error: `Аккаунт "${existingByName.username}#${existingByName.tag}" защищён паролем`,
          };
        }
      }
      return { ok: true, user: existingByName, token: signWithSecret(existingByName.id, this.#secret) };
    }

    let tag = '';
    for (let i = 0; i < 20; i++) {
      const candidate = String(1000 + Math.floor(Math.random() * 9000));
      if (!this.db.users.some((u) => u.username.toLowerCase() === cleanName.toLowerCase() && u.tag === candidate)) {
        tag = candidate;
        break;
      }
    }
    if (!tag) tag = String(1000 + Math.floor(Math.random() * 9000));

    const user: StoredUser = {
      id: makeId('usr'),
      username: cleanName,
      tag,
      avatarColor: AVATAR_COLORS[this.db.users.length % AVATAR_COLORS.length]!,
      passwordHash: password?.trim() ? hashPassword(password.trim()) : undefined,
      createdAt: Date.now(),
    };
    this.db.users.push(user);

    // Create a default personal/party space for quick start
    const defaultSpace: StoredSpace = {
      id: makeId('spc'),
      name: `${cleanName}'s Party`,
      inviteCode: makeInviteCode(),
      ownerId: user.id,
      memberIds: [user.id],
      createdAt: Date.now(),
    };
    this.db.spaces.push(defaultSpace);
    this.save();

    return { ok: true, user, token: signWithSecret(user.id, this.#secret) };
  }

  sendFriendRequest(fromUserId: string, handle: string): { ok: boolean; error?: string; targetUserId?: string } {
    const target = this.findUserByHandle(handle);
    if (!target) return { ok: false, error: `Пользователь "${handle}" не найден` };
    if (target.id === fromUserId) return { ok: false, error: 'Нельзя добавить самого себя' };

    const existing = this.db.friendRequests.find(
      (r) =>
        (r.fromUserId === fromUserId && r.toUserId === target.id) ||
        (r.fromUserId === target.id && r.toUserId === fromUserId),
    );
    if (existing) {
      if (existing.status === 'accepted') return { ok: false, error: 'Вы уже друзья' };
      if (existing.status === 'pending') {
        if (existing.toUserId === fromUserId) {
          existing.status = 'accepted';
          this.save();
          return { ok: true, targetUserId: target.id };
        }
        return { ok: false, error: 'Заявка уже отправлена' };
      }
      existing.status = 'pending';
      existing.fromUserId = fromUserId;
      existing.toUserId = target.id;
      this.save();
      return { ok: true, targetUserId: target.id };
    }

    this.db.friendRequests.push({
      id: makeId('frq'),
      fromUserId,
      toUserId: target.id,
      status: 'pending',
      createdAt: Date.now(),
    });
    this.save();
    return { ok: true, targetUserId: target.id };
  }

  respondFriendRequest(
    userId: string,
    requestId: string,
    action: 'accept' | 'decline',
  ): { ok: boolean; error?: string; otherUserId?: string } {
    const req = this.db.friendRequests.find((r) => r.id === requestId && r.toUserId === userId);
    if (!req) return { ok: false, error: 'Заявка не найдена' };
    req.status = action === 'accept' ? 'accepted' : 'declined';
    this.save();
    return { ok: true, otherUserId: req.fromUserId };
  }

  createSpace(ownerId: string, name: string): StoredSpace {
    const space: StoredSpace = {
      id: makeId('spc'),
      name: name.trim().slice(0, 48) || 'Party Room',
      inviteCode: makeInviteCode(),
      ownerId,
      memberIds: [ownerId],
      createdAt: Date.now(),
    };
    this.db.spaces.push(space);
    this.save();
    return space;
  }

  joinSpaceByCode(userId: string, inviteCode: string): { ok: boolean; space?: StoredSpace; error?: string } {
    const code = inviteCode.trim().toUpperCase();
    const space = this.db.spaces.find((s) => s.inviteCode.toUpperCase() === code);
    if (!space) return { ok: false, error: `Пространство с кодом "${code}" не найдено` };
    if (!space.memberIds.includes(userId)) {
      space.memberIds.push(userId);
      this.save();
    }
    return { ok: true, space };
  }

  inviteFriendToSpace(
    requesterId: string,
    spaceId: string,
    friendUserId: string,
  ): { ok: boolean; space?: StoredSpace; error?: string } {
    const space = this.db.spaces.find((s) => s.id === spaceId && s.memberIds.includes(requesterId));
    if (!space) return { ok: false, error: 'Пространство не найдено' };
    if (!this.getUserById(friendUserId)) return { ok: false, error: 'Друг не найден' };
    if (!space.memberIds.includes(friendUserId)) {
      space.memberIds.push(friendUserId);
      this.save();
    }
    return { ok: true, space };
  }

  getSpaceById(spaceId: string): StoredSpace | null {
    return this.db.spaces.find((s) => s.id === spaceId) ?? null;
  }

  private removeWorktrees(matches: (wt: StoredWorktree) => boolean): Set<string> {
    const removed = new Set<string>();
    this.db.worktrees = this.db.worktrees.filter((wt) => {
      if (!matches(wt)) return true;
      removed.add(wt.id);
      this.publishers.delete(wt.id);
      return false;
    });
    return removed;
  }

  deleteSpace(
    userId: string,
    spaceId: string,
  ): { ok: boolean; error?: string; affectedUserIds?: string[] } {
    const idx = this.db.spaces.findIndex((s) => s.id === spaceId);
    if (idx === -1) return { ok: false, error: 'Пространство не найдено' };
    const space = this.db.spaces[idx]!;
    if (space.ownerId !== userId) {
      return { ok: false, error: 'Удалить пространство может только его владелец' };
    }
    const affectedUserIds = [...space.memberIds];
    const removedWtIds = this.removeWorktrees((w) => w.spaceId === spaceId);
    this.db.spaces.splice(idx, 1);
    this.db.chatMessages = this.db.chatMessages.filter((m) => m.spaceId !== spaceId);
    this.db.sideComments = this.db.sideComments.filter((c) => !removedWtIds.has(c.worktreeId));
    this.db.partyEmojis = this.db.partyEmojis.filter((e) => e.spaceId !== spaceId);
    this.save();
    return { ok: true, affectedUserIds };
  }

  leaveSpace(
    userId: string,
    spaceId: string,
  ): { ok: boolean; error?: string; affectedUserIds?: string[] } {
    const space = this.db.spaces.find((s) => s.id === spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return { ok: false, error: 'Пространство не найдено' };
    }
    if (space.ownerId === userId) {
      return { ok: false, error: 'Владелец может удалить пространство вместо выхода' };
    }
    const affectedUserIds = [...space.memberIds];
    space.memberIds = space.memberIds.filter((id) => id !== userId);
    if (space.roles) delete space.roles[userId];
    if (space.voiceMutedIds) {
      space.voiceMutedIds = space.voiceMutedIds.filter((id) => id !== userId);
    }
    this.removeWorktrees((w) => w.spaceId === spaceId && w.ownerId === userId);
    this.save();
    return { ok: true, affectedUserIds };
  }

  getMemberRole(spaceId: string, userId: string): SpaceRole {
    const space = this.getSpaceById(spaceId);
    if (!space) return 'member';
    return getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, userId);
  }

  isVoiceServerMuted(spaceId: string, userId: string): boolean {
    const space = this.getSpaceById(spaceId);
    return Boolean(space?.voiceMutedIds?.includes(userId));
  }

  setMemberRole(
    actorId: string,
    spaceId: string,
    targetUserId: string,
    nextRole: AssignableSpaceRole,
  ): { ok: boolean; error?: string; space?: StoredSpace } {
    const space = this.getSpaceById(spaceId);
    if (!space || !space.memberIds.includes(actorId)) {
      return { ok: false, error: 'Пространство не найдено' };
    }
    if (actorId === targetUserId || !space.memberIds.includes(targetUserId)) {
      return { ok: false, error: 'Участник не найден в пространстве' };
    }
    const actorRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, actorId);
    const targetRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, targetUserId);
    if (!canAssignSpaceRole(actorRole, targetRole, nextRole)) {
      return { ok: false, error: 'Недостаточно прав для изменения роли этого участника' };
    }
    if (!space.roles) space.roles = {};
    if (nextRole === 'member') {
      delete space.roles[targetUserId];
    } else {
      space.roles[targetUserId] = nextRole;
    }
    this.save();
    return { ok: true, space };
  }

  setVoiceServerMuted(
    actorId: string,
    spaceId: string,
    targetUserId: string,
    muted: boolean,
  ): { ok: boolean; error?: string; space?: StoredSpace } {
    const space = this.getSpaceById(spaceId);
    if (!space || !space.memberIds.includes(actorId)) {
      return { ok: false, error: 'Пространство не найдено' };
    }
    if (actorId === targetUserId || !space.memberIds.includes(targetUserId)) {
      return { ok: false, error: 'Участник не найден в пространстве' };
    }
    const actorRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, actorId);
    const targetRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, targetUserId);
    if (!canModerateVoice(actorRole, targetRole)) {
      return { ok: false, error: 'Недостаточно прав для модерации голосового канала' };
    }
    const set = new Set(space.voiceMutedIds ?? []);
    if (muted) {
      set.add(targetUserId);
    } else {
      set.delete(targetUserId);
    }
    space.voiceMutedIds = [...set];
    this.save();
    return { ok: true, space };
  }

  kickMemberFromSpace(
    actorId: string,
    spaceId: string,
    targetUserId: string,
  ): { ok: boolean; error?: string; affectedUserIds?: string[]; spaceName?: string } {
    const space = this.getSpaceById(spaceId);
    if (!space || !space.memberIds.includes(actorId)) {
      return { ok: false, error: 'Пространство не найдено' };
    }
    if (actorId === targetUserId || !space.memberIds.includes(targetUserId)) {
      return { ok: false, error: 'Участник не найден в пространстве' };
    }
    const actorRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, actorId);
    const targetRole = getSpaceRole({ ownerId: space.ownerId, memberRoles: space.roles }, targetUserId);
    if (!canKickFromSpace(actorRole, targetRole)) {
      return { ok: false, error: 'Недостаточно прав для удаления этого участника из пространства' };
    }
    const affectedUserIds = [...space.memberIds];
    space.memberIds = space.memberIds.filter((id) => id !== targetUserId);
    if (space.roles) delete space.roles[targetUserId];
    if (space.voiceMutedIds) {
      space.voiceMutedIds = space.voiceMutedIds.filter((id) => id !== targetUserId);
    }
    this.removeWorktrees((w) => w.spaceId === spaceId && w.ownerId === targetUserId);
    this.save();
    return { ok: true, affectedUserIds, spaceName: space.name };
  }

  publishWorktrees(
    ownerId: string,
    spaceId: string,
    payloads: PublishedWorktreePayload[],
    connection: object,
  ): StoredSpace | null {
    const space = this.db.spaces.find((s) => s.id === spaceId && s.memberIds.includes(ownerId));
    if (!space) return null;

    const now = Date.now();
    this.unpublish(connection);
    const keptIds = new Set<string>();

    for (const p of payloads) {
      if (p.visibility === 'private') continue;
      const existing = this.findPublication(ownerId, spaceId, p.localId);
      const legacyId = `wt:${ownerId}:${p.localId}`;
      const globalId = existing?.id ?? (this.getWorktreeById(legacyId)
        ? `wt:${ownerId}:${spaceId}:${p.localId}` : legacyId);
      keptIds.add(globalId);
      this.publishers.set(globalId, connection);
      if (existing) {
        existing.projectKey = p.projectKey;
        existing.projectName = p.projectName;
        existing.name = p.name;
        existing.branch = p.branch;
        existing.visibility = p.visibility;
        if (p.visibility === 'diff_only') existing.cachedEvents = [];
        existing.agentStatus = p.agentStatus;
        existing.agentType = p.agentType;
        existing.diffSummary = p.diffSummary;
        existing.sharedPorts = p.sharedPorts ?? [];
        existing.whitelistedScripts = p.whitelistedScripts ?? [];
        existing.lastSeenAt = now;
      } else {
        this.db.worktrees.push({
          id: globalId,
          localId: p.localId,
          spaceId,
          projectKey: p.projectKey,
          projectName: p.projectName,
          name: p.name,
          branch: p.branch,
          ownerId,
          visibility: p.visibility,
          agentStatus: p.agentStatus,
          agentType: p.agentType,
          diffSummary: p.diffSummary,
          sharedPorts: p.sharedPorts ?? [],
          whitelistedScripts: p.whitelistedScripts ?? [],
          cachedEvents: [],
          lastSeenAt: now,
        });
      }
    }

    // Remove worktrees that owner switched to private or deleted
    const removedIds = this.removeWorktrees(
      (w) => w.ownerId === ownerId && w.spaceId === spaceId && !keptIds.has(w.id),
    );
    if (removedIds.size > 0) {
      this.db.sideComments = this.db.sideComments.filter((c) => !removedIds.has(c.worktreeId));
    }
    this.save();
    return space;
  }

  recordModeActivity(
    ownerId: string,
    spaceId: string,
    localWorktreeId: string,
    mode: SessionMode,
    ts = Date.now(),
  ): { wt: StoredWorktree; leadingChanged: boolean } | null {
    const wt = this.findPublication(ownerId, spaceId, localWorktreeId);
    if (!wt || wt.visibility !== 'party') return null;
    const prev = wt.lastActivityByMode ?? {};
    const prevLeader = (['chat', 'tui', 'pty'] as const).reduce<SessionMode | null>(
      (best, m) => ((prev[m] ?? 0) > (best ? (prev[best] ?? 0) : 0) ? m : best),
      null,
    );
    wt.lastActivityByMode = { ...prev, [mode]: Math.max(prev[mode] ?? 0, ts) };
    wt.lastSeenAt = Math.max(wt.lastSeenAt, ts);
    const nextLeader = (['chat', 'tui', 'pty'] as const).reduce<SessionMode | null>(
      (best, m) =>
        (wt.lastActivityByMode?.[m] ?? 0) > (best ? (wt.lastActivityByMode?.[best] ?? 0) : 0)
          ? m
          : best,
      null,
    );
    this.queuedSave ??= setTimeout(() => {
      try {
        this.save();
      } catch {
        console.error('Relay database write failed; pending output retained for retry');
      }
    }, 500);
    return { wt, leadingChanged: prevLeader !== nextLeader };
  }

  recordAgentEvent(
    ownerId: string,
    spaceId: string,
    localWorktreeId: string,
    event: AgentEvent,
    sourceMode: SessionMode = 'chat',
  ): StoredWorktree | null {
    const wt = this.findPublication(ownerId, spaceId, localWorktreeId);
    if (!wt || wt.visibility !== 'party') return null;

    const now = Date.now();
    wt.lastSeenAt = now;
    if (
      event.type === 'user_message' ||
      event.type === 'assistant_text' ||
      event.type === 'tool_call'
    ) {
      const prevActivity = wt.lastActivityByMode ?? {};
      wt.lastActivityByMode = {
        ...prevActivity,
        [sourceMode]: Math.max(prevActivity[sourceMode] ?? 0, event.ts || now),
      };
    }

    if (event.type === 'status') {
      wt.agentStatus = event.state;
      if (event.thread || event.runId) {
        const idx = wt.cachedEvents.findIndex(
          (e) =>
            e.type === 'status' &&
            e.thread?.id === event.thread?.id &&
            e.runId === event.runId,
        );
        if (idx >= 0) {
          wt.cachedEvents[idx] = event;
        } else {
          wt.cachedEvents.push(event);
        }
      }
    } else if (event.type === 'assistant_text') {
      const idx = wt.cachedEvents.findIndex(
        (e) => e.type === 'assistant_text' && e.messageId === event.messageId &&
          e.thread?.id === event.thread?.id && e.runId === event.runId,
      );
      if (idx >= 0) {
        const prev = wt.cachedEvents[idx] as Extract<AgentEvent, { type: 'assistant_text' }>;
        wt.cachedEvents[idx] = {
          ...prev,
          ts: Math.max(prev.ts, event.ts),
          delta: prev.delta + event.delta,
          done: event.done ?? prev.done,
        };
      } else {
        wt.cachedEvents.push(event);
      }
    } else if (event.type === 'thinking') {
      const idx = wt.cachedEvents.findIndex(
        (e) =>
          e.type === 'thinking' &&
          e.messageId === event.messageId &&
          e.thread?.id === event.thread?.id &&
          e.runId === event.runId,
      );
      if (idx >= 0) {
        const prev = wt.cachedEvents[idx] as Extract<AgentEvent, { type: 'thinking' }>;
        wt.cachedEvents[idx] = {
          ...prev,
          ts: Math.max(prev.ts, event.ts),
          delta: prev.delta + event.delta,
          collapsed: event.collapsed ?? prev.collapsed,
        };
      } else {
        wt.cachedEvents.push(event);
      }
    } else if (event.type === 'tool_call') {
      const idx = wt.cachedEvents.findIndex(
        (e) =>
          e.type === 'tool_call' &&
          e.callId === event.callId &&
          e.thread?.id === event.thread?.id &&
          e.runId === event.runId,
      );
      if (idx >= 0) {
        const prev = wt.cachedEvents[idx] as Extract<AgentEvent, { type: 'tool_call' }>;
        wt.cachedEvents[idx] = {
          ...prev,
          ...event,
          inputSummary: event.inputSummary || prev.inputSummary,
        };
      } else {
        wt.cachedEvents.push(event);
      }
    } else {
      wt.cachedEvents.push(event);
    }

    if (wt.cachedEvents.length > CACHED_EVENT_LIMIT) {
      wt.cachedEvents = trimCachedEvents(wt.cachedEvents, CACHED_EVENT_LIMIT);
    }
    // Keep the live feed immediate without rewriting and fsyncing the entire
    // database on every token. Completion and status changes flush immediately.
    if ((event.type === 'assistant_text' && !event.done) || event.type === 'thinking') {
      this.queuedSave ??= setTimeout(() => {
        try {
          this.save();
        } catch {
          console.error('Relay database write failed; pending output retained for retry');
        }
      }, 500);
    } else {
      this.save();
    }
    return wt;
  }

  updateDiffSummary(
    ownerId: string,
    spaceId: string,
    localWorktreeId: string,
    diffSummary: DiffFileSummary[],
  ): StoredWorktree | null {
    const wt = this.findPublication(ownerId, spaceId, localWorktreeId);
    if (!wt) return null;
    wt.diffSummary = diffSummary;
    wt.lastSeenAt = Date.now();
    this.save();
    return wt;
  }

  findPublication(ownerId: string, spaceId: string, localId: string): StoredWorktree | undefined {
    return this.db.worktrees.find((w) =>
      w.ownerId === ownerId && w.spaceId === spaceId && w.localId === localId);
  }

  getWorktreeById(worktreeId: string): StoredWorktree | null {
    return this.db.worktrees.find((w) => w.id === worktreeId) ?? null;
  }

  addPartyChatMessage(
    spaceId: string,
    authorId: string,
    text: string,
    voiceNote?: PartyVoiceNote,
    onEvict?: (evicted: PartyChatMessage) => void,
    attachments?: PartyChatAttachment[],
  ): PartyChatMessage | null {
    const space = this.db.spaces.find((s) => s.id === spaceId && s.memberIds.includes(authorId));
    const user = this.getUserById(authorId);
    const trimmed = text.trim();
    const cleanAttachments = attachments && attachments.length > 0 ? attachments : undefined;
    if (!space || !user || (!trimmed && !voiceNote && !cleanAttachments)) return null;

    const msg: PartyChatMessage = {
      id: makeId('msg'),
      spaceId,
      authorId,
      authorHandle: this.getPublicHandle(user),
      authorColor: user.avatarColor,
      text: trimmed.slice(0, 2000),
      ...(voiceNote ? { voiceNote } : {}),
      ...(cleanAttachments ? { attachments: cleanAttachments } : {}),
      createdAt: Date.now(),
    };
    this.db.chatMessages.push(msg);
    const spaceMsgs = this.db.chatMessages.filter((m) => m.spaceId === spaceId);
    if (spaceMsgs.length > 200) {
      const evicted = spaceMsgs[0]!;
      this.db.chatMessages = this.db.chatMessages.filter((m) => m.id !== evicted.id);
      onEvict?.(evicted);
    }
    this.save();
    return msg;
  }

  findVoiceNoteMessage(spaceId: string, noteId: string): PartyChatMessage | null {
    return (
      this.db.chatMessages.find(
        (m) => m.spaceId === spaceId && m.voiceNote?.id === noteId,
      ) ?? null
    );
  }

  getActiveVoiceNoteIds(): Set<string> {
    const ids = new Set<string>();
    for (const m of this.db.chatMessages) {
      if (m.voiceNote?.id) ids.add(m.voiceNote.id);
    }
    return ids;
  }

  listPartyEmojis(spaceId: string, viewerId?: string): PartyEmoji[] {
    const viewerAnonymous = Boolean(viewerId && this.getUserById(viewerId)?.anonymousMode);
    return this.db.partyEmojis
      .filter((e) => e.spaceId === spaceId)
      .map((e) => {
        const creator = this.getUserById(e.createdById);
        return {
          ...e,
          createdByHandle: creator
            ? this.getPublicHandle(creator, viewerAnonymous)
            : formatDisplayHandle(e.createdByHandle, viewerAnonymous),
        };
      });
  }

  getPartyEmoji(spaceId: string, emojiId: string): PartyEmoji | null {
    return this.db.partyEmojis.find((e) => e.spaceId === spaceId && e.id === emojiId) ?? null;
  }

  validateNewPartyEmoji(
    spaceId: string,
    userId: string,
    rawName: string,
  ): { ok: true; cleanName: string } | { ok: false; status: number; error: string } {
    const space = this.getSpaceById(spaceId);
    if (!space || !space.memberIds.includes(userId)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому пространству' };
    }
    const cleanName = rawName.trim();
    if (!isValidPartyEmojiName(cleanName)) {
      return {
        ok: false,
        status: 400,
        error: 'Имя смайлика должно содержать 2–32 символа: латиница, цифры и _',
      };
    }
    const existing = this.db.partyEmojis.filter((e) => e.spaceId === spaceId);
    if (existing.length >= PARTY_EMOJI_MAX_PER_SPACE) {
      return {
        ok: false,
        status: 409,
        error: `Достигнут лимит: максимум ${PARTY_EMOJI_MAX_PER_SPACE} смайликов на пати`,
      };
    }
    const lower = cleanName.toLowerCase();
    if (existing.some((e) => e.name.toLowerCase() === lower)) {
      return {
        ok: false,
        status: 409,
        error: `Смайлик :${cleanName}: уже существует в этой пати`,
      };
    }
    return { ok: true, cleanName };
  }

  addPartyEmoji(
    spaceId: string,
    creatorId: string,
    input: {
      id: string;
      name: string;
      animated: boolean;
      width: number;
      height: number;
      sizeBytes: number;
    },
  ): { ok: true; emoji: PartyEmoji } | { ok: false; status: number; error: string } {
    const check = this.validateNewPartyEmoji(spaceId, creatorId, input.name);
    if (!check.ok) return check;
    const user = this.getUserById(creatorId);
    if (!user) return { ok: false, status: 404, error: 'Пользователь не найден' };

    const emoji: PartyEmoji = {
      id: input.id,
      spaceId,
      name: check.cleanName,
      mimeType: 'image/webp',
      animated: input.animated,
      width: input.width,
      height: input.height,
      sizeBytes: input.sizeBytes,
      createdById: creatorId,
      createdByHandle: this.getPublicHandle(user),
      createdAt: Date.now(),
    };
    this.db.partyEmojis.push(emoji);
    this.save();
    return { ok: true, emoji };
  }

  deletePartyEmoji(
    spaceId: string,
    emojiId: string,
    actorId: string,
  ): { ok: true; emoji: PartyEmoji; memberIds: string[] } | { ok: false; status: number; error: string } {
    const space = this.getSpaceById(spaceId);
    if (!space || !space.memberIds.includes(actorId)) {
      return { ok: false, status: 403, error: 'Нет доступа к этому пространству' };
    }
    const idx = this.db.partyEmojis.findIndex((e) => e.spaceId === spaceId && e.id === emojiId);
    if (idx === -1) {
      return { ok: false, status: 404, error: 'Смайлик не найден' };
    }
    const emoji = this.db.partyEmojis[idx]!;
    if (!canDeletePartyEmoji(space.ownerId, emoji.createdById, actorId)) {
      return {
        ok: false,
        status: 403,
        error: 'Удалить смайлик может только его автор или хост пати',
      };
    }
    this.db.partyEmojis.splice(idx, 1);
    this.save();
    return { ok: true, emoji, memberIds: [...space.memberIds] };
  }

  findChatAttachment(
    spaceId: string,
    fileId: string,
  ): { message: PartyChatMessage; attachment: PartyChatAttachment } | null {
    for (const m of this.db.chatMessages) {
      if (m.spaceId !== spaceId || !m.attachments) continue;
      const att = m.attachments.find((a) => a.id === fileId);
      if (att) return { message: m, attachment: att };
    }
    return null;
  }

  getActiveChatFileIds(): Set<string> {
    const ids = new Set<string>();
    for (const m of this.db.chatMessages) {
      for (const att of m.attachments ?? []) {
        if (!att.expired) ids.add(att.id);
      }
    }
    return ids;
  }

  markChatAttachmentExpired(spaceId: string, fileId: string): boolean {
    const found = this.findChatAttachment(spaceId, fileId);
    if (!found || found.attachment.expired) return false;
    found.attachment.expired = true;
    delete found.attachment.textPreview;
    this.save();
    return true;
  }

  markExpiredChatAttachments(
    now = Date.now(),
    isMissingOnDisk?: (spaceId: string, fileId: string) => boolean,
  ): number {
    let changed = 0;
    for (const m of this.db.chatMessages) {
      if (!m.attachments?.length) continue;
      for (const att of m.attachments) {
        if (att.expired) continue;
        if (now >= att.expiresAt || isMissingOnDisk?.(m.spaceId, att.id)) {
          att.expired = true;
          delete att.textPreview;
          changed++;
        }
      }
    }
    if (changed > 0) this.save();
    return changed;
  }

  addSideComment(
    authorId: string,
    worktreeId: string,
    anchorType: 'message' | 'diff_line',
    anchorId: string,
    text: string,
    emoji?: string,
  ): SideComment | null {
    const wt = this.getWorktreeById(worktreeId);
    const user = this.getUserById(authorId);
    if (!wt || !user || wt.visibility === 'private') return null;
    if (wt.visibility === 'diff_only' && anchorType === 'message') return null;
    const space = this.getSpaceById(wt.spaceId);
    if (!space || !space.memberIds.includes(authorId)) return null;

    const comment: SideComment = {
      id: makeId('cmt'),
      worktreeId,
      anchorType,
      anchorId,
      authorId,
      authorHandle: this.getPublicHandle(user),
      authorColor: user.avatarColor,
      text: sanitizeReviewText(text.trim(), redactSecrets).slice(0, 1000),
      emoji,
      createdAt: Date.now(),
    };
    this.db.sideComments.push(comment);
    this.save();
    return comment;
  }

  replaceReviewComments(
    ownerId: string,
    worktreeId: string,
    incoming: Array<{
      id: string;
      anchorId: string;
      text: string;
      reviewMeta: ReviewCommentMeta;
    }>,
  ): SideComment[] | null {
    const wt = this.getWorktreeById(worktreeId);
    const user = this.getUserById(ownerId);
    if (!wt || !user || wt.ownerId !== ownerId || wt.visibility === 'private') return null;
    const space = this.getSpaceById(wt.spaceId);
    if (!space || !space.memberIds.includes(ownerId)) return null;

    // Preserve manual side comments; replace previous review findings for this worktree.
    this.db.sideComments = this.db.sideComments.filter(
      (c) => !(c.worktreeId === worktreeId && Boolean(c.reviewMeta)),
    );

    const now = Date.now();
    const created: SideComment[] = [];
    for (const item of incoming) {
      if (isSecretFile(item.reviewMeta.file)) continue;
      const cleanText = sanitizeReviewText(item.text.trim(), redactSecrets).slice(0, 1000);
      if (!cleanText) continue;
      const cleanSuggestion = item.reviewMeta.suggestion
        ? sanitizeReviewText(item.reviewMeta.suggestion.trim(), redactSecrets).slice(0, 1000)
        : undefined;
      const comment: SideComment = {
        id: item.id,
        worktreeId,
        anchorType: 'diff_line',
        anchorId: item.anchorId,
        authorId: ownerId,
        authorHandle: this.getPublicHandle(user),
        authorColor: user.avatarColor,
        text: cleanText,
        createdAt: now,
        reviewMeta: {
          ...item.reviewMeta,
          ...(cleanSuggestion !== undefined ? { suggestion: cleanSuggestion } : {}),
        },
      };
      this.db.sideComments.push(comment);
      created.push(comment);
    }

    this.save();
    return created;
  }

  getSideComments(worktreeId: string, viewerId?: string): SideComment[] {
    const wt = this.getWorktreeById(worktreeId);
    if (!wt || wt.visibility === 'private') return [];
    const viewerAnonymous = Boolean(viewerId && this.getUserById(viewerId)?.anonymousMode);
    return this.db.sideComments
      .filter((c) => {
        if (c.worktreeId !== worktreeId) return false;
        if (wt.visibility === 'diff_only' && c.anchorType === 'message') return false;
        if (c.reviewMeta && isSecretFile(c.reviewMeta.file)) return false;
        return true;
      })
      .map((c) => {
        const author = this.getUserById(c.authorId);
        return {
          ...c,
          authorHandle: author
            ? this.getPublicHandle(author, viewerAnonymous)
            : formatDisplayHandle(c.authorHandle, viewerAnonymous),
        };
      });
  }

  getRelatedUserIds(userId: string): Set<string> {
    const related = new Set<string>([userId]);
    for (const r of this.db.friendRequests) {
      if (r.fromUserId === userId) related.add(r.toUserId);
      if (r.toUserId === userId) related.add(r.fromUserId);
    }
    for (const s of this.db.spaces) {
      if (s.memberIds.includes(userId)) {
        for (const m of s.memberIds) related.add(m);
      }
    }
    return related;
  }

  buildSnapshotForUser(
    userId: string,
    onlineUserIds: Set<string>,
    activeWorktreeByUser: Map<string, string | null>,
    watchersByWorktree: Map<string, Set<string>>,
    watcherActivityByUser?: Map<string, WatcherActivity>,
    streamByWorktree?: Map<string, StreamInfo>,
    isChatFileAlive?: (spaceId: string, fileId: string, now: number) => boolean,
    now = Date.now(),
  ) {
    const me = this.getUserById(userId);
    if (!me) return null;
    const viewerAnonymous = Boolean(me.anonymousMode);

    const pub = (uid: string): PartyUser | null => {
      const u = this.getUserById(uid);
      if (!u) return null;
      const user = this.toPublicUser(u, onlineUserIds, activeWorktreeByUser, {
        viewerAnonymous,
        isSelf: uid === userId,
      });
      if (user.activeWorktreeId) {
        const wt = this.getWorktreeById(user.activeWorktreeId);
        if (!wt || !this.getSpaceById(wt.spaceId)?.memberIds.includes(userId)) user.activeWorktreeId = null;
      }
      return user;
    };

    const friends: PartyUser[] = [];
    const incomingRequests: FriendRequestItem[] = [];
    const outgoingRequests: FriendRequestItem[] = [];

    for (const r of this.db.friendRequests) {
      const fromU = pub(r.fromUserId);
      const toU = pub(r.toUserId);
      if (!fromU || !toU) continue;
      if (r.status === 'accepted') {
        if (r.fromUserId === userId) friends.push(toU);
        else if (r.toUserId === userId) friends.push(fromU);
      } else if (r.status === 'pending') {
        const item: FriendRequestItem = {
          id: r.id,
          fromUser: fromU,
          toUser: toU,
          status: r.status,
          createdAt: r.createdAt,
        };
        if (r.toUserId === userId) incomingRequests.push(item);
        else if (r.fromUserId === userId) outgoingRequests.push(item);
      }
    }

    const spaces: PartySpace[] = this.db.spaces
      .filter((s) => s.memberIds.includes(userId))
      .map((s) => {
        const members = s.memberIds
          .map((id) => pub(id))
          .filter((u): u is PartyUser => Boolean(u));

        const worktrees: RemoteWorktree[] = this.db.worktrees
          .filter((w) => w.spaceId === s.id && w.visibility !== 'private')
          .map((w) => {
            const owner = this.getUserById(w.ownerId);
            const live = this.isPublished(w.id) && onlineUserIds.has(w.ownerId);
            const watcherSet = watchersByWorktree.get(w.id) ?? new Set<string>();
            const watchers: WorktreeWatcher[] = Array.from(watcherSet)
              .filter((wid) => s.memberIds.includes(wid))
              .map((wid) => {
                const u = pub(wid);
                if (!u) return null;
                return {
                  ...u,
                  activity: watcherActivityByUser?.get(wid) ?? 'chat',
                };
              })
              .filter((u): u is WorktreeWatcher => Boolean(u));
            return {
              id: w.id,
              localId: w.localId,
              spaceId: w.spaceId,
              projectKey: w.projectKey,
              projectName: w.projectName,
              name: w.name,
              branch: w.branch,
              ownerId: w.ownerId,
              ownerHandle: owner ? this.getPublicHandle(owner, viewerAnonymous) : 'unknown',
              ownerColor: owner?.avatarColor ?? '#e85d2a',
              visibility: w.visibility,
              isOnline: live,
              agentStatus: live ? w.agentStatus : 'idle',
              agentType: w.agentType,
              ...(w.visibility === 'party' ? { threads: cachedThreads(w.cachedEvents) } : {}),
              diffSummary: live ? w.diffSummary : [],
              sharedPorts: live && w.visibility === 'party' ? w.sharedPorts ?? [] : [],
              whitelistedScripts: live && w.visibility === 'party' ? w.whitelistedScripts ?? [] : [],
              streamInfo: live && w.visibility === 'party' ? streamByWorktree?.get(w.id) ?? null : null,
              ...(w.visibility === 'party' && w.lastActivityByMode
                ? { lastActivityByMode: { ...w.lastActivityByMode } }
                : {}),
              watchers,
              lastSeenAt: w.lastSeenAt,
            };
          });

        const chatMessages = this.db.chatMessages
          .filter((m) => m.spaceId === s.id)
          .map((m) => {
            const author = this.getUserById(m.authorId);
            const attachments = m.attachments?.map((att) => {
              const expired = Boolean(
                att.expired ||
                  now >= att.expiresAt ||
                  (isChatFileAlive && !isChatFileAlive(s.id, att.id, now)),
              );
              if (expired) {
                const { textPreview: _dropPreview, ...rest } = att;
                return { ...rest, expired: true };
              }
              return { ...att };
            });
            return {
              ...m,
              ...(attachments ? { attachments } : {}),
              authorHandle: author
                ? this.getPublicHandle(author, viewerAnonymous)
                : formatDisplayHandle(m.authorHandle, viewerAnonymous),
            };
          });
        return {
          id: s.id,
          name: s.name,
          inviteCode: s.inviteCode,
          ownerId: s.ownerId,
          memberRoles: s.roles ? { ...s.roles } : {},
          voiceMutedUserIds: s.voiceMutedIds ? [...s.voiceMutedIds] : [],
          members,
          worktrees,
          chatMessages,
          emojis: this.listPartyEmojis(s.id, userId),
        };
      });

    return {
      supportsDrafts: true,
      supportsThreadHistory: true,
      user: this.toPublicUser(me, onlineUserIds, activeWorktreeByUser, {
        viewerAnonymous,
        isSelf: true,
      }),
      friends,
      incomingRequests,
      outgoingRequests,
      spaces,
    };
  }
}
