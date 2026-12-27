import type { VoiceParticipant } from '@partyvibe/shared';

export interface VoiceRosterDiff {
  joined: string[];
  left: string[];
}

export function voiceRosterIds(
  participants: readonly Pick<VoiceParticipant, 'userId'>[] | undefined,
  selfUserId: string | null | undefined,
): Set<string> {
  const ids = new Set<string>();
  for (const participant of participants ?? []) {
    if (!participant.userId || participant.userId === selfUserId) continue;
    ids.add(participant.userId);
  }
  return ids;
}

export function diffVoiceRoster(
  previous: ReadonlySet<string>,
  participants: readonly Pick<VoiceParticipant, 'userId'>[] | undefined,
  selfUserId: string | null | undefined,
): { diff: VoiceRosterDiff; next: Set<string> } {
  const next = voiceRosterIds(participants, selfUserId);
  const joined: string[] = [];
  const left: string[] = [];
  for (const id of next) {
    if (!previous.has(id)) joined.push(id);
  }
  for (const id of previous) {
    if (!next.has(id)) left.push(id);
  }
  joined.sort();
  left.sort();
  return { diff: { joined, left }, next };
}
