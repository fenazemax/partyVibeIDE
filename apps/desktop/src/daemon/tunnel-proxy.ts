import http from 'node:http';
import type { AddressInfo } from 'node:net';

const LOOPBACK = '127.0.0.1';
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 6 * 1024 * 1024;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export interface TunnelHttpResponse {
  status: number;
  headers: Record<string, string>;
  bodyBase64: string;
  error?: string;
}

interface PreviewRequest {
  port: number;
  method: string;
  path: string;
  headers: Record<string, string>;
  bodyBase64?: string;
}

export type TunnelForwarder = (
  opts: PreviewRequest & { targetWorktreeId: string },
) => Promise<TunnelHttpResponse>;

function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function requestError(method: string, path: string): number | undefined {
  if (!METHODS.has(method)) return 405;
  // Only accept origin-form request targets, never URLs or network-path references.
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return 400;
  if (path.length > http.maxHeaderSize) return 414;
  if (/[^\x21-\x7e]|[\\#]/.test(path)) return 400;
}

const STRIP_HEADERS = [
  'host', 'accept-encoding', 'content-length', 'expect', 'connection', 'keep-alive',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'http2-settings', 'proxy-connection',
  'proxy-authenticate', 'www-authenticate', 'authentication-info', 'proxy-authentication-info',
  'origin', 'referer', 'forwarded', 'x-real-ip',
];

// Filter on each side of the relay: neither peer can rely on the other doing it.
function cleanHeaders(headers: http.IncomingHttpHeaders): Record<string, string> {
  const strip = new Set(STRIP_HEADERS);
  const entries = Object.entries(headers);
  let size = 0;
  for (const [key, value] of entries) {
    if (typeof value !== 'string') continue;
    size += key.length + value.length;
    if (size > http.maxHeaderSize) throw new RangeError('Preview headers too large');
    if (/^(proxy-)?connection$/i.test(key)) {
      for (const name of value.split(',')) strip.add(name.trim().toLowerCase());
    }
  }
  const clean: Record<string, string> = Object.create(null);
  for (const [key, value] of entries) {
    const name = key.toLowerCase();
    if (typeof value !== 'string' || strip.has(name) || name.startsWith('x-forwarded-')) continue;
    if (/(^|-)(cookie2?|authorization|auth|token|api-?key|secret|session)(-|$)/.test(name)) continue;
    http.validateHeaderName(name);
    http.validateHeaderValue(name, value);
    clean[name] = value;
  }
  return clean;
}

async function readBody(message: http.IncomingMessage, limit: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  // Leave the socket open on overflow so the local browser can receive a 413.
  for await (const chunk of message.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}

function decodeBody(encoded: string, limit: number): Buffer | null {
  if (typeof encoded !== 'string') throw new TypeError('Invalid preview body');
  if (encoded.length > Math.ceil(limit / 3) * 4 || Buffer.byteLength(encoded, 'base64') > limit) return null;
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new TypeError('Invalid preview body');
  }
  return Buffer.from(encoded, 'base64');
}

function tunnelError(status: number): TunnelHttpResponse {
  const error = http.STATUS_CODES[status] ?? 'Tunnel error';
  return {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    bodyBase64: Buffer.from(error).toString('base64'),
    error,
  };
}

export async function forwardPreviewRequest(opts: PreviewRequest): Promise<TunnelHttpResponse> {
  const { port, method, path, bodyBase64 = '' } = opts;
  if (!validPort(port)) return tunnelError(400);
  const invalid = requestError(method, path);
  if (invalid) return tunnelError(invalid);
  let body: Buffer | null;
  let headers: Record<string, string>;
  try {
    body = decodeBody(bodyBase64, MAX_REQUEST_BYTES);
    headers = cleanHeaders(opts.headers);
  } catch {
    return tunnelError(400);
  }
  if (!body) return tunnelError(413);
  if (body.length && (method === 'GET' || method === 'HEAD')) return tunnelError(400);
  if (body.length) headers['content-length'] = String(body.length);

  const signal = AbortSignal.timeout(12_000);
  try {
    // Keep the destination separate from the path and return redirects without following them.
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request({
        hostname: LOOPBACK, port, method, path, headers, signal, agent: false,
      }, resolve);
      req.on('error', reject);
      req.once('upgrade', (_, socket) => {
        socket.destroy();
        reject(new Error('Preview upgrades are not supported'));
      });
      req.end(body);
    });
    const status = response.statusCode ?? 502;
    const size = Number(response.headers['content-length']);
    const tooLarge = method !== 'HEAD' && status !== 304 && size > MAX_RESPONSE_BYTES;
    const bytes = tooLarge ? null : await readBody(response, MAX_RESPONSE_BYTES);
    if (!bytes) {
      response.destroy();
      return tunnelError(502);
    }
    return { status, headers: cleanHeaders(response.headers), bodyBase64: bytes.toString('base64') };
  } catch {
    return tunnelError(signal.aborted ? 504 : 502);
  }
}

export class LocalTunnelProxyManager {
  private servers = new Map<string, { server: http.Server; localPort: number }>();
  private opening = 0;

  hasTunnels(): boolean {
    return this.opening > 0 || this.servers.size > 0;
  }

  async openTunnel(
    targetWorktreeId: string,
    remotePort: number,
    forward: TunnelForwarder,
  ): Promise<string> {
    if (!validPort(remotePort)) throw new RangeError('Invalid preview port');
    const key = `${targetWorktreeId}:${remotePort}`;
    const existing = this.servers.get(key);
    if (existing) {
      return `http://${LOOPBACK}:${existing.localPort}`;
    }

    const server = http.createServer((req, res) => {
      const fail = (status: number) => {
        if (res.destroyed || res.writableEnded) return;
        if (res.headersSent) return res.destroy();
        res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
        res.end(http.STATUS_CODES[status]);
      };
      res.on('error', () => res.destroy());
      void (async () => {
        try {
        const method = req.method ?? '';
        const path = req.url ?? '';
        const invalid = requestError(method, path);
        if (invalid) return fail(invalid);
        if (Number(req.headers['content-length']) > MAX_REQUEST_BYTES) return fail(413);
        const body = await readBody(req, MAX_REQUEST_BYTES);
        if (!body) return fail(413);
        if (body.length && (method === 'GET' || method === 'HEAD')) return fail(400);
        if (res.destroyed) return;
        const result = await forward({
          targetWorktreeId,
          port: remotePort,
          method, path, headers: cleanHeaders(req.headers),
          bodyBase64: body.length ? body.toString('base64') : undefined,
        });
        if (res.destroyed) return;
        const { status } = result;
        if (!Number.isInteger(status) || status < 200 || status > 599) return fail(502);
        const bytes = decodeBody(result.bodyBase64, MAX_RESPONSE_BYTES);
        if (!bytes) return fail(502);
        const headers = cleanHeaders(result.headers);
        if (method !== 'HEAD' && status !== 204 && status !== 304) {
          headers['content-length'] = String(bytes.length);
        }
        res.writeHead(status, headers);
        res.end(bytes);
        } catch {
          fail(502);
        }
      })().catch(() => fail(502));
    });

    this.opening++;
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, LOOPBACK, () => resolve());
      });
    } finally {
      this.opening--;
    }

    const addr = server.address() as AddressInfo;
    this.servers.set(key, { server, localPort: addr.port });
    return `http://${LOOPBACK}:${addr.port}`;
  }

  closeAll(): void {
    for (const { server } of this.servers.values()) {
      try {
        server.close();
        server.closeAllConnections();
      } catch {
        // ignore
      }
    }
    this.servers.clear();
  }
}
