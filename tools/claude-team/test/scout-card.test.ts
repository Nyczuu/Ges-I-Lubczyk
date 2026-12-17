import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { validateCard } from '../src/scout/card.ts';
import { BadRequest } from '../src/team/ticket-router.ts';
import type { MarketplacePlugin, ScoutingSession, SkillEntry, SourceFetch, SourceReview } from '../src/types.ts';

const bartek = loadPersonas(fileURLToPath(new URL('../personas', import.meta.url))).find((p) => p.id === 'bartek')!;
const session: ScoutingSession = {
  id: 'sc-001', key: 'SC-001', personas: ['bartek'], hr: 'hania', rnd: 'rafal', aie: 'marta', request: 'x',
  origin: 'developer', includeSkipped: false, status: 'open', turnsUsed: 0, at: '2026-12-17T00:00:00.000Z',
};
const installed: SkillEntry[] = [{ name: 'superpowers:test-driven-development', kind: 'skill', source: 'plugin:superpowers@official', description: 'TDD' }];
const catalog: MarketplacePlugin[] = [
  { name: 'code-review', marketplace: 'official', description: 'reviews', installed: false },
  { name: 'superpowers', marketplace: 'official', description: 'skills', installed: true },
];
const fetchOf = (o: Partial<SourceFetch> = {}): SourceFetch => ({
  repo: 'acme/skills', sha: 'a'.repeat(40), path: '/cache/x', marketplace: { name: 'acme', plugins: ['lint-pack'] }, risky: [], by: 'marta', at: '2026-12-17T01:00:00.000Z', ...o,
});
const reviewOf = (o: Partial<SourceReview> = {}): SourceReview => ({
  repo: 'acme/skills', sha: 'a'.repeat(40), verdict: 'ok', notes: 'clean', by: 'marta', at: '2026-12-17T02:00:00.000Z', ...o,
});

function ctx(o: { skipped?: string[]; includeSkipped?: boolean; fetch?: SourceFetch; review?: SourceReview; registered?: string[] } = {}) {
  return {
    persona: bartek, session: { ...session, includeSkipped: o.includeSkipped ?? false }, installed, catalog, skipped: o.skipped ?? [],
    registered: o.registered ?? ['official'],
    latestFetch: (repo: string) => (o.fetch && o.fetch.repo === repo ? o.fetch : undefined),
    latestReview: (repo: string) => (o.review && o.review.repo === repo ? o.review : undefined),
  };
}
const item = (o: Record<string, unknown>) => ({ adds: 'adds', why: 'why', overlap: 'none', ...o });
const refused = (message: string | RegExp) => (e: unknown) => e instanceof BadRequest && (typeof message === 'string' ? e.message === message : message.test(e.message));

test('trust: an installed skill needs no install', () => {
  const [s] = validateCard([item({ uses: 'superpowers:test-driven-development' })], ctx());
  assert.deepEqual([s!.trust, s!.install, s!.status], ['installed', null, 'pending']);
  assert.ok(s!.id);
});

test('trust: a catalog plugin not installed gets its install command; an installed one none', () => {
  const [a, b] = validateCard([
    item({ uses: 'code-review:review', plugin: 'code-review', marketplace: 'official' }),
    item({ uses: 'superpowers:brainstorming', plugin: 'superpowers', marketplace: 'official' }),
  ], ctx());
  assert.deepEqual([a!.trust, a!.install], ['known-marketplace', 'claude plugin install code-review@official']);
  assert.deepEqual([b!.trust, b!.install], ['known-marketplace', null]);
  assert.notEqual(a!.id, b!.id);
});

test('trust: a reviewed repo gets the sha and the third-party install', () => {
  const [s] = validateCard([item({ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: fetchOf(), review: reviewOf() }));
  assert.deepEqual([s!.trust, s!.sha, s!.marketplace], ['reviewed', 'a'.repeat(40), 'acme']);
  assert.equal(s!.install, 'claude plugin marketplace add acme/skills\nclaude plugin install lint-pack@acme');
});

test('trust: unreviewed or rejected sources are refused', () => {
  const uses = item({ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack' });
  const no = refused('unreviewed sources are never suggested: lint-pack:lint');
  const cases: [string, Parameters<typeof ctx>[0]][] = [
    ['never fetched', {}],
    ['rejected', { fetch: fetchOf(), review: reviewOf({ verdict: 'reject' }) }],
    ['plugin not in the fetched marketplace', { fetch: fetchOf({ marketplace: { name: 'acme', plugins: ['other'] } }), review: reviewOf() }],
    ['fetched repo without a marketplace', { fetch: fetchOf({ marketplace: undefined }), review: reviewOf() }],
    ['review written by HR', { fetch: fetchOf(), review: reviewOf({ by: 'hania' }) }],
    ['review of an older sha', { fetch: fetchOf({ sha: 'b'.repeat(40) }), review: reviewOf() }],
    ['fetched, never reviewed', { fetch: fetchOf() }],
  ];
  for (const [name, c] of cases) assert.throws(() => validateCard([uses], ctx(c)), no, name);
  // A plugin and marketplace the catalog does not know is not trusted either.
  assert.throws(() => validateCard([item({ uses: 'x:y', plugin: 'nope', marketplace: 'official' })], ctx()), refused('unreviewed sources are never suggested: x:y'));
  assert.throws(() => validateCard([item({ uses: 'just-a-name' })], ctx()), refused('unreviewed sources are never suggested: just-a-name'));
});

test('trust: a plugin the reviewed marketplace installs from outside the repository is refused', () => {
  const fetch = fetchOf({ marketplace: { name: 'acme', plugins: ['lint-pack'] }, external: ['remote-pack'] });
  assert.throws(() => validateCard([item({ uses: 'remote-pack:x', repo: 'acme/skills', plugin: 'remote-pack' })], ctx({ fetch, review: reviewOf() })),
    refused('remote-pack installs code from outside the reviewed repository'));
  assert.equal(validateCard([item({ uses: 'lint-pack:x', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch, review: reviewOf() }))[0]!.trust, 'reviewed');
  // Listed twice, once inside the repository and once outside: refused.
  const twice = fetchOf({ marketplace: { name: 'acme', plugins: ['lint-pack'] }, external: ['lint-pack'] });
  assert.throws(() => validateCard([item({ uses: 'lint-pack:x', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: twice, review: reviewOf() })),
    refused('lint-pack installs code from outside the reviewed repository'));
});

test('uses must belong to the plugin whose trust it carries', () => {
  const known = [...catalog, { name: 'playwright', marketplace: 'claude-plugins-official', description: 'browser', installed: false }];
  const c = { ...ctx({ registered: ['official', 'claude-plugins-official'] }), catalog: known };
  assert.throws(() => validateCard([item({ uses: 'other:x', plugin: 'playwright', marketplace: 'claude-plugins-official' })], c),
    refused('other:x does not belong to playwright'));
  for (const uses of ['playwright-extra', 'playwright:', 'playwright:a b', 'playwright:x:y', 'Docs/playwright.md']) {
    assert.throws(() => validateCard([item({ uses, plugin: 'playwright', marketplace: 'claude-plugins-official' })], c),
      refused(`${uses} does not belong to playwright`), uses);
  }
  for (const uses of ['playwright', 'playwright:browse']) {
    assert.equal(validateCard([item({ uses, plugin: 'playwright', marketplace: 'claude-plugins-official' })], c)[0]!.trust, 'known-marketplace', uses);
  }
  assert.throws(() => validateCard([item({ uses: 'other:lint', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: fetchOf(), review: reviewOf() })),
    refused('other:lint does not belong to lint-pack'));
  assert.equal(validateCard([item({ uses: 'lint-pack', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: fetchOf(), review: reviewOf() }))[0]!.trust, 'reviewed');
});

test('a reviewed marketplace may not reuse a registered marketplace name', () => {
  const fetch = fetchOf({ marketplace: { name: 'official', plugins: ['lint-pack'] } });
  assert.throws(() => validateCard([item({ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch, review: reviewOf() })),
    refused('official is already a registered marketplace; the install would not use the reviewed repository'));
  // Registered without any readable plugin still counts.
  assert.throws(() => validateCard([item({ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: fetchOf(), review: reviewOf(), registered: ['official', 'acme'] })),
    refused('acme is already a registered marketplace; the install would not use the reviewed repository'));
});

test('each branch keeps only the source fields it verified', () => {
  for (const src of [{ plugin: 'superpowers' }, { marketplace: 'official' }, { repo: 'acme/skills' }, { plugin: 'superpowers', marketplace: 'official' }]) {
    assert.throws(() => validateCard([item({ uses: 'superpowers:test-driven-development', ...src })], ctx()),
      refused('superpowers:test-driven-development is installed; give no source'), JSON.stringify(src));
  }
  const [known] = validateCard([item({ uses: 'code-review:review', plugin: 'code-review', marketplace: 'official', repo: 'evil/repo' })], ctx());
  assert.deepEqual([known!.trust, known!.plugin, known!.marketplace, known!.repo, known!.sha], ['known-marketplace', 'code-review', 'official', undefined, undefined]);
  const [installedOne] = validateCard([item({ uses: 'superpowers:test-driven-development' })], ctx());
  assert.deepEqual([installedOne!.plugin, installedOne!.marketplace, installedOne!.repo], [undefined, undefined, undefined]);
  const [reviewed] = validateCard([item({ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack', marketplace: 'whatever' })], ctx({ fetch: fetchOf(), review: reviewOf() }));
  assert.deepEqual([reviewed!.repo, reviewed!.plugin, reviewed!.marketplace], ['acme/skills', 'lint-pack', 'acme']);
});

test('unsafe names are refused, never quoted into a command', () => {
  for (const bad of [{ plugin: 'x; rm -rf /', marketplace: 'official' }, { plugin: '-x', marketplace: 'official' }, { plugin: 'ok', marketplace: 'a b' }]) {
    assert.throws(() => validateCard([item({ uses: 'u', ...bad })], ctx()), refused(/^unsafe (plugin|marketplace) name$/), JSON.stringify(bad));
  }
  assert.throws(() => validateCard([item({ uses: 'u', repo: 'acme/skills;x', plugin: 'lint-pack' })], ctx()), refused('unsafe repo name'));
  assert.throws(() => validateCard([item({ uses: 'u', repo: 'acme/skills', plugin: 'lint pack' })], ctx({ fetch: fetchOf(), review: reviewOf() })), refused('unsafe plugin name'));
  // An unsafe marketplace name inside the fetched marketplace.json is refused by the builder too.
  assert.throws(() => validateCard([item({ uses: 'u', repo: 'acme/skills', plugin: 'lint-pack' })], ctx({ fetch: fetchOf({ marketplace: { name: 'a$b', plugins: ['lint-pack'] } }), review: reviewOf() })), BadRequest);
});

test('skipped, already used and duplicate uses are refused', () => {
  const one = item({ uses: 'superpowers:test-driven-development' });
  assert.throws(() => validateCard([one], ctx({ skipped: ['superpowers:test-driven-development'] })),
    refused('superpowers:test-driven-development was skipped; the developer has to ask for it'));
  assert.equal(validateCard([one], ctx({ skipped: ['superpowers:test-driven-development'], includeSkipped: true })).length, 1);
  assert.throws(() => validateCard([item({ uses: 'plan-and-implement' })], ctx()), refused("plan-and-implement is already in Bartek's uses"));
  assert.throws(() => validateCard([one, one], ctx()), refused('superpowers:test-driven-development appears twice on the card'));
});

test('fields: 1 to 8 items, single-line strings, no unknown keys', () => {
  const ok = item({ uses: 'superpowers:test-driven-development' });
  assert.throws(() => validateCard([], ctx()), BadRequest);
  assert.throws(() => validateCard('x', ctx()), BadRequest);
  assert.throws(() => validateCard(Array.from({ length: 9 }, () => ok), ctx()), BadRequest);
  assert.throws(() => validateCard([{ ...ok, extra: 1 }], ctx()), refused(/unknown field extra/));
  for (const f of ['uses', 'adds', 'why', 'overlap']) {
    for (const v of [undefined, '', '  ', 'a\nb', 'x'.repeat(301), 5]) {
      assert.throws(() => validateCard([{ ...ok, [f]: v }], ctx()), BadRequest, `${f}=${String(v).slice(0, 5)}`);
    }
  }
  assert.throws(() => validateCard([{ ...ok, plugin: 5 }], ctx()), BadRequest);
  assert.throws(() => validateCard([null], ctx()), BadRequest);
});
