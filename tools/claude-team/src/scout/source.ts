import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { isSafeRepo, SAFE_NAME } from '../hr/marketplaces.ts';
import { BadRequest } from '../team/ticket-router.ts';
import type { SourceFetch } from '../types.ts';
import { ScoutError, type Runner } from './run.ts';

const MAX_RISKY = 200;
const MAX_JSON_BYTES = 1024 * 1024;
const SIZE_TIMEOUT_MS = 30_000;
const RISKY_FILES = new Set(['hooks.json', '.mcp.json']);
const RISKY_EXT = new Set(['.sh', '.ps1', '.py', '.js', '.ts']);
/** Plugin manifests: they name hooks, MCP servers and commands. Under `.claude-plugin/` anywhere in the tree. */
const MANIFESTS = new Set(['plugin.json', 'marketplace.json']);
/** The root manifests, listed ahead of the scan so the cap can never drop them. */
const ROOT_MANIFESTS = ['.claude-plugin/marketplace.json', '.claude-plugin/plugin.json'];
/** A skill or command line that runs a shell command when the file is loaded. */
const SHELL_INJECTION = '!`';
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

const STALE_TMP_MS = 3_600_000;

const defaultRemoveDir = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** Best effort: a leftover dir must never hide the error that caused it. */
function tryRemove(remove: (dir: string) => void, dir: string): void {
  try { remove(dir); } catch { /* left for the stale sweep */ }
}

/** Removes `tmp-*` dirs older than an hour, left by a crashed or killed earlier fetch. Best effort. */
function removeStaleTmp(cacheDir: string, remove: (dir: string) => void, now = Date.now()): void {
  let names: string[];
  try { names = readdirSync(cacheDir); } catch { return; }
  for (const n of names) {
    if (!n.startsWith('tmp-')) continue;
    const dir = path.join(cacheDir, n);
    try {
      if (now - statSync(dir).mtimeMs > STALE_TMP_MS) tryRemove(remove, dir);
    } catch { /* gone already */ }
  }
}

const positive = (v: number | undefined, name: string): void => {
  if (v !== undefined && !(Number.isFinite(v) && v > 0)) throw new BadRequest(`${name} must be a positive number`);
};

/** Parsed JSON object from a regular file of at most 1 MB inside the clone; null otherwise. Never follows a link. */
function readJsonObject(file: string): Record<string, unknown> | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > MAX_JSON_BYTES) return null;
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** A `./` plugin source as a clone-relative path: normalised, only the leading `./` and trailing slashes removed; `''` is the root. */
export function cloneRelative(source: string): string {
  return path.posix.normalize(source).replace(/^\.(\/|$)/, '').replace(/\/+$/, '');
}

/**
 * Whether a plugin `source` is code inside the reviewed tree: `./...` with no `..` segment and no backslash, not
 * at or under a git symlink or gitlink (the review clone has them as plain files; a real install follows them), and
 * a real directory in the clone. Compared case-insensitively, so a case-folding filesystem cannot slip one past.
 */
function insideClone(root: string, source: unknown, links: string[]): boolean {
  if (typeof source !== 'string' || !source.startsWith('./') || source.includes('\\') || source.split('/').includes('..')) return false;
  const rel = cloneRelative(source);
  const lower = rel.toLowerCase();
  // Fail closed: a link at the plugin's path, on the way to it, or anywhere inside it makes the plugin external.
  const touches = (l: string): boolean => {
    const link = l.toLowerCase();
    return lower === '' || lower === link || lower.startsWith(`${link}/`) || link.startsWith(`${lower}/`);
  };
  if (links.some(touches)) return false;
  try {
    return lstatSync(path.join(root, rel === '' ? '.' : rel)).isDirectory();
  } catch {
    return false;
  }
}

/** Repo-relative paths of git symlinks (mode 120000) and gitlinks (160000), from `git ls-files -s -z` output. */
function parseLinks(out: string): string[] {
  const links: string[] = [];
  for (const entry of out.split('\0')) {
    const m = /^(\d{6}) [0-9a-f]+ \d+\t(.+)$/s.exec(entry);
    if (m && (m[1] === '120000' || m[1] === '160000')) links.push(m[2]!);
  }
  return links;
}

/**
 * The marketplace the clone carries. `plugins` lists only plugins whose code is in the reviewed tree, so a review
 * of the clone covers them; `external` lists those whose `source` points anywhere else (a github, url or git-subdir
 * object, any other string, a path through a link, or a path that is not a directory). A plugin without a source is
 * in neither list. A clone with `.gitmodules` vouches for nothing: every plugin is external.
 */
function readMarketplace(root: string, links: string[], submodules: boolean): Pick<SourceFetch, 'marketplace' | 'external'> {
  const m = readJsonObject(path.join(root, '.claude-plugin', 'marketplace.json'));
  if (!m || typeof m.name !== 'string' || !SAFE_NAME.test(m.name)) return {};
  const plugins: string[] = [];
  const external: string[] = [];
  for (const raw of Array.isArray(m.plugins) ? m.plugins : []) {
    const p = raw as { name?: unknown; source?: unknown } | null;
    if (typeof p?.name !== 'string' || !SAFE_NAME.test(p.name)) continue;
    if (p.source === undefined || p.source === null) continue;
    if (!submodules && insideClone(root, p.source, links)) plugins.push(p.name);
    else external.push(p.name);
  }
  return { marketplace: { name: m.name, plugins }, ...(external.length > 0 ? { external } : {}) };
}

/** Whether a regular `.md` file of at most 1 MB holds a `!` + backtick shell command. Never follows a link. */
function runsShell(file: string): boolean {
  try {
    const st = lstatSync(file);
    return st.isFile() && st.size <= MAX_JSON_BYTES && readFileSync(file, 'utf8').includes(SHELL_INJECTION);
  } catch {
    return false;
  }
}

/**
 * Repo-relative (forward-slash) paths a reviewer must look at: hooks, MCP config, plugin manifests, npm scripts,
 * scripts, and markdown that runs a shell command. Capped.
 */
function scanRisky(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string, underHooks: boolean) => {
    for (const d of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= MAX_RISKY) return;
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (rel === '' && d.name === '.git') continue;
        walk(path.join(dir, d.name), r, underHooks || d.name === 'hooks');
      } else if (d.isFile()) {
        const isPackageWithScripts = d.name === 'package.json' && readJsonObject(path.join(dir, d.name))?.scripts !== undefined;
        const isManifest = MANIFESTS.has(d.name) && path.basename(dir) === '.claude-plugin';
        const isShellMd = path.extname(d.name).toLowerCase() === '.md' && runsShell(path.join(dir, d.name));
        if (underHooks || RISKY_FILES.has(d.name) || isPackageWithScripts || isManifest || isShellMd || RISKY_EXT.has(path.extname(d.name))) out.push(r);
      }
      // Anything else (a link git made anyway, a socket) is neither followed nor listed.
    }
  };
  walk(root, '', false);
  return out;
}

/** Whether `git rev-parse HEAD` in `dir` is `sha`; false when git cannot tell. */
async function headIs(run: Runner, dir: string, sha: string): Promise<boolean> {
  try {
    return (await run('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: SIZE_TIMEOUT_MS })).trim() === sha;
  } catch {
    return false;
  }
}

/**
 * Shallow-clones a GitHub repository into `cacheDir` for review, with hooks disabled, symlinks checked out as
 * plain files and the ext transport refused, then scans it. Nothing from the clone is ever executed.
 */
export async function fetchSource(o: {
  run: Runner; cacheDir: string; repo: string; by: string;
  maxKb?: number; timeoutMs?: number; url?: (repo: string) => string;
  /** Test seam; defaults to a recursive rmSync with retries. */
  removeDir?: (dir: string) => void;
}): Promise<SourceFetch> {
  if (!isSafeRepo(o.repo)) throw new BadRequest(`invalid repository: ${JSON.stringify(o.repo)}`);
  positive(o.maxKb, 'maxKb');
  positive(o.timeoutMs, 'timeoutMs');
  const remove = o.removeDir ?? defaultRemoveDir;
  const maxKb = o.maxKb ?? 20_000;
  const url = (o.url ?? ((r: string) => `https://github.com/${r}.git`))(o.repo);
  if (url === '' || url.startsWith('-')) throw new BadRequest(`invalid clone url: ${JSON.stringify(url)}`);

  const sizeOut = await o.run('gh', ['api', `repos/${o.repo}`, '--jq', '.size'], { timeoutMs: SIZE_TIMEOUT_MS });
  const size = Number(sizeOut.trim());
  if (sizeOut.trim() === '' || !Number.isFinite(size)) throw new ScoutError(`could not read the size of ${o.repo}`);
  if (size > maxKb) throw new ScoutError(`repository is ${size} KB, over the ${maxKb} KB limit`);

  const cacheDir = path.resolve(o.cacheDir);
  const noHooks = path.join(cacheDir, 'no-hooks');
  mkdirSync(noHooks, { recursive: true });
  removeStaleTmp(cacheDir, remove);
  const tmp = path.join(cacheDir, `tmp-${randomUUID()}`);
  let dest: string;
  let sha: string;
  let links: string[];
  try {
    await o.run('git', [
      '-c', `core.hooksPath=${noHooks}`, '-c', 'core.symlinks=false', '-c', 'protocol.ext.allow=never',
      '-c', 'filter.lfs.smudge=', '-c', 'filter.lfs.process=', '-c', 'filter.lfs.required=false',
      '-c', 'credential.helper=',
      'clone', '--depth', '1', '--no-tags', '--single-branch', '--', url, tmp,
    ], { cwd: cacheDir, timeoutMs: o.timeoutMs ?? 120_000 });
    sha = (await o.run('git', ['rev-parse', 'HEAD'], { cwd: tmp, timeoutMs: SIZE_TIMEOUT_MS })).trim();
    if (!SHA.test(sha)) throw new ScoutError(`git rev-parse gave no commit sha for ${o.repo}`);
    links = parseLinks(await o.run('git', ['ls-files', '-s', '-z'], { cwd: tmp, timeoutMs: SIZE_TIMEOUT_MS }));
    const [owner, name] = o.repo.split('/');
    // Nested per owner, so `<owner>/<name>` cannot collide the way a flattened `<owner>__<name>` can; under
    // `repos/`, so an owner named `no-hooks` or `tmp-x` never lands among the fetcher's own dirs.
    const ownerDir = path.join(cacheDir, 'repos', owner);
    mkdirSync(ownerDir, { recursive: true });
    dest = path.join(ownerDir, `${name}@${sha}`);
    // A cached folder is reused only when git there still says it is this sha; otherwise the fresh clone replaces it.
    if (existsSync(dest) && !(await headIs(o.run, dest, sha))) remove(dest);
    if (existsSync(dest)) {
      tryRemove(remove, tmp);
    } else {
      try {
        renameSync(tmp, dest);
      } catch (e) {
        if (!existsSync(dest)) throw e;
        tryRemove(remove, tmp); // a concurrent fetch of the same sha won the rename
      }
    }
  } catch (e) {
    tryRemove(remove, tmp);
    throw e;
  }

  const submodules = existsSync(path.join(dest, '.gitmodules'));
  // Links, .gitmodules and the root manifests first, so the cap can never drop them; the whole list stays within MAX_RISKY.
  const manifests = ROOT_MANIFESTS.filter((m) => lstatSync(path.join(dest, m), { throwIfNoEntry: false })?.isFile() === true);
  const risky = [...new Set([...(submodules ? ['.gitmodules'] : []), ...links, ...manifests, ...scanRisky(dest)])].slice(0, MAX_RISKY);
  return {
    repo: o.repo, sha, path: dest, ...readMarketplace(dest, links, submodules), ...(links.length > 0 ? { links } : {}),
    risky, by: o.by, at: new Date().toISOString(),
  };
}
