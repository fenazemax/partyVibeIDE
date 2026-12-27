import type { DesktopUpdateState } from '../preload/desktop-update';
import { newerVersion, type DesktopRelease } from './update-manifest';

export { verifyManifest, verifyArtifact, updateTarget, type DesktopRelease } from './update-manifest';

export interface UpdateDriver {
  latest(): Promise<DesktopRelease>;
  download(release: DesktopRelease, progress: (percent: number) => void): Promise<string>;
  verify(file: string, release: DesktopRelease): Promise<void>;
  blocker(): string | undefined;
  install(): void;
}

export class DesktopUpdates {
  state: DesktopUpdateState;
  private release?: DesktopRelease;
  private file?: string;

  constructor(
    private readonly currentVersion: string,
    private readonly driver: UpdateDriver | null,
    private readonly changed: (state: DesktopUpdateState) => void,
  ) {
    this.state = { currentVersion, phase: driver ? 'idle' : 'disabled' };
  }

  private set(phase: DesktopUpdateState['phase'], message?: string, percent?: number) {
    const release = this.release;
    this.state = {
      currentVersion: this.currentVersion, phase, message, percent,
      ...(release && { version: release.version, notes: release.notes, size: release.artifact.size }),
    };
    this.changed(this.state);
    return this.state;
  }

  async check(background = false) {
    if (!this.driver || !['idle', 'error', 'available'].includes(this.state.phase)) return this.state;
    const previous = this.state;
    this.set('checking');
    try {
      const release = await this.driver.latest();
      this.release = newerVersion(release.version, this.currentVersion) ? release : undefined;
      return this.set(this.release ? 'available' : 'idle');
    } catch {
      if (background) return this.set(previous.phase, previous.message);
      return this.set('error', 'Не удалось проверить обновления. Повторите попытку.');
    }
  }

  private async confirmRelease(expected: DesktopRelease) {
    const current = await this.driver!.latest();
    if (current.version !== expected.version || current.revision !== expected.revision ||
        current.fingerprint !== expected.fingerprint || current.artifact.name !== expected.artifact.name ||
        current.artifact.sha512 !== expected.artifact.sha512 || current.artifact.size !== expected.artifact.size) {
      throw new Error('Release changed');
    }
  }

  async download() {
    const release = this.release;
    if (!this.driver || !release || this.state.phase !== 'available') return this.state;
    this.set('downloading', undefined, 0);
    try {
      await this.confirmRelease(release);
      const file = await this.driver.download(release, (value) => {
        if (this.state.phase !== 'downloading' || !Number.isFinite(value)) return;
        const percent = Math.min(100, Math.max(0, Math.floor(value)));
        if (percent > (this.state.percent ?? 0)) this.set('downloading', undefined, percent);
      });
      this.set('verifying');
      await this.driver.verify(file, release);
      this.file = file;
      return this.set('ready');
    } catch {
      return this.set('error', 'Не удалось загрузить или проверить обновление. Проверьте сеть и место на диске.');
    }
  }

  async install() {
    if (!this.driver || !this.file || !this.release || this.state.phase !== 'ready') return this.state;
    const reason = this.driver.blocker();
    if (reason) return this.set('ready', reason);
    this.set('installing');
    try {
      await this.confirmRelease(this.release);
      await this.driver.verify(this.file, this.release);
      const lateBlocker = this.driver.blocker();
      if (lateBlocker) return this.set('ready', lateBlocker);
      this.driver.install();
      return this.state;
    } catch {
      return this.installFailed();
    }
  }

  installFailed() {
    this.file = undefined;
    return this.set('error', 'Обновление не удалось подтвердить или установить. Проверьте версию ещё раз.');
  }
}
