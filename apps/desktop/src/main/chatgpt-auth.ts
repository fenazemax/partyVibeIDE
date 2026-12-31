import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';

// Pinned from https://auth.openai.com/.well-known/openid-configuration.
// Neither a callback nor an ID token gets to choose where we send credentials.
const ISSUER = 'https://auth.openai.com';
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const DYNAMIC = 'dynamic_agent_client';
const RESOURCE = 'https://api.openai.com/v1';
const DIRECT = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT}`;
const TERMINAL = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused',
]);

interface Options {
  directory: string;
  encrypt: (text: string) => Buffer;
  decrypt: (bytes: Buffer) => string;
  open: (url: string) => Promise<void>;
  fetch?: typeof fetch;
  loginTimeoutMs?: number;
}

interface Session {
  idToken: string;
  nonce: string;
  access: string;
  refresh?: string;
  expires: number;
  scopes: string[];
}

// During rotation only the caller that claimed the session may use it. A
// crashed/expired claim is revocation-only, never permission to replay a token.
interface Pending { token: string; refreshingUntil?: number }

interface Account {
  id: string;
  client: string;
  subject: string;
  label: string;
  session?: Session;
  pending?: Pending;
}

interface Store { host: string; accounts: Account[] }
interface Summary { id: string; label: string; status: 'ready' | 'disabled' | 'signedout' }

// Only fixed, user-facing messages may cross the main-process boundary. In
// particular, an error from the browser can contain the entire id_token_hint.
export class AuthError extends Error {}

function safe(error: unknown, message: string): AuthError {
  return error instanceof AuthError ? error : new AuthError(message);
}

function issued(value: unknown): value is string {
  return typeof value === 'string' && value !== DYNAMIC && /^[\w.~-]{1,512}$/.test(value);
}

function token(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]+$/.test(value);
}

function status(account: Account): Summary['status'] {
  if ((account.pending?.refreshingUntil ?? 0) > Date.now()) return 'ready';
  if (!account.session) return 'signedout';
  return account.session.scopes.includes(DIRECT) ? 'ready' : 'disabled';
}

function selected(store: Store, id: string): Account {
  const account = store.accounts.find(a => a.id === id);
  if (!account) throw new AuthError('Choose a saved ChatGPT account or add a new one.');
  return account;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

function validStore(store: Store): boolean {
  return store.host.startsWith('urn:uuid:') && UUID.test(store.host.slice(9)) &&
    Array.isArray(store.accounts) && new Set(store.accounts.map(a => a.id)).size === store.accounts.length &&
    new Set(store.accounts.map(a => a.client)).size === store.accounts.length &&
    store.accounts.every(({ id, label, client, subject, session, pending }) =>
      typeof id === 'string' && UUID.test(id) && typeof label === 'string' &&
      /^[\x20-\x7e]+$/.test(label) && issued(client) && token(subject) &&
      (pending === undefined || (session === undefined && token(pending.token) &&
        (pending.refreshingUntil === undefined || Number.isSafeInteger(pending.refreshingUntil)))) &&
      (session === undefined || (token(session.idToken) && token(session.nonce) && token(session.access) &&
        (session.refresh === undefined || token(session.refresh)) && Number.isSafeInteger(session.expires) &&
        Array.isArray(session.scopes) && session.scopes.every(token))));
}

// One encrypted record, separate from transcripts. Only short, synchronous
// read-modify-write operations belong inside the cross-process transaction.
class Vault {
  private readonly file: string;
  private readonly options: Options;

  constructor(options: Options) {
    this.options = options;
    this.file = join(options.directory, 'chatgpt-accounts.sqlite');
  }

  private connect(create: boolean): DatabaseSync | undefined {
    const stat = lstatSync(this.file, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077))) {
        throw new AuthError('ChatGPT account storage must be a private file. Check its permissions.');
      }
    } else {
      if (!create) return;
      mkdirSync(this.options.directory, { recursive: true, mode: 0o700 });
      writeFileSync(this.file, '', { flag: 'wx', mode: 0o600 });
    }
    return new DatabaseSync(this.file, { readOnly: !create });
  }

  private read(db: DatabaseSync): Store | undefined {
    const row = db.prepare('SELECT data FROM vault WHERE id = 1').get();
    if (!row) return;
    const parsed: Store = JSON.parse(this.options.decrypt(Buffer.from(row.data as Uint8Array)));
    if (!validStore(parsed)) throw new AuthError('Invalid ChatGPT account storage. Restore a valid copy.');
    return parsed;
  }

  accounts(): Account[] {
    let db: DatabaseSync | undefined;
    try {
      db = this.connect(false);
      if (!db) return [];
      return this.read(db)?.accounts ?? [];
    } catch (error) {
      throw safe(error, 'Could not read ChatGPT accounts. Check your system keychain and storage.');
    } finally {
      db?.close();
    }
  }

  async update<T>(operation: (store: Store) => T): Promise<T> {
    let db: DatabaseSync | undefined;
    try {
      db = this.connect(true)!;
      db.exec(`
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY, data BLOB NOT NULL) STRICT;
      `);
      for (let attempt = 0; ; attempt++) {
        try {
          db.exec('BEGIN IMMEDIATE');
          break;
        } catch (error) {
          if ((error as { errcode?: number }).errcode !== 5 || attempt >= 200) throw error;
          await delay(50); // SQLITE_BUSY: never block the desktop's event loop.
        }
      }
      const saved = this.read(db);
      const before = JSON.stringify(saved);
      const store = saved ?? { host: `urn:uuid:${randomUUID()}`, accounts: [] };
      const result = operation(store);
      const after = JSON.stringify(store);
      if (before !== after) {
        if (!validStore(store)) throw new AuthError('Invalid ChatGPT credentials. Please sign in again.');
        const bytes = this.options.encrypt(after);
        if (!bytes.length) throw new AuthError('Could not encrypt ChatGPT accounts. Check your system keychain.');
        db.prepare('INSERT OR REPLACE INTO vault VALUES (1, ?)').run(bytes);
      }
      db.exec('COMMIT');
      return result;
    } catch (error) {
      throw safe(error, 'Could not update ChatGPT accounts. Check your system keychain and storage, then retry.');
    } finally {
      db?.close(); // Rolls back uncommitted changes.
    }
  }
}

interface Grant { client: string; code: string; redirect: string; nonce: string; verifier: string }

function authorize(options: Options, signal: AbortSignal, host: string, account?: Account, retry?: string): Promise<Grant> {
  const client = account?.client ?? retry;
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const server = createServer();
  let redirect: string;
  let address: string;
  let abort: () => void;
  return new Promise<Grant>((resolve, reject) => {
    abort = () => reject(new AuthError('ChatGPT sign-in cancelled.'));
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    server.on('error', () => reject(new AuthError('Could not start the local ChatGPT sign-in callback.')));
    server.on('request', (request, response) => {
      response.setHeader('Content-Type', 'text/plain; charset=utf-8');
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Connection', 'close');
      const [path, query] = (request.url ?? '').split(/\?(.*)/s);
      const params = new URLSearchParams(query);
      if (request.method !== 'GET' || request.headers.host !== address || path !== '/auth/callback' ||
          params.getAll('state').length !== 1 || params.get('state') !== state) {
        // Ignore unrelated visits without consuming the pending authorization.
        response.writeHead(400).end('Invalid sign-in callback.');
        return;
      }
      response.end('Return to PartyVibeIDE to finish signing in. You can close this tab.');
      if (params.has('error')) {
        reject(new AuthError(params.get('error') === 'access_denied'
          ? 'ChatGPT permission declined. Sign in again to enable ChatGPT plan usage.'
          : 'ChatGPT sign-in failed. Please try again.'));
        return;
      }
      const returned = params.get('client_id') ?? client;
      const code = params.get('code');
      if (!issued(returned) || (client && returned !== client) || !token(code) ||
          (params.has('iss') && params.get('iss') !== ISSUER) ||
          ['code', 'client_id', 'iss'].some(name => params.getAll(name).length > 1)) {
        reject(new AuthError('Incomplete or mismatched ChatGPT registration. Please try again.'));
        return;
      }
      resolve({ client: returned, code, nonce, verifier, redirect });
    });
    server.listen({ host: '127.0.0.1', port: 0, signal }, () => {
      const bound = server.address();
      if (!bound || typeof bound === 'string' || signal.aborted) return abort();
      address = `127.0.0.1:${bound.port}`;
      redirect = `http://${address}/auth/callback`;
      const params = new URLSearchParams({
        client_id: client ?? DYNAMIC, ext_agent_host_id: host, redirect_uri: redirect, response_type: 'code',
        scope: SCOPE, resource: RESOURCE, state, nonce, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      });
      if (!client) params.set('agent_name_hint', 'PartyVibeIDE');
      if (account?.session) params.set('id_token_hint', account.session.idToken);
      if (account && status(account) === 'disabled') params.set('prompt', 'consent');
      void Promise.resolve().then(() => {
        signal.throwIfAborted();
        return options.open(`${AUTHORIZE}?${params}`);
      }).catch(() =>
        reject(new AuthError('Could not open your browser. Check the default browser and try again.')));
    });
  }).finally(() => {
    signal.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  });
}

type TokenResponse = Record<string, unknown>;

function oauthError(body: TokenResponse): string | undefined {
  const error = body.error;
  const code = typeof error === 'object' && error ? (error as TokenResponse).code : error ?? body.code;
  return typeof code === 'string' ? code : undefined;
}

export class ChatGptAccounts {
  private readonly vault: Vault;
  private readonly options: Options;
  private readonly request: typeof fetch;
  private readonly inFlight = new Map<string, Promise<string>>();

  constructor(options: Options) {
    this.options = options;
    this.vault = new Vault(options);
    this.request = options.fetch ?? fetch;
  }

  list(): Summary[] {
    return this.vault.accounts().map(a => ({ id: a.id, label: a.label, status: status(a) }));
  }

  private post(url: string, fields: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    const timeout = AbortSignal.timeout(url === REVOKE ? 5_000 : 15_000);
    return this.request(url, {
      method: 'POST', redirect: 'error', body: new URLSearchParams(fields),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  private async exchange(fields: Record<string, string>, signal?: AbortSignal) {
    try {
      const response = await this.post(TOKEN, { resource: RESOURCE, ...fields }, signal);
      if (response.status >= 500 || response.status === 429) throw new AuthError('ChatGPT is busy. Try again later.');
      const body = await response.json().catch(() => null) as TokenResponse | null;
      if (!body || typeof body !== 'object') {
        // A success status can mean rotation already occurred, even when the
        // response body was truncated. Do not restore a possibly retired token.
        if (response.status === 200 && fields.grant_type === 'refresh_token') return { error: 'invalid_response' };
        throw new AuthError('Invalid ChatGPT response. Please try again.');
      }
      if (response.status === 200 && !body.error) return { body };
      const error = oauthError(body);
      if (error === 'invalid_client') throw new AuthError('OpenAI rejected this registration. Check the client configuration.');
      if (error && TERMINAL.has(error)) return { error };
      throw new AuthError('ChatGPT authorization failed. Please try again.');
    } catch (error) {
      throw safe(error, 'Could not contact ChatGPT. Check your connection and try again.');
    }
  }

  private async credentials(body: TokenResponse, client: string, nonce: string, previous?: Session, signal?: AbortSignal) {
    const { access_token: access, refresh_token: refresh, expires_in: seconds, token_type: type, scope } = body;
    const idToken = body.id_token === undefined && previous ? previous.idToken : body.id_token;
    if (!token(access) || !token(idToken) || (refresh !== undefined && !token(refresh)) ||
        (previous && !refresh) || typeof type !== 'string' || type.toLowerCase() !== 'bearer' ||
        typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0 ||
        (scope !== undefined && typeof scope !== 'string')) {
      throw new AuthError('Incomplete ChatGPT credentials. Please sign in again.');
    }
    // Neither the requested scopes nor a previous grant prove current consent.
    const scopes = (scope ?? '').split(' ').filter(Boolean);
    const session: Session = { idToken, nonce, access, refresh, scopes, expires: Date.now() + seconds * 1000 };
    if (previous && body.id_token === undefined) return { session };
    try {
      const keys = createRemoteJWKSet(new URL(JWKS), {
        [customFetch]: (url, init) => this.request(url, {
          ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, init.signal]) : init.signal,
        }),
      });
      const { payload } = await jwtVerify(idToken, keys, {
        issuer: ISSUER, audience: client, algorithms: ['RS256'], requiredClaims: ['exp', 'sub'],
      });
      if (!token(payload.sub) || ((!previous || payload.nonce !== undefined) && payload.nonce !== nonce) ||
          ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== client)) {
        throw new Error();
      }
      return { session, subject: payload.sub, email: payload.email };
    } catch {
      throw new AuthError('Could not verify the ChatGPT identity. Check your clock and connection, then sign in again.');
    }
  }

  async login(id?: string, signal?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(this.options.loginTimeoutMs ?? 5 * 60_000);
    const active = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      active.throwIfAborted();
      const { host, account } = await this.vault.update(store => ({
        host: store.host, account: id === undefined ? undefined : selected(store, id),
      }));
      if (account?.pending) {
        if (status(account) === 'ready') throw new AuthError('ChatGPT is refreshing this account. Try again shortly.');
        if (!await this.finishSignOut(account.id, account.client, account.pending)) {
          throw new AuthError('Remote sign-out unconfirmed. Disconnect in ChatGPT Settings, then sign in again.');
        }
      }
      let retry: string | undefined;
      for (;;) {
        const grant = await authorize(this.options, active, host, account, retry);
        const { client, nonce, code, verifier, redirect } = grant;
        const { body, error } = await this.exchange({
          grant_type: 'authorization_code', client_id: client, code, code_verifier: verifier, redirect_uri: redirect,
        }, active);
        if (!body) {
          if (error !== 'invalid_grant' || retry) throw new AuthError('ChatGPT sign-in expired. Please try again.');
          retry = client;
          continue;
        }
        const { session, subject, email } = await this.credentials(body, client, nonce, undefined, active);
        if (!subject || (account && account.subject !== subject)) {
          throw new AuthError('This is not the selected ChatGPT account. Add it as a new account instead.');
        }
        return await this.vault.update(store => {
          active.throwIfAborted();
          const current = store.accounts.find(a => a.client === client);
          if (host !== store.host || current?.id !== account?.id || current?.pending ||
              current?.session?.idToken !== account?.session?.idToken) {
            throw new AuthError('ChatGPT registration changed. Choose the saved account and sign in again.');
          }
          if (current) {
            current.session = session;
            return current.id;
          }
          const name = typeof email === 'string' && /^[\x21-\x7e]{1,128}$/.test(email) ? email : 'ChatGPT';
          const label = `#${store.accounts.length + 1} ${name}`;
          const local = randomUUID();
          store.accounts.push({ id: local, client, subject, label, session });
          return local;
        });
      }
    } catch (error) {
      if (signal?.aborted) throw new AuthError('ChatGPT sign-in cancelled.');
      if (timeout.aborted) throw new AuthError('ChatGPT sign-in timed out. Please try again.');
      throw safe(error, 'ChatGPT sign-in failed. Please try again.');
    }
  }

  // Compare the claim on every completion: another desktop may have signed
  // out (or signed in again) while a request was in flight.
  private replace(id: string, expected: Pending, next: { session?: Session; pending?: Pending } = {}) {
    return this.vault.update(store => {
      const account = selected(store, id);
      if (account.pending?.token !== expected.token || account.pending.refreshingUntil !== expected.refreshingUntil) return false;
      if (expected.refreshingUntil !== undefined && expected.refreshingUntil <= Date.now() &&
          (next.session || next.pending)) return false;
      account.pending = next.pending;
      account.session = next.session;
      return true;
    });
  }

  private async revoke(client: string, refresh: string): Promise<boolean> {
    for (const backoff of [0, 250, 500]) {
      if (backoff) await delay(backoff);
      try {
        const response = await this.post(REVOKE, {
          token: refresh, token_type_hint: 'refresh_token', client_id: client,
        });
        if (response.status >= 500) continue;
        return response.status === 200 && !(await response.text()).trim();
      } catch { /* Bounded retries while the renewable session is still available. */ }
    }
    return false;
  }

  private async finishSignOut(id: string, client: string, pending: Pending): Promise<boolean> {
    const confirmed = await this.revoke(client, pending.token);
    await this.replace(id, pending);
    // A crash during the exchange itself can leave the rotation outcome unknown.
    return confirmed && pending.refreshingUntil === undefined;
  }

  async recoverSignOuts(): Promise<boolean> {
    const results = await Promise.all(this.vault.accounts().map(account =>
      account.pending && status(account) === 'signedout'
        ? this.finishSignOut(account.id, account.client, account.pending) : Promise.resolve(true)));
    return results.every(Boolean);
  }

  async logout(id: string): Promise<boolean> {
    const { client, pending } = await this.vault.update(store => {
      const account = selected(store, id);
      // Commit the local sign-out before the first POST. A restart can only
      // retry revocation; neither access nor ID-token hints survive.
      if (account.session?.refresh) account.pending = { token: account.session.refresh };
      // Expire a concurrent claim but retain its uncertain outcome on restart.
      if (account.pending?.refreshingUntil !== undefined) account.pending.refreshingUntil = 0;
      delete account.session;
      return { client: account.client, pending: account.pending };
    });
    this.inFlight.delete(id);
    return pending ? this.finishSignOut(id, client, pending) : false;
  }

  async access(id: string): Promise<string> {
    let request = this.inFlight.get(id);
    if (!request) {
      request = this.renew(id).finally(() => {
        if (this.inFlight.get(id) === request) this.inFlight.delete(id);
      });
      this.inFlight.set(id, request);
    }
    return request;
  }

  private async renew(id: string): Promise<string> {
    for (;;) {
      const result = await this.vault.update(store => {
        const account = selected(store, id);
        if (account.pending && status(account) === 'ready') return 'wait' as const;
        const session = account.session;
        if (!session || status(account) === 'disabled' ||
            session.expires > Date.now() + (session.refresh ? 60_000 : 0)) return { session };
        delete account.session;
        if (!session.refresh) return { session: undefined };
        // Only this registration is reserved, for longer than the exchange
        // and key fetch timeouts. The old token cannot be replayed on restart.
        account.pending = { token: session.refresh, refreshingUntil: Date.now() + 30_000 };
        return { session, pending: account.pending, client: account.client, subject: account.subject };
      });
      if (result === 'wait') {
        await delay(100);
        continue;
      }
      const session = result.pending
        ? await this.rotate(id, result.client, result.subject, result.session, result.pending)
        : result.session;
      if (!session) throw new AuthError('ChatGPT session ended. Please sign in again.');
      if (!session.scopes.includes(DIRECT)) {
        throw new AuthError('ChatGPT plan usage is disabled. Sign in again to enable it.');
      }
      return session.access;
    }
  }

  private async rotate(id: string, client: string, subject: string, previous: Session, claim: Pending) {
    let body: TokenResponse | undefined;
    try {
      ({ body } = await this.exchange({ grant_type: 'refresh_token', client_id: client, refresh_token: claim.token }));
    } catch (error) {
      // No successful exchange. Preserve the session on transient failures.
      await this.replace(id, claim, { session: previous });
      throw error;
    }
    if (!body || !token(body.refresh_token) || body.refresh_token === claim.token) {
      await this.replace(id, claim);
      return;
    }

    // The provider retired the old token. Protect its replacement for
    // revocation before doing any further network work (including JWKS).
    const staged = { token: body.refresh_token, refreshingUntil: claim.refreshingUntil };
    if (!await this.replace(id, claim, { pending: staged })) {
      await this.revoke(client, staged.token);
      return;
    }
    let session: Session;
    try {
      const updated = await this.credentials(body, client, previous.nonce, previous);
      if (updated.subject !== undefined && updated.subject !== subject) {
        throw new AuthError('ChatGPT identity changed. Please sign in again.');
      }
      session = updated.session;
    } catch (error) {
      await this.replace(id, staged, { pending: { token: staged.token } });
      throw error;
    }
    if (await this.replace(id, staged, { session })) return session;
  }
}
