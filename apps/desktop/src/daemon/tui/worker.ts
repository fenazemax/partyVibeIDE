import {
  AgentError,
  TuiRuntime,
  type Effort,
  type RuntimeEvent,
  type ToolCallRecord,
  type TuiAttachmentMeta,
  type TuiSubagentRecord,
} from './runtime';
import { chatGptAgent, type HostCall, UsageLimit } from './chatgpt';

export type RuntimeRequest =
  | { type: 'attach'; client: string; tree: string; legacyTree: string; label: string }
  | { type: 'detach'; client: string }
  | { type: 'answer'; id: number; value?: string; error?: string }
  | { type: 'cli-delta'; id: number; text: string }
  | { type: 'cli-tool'; id: number; tool: ToolCallRecord }
  | { type: 'cli-subagents'; id: number; tasks: TuiSubagentRecord[] }
  | { type: 'cli-done'; id: number; error?: string }
  | { type: 'logout'; account: string }
  | { type: 'theme'; name: string }
  | {
      type: 'import-session';
      client: string;
      id: string;
      title?: string;
      binding?: {
        account: string;
        model: string;
        modelName: string;
        effort: Effort;
        supportedEfforts?: string[];
      };
      messages?: Array<{ role: 'user' | 'assistant'; text: string; created?: number }>;
    }
  | {
      type: 'hydrate-efforts';
      client: string;
      session: string;
      account: string;
      model: string;
      nextModel?: string;
      modelName?: string;
      effort?: Effort;
      supportedEfforts: string[];
      defaultEffort?: string;
    }
  | { type: 'command'; client: string; input: Record<string, unknown> };
export type RuntimeResponse =
  | { type: 'event'; client: string; event: RuntimeEvent }
  | { type: 'consult'; id: number; call: HostCall }
  | {
      type: 'cli-turn';
      id: number;
      account: string;
      model: string;
      effort: Effort;
      tree: string;
      session: string;
      prompt: string;
      attachments?: TuiAttachmentMeta[];
    }
  | { type: 'cli-abort'; id: number }
  | { type: 'withdraw'; id: number }
  | { type: 'limit'; account: string }
  | { type: 'activity'; busy: boolean }
  | { type: 'submitted' };

const port = process.parentPort;
const post = (message: RuntimeResponse) => port.postMessage(message);
// Only the parent utility-process port carries access grants. It is separate
// from the terminal protocol; neither a bearer nor a tool result is a UI event.
let counter = 0;
const pending = new Map<number, (answer: Extract<RuntimeRequest, { type: 'answer' }>) => void>();
const cliTurns = new Map<
  number,
  {
    delta: (text: string) => void;
    tool?: (event: ToolCallRecord) => void;
    subagents?: (tasks: TuiSubagentRecord[]) => void;
    done: (error?: string) => void;
  }
>();
const agent = chatGptAgent((call, signal) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const id = ++counter;
  const abort = () => {
    pending.delete(id);
    post({ type: 'withdraw', id });
    reject(signal.reason);
  };
  pending.set(id, answer => {
    signal.removeEventListener('abort', abort);
    pending.delete(id);
    if (answer.value !== undefined) resolve(answer.value);
    else reject(new AgentError(answer.error ?? 'ChatGPT request unavailable.'));
  });
  signal.addEventListener('abort', abort, { once: true });
  post({ type: 'consult', id, call });
}));
const runtime = new TuiRuntime(process.argv[2], busy => post({ type: 'activity', busy }), async (turn, delta, tool, subagents) => {
  if (turn.account.startsWith('cli:')) {
    const prompt = turn.input[turn.input.length - 1]?.content ?? '';
    await new Promise<void>((resolve, reject) => {
      turn.signal.throwIfAborted();
      const id = ++counter;
      const onAbort = () => {
        cliTurns.delete(id);
        post({ type: 'cli-abort', id });
        reject(new AgentError('Cancelled.'));
      };
      cliTurns.set(id, {
        delta,
        tool,
        subagents,
        done: (error) => {
          turn.signal.removeEventListener('abort', onAbort);
          cliTurns.delete(id);
          if (error) reject(new AgentError(error));
          else resolve();
        },
      });
      turn.signal.addEventListener('abort', onAbort, { once: true });
      post({
        type: 'cli-turn',
        id,
        account: turn.account,
        model: turn.model,
        effort: turn.effort,
        tree: turn.tree,
        session: turn.session,
        prompt,
        ...(turn.attachments?.length ? { attachments: turn.attachments } : {}),
      });
    });
    return;
  }
  try {
    await agent(turn, delta);
  } catch (error) {
    if (error instanceof UsageLimit) post({ type: 'limit', account: turn.account });
    throw error;
  }
});
port.on('message', ({ data }: { data: RuntimeRequest }) => {
  switch (data.type) {
    case 'answer':
      pending.get(data.id)?.(data);
      break;
    case 'cli-delta':
      cliTurns.get(data.id)?.delta(data.text);
      break;
    case 'cli-tool':
      cliTurns.get(data.id)?.tool?.(data.tool);
      break;
    case 'cli-subagents':
      cliTurns.get(data.id)?.subagents?.(data.tasks);
      break;
    case 'cli-done':
      cliTurns.get(data.id)?.done(data.error);
      break;
    case 'logout':
      runtime.logout(data.account);
      break;
    case 'theme':
      runtime.setTheme(data.name);
      break;
    case 'attach':
      runtime.attach(data.client, data.tree, data.label, event => post({ type: 'event', client: data.client, event }), data.legacyTree);
      break;
    case 'detach':
      runtime.detach(data.client);
      break;
    case 'import-session':
      runtime.importSession(data.client, {
        id: data.id,
        title: data.title,
        binding: data.binding,
        messages: data.messages,
      });
      break;
    case 'hydrate-efforts':
      runtime.hydrateBindingEfforts(data.client, {
        session: data.session,
        account: data.account,
        model: data.model,
        nextModel: data.nextModel,
        modelName: data.modelName,
        effort: data.effort,
        supportedEfforts: data.supportedEfforts,
        defaultEffort: data.defaultEffort,
      });
      break;
    case 'command':
      runtime.dispatch(data.client, data.input);
      // Posted after activity, even for a rejected prompt. The parent blocks
      // installation from the instant a send is admitted until this reply.
      if (data.input.type === 'send') post({ type: 'submitted' });
      break;
  }
});
process.once('exit', () => runtime.close());
