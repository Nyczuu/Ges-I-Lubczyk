import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BadRequest } from '../team/ticket-router.ts';
import type { MarketplacePlugin } from '../types.ts';

const MAX_DESCRIPTION = 300;

/** Names allowed into an install command. Anything else is refused, never quoted or escaped. */
export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** `owner/name`, each part a SAFE_NAME. */
export function isSafeRepo(r: string): boolean {
  const parts = r.split('/');
  return parts.length === 2 && parts.every((p) => SAFE_NAME.test(p));
}

function readObject(file: string): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Keys of `installed_plugins.json` (`<plugin>@<marketplace>`); empty when unreadable. */
function installedKeys(pluginsDir: string): Set<string> {
  const plugins = readObject(join(pluginsDir, 'installed_plugins.json'))?.plugins;
  return new Set(typeof plugins === 'object' && plugins !== null ? Object.keys(plugins) : []);
}

/** GitHub `owner/name` from a plugin's `source`, when it points at github.com; otherwise undefined. */
function githubRepo(source: unknown): string | undefined {
  if (typeof source !== 'object' || source === null) return undefined;
  const s = source as { source?: unknown; repo?: unknown; url?: unknown };
  if (s.source === 'github' && typeof s.repo === 'string') return isSafeRepo(s.repo) ? s.repo : undefined;
  if ((s.source === 'url' || s.source === 'git-subdir') && typeof s.url === 'string') {
    const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(s.url);
    const repo = m ? `${m[1]}/${m[2]}` : '';
    return isSafeRepo(repo) ? repo : undefined;
  }
  return undefined;
}

/** The names registered in `known_marketplaces.json`, whether or not their plugins can be read; empty when unreadable. */
export function registeredMarketplaces(pluginsDir: string): string[] {
  return Object.keys(readObject(join(pluginsDir, 'known_marketplaces.json')) ?? {});
}

/** Every plugin of every locally known marketplace. Rebuilt on each call; unreadable files contribute nothing. */
export function buildMarketplaceCatalog(pluginsDir: string): MarketplacePlugin[] {
  const installed = installedKeys(pluginsDir);
  const out: MarketplacePlugin[] = [];
  for (const [marketplace, entry] of Object.entries(readObject(join(pluginsDir, 'known_marketplaces.json')) ?? {})) {
    if (!SAFE_NAME.test(marketplace)) continue;
    const location = (entry as { installLocation?: unknown } | null)?.installLocation;
    if (typeof location !== 'string') continue;
    const plugins = readObject(join(resolve(pluginsDir, location), '.claude-plugin', 'marketplace.json'))?.plugins;
    if (!Array.isArray(plugins)) continue;
    for (const raw of plugins as unknown[]) {
      const p = raw as { name?: unknown; description?: unknown; category?: unknown; source?: unknown } | null;
      if (typeof p?.name !== 'string' || !SAFE_NAME.test(p.name)) continue;
      const repo = githubRepo(p.source);
      out.push({
        name: p.name,
        marketplace,
        description: typeof p.description === 'string' ? p.description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION) : '',
        ...(typeof p.category === 'string' && p.category !== '' ? { category: p.category } : {}),
        ...(repo ? { repo } : {}),
        installed: installed.has(`${p.name}@${marketplace}`),
      });
    }
  }
  return out;
}

/** Plugins whose name plus description contain every whitespace-separated term, case-insensitively. */
export function searchMarketplaces(catalog: MarketplacePlugin[], query: string, limit = 40): MarketplacePlugin[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog
    .filter((e) => {
      const hay = `${e.name} ${e.description}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    })
    .slice(0, limit);
}

function requireSafe(label: string, value: string): void {
  if (!SAFE_NAME.test(value)) throw new BadRequest(`unsafe ${label} name`);
}

/** Install command for a plugin of an already-registered marketplace. */
export function marketplaceInstall(plugin: string, marketplace: string): string {
  requireSafe('plugin', plugin);
  requireSafe('marketplace', marketplace);
  return `claude plugin install ${plugin}@${marketplace}`;
}

/** Two-line command: register a third-party GitHub marketplace, then install from it. */
export function thirdPartyInstall(repo: string, marketplace: string, plugin: string): string {
  if (!isSafeRepo(repo)) throw new BadRequest('unsafe repo name');
  requireSafe('marketplace', marketplace);
  requireSafe('plugin', plugin);
  return `claude plugin marketplace add ${repo}\nclaude plugin install ${plugin}@${marketplace}`;
}
