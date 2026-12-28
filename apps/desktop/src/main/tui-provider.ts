import { dialog, safeStorage, shell, type BrowserWindow } from 'electron';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChatGptAccounts, AuthError } from './chatgpt-auth';
import { AgentError } from '../daemon/tui/runtime';
import { listModels, UsageLimit, type HostCall, type ModelChoice } from '../daemon/tui/chatgpt';
import { checkInspection, inspectWorktree } from './tui-inspect';

function requireStorage() {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' &&
      ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) {
    throw new AgentError('Unlock your OS keychain to use ChatGPT.');
  }
}

export function providerMessage(error: unknown) {
  return error instanceof AuthError || error instanceof AgentError ? error.message :
    'ChatGPT unavailable. Check your connection and /accounts.';
}

// Only the desktop can open a browser, unlock credentials or approve file access.
// Catalogs stay separate even for multiple registrations with the same email.
export class TuiProvider {
  private accounts?: ChatGptAccounts;
  private login?: AbortController;
  private recovering?: Promise<void>;
  private readonly signingOut = new Set<string>();
  private readonly limited = new Set<string>();
  private readonly catalogs = new Map<string, ModelChoice[]>();
  private readonly requests = new Map<number, AbortController>();

  constructor(private readonly directory: string, private readonly window: () => BrowserWindow | null) {
    if (existsSync(this.warningPath)) void this.warnRevocation();
  }

  private get warningPath() { return join(this.directory, 'chatgpt-revocation-warning'); }

  // Pane requests can disappear while revocation is still in flight. Keep a
  // non-sensitive reminder until the desktop has displayed the outcome.
  private async warnRevocation() {
    try { writeFileSync(this.warningPath, '1', { mode: 0o600 }); } catch { /* still warn now */ }
    const win = this.window();
    if (!win) return;
    try {
      await dialog.showMessageBox(win, {
        type: 'warning', buttons: ['Got it'], message: 'ChatGPT sign-out could not be confirmed',
        detail: 'Check your local account in /accounts and disconnect PartyVibeIDE in ChatGPT Settings.',
      });
      rmSync(this.warningPath, { force: true });
    } catch { /* Retry on the next launch if the window went away. */ }
  }

  private get store() {
    return this.accounts ??= new ChatGptAccounts({
      directory: this.directory,
      open: url => shell.openExternal(url),
      encrypt: text => { requireStorage(); return safeStorage.encryptString(text); },
      decrypt: bytes => { requireStorage(); return safeStorage.decryptString(bytes); },
    });
  }

  list(): ReturnType<ChatGptAccounts['list']> { return this.store.list(); }

  async accountsForPicker(): Promise<ReturnType<ChatGptAccounts['list']>> {
    // Only unlock the vault on demand. A sign-out running in this desktop
    // already owns its revocation and can immediately report local sign-out.
    if (!this.signingOut.size) {
      this.recovering ??= this.store.recoverSignOuts()
        .then(confirmed => { if (!confirmed) void this.warnRevocation(); })
        .finally(() => { this.recovering = undefined; });
      await this.recovering;
    }
    return this.list();
  }

  private ready(id: string) {
    const account = this.list().find(item => item.id === id);
    if (!account || account.status === 'signedout' || this.signingOut.has(id)) {
      throw new AgentError('Sign in to ChatGPT in /accounts.');
    }
    if (account.status !== 'ready') throw new AgentError('Enable ChatGPT plan usage in /accounts.');
    return account;
  }

  checkSend(account: string, model: string) {
    this.ready(account);
    if (this.limited.has(account)) throw new AgentError('Review /usage, then choose a model in /models.');
    const catalog = this.catalogs.get(account);
    if (catalog && !catalog.some(item => item.slug === model)) throw new AgentError('Choose an available model in /models.');
  }

  select(account: string, slug: string) {
    this.ready(account);
    const model = this.catalogs.get(account)?.find(item => item.slug === slug);
    if (!model) throw new AgentError('Refresh the ChatGPT catalog with /models.');
    this.limited.delete(account);
    return model.name;
  }

  limit(account: string) {
    this.limited.add(account);
    this.catalogs.delete(account);
  }

  async models(id: string, signal: AbortSignal) {
    const { label } = this.ready(id);
    const token = await this.store.access(id);
    signal.throwIfAborted();
    this.ready(id);
    const models = await listModels(token, signal).catch(error => {
      if (error instanceof UsageLimit) this.limit(id);
      throw error;
    });
    signal.throwIfAborted();
    this.ready(id);
    this.catalogs.set(id, models);
    return { type: 'models', account: id, label, models };
  }

  async signIn(id: string | undefined, controller: AbortController) {
    if (this.login || this.signingOut.size) throw new AgentError('Finish the current account change first.');
    requireStorage();
    this.login = controller;
    const { signal } = controller;
    try {
      const account = await this.store.login(id, signal);
      signal.throwIfAborted();
      this.catalogs.delete(account);
      this.ready(account);
      const welcome = join(this.directory, 'chatgpt-welcome');
      const win = this.window();
      if (win && !existsSync(welcome)) {
        await dialog.showMessageBox(win, {
          type: 'info', buttons: ['Got it'], message: 'You’re using your ChatGPT plan',
          detail: 'Eligible requests use your ChatGPT plan or credits. Manage usage in ChatGPT Settings with /usage.',
          signal,
        });
        signal.throwIfAborted();
        writeFileSync(welcome, '1', { mode: 0o600 });
      }
      return account;
    } finally {
      this.login = undefined;
    }
  }

  async signOut(id: string, cancel: () => void) {
    if (this.login || this.signingOut.has(id)) throw new AgentError('Finish the current account change first.');
    if (!this.list().some(account => account.id === id)) throw new AgentError('Unknown account.');
    this.signingOut.add(id);
    this.catalogs.delete(id);
    try {
      cancel();
      const confirmed = await this.store.logout(id);
      if (!confirmed) void this.warnRevocation();
      return confirmed;
    } catch (error) {
      void this.warnRevocation();
      throw error;
    } finally {
      this.signingOut.delete(id);
    }
  }

  async consult(id: number, call: HostCall, worktree: () => Promise<string>): Promise<string> {
    const controller = new AbortController();
    this.requests.set(id, controller);
    const { signal } = controller;
    try {
      const { label } = this.ready(call.account);
      if (this.limited.has(call.account)) throw new AgentError('ChatGPT usage limit. Review /usage.');
      if (call.kind === 'access') {
        const token = await this.store.access(call.account);
        signal.throwIfAborted();
        this.ready(call.account);
        return token;
      }
      if (call.kind !== 'inspect') throw new AgentError('Unsupported request.');
      checkInspection(call);
      const root = await worktree();
      signal.throwIfAborted();
      const win = this.window();
      if (!win) throw new AgentError('Inspection requires an open pane.');
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Deny', 'Allow once'], defaultId: 0, cancelId: 0, signal,
        message: call.tool === 'read' ? 'Send file content to ChatGPT?' : 'Send directory names to ChatGPT?',
        detail: `Account: ${label}\nWorktree: ${root}\nPath: ${call.path}\n\nOnly approve data you can share with this account.`,
      });
      if (response !== 1) throw new AgentError('Inspection denied.');
      if (root !== await worktree()) throw new AgentError('Worktree changed.');
      signal.throwIfAborted();
      this.ready(call.account);
      return inspectWorktree(root, call);
    } finally {
      this.requests.delete(id);
    }
  }

  withdraw(id: number) { this.requests.get(id)?.abort(); }

  close() {
    this.login?.abort();
    for (const controller of this.requests.values()) controller.abort();
  }
}
