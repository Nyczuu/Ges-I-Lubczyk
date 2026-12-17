import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import { existsSync } from 'node:fs';

/** Runs `bin args` with no shell and resolves to its stdout; killed at `timeoutMs`. Rejects with ScoutError. */
export type Runner = (bin: string, args: string[], o?: { cwd?: string; timeoutMs?: number }) => Promise<string>;

/** Kills a process and every process it started. */
export type KillTree = (pid: number) => void;

export class ScoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScoutError';
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const IS_WINDOWS = process.platform === 'win32';

/** Added to the inherited environment: never block on a prompt, never download LFS objects. */
export const RUN_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: '0',
  GH_PROMPT_DISABLED: '1',
  GCM_INTERACTIVE: 'never',
  GIT_LFS_SKIP_SMUDGE: '1',
};

// First non-empty stderr line; a `fatal:`/`error:` line wins over git's progress chatter.
const firstLine = (s: string): string => {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  return lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? '';
};

/**
 * The ScoutError message for a failed run. Pure, so the classification is testable without a child process.
 * ENOENT means a missing binary unless the working directory was the missing thing.
 */
export function classifyRunError(
  code: string | number | null | undefined, stderr: string, timedOut: boolean,
  timeoutMs = 0, bin = 'gh', cwdMissing = false,
): string {
  if (timedOut) return `timed out after ${Math.ceil(timeoutMs / 1000)}s`;
  if (code === 'ENOENT') return cwdMissing ? 'working directory missing' : `${bin} is not installed`;
  if (/gh auth login/.test(stderr)) return 'gh is not logged in (run gh auth login)';
  if (/API rate limit|rate limit exceeded/i.test(stderr)) return 'GitHub rate limit reached';
  return firstLine(stderr) || `exited with code ${code ?? 'unknown'}`;
}

/** taskkill /T on Windows; on POSIX the child leads its own process group, which is killed whole. */
export const killTree: KillTree = (pid) => {
  if (IS_WINDOWS) {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => { /* already gone */ });
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
};

/** A Runner whose timeout kills the whole process tree through `kill` (injectable for tests). */
export function makeRunner(kill: KillTree = killTree): Runner {
  return (bin, args, o = {}) => {
    const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      let timedOut = false;
      // `detached` is passed through to spawn but missing from ExecFileOptions' type, hence the separate object.
      const options: ExecFileOptionsWithStringEncoding & { detached: boolean } = {
        cwd: o.cwd,
        shell: false,
        windowsHide: true,
        detached: !IS_WINDOWS, // POSIX: the child leads its own process group, so killTree reaches its children
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...RUN_ENV },
      };
      const child = execFile(bin, args, options, (err, stdout, stderr) => {
        clearTimeout(timer);
        if (!err && !timedOut) return resolve(stdout);
        const e = (err ?? {}) as NodeJS.ErrnoException;
        const text = stderr || (typeof e.code === 'number' || !e.message ? '' : e.message);
        const cwdMissing = o.cwd !== undefined && !existsSync(o.cwd);
        reject(new ScoutError(classifyRunError(e.code, text, timedOut, timeoutMs, bin, cwdMissing)));
      });
      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid !== undefined) {
          try { kill(child.pid); } catch { /* the backstop below still ends the direct child */ }
        }
        // Backstop if the tree kill failed. Delayed: killing the parent first would orphan its children
        // before taskkill /T can find them.
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }, 5_000).unref();
      }, timeoutMs);
    });
  };
}

export const realRunner: Runner = makeRunner();
