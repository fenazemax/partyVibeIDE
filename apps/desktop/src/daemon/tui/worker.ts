import { TuiRuntime, type RuntimeEvent } from './runtime';

export type RuntimeRequest =
  | { type: 'attach'; client: string; tree: string; label: string }
  | { type: 'detach'; client: string }
  | { type: 'command'; client: string; input: Record<string, unknown> };
export type RuntimeResponse =
  | { type: 'event'; client: string; event: RuntimeEvent }
  | { type: 'activity'; busy: boolean }
  | { type: 'submitted' };

const port = process.parentPort;
const post = (message: RuntimeResponse) => port.postMessage(message);
const runtime = new TuiRuntime(process.argv[2], busy => post({ type: 'activity', busy }));
port.on('message', ({ data }: { data: RuntimeRequest }) => {
  const { client } = data;
  switch (data.type) {
    case 'attach':
      runtime.attach(client, data.tree, data.label, event => post({ type: 'event', client, event }));
      break;
    case 'detach':
      runtime.detach(client);
      break;
    case 'command':
      runtime.dispatch(client, data.input);
      // Posted after activity, even for a rejected prompt. The parent blocks
      // installation from the instant a send is admitted until this reply.
      if (data.input.type === 'send') post({ type: 'submitted' });
      break;
  }
});
process.once('exit', () => runtime.close());
