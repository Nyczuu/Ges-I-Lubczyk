import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';

export type Exec = (cmd: string, args: string[], cwd: string) =>
  Promise<{ code: number; stdout: string; stderr: string }>;

export class GitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitError';
  }
}

export interface TicketGit {
  /** `git worktree add -b team/<ticketId> <root>/<ticketId> origin/<base>`; synchronous. */
  create(ticketId: string): { worktree: string; branch: string; base: string };
  /** Checks clean + ahead of origin/<base>, pushes, runs `gh pr create --draft`; resolves to the PR url. */
  openDraftPr(o: { worktree: string; branch: string; base: string; title: string; body: string }): Promise<string>;
  /**
   * Names that already claim a ticket key: folder names under `Docs/Specs/` on origin/<base>, and keys of local
   * `team/<id>` branches (`team/gil-006` gives `GIL-006`). Synchronous; never throws, returns what it can read.
   */
  knownKeys(): string[];
}

const TICKET_ID = /^[a-z][a-z0-9]*-\d{3,}$/;
const SPECS = 'Docs/Specs/';

// First non-empty stderr line; a `fatal:`/`error:` line wins over git's progress chatter.
const firstLine = (s: string): string => {
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  return lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0] ?? '';
};

const defaultExec: Exec = (cmd, args, cwd) =>
  new Promise((resolve) => {
    execFile(cmd, args, { cwd, windowsHide: true, timeout: 120_000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        const extra = err && typeof err.code !== 'number' && !stderr ? err.message : '';
        resolve({ code, stdout, stderr: stderr || extra });
      });
  });

export function resolveBase(repoRoot: string, flag?: string): string {
  if (flag) return flag;
  try {
    const ref = execFileSync('git', ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'],
      { cwd: repoRoot, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (ref.startsWith('origin/') && ref.length > 'origin/'.length) return ref.slice('origin/'.length);
  } catch { /* no origin/HEAD */ }
  return 'main';
}

export function createTicketGit(o: {
  repoRoot: string; root: string; base: string; pushRemote: string; prRepo?: string;
  gh: string; exec?: Exec;
}): TicketGit {
  const exec = o.exec ?? defaultExec;

  async function run(cmd: string, args: string[], cwd: string): Promise<string> {
    const r = await exec(cmd, args, cwd);
    if (r.code !== 0) throw new GitError(firstLine(r.stderr) || `${cmd} ${args[0] ?? ''} failed (exit ${r.code})`);
    return r.stdout;
  }

  // stdout lines of a git command, or [] when it fails (missing ref, folder or repo).
  function lines(args: string[]): string[] {
    try {
      return execFileSync('git', args, { cwd: o.repoRoot, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
    } catch {
      return [];
    }
  }

  return {
    knownKeys() {
      const folders = lines(['ls-tree', '--name-only', `origin/${o.base}`, '--', SPECS])
        .map((l) => (l.startsWith(SPECS) ? l.slice(SPECS.length) : l)).filter((l) => l !== '');
      const branches = lines(['for-each-ref', '--format=%(refname:short)', 'refs/heads/team/'])
        .map((b) => b.slice('team/'.length)).filter((id) => TICKET_ID.test(id)).map((id) => id.toUpperCase());
      return [...folders, ...branches];
    },

    create(ticketId) {
      if (!TICKET_ID.test(ticketId)) throw new GitError(`invalid ticket id: ${ticketId}`);
      const branch = `team/${ticketId}`;
      const worktree = path.join(o.root, ticketId);
      try {
        execFileSync('git', ['worktree', 'add', '-b', branch, worktree, `origin/${o.base}`],
          { cwd: o.repoRoot, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e) {
        const stderr = String((e as { stderr?: unknown }).stderr ?? '');
        throw new GitError(firstLine(stderr) || (e as Error).message);
      }
      return { worktree, branch, base: o.base };
    },

    async openDraftPr({ worktree, branch, base, title, body }) {
      const status = await run('git', ['status', '--porcelain'], worktree);
      if (status.trim() !== '') throw new GitError(`uncommitted changes in ${worktree}; commit them first`);
      const ahead = await run('git', ['rev-list', '--count', `origin/${base}..HEAD`], worktree);
      if (ahead.trim() === '0') throw new GitError(`no commits ahead of ${base}`);
      await run('git', ['push', o.pushRemote, branch], worktree);
      // `--flag=value`, so a title or body starting with `-` is never read as a flag.
      const args = ['pr', 'create', '--draft', '--base', base, '--head', branch, `--title=${title}`, `--body=${body}`];
      if (o.prRepo) args.push('--repo', o.prRepo);
      let out: string;
      try {
        out = await run(o.gh, args, worktree);
      } catch (e) {
        // The push already happened; say so, so nobody pushes again by hand without knowing.
        const msg = e instanceof Error ? e.message : String(e);
        throw new GitError(`pushed ${branch} to ${o.pushRemote}; gh pr create failed: ${msg}`);
      }
      const url = out.split(/\r?\n/).map((l) => l.trim()).reverse().find((l) => /^https:\/\/\S+$/.test(l));
      if (!url) throw new GitError('gh did not print a pull request url');
      return url;
    },
  };
}
