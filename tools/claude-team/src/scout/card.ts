import { isSafeRepo, marketplaceInstall, SAFE_NAME, thirdPartyInstall } from '../hr/marketplaces.ts';
import { pluginOf } from '../hr/offer.ts';
import { BadRequest } from '../team/ticket-router.ts';
import type { MarketplacePlugin, Persona, ScoutingSession, SkillEntry, SkillSuggestion, SourceFetch, SourceReview } from '../types.ts';

const MAX_ITEMS = 8;
const MAX_TEXT = 300;
const REQUIRED = ['uses', 'adds', 'why', 'overlap'] as const;
const OPTIONAL = ['plugin', 'marketplace', 'repo'] as const;
const KEYS = new Set<string>([...REQUIRED, ...OPTIONAL]);

export interface CardContext {
  persona: Persona;
  session: Pick<ScoutingSession, 'includeSkipped' | 'aie'>;
  installed: SkillEntry[];
  catalog: MarketplacePlugin[];
  /** Every marketplace name registered on this machine (`known_marketplaces.json` keys). */
  registered: string[];
  skipped: string[];
  latestFetch: (repo: string) => SourceFetch | undefined;
  latestReview: (repo: string) => SourceReview | undefined;
}

/** `uses` is the plugin itself or one of its skills, `<plugin>:<skill>`. */
function belongsTo(uses: string, plugin: string): boolean {
  if (pluginOf(uses) !== plugin) return false;
  return uses === plugin || SAFE_NAME.test(uses.slice(plugin.length + 1));
}

const line = (v: unknown, name: string): string => {
  if (typeof v !== 'string' || v.trim() === '' || /[\r\n]/.test(v) || v.length > MAX_TEXT) {
    throw new BadRequest(`${name} must be a single line of 1 to ${MAX_TEXT} characters`);
  }
  return v.trim();
};

/**
 * HR's suggestion card for one persona, checked item by item; throws `BadRequest` with the first problem. Each item
 * gets its trust from where it comes from: installed, a known marketplace, or a repository the session's AI Engineer
 * fetched and reviewed at its latest sha. Anything else is refused. Install commands come only from the builders.
 */
export function validateCard(input: unknown, ctx: CardContext): SkillSuggestion[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > MAX_ITEMS) {
    throw new BadRequest(`items must be 1 to ${MAX_ITEMS} suggestions`);
  }
  const seen = new Set<string>();
  return input.map((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequest(`item ${i + 1} must be an object`);
    const o = raw as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!KEYS.has(k)) throw new BadRequest(`unknown field ${k}`);
    const [uses, adds, why, overlap] = REQUIRED.map((k) => line(o[k], k)) as [string, string, string, string];
    const opt: { plugin?: string; marketplace?: string; repo?: string } = {};
    for (const k of OPTIONAL) {
      if (o[k] === undefined) continue;
      if (typeof o[k] !== 'string') throw new BadRequest(`${k} must be a string`);
      opt[k] = o[k] as string;
    }
    // Refused, never escaped: these names may end up in an install command.
    if (opt.plugin !== undefined && !SAFE_NAME.test(opt.plugin)) throw new BadRequest('unsafe plugin name');
    if (opt.marketplace !== undefined && !SAFE_NAME.test(opt.marketplace)) throw new BadRequest('unsafe marketplace name');
    if (opt.repo !== undefined && !isSafeRepo(opt.repo)) throw new BadRequest('unsafe repo name');

    if (ctx.persona.uses.includes(uses)) throw new BadRequest(`${uses} is already in ${ctx.persona.name}'s uses`);
    if (!ctx.session.includeSkipped && ctx.skipped.includes(uses)) throw new BadRequest(`${uses} was skipped; the developer has to ask for it`);
    if (seen.has(uses)) throw new BadRequest(`${uses} appears twice on the card`);
    seen.add(uses);

    // Each branch stores only the source fields it verified.
    const base = { id: `i${i + 1}`, uses, adds, why, overlap, status: 'pending' as const };
    if (ctx.installed.some((e) => e.name === uses)) {
      if (opt.plugin !== undefined || opt.marketplace !== undefined || opt.repo !== undefined) throw new BadRequest(`${uses} is installed; give no source`);
      return { ...base, trust: 'installed', install: null };
    }
    if (opt.plugin !== undefined && opt.marketplace !== undefined) {
      const known = ctx.catalog.find((c) => c.name === opt.plugin && c.marketplace === opt.marketplace);
      if (known) {
        if (!belongsTo(uses, opt.plugin)) throw new BadRequest(`${uses} does not belong to ${opt.plugin}`);
        return {
          ...base, plugin: opt.plugin, marketplace: opt.marketplace, trust: 'known-marketplace',
          install: known.installed ? null : marketplaceInstall(opt.plugin, opt.marketplace),
        };
      }
    }
    if (opt.repo !== undefined && opt.plugin !== undefined) {
      const fetched = ctx.latestFetch(opt.repo);
      // A reviewed clone vouches only for the code inside it, never for a plugin it installs from elsewhere.
      if (fetched?.external?.includes(opt.plugin)) throw new BadRequest(`${opt.plugin} installs code from outside the reviewed repository`);
      const review = ctx.latestReview(opt.repo);
      if (fetched?.marketplace?.plugins.includes(opt.plugin) && review?.verdict === 'ok' && review.sha === fetched.sha && review.by === ctx.session.aie) {
        if (!belongsTo(uses, opt.plugin)) throw new BadRequest(`${uses} does not belong to ${opt.plugin}`);
        // `marketplace add` would keep the registered one, and the install would come from there.
        const name = fetched.marketplace.name;
        if (ctx.registered.includes(name)) throw new BadRequest(`${name} is already a registered marketplace; the install would not use the reviewed repository`);
        return {
          ...base, plugin: opt.plugin, repo: opt.repo, marketplace: fetched.marketplace.name, sha: fetched.sha, trust: 'reviewed',
          install: thirdPartyInstall(opt.repo, fetched.marketplace.name, opt.plugin),
        };
      }
    }
    throw new BadRequest(`unreviewed sources are never suggested: ${uses}`);
  });
}
