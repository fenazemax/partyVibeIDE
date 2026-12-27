import type { DesktopUpdateState } from '../preload/desktop-update';
import type { GitHubRelease } from './github-release';
import { newerVersion, type DesktopRelease } from './update-manifest';

export { verifyManifest, verifyArtifact, updateTarget, type DesktopRelease } from './update-manifest';

export interface UpdateDriver {
  latest(): Promise<DesktopRelease>;
  download(release: DesktopRelease, progress: (percent: number) => void): Promise<string>;
  verify(file: string, release: DesktopRelease): Promise<void>;
  blocker(): string | undefined;
  install(): void;
}

export interface GitHubUpdateDriver {
  latestGitHub(currentVersion: string): Promise<GitHubRelease | undefined>;
  openExternal(page: string): Promise<void>;
  downloadGitHub?(release: GitHubRelease, progress: (percent: number) => void): Promise<string>;
  installGitHub?(file: string, release: GitHubRelease): Promise<void>;
  blocker?(): string | undefined;
}

export class DesktopUpdates {
  state: DesktopUpdateState;
  private readonly driver: UpdateDriver | null;
  private readonly github?: GitHubUpdateDriver;
  private githubRelease?: GitHubRelease;
  private release?: DesktopRelease;
  private file?: string;
  private logPath?: string;
  private failedVersion?: string;

  constructor(
    private readonly currentVersion: string,
    driver: UpdateDriver | GitHubUpdateDriver | null,
    private readonly changed: (state: DesktopUpdateState) => void,
  ) {
    if (driver && 'latestGitHub' in driver) {
      this.github = driver;
      this.driver = null;
    } else {
      this.driver = driver;
    }
    this.state = { currentVersion, phase: driver ? 'idle' : 'disabled' };
  }

  private get canSelfUpdateGitHub(): boolean {
    return Boolean(this.github?.downloadGitHub && this.github?.installGitHub);
  }

  private set(
    phase: DesktopUpdateState['phase'],
    message?: string,
    percent?: number,
    canForceInstall?: boolean,
  ) {
    const release = this.release;
    const version = release?.version
      ?? (this.githubRelease && phase !== 'idle' && phase !== 'disabled' ? this.githubRelease.version : undefined)
      ?? (phase === 'error' ? this.failedVersion : undefined);
    this.state = {
      currentVersion: this.currentVersion, phase, message, percent,
      ...(release && { version: release.version, notes: release.notes, size: release.artifact.size }),
      ...(this.githubRelease && phase !== 'idle' && phase !== 'disabled' && {
        version: this.githubRelease.version, manualAsset: this.githubRelease.assetName,
      }),
      ...(version && !release && !this.githubRelease && { version }),
      ...(this.logPath && phase === 'error' && { logPath: this.logPath }),
      ...(canForceInstall && { canForceInstall: true }),
    };
    this.changed(this.state);
    return this.state;
  }

  reportStartupFailure(targetVersion: string, message: string, logPath?: string) {
    if (this.state.phase === 'disabled') return this.state;
    this.failedVersion = targetVersion;
    this.logPath = logPath;
    return this.set('error', message);
  }

  async check(background = false) {
    if (!['idle', 'error', 'available', 'manual'].includes(this.state.phase)) return this.state;
    const previous = this.state;
    this.set('checking');
    try {
      if (this.github) {
        this.githubRelease = await this.github.latestGitHub(this.currentVersion);
        if (!this.githubRelease) return this.set('idle');
        return this.set(this.canSelfUpdateGitHub ? 'available' : 'manual');
      }
      const release = await this.driver!.latest();
      this.release = newerVersion(release.version, this.currentVersion) ? release : undefined;
      return this.set(this.release ? 'available' : 'idle');
    } catch {
      if (background) return this.set(previous.phase, previous.message);
      return this.set('error', 'Не удалось проверить обновления. Повторите попытку.');
    }
  }

  async openRelease() {
    if (this.github && this.githubRelease && this.state.phase !== 'idle' && this.state.phase !== 'disabled') {
      await this.github.openExternal(this.githubRelease.page);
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
    if (this.github && this.githubRelease && this.canSelfUpdateGitHub && this.state.phase === 'available') {
      const ghRelease = this.githubRelease;
      this.set('downloading', undefined, 0);
      try {
        const file = await this.github.downloadGitHub!(ghRelease, (value) => {
          if (this.state.phase !== 'downloading' || !Number.isFinite(value)) return;
          const percent = Math.min(100, Math.max(0, Math.floor(value)));
          if (percent > (this.state.percent ?? 0)) this.set('downloading', undefined, percent);
        });
        this.set('verifying');
        this.file = file;
        return this.set('ready');
      } catch {
        return this.set('error', 'Не удалось загрузить или проверить обновление. Попробуйте ещё раз или откройте GitHub Releases.');
      }
    }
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

  async install(force = false) {
    if (this.github && this.githubRelease && this.canSelfUpdateGitHub && this.file && this.state.phase === 'ready') {
      if (!force && this.github.blocker) {
        const reason = this.github.blocker();
        if (reason) return this.set('ready', reason, undefined, true);
      }
      this.set('installing');
      try {
        await this.github.installGitHub!(this.file, this.githubRelease);
        return this.state;
      } catch {
        return this.installFailed();
      }
    }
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

  async updateNow(force = false) {
    if (this.state.phase === 'available') {
      const afterDownload = await this.download();
      if (afterDownload.phase !== 'ready') return afterDownload;
    }
    if (this.state.phase === 'ready') {
      return this.install(force);
    }
    return this.state;
  }

  installFailed() {
    this.file = undefined;
    return this.set('error', 'Обновление не удалось подтвердить или установить. Проверьте версию ещё раз.');
  }
}
