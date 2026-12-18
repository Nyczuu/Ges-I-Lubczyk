import type { RepoHit, RepoSnapshot } from '../types.ts';
import { readJson, writeJsonAtomic } from './atomic.ts';

const DAY = 86_400_000;

/** Star counts per repository over time, so a "growing fast" repo can be told from a merely big one. */
export class SnapshotStore {
  private file: string;
  constructor(file: string) {
    this.file = file;
  }

  /** Appends one snapshot per hit. */
  record(hits: RepoHit[], at: string = new Date().toISOString()): void {
    if (hits.length === 0) return;
    const all = readJson<RepoSnapshot[]>(this.file, []);
    for (const h of hits) all.push({ repo: h.repo, stars: h.stars, pushedAt: h.pushedAt, at });
    writeJsonAtomic(this.file, all);
  }

  /** Newest snapshot (taken by `now`) against the oldest one at least a day older; undefined when there is no such pair. */
  growth(repo: string, now: string = new Date().toISOString()): { stars: number; days: number } | undefined {
    const snaps = readJson<RepoSnapshot[]>(this.file, [])
      .filter((s) => s.repo === repo && Date.parse(s.at) <= Date.parse(now))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const newest = snaps.at(-1);
    if (!newest) return undefined;
    const oldest = snaps.find((s) => Date.parse(newest.at) - Date.parse(s.at) >= DAY);
    if (!oldest) return undefined;
    return { stars: newest.stars - oldest.stars, days: Math.round((Date.parse(newest.at) - Date.parse(oldest.at)) / DAY) };
  }
}
