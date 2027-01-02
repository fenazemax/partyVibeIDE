import {
  AGENT_DRAFT_TEXT_LIMIT,
  AgentEventSchema,
  AgentStatusSchema,
  AgentTypeSchema,
  CollaborationIdSchema,
  PartyThreadSchema,
  ReviewCommentMetaSchema,
  SessionModeSchema,
  SoundboardSoundIdSchema,
  TerminalChannelSchema,
  WorktreeVisibilitySchema,
  type PartyWsClientMsg,
} from '@partyvibe/shared';
import { z } from 'zod';

const KiB = 1024;
const MiB = 1024 * KiB;
const id = z.string().max(256).regex(/\S/);
// Local IDs contain the project ID and absolute path; global IDs add the owner and space.
const localWorktreeId = z.string().max(8192).regex(/\S/);
const worktreeId = z.string().max(9216).regex(/\S/);
const local = { spaceId: id, localWorktreeId };
const target = { targetWorktreeId: worktreeId };
const reply = { reqId: id, requesterUserId: id };
const exec = { execId: id, requesterUserId: id, worktreeId };
const scriptName = z.string().max(256).regex(/^[\w][\w:.-]*$/);
const ptySessionId = z.string().max(16 * KiB).regex(/\S/);
const ptyCols = z.number().int().min(2).max(4096);
const ptyRows = z.number().int().min(1).max(4096);
const error = z.string().max(8192).optional();
const port = z.number().int().min(1).max(65535);
const count = z.number().int().safe().nonnegative();

// Check length before asking Zod to parse every entry in an untrusted array.
function list<T extends z.ZodTypeAny>(item: T, max: number) {
  return z.unknown().refine((v) => Array.isArray(v) && v.length <= max).pipe(z.array(item));
}

// Opaque JSON still needs to be present, bounded and safe to re-serialize for peers.
function payload(max: number) {
  return z.unknown().refine((value): value is {} | null => {
    try {
      return value !== undefined && JSON.stringify(value).length <= max;
    } catch {
      return false;
    }
  });
}

const diffSummary = list(z.object({
  path: z.string().min(1).max(8192),
  status: z.enum(['M', 'A', 'D', 'R', '?']),
  additions: count,
  deletions: count,
  isSecret: z.boolean(),
}), 10_000);

const published = z.object({
  localId: localWorktreeId,
  projectKey: CollaborationIdSchema.optional(),
  projectName: z.string().max(512),
  name: z.string().max(512),
  branch: z.string().max(4096),
  visibility: WorktreeVisibilitySchema,
  agentStatus: AgentStatusSchema,
  agentType: AgentTypeSchema.optional(),
  diffSummary,
  sharedPorts: list(z.object({ port, label: z.string().max(256) }), 64),
  whitelistedScripts: list(scriptName, 128),
});

const event = payload(512 * KiB).pipe(AgentEventSchema).refine((e) =>
  Number.isFinite(e.ts) &&
  (e.type !== 'tool_result' || e.exitCode === undefined || Number.isSafeInteger(e.exitCode)) &&
  (e.type !== 'background_tasks' || e.tasks.every((t) =>
    Number.isFinite(t.startedAt) && (t.completedAt === undefined || Number.isFinite(t.completedAt)))));
const point = { x: z.number().min(0).max(1), y: z.number().finite().nonnegative() };
const stroke = z.object({
  id, worktreeId,
  color: z.string().min(1).max(64),
  width: z.number().positive().max(100),
  mode: z.enum(['pen', 'laser']),
  points: list(z.object(point), 4096).refine((points) => points.length > 0),
  createdAt: count,
});
const signal = {
  targetUserId: id,
  signalType: z.enum(['offer', 'answer', 'ice']),
  payload: payload(128 * KiB),
};
const streamInfo = z.object({
  active: z.boolean(),
  title: z.string().max(1024),
  quality: z.enum(['720p30', '1080p60']),
  hasAudio: z.boolean(),
}).nullable();

const headers = payload(64 * KiB).pipe(z.record(
  z.string().max(256).regex(/^[!#$%&'*+.^_`|~\w-]+$/),
  z.string().max(16 * KiB).regex(/^[^\r\n\0]*$/),
));

// Match the desktop preview proxy's decoded request and response limits.
function body(maxBytes: number) {
  return z.string().max(Math.ceil(maxBytes / 3) * 4).refine((s) =>
    s.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(s) && Buffer.byteLength(s, 'base64') <= maxBytes);
}

const clientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('relay.restart.vote'), requestId: CollaborationIdSchema, agree: z.boolean() }),
  z.object({ type: z.literal('ping'), ts: z.number().finite() }),
  z.object({ type: z.literal('worktree.publish'), spaceId: id, worktrees: list(published, 256) }),
  z.object({
    type: z.literal('worktree.watch'), worktreeId: worktreeId.nullable(),
    activity: z.enum(['chat', 'diff', 'files', 'stream', 'drawing']).optional(),
  }),
  z.object({ type: z.literal('agent.event'), ...local, event, sourceMode: SessionModeSchema.optional() }),
  z.object({ type: z.literal('agent.history'), worktreeId }),
  z.object({
    type: z.literal('agent.draft'), ...local, thread: PartyThreadSchema, text: z.string().max(AGENT_DRAFT_TEXT_LIMIT),
  }),
  z.object({ type: z.literal('diff.update'), ...local, diffSummary }),
  z.object({
    type: z.literal('pty.state'), ...local, sessionId: ptySessionId,
    channel: TerminalChannelSchema.optional(),
    agentType: AgentTypeSchema.optional(), active: z.boolean(),
    exitCode: z.number().int().safe().nullable().optional(),
    cols: ptyCols.optional(),
    rows: ptyRows.optional(),
    seq: count.optional(),
    data: z.string().max(64 * KiB).optional(),
  }),
  z.object({
    type: z.literal('pty.output'), ...local, sessionId: ptySessionId,
    channel: TerminalChannelSchema.optional(),
    seq: count.optional(),
    data: z.string().max(64 * KiB),
  }),
  z.object({ type: z.literal('party.chat'), spaceId: id, text: z.string().max(2000).regex(/\S/) }),
  z.object({
    type: z.literal('side.comment'), worktreeId, anchorType: z.enum(['message', 'diff_line']),
    anchorId: z.string().min(1).max(8192), text: z.string().max(1000), emoji: z.string().max(64).optional(),
  }),
  z.object({
    type: z.literal('review.sync'),
    ...local,
    reviewId: id,
    stale: z.boolean().optional(),
    comments: list(
      z.object({
        id,
        anchorId: z.string().min(1).max(8192),
        text: z.string().min(1).max(1000),
        reviewMeta: ReviewCommentMetaSchema,
      }),
      200,
    ),
  }),
  z.object({ type: z.literal('canvas.stroke'), stroke }),
  z.object({ type: z.literal('canvas.cursor'), worktreeId, ...point }),
  z.object({ type: z.literal('canvas.clear'), worktreeId }),
  z.object({ type: z.literal('canvas.pin.add'), worktreeId, id, ...point, text: z.string().max(800).regex(/\S/) }),
  z.object({ type: z.literal('canvas.pin.delete'), worktreeId, pinId: id }),
  z.object({ type: z.literal('voice.join'), spaceId: id, muted: z.boolean().optional() }),
  z.object({ type: z.literal('voice.leave'), spaceId: id }),
  z.object({ type: z.literal('voice.mute'), spaceId: id, muted: z.boolean() }),
  z.object({ type: z.literal('voice.serverMute'), spaceId: id, targetUserId: id, muted: z.boolean() }),
  z.object({ type: z.literal('voice.kick'), spaceId: id, targetUserId: id }),
  z.object({
    type: z.literal('space.setRole'),
    spaceId: id,
    targetUserId: id,
    role: z.enum(['admin', 'moderator', 'member']),
  }),
  z.object({ type: z.literal('space.kick'), spaceId: id, targetUserId: id }),
  z.object({ type: z.literal('voice.signal'), spaceId: id, ...signal }),
  z.object({ type: z.literal('stream.status'), ...local, streamInfo }),
  z.object({ type: z.literal('stream.watch'), ...target }),
  z.object({ type: z.literal('stream.unwatch'), ...target }),
  z.object({ type: z.literal('stream.signal'), worktreeId, ...signal }),
  z.object({
    type: z.literal('tunnel.http.req'), reqId: id, ...target, port, headers,
    method: z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']),
    path: z.string().max(16 * KiB).regex(/^\/(?!\/)[\x21-\x7e]*$/).refine((p) => !/[\\#]/.test(p)),
    bodyBase64: body(MiB).optional(),
  }),
  z.object({
    type: z.literal('tunnel.http.res'), ...reply, status: z.number().int().min(200).max(599),
    headers, bodyBase64: body(6 * MiB), error,
  }),
  z.object({ type: z.literal('exec.request'), ...target, scriptName }),
  z.object({ type: z.literal('exec.decision'), ...exec, approved: z.boolean() }),
  z.object({
    type: z.literal('exec.output'), ...exec, chunk: z.string().max(MiB),
    done: z.boolean().optional(), exitCode: z.number().int().safe().optional(),
  }),
  z.object({
    type: z.literal('rpc.request'), reqId: id, ...target,
    method: z.enum(['fs.tree', 'fs.read', 'git.fileDiff', 'git.exportSnapshot', 'media.read']),
    params: payload(32 * KiB).pipe(z.record(z.unknown())),
  }),
  z.object({ type: z.literal('rpc.response'), ...reply, ok: z.boolean(), data: payload(8 * MiB).optional(), error }),
  z.object({
    type: z.literal('prediction.create'),
    spaceId: id,
    preset: z.enum(['no_errors', 'more_than_5_files', 'under_60s', 'agent_apologizes', 'custom']),
    question: z.string().max(160).regex(/\S/),
    optionA: z.string().max(60).regex(/\S/),
    optionB: z.string().max(60).regex(/\S/),
    targetWorktreeId: worktreeId.optional(),
    lockSeconds: z.number().int().min(10).max(120).optional(),
  }),
  z.object({
    type: z.literal('prediction.bet'),
    spaceId: id,
    predictionId: id,
    outcome: z.enum(['A', 'B']),
    amount: z.number().int().min(1).max(1_000_000),
  }),
  z.object({ type: z.literal('prediction.lock'), spaceId: id, predictionId: id }),
  z.object({
    type: z.literal('prediction.resolve'),
    spaceId: id,
    predictionId: id,
    winningOutcome: z.enum(['A', 'B']),
  }),
  z.object({ type: z.literal('prediction.cancel'), spaceId: id, predictionId: id }),
  z.object({ type: z.literal('bingo.new'), spaceId: id }),
  z.object({
    type: z.literal('bingo.toggle'),
    spaceId: id,
    cardId: id,
    cellIndex: z.number().int().min(0).max(8),
  }),
  z.object({
    type: z.literal('bingo.edit'),
    spaceId: id,
    cardId: id,
    cellIndex: z.number().int().min(0).max(8),
    text: z.string().max(90).regex(/\S/),
  }),
  z.object({
    type: z.literal('prompt.suggest'),
    worktreeId,
    text: z.string().max(1000).regex(/\S/),
  }),
  z.object({
    type: z.literal('prompt.suggest.dismiss'),
    worktreeId,
    suggestionId: id,
  }),
  z.object({
    type: z.literal('prompt.suggest.pause'),
    worktreeId,
    paused: z.boolean(),
  }),
  z.object({
    type: z.literal('question.vote'),
    worktreeId,
    requestId: id,
    fieldKey: z.string().min(1).max(128),
    optionValue: z.string().min(1).max(512),
    multiple: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('challenge.optin'),
    worktreeId,
    enabled: z.boolean(),
  }),
  z.object({
    type: z.literal('challenge.spin'),
    spaceId: id,
    worktreeId,
  }),
  z.object({
    type: z.literal('challenge.respond'),
    spaceId: id,
    worktreeId,
    challengeId: id,
    action: z.enum(['accept', 'skip', 'complete']),
  }),
  z.object({
    type: z.literal('challenge.item.add'),
    spaceId: id,
    text: z.string().max(120).regex(/\S/),
  }),
  z.object({
    type: z.literal('challenge.item.remove'),
    spaceId: id,
    itemId: id,
  }),
  z.object({
    type: z.literal('soundboard.play'),
    spaceId: id,
    soundId: SoundboardSoundIdSchema,
  }),
]);

export function parseClientMessage(input: unknown): PartyWsClientMsg | null {
  const result = clientMessage.safeParse(input);
  return result.success ? result.data : null;
}
