import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  canAssignSpaceRole,
  canKickFromSpace,
  canModerateVoice,
  getAssignableSpaceRoles,
  getSpaceRole,
} from '@partyvibe/shared';
import { parseClientMessage } from '../src/messages.ts';
import { PartyServerStore } from '../src/store.ts';

function tempDataDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'partyvibe-roles-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('space role hierarchy helpers enforce strict owner > admin > moderator > member permissions', () => {
  // Voice moderation
  assert.equal(canModerateVoice('member', 'member'), false);
  assert.equal(canModerateVoice('moderator', 'member'), true);
  assert.equal(canModerateVoice('moderator', 'moderator'), false);
  assert.equal(canModerateVoice('moderator', 'admin'), false);
  assert.equal(canModerateVoice('moderator', 'owner'), false);
  assert.equal(canModerateVoice('admin', 'member'), true);
  assert.equal(canModerateVoice('admin', 'moderator'), true);
  assert.equal(canModerateVoice('admin', 'admin'), false);
  assert.equal(canModerateVoice('admin', 'owner'), false);
  assert.equal(canModerateVoice('owner', 'admin'), true);
  assert.equal(canModerateVoice('owner', 'moderator'), true);
  assert.equal(canModerateVoice('owner', 'member'), true);
  assert.equal(canModerateVoice('owner', 'owner'), false);

  // Space kick
  assert.equal(canKickFromSpace('member', 'member'), false);
  assert.equal(canKickFromSpace('moderator', 'member'), false);
  assert.equal(canKickFromSpace('admin', 'member'), true);
  assert.equal(canKickFromSpace('admin', 'moderator'), true);
  assert.equal(canKickFromSpace('admin', 'admin'), false);
  assert.equal(canKickFromSpace('admin', 'owner'), false);
  assert.equal(canKickFromSpace('owner', 'admin'), true);
  assert.equal(canKickFromSpace('owner', 'moderator'), true);
  assert.equal(canKickFromSpace('owner', 'member'), true);
  assert.equal(canKickFromSpace('owner', 'owner'), false);

  // Role assignment
  assert.deepEqual(getAssignableSpaceRoles('member', 'member'), []);
  assert.deepEqual(getAssignableSpaceRoles('moderator', 'member'), []);
  assert.deepEqual(getAssignableSpaceRoles('admin', 'member'), ['moderator', 'member']);
  assert.deepEqual(getAssignableSpaceRoles('admin', 'moderator'), ['moderator', 'member']);
  assert.deepEqual(getAssignableSpaceRoles('admin', 'admin'), []);
  assert.deepEqual(getAssignableSpaceRoles('admin', 'owner'), []);
  assert.equal(canAssignSpaceRole('admin', 'member', 'admin'), false);
  assert.deepEqual(getAssignableSpaceRoles('owner', 'admin'), ['admin', 'moderator', 'member']);
  assert.deepEqual(getAssignableSpaceRoles('owner', 'moderator'), ['admin', 'moderator', 'member']);
  assert.deepEqual(getAssignableSpaceRoles('owner', 'member'), ['admin', 'moderator', 'member']);
  assert.deepEqual(getAssignableSpaceRoles('owner', 'owner'), []);

  // getSpaceRole
  const space = { ownerId: 'u-owner', memberRoles: { 'u-admin': 'admin' as const, 'u-mod': 'moderator' as const } };
  assert.equal(getSpaceRole(space, 'u-owner'), 'owner');
  assert.equal(getSpaceRole(space, 'u-admin'), 'admin');
  assert.equal(getSpaceRole(space, 'u-mod'), 'moderator');
  assert.equal(getSpaceRole(space, 'u-other'), 'member');
});

test('parseClientMessage validates voice moderation and space role messages', () => {
  assert.deepEqual(
    parseClientMessage({ type: 'voice.serverMute', spaceId: 'spc-1', targetUserId: 'usr-2', muted: true }),
    { type: 'voice.serverMute', spaceId: 'spc-1', targetUserId: 'usr-2', muted: true },
  );
  assert.deepEqual(
    parseClientMessage({ type: 'voice.kick', spaceId: 'spc-1', targetUserId: 'usr-2' }),
    { type: 'voice.kick', spaceId: 'spc-1', targetUserId: 'usr-2' },
  );
  assert.deepEqual(
    parseClientMessage({ type: 'space.setRole', spaceId: 'spc-1', targetUserId: 'usr-2', role: 'admin' }),
    { type: 'space.setRole', spaceId: 'spc-1', targetUserId: 'usr-2', role: 'admin' },
  );
  assert.deepEqual(
    parseClientMessage({ type: 'space.kick', spaceId: 'spc-1', targetUserId: 'usr-2' }),
    { type: 'space.kick', spaceId: 'spc-1', targetUserId: 'usr-2' },
  );

  // Reject owner assignment and invalid payloads
  assert.equal(
    parseClientMessage({ type: 'space.setRole', spaceId: 'spc-1', targetUserId: 'usr-2', role: 'owner' }),
    null,
  );
  assert.equal(
    parseClientMessage({ type: 'voice.serverMute', spaceId: 'spc-1', targetUserId: 'usr-2', muted: 'yes' }),
    null,
  );
});

test('PartyServerStore persists roles, voice server-mutes, and enforces hierarchy on role changes and kicks', (t) => {
  const dir = tempDataDir(t);
  const store = new PartyServerStore(dir);

  const owner = store.registerOrLogin('owner', 'pass1234').user!;
  const admin = store.registerOrLogin('admin', 'pass1234').user!;
  const mod = store.registerOrLogin('mod', 'pass1234').user!;
  const member = store.registerOrLogin('member', 'pass1234').user!;

  const space = store.createSpace(owner.id, 'Voice Squad');
  assert.equal(store.joinSpaceByCode(admin.id, space.inviteCode).ok, true);
  assert.equal(store.joinSpaceByCode(mod.id, space.inviteCode).ok, true);
  assert.equal(store.joinSpaceByCode(member.id, space.inviteCode).ok, true);

  // Owner promotes admin and mod
  assert.equal(store.setMemberRole(owner.id, space.id, admin.id, 'admin').ok, true);
  assert.equal(store.setMemberRole(owner.id, space.id, mod.id, 'moderator').ok, true);
  assert.equal(store.getMemberRole(space.id, owner.id), 'owner');
  assert.equal(store.getMemberRole(space.id, admin.id), 'admin');
  assert.equal(store.getMemberRole(space.id, mod.id), 'moderator');
  assert.equal(store.getMemberRole(space.id, member.id), 'member');

  // Admin can demote mod -> member and promote back, but cannot touch admin/owner or assign admin
  assert.equal(store.setMemberRole(admin.id, space.id, mod.id, 'member').ok, true);
  assert.equal(store.getMemberRole(space.id, mod.id), 'member');
  assert.equal(store.setMemberRole(admin.id, space.id, mod.id, 'moderator').ok, true);
  assert.equal(store.setMemberRole(admin.id, space.id, member.id, 'admin').ok, false);
  assert.equal(store.setMemberRole(admin.id, space.id, owner.id, 'member').ok, false);

  // Moderator can server-mute member, cannot mute admin/owner
  assert.equal(store.setVoiceServerMuted(mod.id, space.id, member.id, true).ok, true);
  assert.equal(store.isVoiceServerMuted(space.id, member.id), true);
  assert.equal(store.setVoiceServerMuted(mod.id, space.id, admin.id, true).ok, false);
  assert.equal(store.setVoiceServerMuted(mod.id, space.id, owner.id, true).ok, false);
  assert.equal(store.setVoiceServerMuted(member.id, space.id, mod.id, true).ok, false);

  // Roles and voice mutes survive store reload
  const reloaded = new PartyServerStore(dir);
  assert.equal(reloaded.getMemberRole(space.id, admin.id), 'admin');
  assert.equal(reloaded.getMemberRole(space.id, mod.id), 'moderator');
  assert.equal(reloaded.isVoiceServerMuted(space.id, member.id), true);

  // Moderator cannot kick from space; Admin can kick member & mod but not owner; Owner can kick admin
  assert.equal(reloaded.kickMemberFromSpace(mod.id, space.id, member.id).ok, false);
  assert.equal(reloaded.kickMemberFromSpace(admin.id, space.id, owner.id).ok, false);
  const kickMember = reloaded.kickMemberFromSpace(admin.id, space.id, member.id);
  assert.equal(kickMember.ok, true);
  assert.equal(reloaded.isVoiceServerMuted(space.id, member.id), false);

  // Owner can demote admin -> moderator -> member, and kick admin from space
  assert.equal(reloaded.setMemberRole(owner.id, space.id, admin.id, 'moderator').ok, true);
  assert.equal(reloaded.getMemberRole(space.id, admin.id), 'moderator');
  assert.equal(reloaded.setMemberRole(owner.id, space.id, admin.id, 'admin').ok, true);
  const kickAdmin = reloaded.kickMemberFromSpace(owner.id, space.id, admin.id);
  assert.equal(kickAdmin.ok, true);
  assert.equal(reloaded.getSpaceById(space.id)?.memberIds.includes(admin.id), false);
});
