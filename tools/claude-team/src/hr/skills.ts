import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SkillEntry } from '../types.ts';

const MAX_DESCRIPTION = 300;

interface Front { name?: string; description: string }

/** The frontmatter of a markdown file, or null when there is none or it does not parse. */
function frontmatter(file: string): Front | null {
  try {
    const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(readFileSync(file, 'utf8'));
    if (!m) return null;
    const data: unknown = parse(m[1]!);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
    const { name, description } = data as Record<string, unknown>;
    return {
      name: typeof name === 'string' && name.trim() !== '' ? name.trim() : undefined,
      description: typeof description === 'string' ? description.replace(/\s+/g, ' ').trim().slice(0, MAX_DESCRIPTION) : '',
    };
  } catch {
    return null;
  }
}

function listDir(dir: string): { name: string; isDir: boolean }[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }));
  } catch {
    return [];
  }
}

/** Skills (`skills/<folder>/SKILL.md`) and agents (`agents/<file>.md`) under one root. */
function readRoot(root: string, source: string, prefix: string): SkillEntry[] {
  const out: SkillEntry[] = [];
  for (const d of listDir(join(root, 'skills'))) {
    if (!d.isDir) continue;
    const f = frontmatter(join(root, 'skills', d.name, 'SKILL.md'));
    if (f) out.push({ name: prefix + (f.name ?? d.name), kind: 'skill', source, description: f.description });
  }
  for (const d of listDir(join(root, 'agents'))) {
    if (d.isDir || !d.name.endsWith('.md')) continue;
    const f = frontmatter(join(root, 'agents', d.name));
    if (f) out.push({ name: prefix + (f.name ?? d.name.slice(0, -3)), kind: 'agent', source, description: f.description });
  }
  return out;
}

/** The newest install (by `lastUpdated`) of every plugin in `installed_plugins.json`; [] when unreadable. */
function installedPlugins(pluginsDir: string): { key: string; installPath: string }[] {
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(pluginsDir, 'installed_plugins.json'), 'utf8'));
    const plugins = (manifest as { plugins?: unknown } | null)?.plugins;
    if (typeof plugins !== 'object' || plugins === null) return [];
    const out: { key: string; installPath: string }[] = [];
    for (const [key, installs] of Object.entries(plugins)) {
      if (!Array.isArray(installs)) continue;
      let best: { installPath: string; at: string } | null = null;
      for (const i of installs as unknown[]) {
        const rec = i as { installPath?: unknown; lastUpdated?: unknown } | null;
        if (typeof rec?.installPath !== 'string') continue;
        const at = typeof rec.lastUpdated === 'string' ? rec.lastUpdated : '';
        if (!best || at > best.at) best = { installPath: rec.installPath, at };
      }
      if (best) out.push({ key, installPath: best.installPath });
    }
    return out;
  } catch {
    return [];
  }
}

/** Skills and agents a persona may name in `uses`: this repo's and every installed plugin's. Rebuilt on each call. */
export function buildSkillCatalog(o: { repoRoot: string; pluginsDir: string }): SkillEntry[] {
  const all = readRoot(join(o.repoRoot, '.claude'), 'repo', '');
  for (const { key, installPath } of installedPlugins(o.pluginsDir)) {
    const plugin = key.split('@')[0]!;
    all.push(...readRoot(installPath, `plugin:${key}`, `${plugin}:`));
  }
  const seen = new Set<string>();
  return all
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .filter((e) => !seen.has(e.name) && !!seen.add(e.name));
}

/** Entries whose name plus description contain every whitespace-separated term, case-insensitively. */
export function searchSkills(catalog: SkillEntry[], query: string, limit = 40): SkillEntry[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return catalog
    .filter((e) => {
      const hay = `${e.name} ${e.description}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    })
    .slice(0, limit);
}
