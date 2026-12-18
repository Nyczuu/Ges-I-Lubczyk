import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { Team } from './types.ts';

export const TEAM_ID = /^[a-z0-9-]{1,30}$/;
export const TEAM_NAME_MAX = 40;
export const SPECIALTY_MAX = 120;

/**
 * Reads `<dir>/teams.yml`. A missing file means no teams; a file that does not parse, or has no `teams` list, is
 * reported in `warning` and treated as missing; a bad entry is dropped with a warning and the rest are kept. Never
 * throws and never writes.
 */
export function loadTeams(dir: string): { teams: Team[]; warning?: string } {
  let text: string;
  try {
    text = readFileSync(join(dir, 'teams.yml'), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { teams: [] };
    return { teams: [], warning: `teams.yml could not be read: ${e instanceof Error ? e.message : String(e)}` };
  }
  let data: unknown;
  try {
    data = parse(text);
  } catch (e) {
    return { teams: [], warning: `teams.yml is not valid YAML: ${e instanceof Error ? e.message : String(e)}` };
  }
  const list = (data as { teams?: unknown } | null)?.teams;
  if (!Array.isArray(list)) return { teams: [], warning: 'teams.yml needs a top-level "teams" list' };

  const teams: Team[] = [];
  const problems: string[] = [];
  list.forEach((raw, i) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const at = `entry ${i + 1}`;
    if (typeof t.id !== 'string' || !TEAM_ID.test(t.id)) return void problems.push(`${at}: id must match ${TEAM_ID}`);
    if (typeof t.name !== 'string' || t.name.trim() === '' || t.name.length > TEAM_NAME_MAX) {
      return void problems.push(`${at} (${t.id}): name must be 1-${TEAM_NAME_MAX} characters`);
    }
    if (t.lead !== undefined && (typeof t.lead !== 'string' || t.lead.trim() === '')) {
      return void problems.push(`${at} (${t.id}): lead must be a persona id`);
    }
    if (teams.some((x) => x.id === t.id)) return void problems.push(`${at}: duplicate id "${t.id}"`);
    teams.push({ id: t.id, name: t.name, ...(t.lead !== undefined ? { lead: t.lead as string } : {}) });
  });
  return problems.length > 0 ? { teams, warning: `teams.yml: ${problems.join('; ')}` } : { teams };
}
