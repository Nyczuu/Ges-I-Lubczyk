import { isSafeRepo } from '../hr/marketplaces.ts';
import type { SnapshotStore } from '../state/snapshots.ts';
import { BadRequest } from '../team/ticket-router.ts';
import type { RepoHit } from '../types.ts';
import { ScoutError, type Runner } from './run.ts';

const TOPIC = /^[a-z0-9][a-z0-9-]{0,49}$/;
// Never starts with `-`, so it can never be read as a gh flag.
const QUERY = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const SEARCH_TIMEOUT_MS = 30_000;
const REPO_FIELDS = 'fullName,description,stargazersCount,pushedAt,url,isArchived';
const MARKETPLACE_PATH = '.claude-plugin/marketplace.json';
const MAX_LIMIT = 1000;
const MIN_SWEEP_MS = 60_000;

function parseArray(stdout: string): unknown[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    throw new ScoutError('gh returned output that is not JSON');
  }
  if (!Array.isArray(data)) throw new ScoutError('gh returned JSON that is not a list');
  return data;
}

function checkQuery(query: string): void {
  if (!QUERY.test(query)) throw new BadRequest(`invalid search query: ${JSON.stringify(query)}`);
}

/** `gh search repos` by exactly one of a topic or a free-text query, sorted by stars. */
export async function searchRepos(run: Runner, q: { topic?: string; query?: string }, limit = 30): Promise<RepoHit[]> {
  if ((q.topic === undefined) === (q.query === undefined)) throw new BadRequest('give exactly one of topic or query');
  if (q.topic !== undefined && !TOPIC.test(q.topic)) throw new BadRequest(`invalid topic: ${JSON.stringify(q.topic)}`);
  if (q.query !== undefined) checkQuery(q.query);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new BadRequest(`limit must be 1..${MAX_LIMIT}`);
  const what = q.topic !== undefined ? ['--topic', q.topic] : [q.query as string];
  const out = await run('gh',
    ['search', 'repos', ...what, '--sort', 'stars', '--limit', String(limit), '--json', REPO_FIELDS],
    { timeoutMs: SEARCH_TIMEOUT_MS });
  const hits: RepoHit[] = [];
  for (const raw of parseArray(out)) {
    const h = raw as Record<string, unknown> | null;
    if (typeof h?.fullName !== 'string' || !isSafeRepo(h.fullName)) continue;
    hits.push({
      repo: h.fullName,
      description: typeof h.description === 'string' ? h.description : '',
      stars: typeof h.stargazersCount === 'number' ? h.stargazersCount : 0,
      pushedAt: typeof h.pushedAt === 'string' ? h.pushedAt : '',
      url: typeof h.url === 'string' ? h.url : `https://github.com/${h.fullName}`,
      archived: h.isArchived === true,
    });
  }
  return hits;
}

/** Repositories that carry `.claude-plugin/marketplace.json`, found through `gh search code`. */
export async function searchMarketplaceRepos(run: Runner, query?: string): Promise<string[]> {
  if (query !== undefined) checkQuery(query);
  const out = await run('gh',
    ['search', 'code', ...(query !== undefined ? [query] : []), '--filename', 'marketplace.json',
      '--limit', '100', '--json', 'path,repository'],
    { timeoutMs: SEARCH_TIMEOUT_MS });
  const repos: string[] = [];
  for (const raw of parseArray(out)) {
    const h = raw as { path?: unknown; repository?: { nameWithOwner?: unknown } } | null;
    const repo = h?.repository?.nameWithOwner;
    if (h?.path !== MARKETPLACE_PATH || typeof repo !== 'string' || !isSafeRepo(repo)) continue;
    if (!repos.includes(repo)) repos.push(repo);
  }
  return repos;
}

/** searchRepos, recorded as star snapshots, with growth filled from the snapshot history. */
export async function scout(
  run: Runner, snapshots: SnapshotStore, q: { topic?: string; query?: string }, now: string = new Date().toISOString(),
): Promise<RepoHit[]> {
  const hits = await searchRepos(run, q);
  snapshots.record(hits, now);
  return hits.map((h) => {
    const growth = snapshots.growth(h.repo, now);
    return growth ? { ...h, growth } : h;
  });
}

/** Scouts each topic now and every `everyHours` hours; a failing topic is logged and skipped. Returns stop. */
export function startSweep(o: {
  run: Runner; snapshots: SnapshotStore; topics: string[]; everyHours: number; log: (s: string) => void;
}): () => void {
  if (!(o.everyHours > 0)) return () => {};
  let stopped = false;
  let running = false;
  const log = (s: string) => {
    try { o.log(s); } catch { /* a broken logger must not stop the sweep */ }
  };
  const sweep = async () => {
    if (running || stopped) return;
    running = true;
    try {
      for (const topic of o.topics) {
        if (stopped) break;
        try {
          await scout(o.run, o.snapshots, { topic });
        } catch (e) {
          log(`scout sweep: topic ${topic} failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } finally {
      running = false;
    }
  };
  const start = () => {
    sweep().catch((e: unknown) => log(`scout sweep failed: ${e instanceof Error ? e.message : String(e)}`));
  };
  start();
  // At least a minute apart; and setInterval treats a delay above 2^31-1 ms as 1 ms (a hot loop).
  const period = Math.min(Math.max(o.everyHours * 3_600_000, MIN_SWEEP_MS), 2 ** 31 - 1);
  const timer = setInterval(start, period);
  timer.unref();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
