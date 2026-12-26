import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface TunnelHttpResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
  error?: string;
}

export type TunnelForwarder = (opts: {
  targetWorktreeId: string;
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  bodyBase64?: string;
}) => Promise<TunnelHttpResponse>;

export class LocalTunnelProxyManager {
  private servers = new Map<string, { server: http.Server; localPort: number }>();

  async openTunnel(
    targetWorktreeId: string,
    remotePort: number,
    forward: TunnelForwarder,
  ): Promise<string> {
    const key = `${targetWorktreeId}:${remotePort}`;
    const existing = this.servers.get(key);
    if (existing) {
      return `http://127.0.0.1:${existing.localPort}`;
    }

    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const bodyBuf = chunks.length > 0 ? Buffer.concat(chunks) : undefined;
        const cleanHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string' && k.toLowerCase() !== 'host' && k.toLowerCase() !== 'accept-encoding') {
            cleanHeaders[k] = v;
          }
        }

        void forward({
          targetWorktreeId,
          port: remotePort,
          method: req.method ?? 'GET',
          path: req.url ?? '/',
          headers: cleanHeaders,
          bodyBase64: bodyBuf && bodyBuf.length > 0 ? bodyBuf.toString('base64') : undefined,
        })
          .then((r) => {
            const outHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(r.headers)) {
              const low = k.toLowerCase();
              if (low === 'transfer-encoding' || low === 'content-encoding' || low === 'content-length') {
                continue;
              }
              outHeaders[k] = v;
            }
            const buf = Buffer.from(r.bodyBase64, 'base64');
            outHeaders['content-length'] = String(buf.length);
            res.writeHead(r.status || 200, outHeaders);
            res.end(buf);
          })
          .catch((err: unknown) => {
            res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
            res.end(`PartyVibe Tunnel Error: ${err instanceof Error ? err.message : String(err)}`);
          });
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });

    const addr = server.address() as AddressInfo;
    this.servers.set(key, { server, localPort: addr.port });
    return `http://127.0.0.1:${addr.port}`;
  }

  closeAll(): void {
    for (const { server } of this.servers.values()) {
      try {
        server.close();
      } catch {
        // ignore
      }
    }
    this.servers.clear();
  }
}
