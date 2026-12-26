import assert from 'node:assert/strict';
import http from 'node:http';
import { test, type TestContext } from 'node:test';
import { forwardPreviewRequest, LocalTunnelProxyManager } from '../src/daemon/tunnel-proxy.ts';

const MiB = 1024 * 1024;
const get = { method: 'GET', path: '/', headers: {} };
const sensitive = {
  Cookie: 'session=private',
  Authorization: 'Bearer private',
  'Proxy-Authorization': 'private',
  'Set-Cookie': 'session=private',
  'X-Api-Key': 'private',
  Connection: 'close, X-Remove',
  'X-Remove': 'private',
  'X-Keep': 'ok',
};

async function fixture(t: TestContext, listener: http.RequestListener) {
  const server = http.createServer(listener);
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  return addr.port;
}

test('owner validates targets and bounds decoded requests before connecting', async (t) => {
  let hits = 0;
  const port = await fixture(t, (_, res) => { hits++; res.end(); });
  for (const invalid of [0, -1, 1.5, 65536, NaN]) {
    assert.equal((await forwardPreviewRequest({ ...get, port: invalid })).status, 400);
  }
  for (const path of ['', 'relative', 'http://invalid/', '//invalid', '/\\invalid', '/x\r\n', '/a b', '/#x']) {
    assert.equal((await forwardPreviewRequest({ ...get, port, path })).status, 400);
  }
  for (const method of ['CONNECT', 'TRACE', 'GET\n']) {
    assert.equal((await forwardPreviewRequest({ ...get, port, method })).status, 405);
  }
  const malformed = { ...get, port, method: 'POST', bodyBase64: '!!!!' };
  assert.equal((await forwardPreviewRequest(malformed)).status, 400);
  const invalidHeaders = { ...get, port, headers: { 'x-test': 'invalid\r\nvalue' } };
  assert.equal((await forwardPreviewRequest(invalidHeaders)).status, 400);
  const bodyBase64 = Buffer.alloc(MiB + 1).toString('base64');
  assert.equal((await forwardPreviewRequest({ ...get, port, method: 'POST', bodyBase64 })).status, 413);
  assert.equal(hits, 0);
});

test('owner sends only to loopback, strips sensitive and connection-nominated headers both ways', async (t) => {
  const port = await fixture(t, (req, res) => {
    assert.equal(req.headers.host, `127.0.0.1:${port}`);
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/echo?q=1');
    assert.doesNotMatch(JSON.stringify(req.headers), /private/);
    assert.equal(req.headers['x-keep'], 'ok');
    res.writeHead(201, sensitive);
    req.pipe(res);
  });
  const bodyBase64 = Buffer.alloc(MiB, 0xff).toString('base64');
  const result = await forwardPreviewRequest({
    port, method: 'POST', path: '/echo?q=1', bodyBase64,
    headers: { ...sensitive, Host: 'invalid', 'Content-Length': '1', 'Accept-Encoding': 'gzip' },
  });
  assert.equal(result.status, 201);
  assert.equal(result.bodyBase64, bodyBase64);
  assert.doesNotMatch(JSON.stringify(result.headers), /private|connection|transfer-encoding/i);
  assert.equal(result.headers['x-keep'], 'ok');
});

test('owner does not follow redirects or return partial or oversized responses', async (t) => {
  let hits = 0;
  const port = await fixture(t, (req, res) => {
    hits++;
    if (req.url === '/') return res.writeHead(302, { location: '/next' }).end();
    if (req.url === '/broken') return res.destroy();
    if (req.url === '/upgrade') return res.writeHead(101, { connection: 'upgrade', upgrade: 'test' }).end();
    if (req.url === '/declared') return res.writeHead(200, { 'content-length': 6 * MiB + 1 }).flushHeaders();
    res.write(Buffer.alloc(6 * MiB));
    if (req.url === '/large') res.write('!'); // No end: reject as soon as the cap is exceeded.
    else res.end();
  });
  const redirect = await forwardPreviewRequest({ ...get, port });
  assert.equal(redirect.status, 302);
  assert.equal(hits, 1);
  const exact = await forwardPreviewRequest({ ...get, port, path: '/exact' });
  assert.equal(exact.status, 200);
  assert.equal(Buffer.byteLength(exact.bodyBase64, 'base64'), 6 * MiB);
  for (const path of ['/large', '/declared', '/broken', '/upgrade']) {
    assert.equal((await forwardPreviewRequest({ ...get, port, path })).status, 502);
  }
});

test('12 second deadline also covers an unfinished response body', async (t) => {
  const controller = new AbortController();
  const deadline = t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const port = await fixture(t, (_, res) => {
    res.write('start', () => setImmediate(() => controller.abort()));
  });
  assert.equal((await forwardPreviewRequest({ ...get, port })).status, 504);
  assert.equal(deadline.mock.calls[0].arguments[0], 12_000);
});

test('browser proxy uses loopback, filters both relay directions and hides failures', async (t) => {
  const manager = new LocalTunnelProxyManager();
  t.after(() => manager.closeAll());
  const url = await manager.openTunnel('wt:owner:test', 3000, async (request) => {
    if (request.path === '/fail') throw new Error('private');
    if (request.path === '/malformed') return { status: 200, headers: {}, bodyBase64: '!!!!' };
    assert.equal(request.port, 3000);
    assert.equal(request.headers['x-keep'], 'ok');
    assert.doesNotMatch(JSON.stringify(request.headers), /private|host|connection|content-length/i);
    return { status: 200, headers: { ...sensitive, 'Content-Length': '999' }, bodyBase64: request.bodyBase64! };
  });
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: sensitive }, resolve);
    req.on('error', reject);
    req.end('hello');
  });
  assert.equal(response.statusCode, 200);
  assert.doesNotMatch(JSON.stringify(response.headers), /private/);
  assert.equal(response.headers['x-keep'], 'ok');
  assert.equal(response.headers['content-length'], '5');
  let body = '';
  for await (const chunk of response) body += chunk;
  assert.equal(body, 'hello');
  for (const path of ['/fail', '/malformed']) {
    const failed = await fetch(url + path);
    assert.equal(failed.status, 502);
    assert.doesNotMatch(await failed.text(), /private/);
  }
});

test('declared and streamed request overflow never reach the relay', async (t) => {
  const manager = new LocalTunnelProxyManager();
  t.after(() => manager.closeAll());
  let calls = 0;
  const url = await manager.openTunnel('wt:owner:test', 3000, async () => {
    calls++;
    throw new Error('unexpected forward');
  });
  for (const headers of [{ 'content-length': String(MiB + 1) }, { 'transfer-encoding': 'chunked' }]) {
    const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
      const req = http.request(url, { method: 'POST', headers }, resolve);
      req.on('error', reject);
      if ('transfer-encoding' in headers) req.write(Buffer.alloc(MiB + 1));
      else req.flushHeaders();
    });
    assert.equal(response.statusCode, 413);
    response.resume();
  }
  assert.equal(calls, 0);
});
