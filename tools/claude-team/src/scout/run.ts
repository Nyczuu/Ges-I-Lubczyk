import { execFile } from 'node:child_process';

/** Runs `bin args` with no shell and resolves to its stdout; killed at `timeoutMs`. Rejects with ScoutError. */
export type Runner = (bin: string, args: string[], o?: { cwd?: string; timeoutMs?: number }) => Promise<string>;

export class ScoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScoutError';
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;

// First non-empty stderr line; a `fatal:`/`error:` line wins over git's progress chatter.
const firstLine = (s: string): string => {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  return lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? '';
};

/** The ScoutError message for a failed run. Pure, so the classification is testable without a child process. */
export function classifyRunError(
  code: string | number | null | undefined, stderr: string, timedOut: boolean, timeoutMs = 0, bin = 'gh',
): string {
  if (timedOut) return `timed out after ${Math.ceil(timeoutMs / 1000)}s`;
  if (code === 'ENOENT') return `${bin} is not installed`;
  if (/gh auth login/.test(stderr)) return 'gh is not logged in (run gh auth login)';
  if (/API rate limit|rate limit exceeded/i.test(stderr)) return 'GitHub rate limit reached';
  return firstLine(stderr) || `exited with code ${code ?? 'unknown'}`;
}

export const realRunner: Runner = (bin, args, o = {}) => {
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    execFile(bin, args, {
      cwd: o.cwd,
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 32 * 1024 * 1024,
      // Never block on a credential or confirmation prompt.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' },
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
      // The timeout kill leaves no exit code; a maxBuffer kill carries its own string code.
      const timedOut = e.killed === true && e.code == null;
      const text = stderr || (typeof e.code === 'number' ? '' : e.message);
      reject(new ScoutError(classifyRunError(e.code, text, timedOut, timeoutMs, bin)));
    });
  });
};
