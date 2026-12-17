import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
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
const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

const removeDir = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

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

function readMarketplace(root: string): SourceFetch['marketplace'] {
  const m = readJsonObject(path.join(root, '.claude-plugin', 'marketplace.json'));
  if (!m || typeof m.name !== 'string' || !SAFE_NAME.test(m.name)) return undefined;
  const plugins = (Array.isArray(m.plugins) ? m.plugins : [])
    .map((p) => (p as { name?: unknown } | null)?.name)
    .filter((n): n is string => typeof n === 'string' && SAFE_NAME.test(n));
  return { name: m.name, plugins };
}

/** Repo-relative (forward-slash) paths a reviewer must look at: hooks, MCP config, npm scripts, scripts. Capped. */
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
        if (underHooks || RISKY_FILES.has(d.name) || isPackageWithScripts || RISKY_EXT.has(path.extname(d.name))) out.push(r);
      }
      // Anything else (a link git made anyway, a socket) is neither followed nor listed.
    }
  };
  walk(root, '', false);
  return out;
}

/**
 * Shallow-clones a GitHub repository into `cacheDir` for review, with hooks disabled, symlinks checked out as
 * plain files and the ext transport refused, then scans it. Nothing from the clone is ever executed.
 */
export async function fetchSource(o: {
  run: Runner; cacheDir: string; repo: string; by: string;
  maxKb?: number; timeoutMs?: number; url?: (repo: string) => string;
}): Promise<SourceFetch> {
  if (!isSafeRepo(o.repo)) throw new BadRequest(`invalid repository: ${JSON.stringify(o.repo)}`);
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
  const tmp = path.join(cacheDir, `tmp-${randomUUID()}`);
  let dest: string;
  let sha: string;
  try {
    await o.run('git', [
      '-c', `core.hooksPath=${noHooks}`, '-c', 'core.symlinks=false', '-c', 'protocol.ext.allow=never',
      'clone', '--depth', '1', '--no-tags', '--single-branch', url, tmp,
    ], { cwd: cacheDir, timeoutMs: o.timeoutMs ?? 120_000 });
    sha = (await o.run('git', ['rev-parse', 'HEAD'], { cwd: tmp, timeoutMs: SIZE_TIMEOUT_MS })).trim();
    if (!SHA.test(sha)) throw new ScoutError(`git rev-parse gave no commit sha for ${o.repo}`);
    const [owner, name] = o.repo.split('/');
    dest = path.join(cacheDir, `${owner}__${name}@${sha.slice(0, 7)}`);
    if (existsSync(dest)) removeDir(tmp);
    else renameSync(tmp, dest);
  } catch (e) {
    removeDir(tmp);
    throw e;
  }

  const marketplace = readMarketplace(dest);
  return {
    repo: o.repo, sha, path: dest, ...(marketplace ? { marketplace } : {}),
    risky: scanRisky(dest), by: o.by, at: new Date().toISOString(),
  };
}
