import { execFile, type ChildProcess } from 'node:child_process';
import { resolve, sep } from 'node:path';

export function isPathInside(candidatePath: string, rootPath: string): boolean {
  const normCandidate = resolve(candidatePath);
  const normRoot = resolve(rootPath);
  if (process.platform === 'win32') {
    const c = normCandidate.toLowerCase();
    const r = normRoot.toLowerCase();
    return c === r || c.startsWith(`${r}${sep}`);
  }
  return normCandidate === normRoot || normCandidate.startsWith(`${normRoot}${sep}`);
}

export function killProcessTree(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolveDone) => {
      execFile(
        'taskkill',
        ['/PID', String(pid), '/T', '/F'],
        { windowsHide: true, timeout: 4000 },
        () => resolveDone(),
      );
    });
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // already exited
    }
  }
  return Promise.resolve();
}

export async function terminateChildAndWait(
  proc: ChildProcess,
  timeoutMs = 4000,
): Promise<void> {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise<void>((resolveDone) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      proc.removeListener('exit', finish);
      proc.removeListener('close', finish);
      resolveDone();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    proc.once('exit', finish);
    proc.once('close', finish);
  });

  if (proc.pid) {
    await killProcessTree(proc.pid);
  }
  try {
    proc.kill();
  } catch {
    // ignore
  }
  await exited;
}

export interface KillablePty {
  pid: number;
  kill: () => void;
  onExit: (listener: (e: { exitCode: number; signal?: number }) => void) => { dispose: () => void };
}

export async function terminatePtyAndWait(
  term: KillablePty,
  timeoutMs = 4000,
): Promise<void> {
  const exited = new Promise<void>((resolveDone) => {
    let settled = false;
    let disp: { dispose: () => void } | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        disp?.dispose();
      } catch {
        // ignore
      }
      resolveDone();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    try {
      disp = term.onExit(() => finish());
    } catch {
      finish();
    }
  });

  if (term.pid) {
    await killProcessTree(term.pid);
  }
  try {
    term.kill();
  } catch {
    // ignore
  }
  await exited;
}
