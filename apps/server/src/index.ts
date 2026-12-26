import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { WsMessageSchema } from '@partyvibe/shared';

const PORT = Number(process.env.PORT ?? 4780);
const HOST = process.env.HOST ?? '127.0.0.1';

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });
await app.register(websocket);

app.get('/health', async () => ({
  status: 'ok',
  service: 'partyvibe-relay',
  ts: Date.now(),
}));

app.get('/ws', { websocket: true }, (socket) => {
  socket.on('message', (raw) => {
    try {
      const parsed = WsMessageSchema.safeParse(JSON.parse(raw.toString()));
      if (!parsed.success) {
        socket.send(JSON.stringify({ type: 'error', message: 'Invalid WS message' }));
        return;
      }
      if (parsed.data.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
      }
    } catch {
      socket.send(JSON.stringify({ type: 'error', message: 'Malformed JSON' }));
    }
  });
});

await app.listen({ port: PORT, host: HOST });
app.log.info(`PartyVibe Relay Server listening on http://${HOST}:${PORT}`);
