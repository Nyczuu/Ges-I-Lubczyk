import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { AgreementStore, NotFound } from '../src/state/agreements.ts';
import { ApprovalStore } from '../src/state/approvals.ts';
import { FeedbackStore } from '../src/state/feedback.ts';
import { ChangeLog } from '../src/state/changes.ts';
import { OfferStore } from '../src/state/offers.ts';
import { ScoutingStore } from '../src/state/scouting.ts';
import { TrainingStore } from '../src/state/training.ts';
import { BrainstormStore } from '../src/state/brainstorm.ts';
import { PreferencesStore } from '../src/state/preferences.ts';
import { SettingsStore } from '../src/state/settings.ts';
import { StatsStore } from '../src/state/stats.ts';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { GapStore } from '../src/state/gaps.ts';
import { InterviewStore } from '../src/state/interviews.ts';
import { SnapshotStore } from '../src/state/snapshots.ts';
import { statePaths } from '../src/state/paths.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { Conflict, Router } from '../src/router.ts';
import { UnsupportedLayout } from '../src/personas-edit.ts';
import { ScoutError, type Runner } from '../src/scout/run.ts';
import { SCOUTING_TURN_CAP } from '../src/team/scouting-desk.ts';
import type { RunOptions, RunResult } from '../src/claude/runner.ts';
import type { Persona, TeamEvent } from '../src/types.ts';

const REAL = fileURLToPath(new URL('../personas', import.meta.url));
const SHA = 'c'.repeat(40);

/** A router over temp copies of the persona files, plus Rafał (R&D) and Marta (AI Engineer) in memory. */
function setup(o: { runner?: Runner; roles?: string[]; scoutMaxKb?: number } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scouting-'));
  const p = statePaths(root);
  const personasDir = path.join(root, 'personas');
  fs.mkdirSync(personasDir, { recursive: true });
  for (const f of fs.readdirSync(REAL)) fs.copyFileSync(path.join(REAL, f), path.join(personasDir, f));
  const base = loadPersonas(personasDir);
  const hania = base.find((x) => x.id === 'hania')!;
  const extra: Persona[] = [
    { ...hania, id: 'rafal', name: 'Rafał', role: 'R&D', file: 'rafal.md' },
    { ...hania, id: 'marta', name: 'Marta', role: 'AI Engineer', file: 'marta.md' },
  ];
  const personas = [...base, ...extra].filter((x) => !o.roles || o.roles.includes(x.role) || !['HR', 'R&D', 'AI Engineer'].includes(x.role));
  const log = new ChannelLog(p.channelsDir);
  const scouting = new ScoutingStore({
    sessions: path.join(root, 'sc', 'sessions.json'), cards: path.join(root, 'sc', 'cards.json'), skips: path.join(root, 'sc', 'skips.json'),
    fetches: path.join(root, 'sc', 'fetches.json'), reviews: path.join(root, 'sc', 'reviews.json'),
  });
  const feedback = new FeedbackStore(p.feedbackFile);
  const changes = new ChangeLog(p.memoryDir);
  const events: TeamEvent[] = [];
  const calls: RunOptions[] = [];
  const router = new Router({
    personas, log, sessions: new SessionMap(p.sessionsFile), agreements: new AgreementStore(p.memoryDir), approvals: new ApprovalStore(p.approvalsFile),
    tickets: new TicketStore(p.ticketsFile), offers: new OfferStore(p.offersFile), feedback, changes,
    scouting, training: new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') }), brainstorm: new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') }), preferences: new PreferencesStore(path.join(root, 'preferences.json')),
    snapshots: new SnapshotStore(path.join(root, 'sc', 'snapshots.json')),
    runner: o.runner ?? (() => Promise.reject(new ScoutError('not used'))), scoutCache: path.join(root, 'cache'),
    ...(o.scoutMaxKb !== undefined ? { scoutMaxKb: o.scoutMaxKb } : {}),
    git: { create: () => { throw new Error('not used'); }, openDraftPr: () => Promise.reject(new Error('not used')), knownKeys: () => [] },
    pluginsDir: path.join(root, 'plugins'), personasDir, specsDir: path.join(root, 'specs'), ticketPrefix: 'GIL',
    settings: new SettingsStore(path.join(root, 'settings.json'), { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 }), stats: new StatsStore(path.join(root, 'stats.json')),
    aieCards: new AieCardStore(path.join(root, 'aie-cards.json')),
    gaps: new GapStore(path.join(root, 'gaps.json')), gapCards: new GapCardStore(path.join(root, 'gap-cards.json')),
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root, interviews: new InterviewStore(path.join(root, 'interviews.json')),
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run: async (r: RunOptions): Promise<RunResult> => { calls.push(r); return { ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }; },
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000,
    emit: (e) => events.push(e),
  });
  return { router, log, scouting, feedback, changes, events, calls, personasDir, root, personas };
}

const start = (s: ReturnType<typeof setup>, request = 'Bartek keeps missing test edge cases.') =>
  s.router.startScouting({ personas: ['bartek'], request, origin: 'developer' });
const installedItem = { uses: 'superpowers:test-driven-development', adds: 'TDD', why: 'misses edge cases', overlap: 'none' };

/** Makes `installedItem` an installed skill: one plugin with that skill under the temp plugins dir. */
function installSkill(root: string): void {
  const plugin = path.join(root, 'plugins', 'cache', 'official', 'superpowers', '1.0.0');
  fs.mkdirSync(path.join(plugin, 'skills', 'test-driven-development'), { recursive: true });
  fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'superpowers' }));
  fs.writeFileSync(path.join(plugin, 'skills', 'test-driven-development', 'SKILL.md'), '---\nname: test-driven-development\ndescription: TDD\n---\nbody\n');
  fs.writeFileSync(path.join(root, 'plugins', 'installed_plugins.json'), JSON.stringify({
    version: 2, plugins: { 'superpowers@official': [{ scope: 'user', installPath: plugin, version: '1.0.0' }] },
  }));
}

test('start needs HR, R&D and the AI Engineer and names the missing ones', () => {
  const s = setup({ roles: ['HR', 'AI Engineer'] });
  assert.throws(() => start(s), (e) => e instanceof Conflict && e.message === 'hire an R&D persona first');
  const none = setup({ roles: [] });
  assert.throws(() => start(none), (e) => e instanceof Conflict && e.message === 'hire an HR, an R&D and an AI Engineer persona first');
  const two = setup({ roles: ['HR'] });
  assert.throws(() => start(two), (e) => e instanceof Conflict && e.message === 'hire an R&D and an AI Engineer persona first');
  assert.deepEqual(s.scouting.all(), []);
});

test('start validates personas and the request', () => {
  const s = setup();
  assert.throws(() => s.router.startScouting({ personas: [], request: 'x', origin: 'developer' }), /1 to 6/);
  assert.throws(() => s.router.startScouting({ personas: Array(7).fill('bartek'), request: 'x', origin: 'developer' }), /1 to 6/);
  assert.throws(() => s.router.startScouting({ personas: ['nobody'], request: 'x', origin: 'developer' }), NotFound);
  assert.throws(() => s.router.startScouting({ personas: ['bartek'], request: '  ', origin: 'developer' }), /1 to 1000/);
  assert.throws(() => s.router.startScouting({ personas: ['bartek'], request: 'x'.repeat(1001), origin: 'developer' }), /1 to 1000/);
});

test('start posts the request to HR and wakes HR with the exact text', async () => {
  const s = setup();
  const session = s.router.startScouting({ personas: ['bartek', 'kasia'], request: 'They miss edge cases.', origin: 'developer' });
  await s.router.idle();
  assert.deepEqual([session.id, session.key, session.hr, session.rnd, session.aie, session.status, session.includeSkipped], ['sc-001', 'SC-001', 'hania', 'rafal', 'marta', 'open', false]);
  const first = s.log.list('sc-001')[0]!;
  assert.deepEqual([first.author, first.kind, first.text, first.to], ['you', 'text', 'They miss edge cases.', 'hania']);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0]!.input, '[SC-001 · scouting] Skills for Bartek, Kasia: They miss edge cases.');
  assert.equal(s.scouting.get('sc-001')!.turnsUsed, 1);
  assert.ok(s.events.some((e) => e.type === 'scouting' && e.session.id === 'sc-001'));
});

test('developer messages go to HR, to an @member, or to the asker', async () => {
  const s = setup();
  start(s);
  await s.router.idle();
  const a = s.router.send('sc-001', 'Also look at review skills.');
  const b = s.router.send('sc-001', '@rafal check the official marketplace first');
  assert.deepEqual([a.to, b.to, b.text], ['hania', 'rafal', 'check the official marketplace first']);
  const ask = s.router.postTeam('hania', 'sc-001', { type: 'question', to: 'you', text: 'Is token cost a concern?', blocking: true });
  assert.ok(ask.ok);
  if (!ask.ok) return;
  assert.equal(s.router.send('sc-001', 'Yes', ask.message.id).to, 'hania');
  // A mention of someone outside the session goes to HR as plain text.
  assert.equal(s.router.send('sc-001', '@bartek hi').to, 'hania');
  await s.router.idle();
  assert.ok(s.calls.some((c) => c.input.startsWith(`[SC-001 · id ${b.id} · from the developer]\ncheck the official`)));
});

test('HR, R&D and the AI Engineer talk through post_message; others are refused', async () => {
  const s = setup();
  start(s);
  await s.router.idle();
  const h = s.router.postTeam('hania', 'sc-001', { type: 'question', to: 'rafal', text: 'Candidates for a Developer?', blocking: true });
  assert.ok(h.ok);
  assert.deepEqual((() => { const r = s.router.postTeam('bartek', 'sc-001', { type: 'status', text: 'hi' }); return r.ok ? null : r.status; })(), 403);
  const bad = s.router.postTeam('hania', 'sc-001', { type: 'question', to: 'bartek', text: 'x', blocking: false });
  assert.equal(bad.ok ? null : bad.status, 400);
  assert.equal(s.router.canRead('rafal', 'sc-001'), true);
  assert.equal(s.router.canRead('marta', 'sc-001'), true);
  assert.equal(s.router.canRead('bartek', 'sc-001'), false);
});

test('HR proposes one scouting card; R&D cannot', () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  const denied = s.router.proposeSkills('rafal', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.equal(denied.ok ? null : denied.status, 403);
  const other = s.router.proposeSkills('hania', 'sc-001', { persona: 'kasia', items: [installedItem] });
  assert.equal(other.ok ? null : other.status, 400);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) return;
  const cards = s.log.list('sc-001').filter((m) => m.kind === 'scouting');
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0]!.author, cards[0]!.cardId], ['hania', r.card.id]);
  assert.deepEqual([r.card.items[0]!.trust, r.card.items[0]!.install], ['installed', null]);
  assert.equal(s.scouting.get('sc-001')!.status, 'proposed');
  assert.ok(s.events.some((e) => e.type === 'scouting' && e.card?.id === r.card.id));
  // Closing needs an open session without a pending card.
  const close = s.router.closeScouting('hania', 'sc-001', 'nothing fits');
  assert.equal(close.ok ? null : close.status, 403);
});

test('HR closes an open session with a reason', () => {
  const s = setup();
  start(s);
  assert.equal((() => { const r = s.router.closeScouting('rafal', 'sc-001', 'x'); return r.ok ? null : r.status; })(), 403);
  assert.equal((() => { const r = s.router.closeScouting('hania', 'sc-001', ''); return r.ok ? null : r.status; })(), 400);
  const r = s.router.closeScouting('hania', 'sc-001', 'nothing fits the stack');
  assert.ok(r.ok);
  assert.equal(s.scouting.get('sc-001')!.status, 'closed');
  assert.ok(s.log.list('sc-001').some((m) => m.kind === 'status' && m.text === 'No suggestions: nothing fits the stack'));
  assert.throws(() => s.router.send('sc-001', 'late'), Conflict);
});

test('the AI Engineer records a review only for the latest fetched sha', async () => {
  const s = setup();
  start(s);
  const review = { repo: 'acme/skills', sha: SHA, verdict: 'ok', notes: 'no hooks, no scripts' };
  const none = s.router.recordReview('marta', 'sc-001', review);
  assert.deepEqual(none.ok ? null : [none.status, none.error], [400, 'fetch the source first']);
  assert.equal((() => { const r = s.router.recordReview('hania', 'sc-001', review); return r.ok ? null : r.status; })(), 403);
  s.scouting.noteFetch({ repo: 'acme/skills', sha: SHA, path: 'x', marketplace: { name: 'acme', plugins: ['lint-pack'] }, risky: [], by: 'marta', at: new Date().toISOString() });
  for (const bad of [{ ...review, notes: '' }, { ...review, notes: 'x'.repeat(601) }, { ...review, verdict: 'maybe' }, { ...review, sha: 'd'.repeat(40) }]) {
    const r = s.router.recordReview('marta', 'sc-001', bad);
    assert.equal(r.ok ? null : r.status, 400, JSON.stringify(bad).slice(0, 80));
  }
  assert.ok(s.router.recordReview('marta', 'sc-001', review).ok);
  // The reviewed plugin can now go on a card, with its third-party install.
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [{ uses: 'lint-pack:lint', repo: 'acme/skills', plugin: 'lint-pack', adds: 'a', why: 'w', overlap: 'none' }] });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (r.ok) assert.deepEqual([r.card.items[0]!.trust, r.card.items[0]!.sha], ['reviewed', SHA]);
});

test('fetch_source clones through the runner, notes the fetch and is the AI Engineer\'s only', async () => {
  const seen: string[][] = [];
  const runner: Runner = async (bin, args) => {
    seen.push([bin, ...args]);
    if (bin === 'gh') return '120\n';
    if (args.includes('clone')) {
      const dest = args.at(-1)!;
      fs.mkdirSync(path.join(dest, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(dest, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'acme', plugins: [{ name: 'lint-pack', source: './lint-pack' }] }));
      fs.mkdirSync(path.join(dest, 'lint-pack'));
      fs.writeFileSync(path.join(dest, 'install.sh'), 'echo hi');
      return '';
    }
    return `${SHA}\n`;
  };
  const s = setup({ runner });
  start(s);
  const denied = await s.router.fetchSource('rafal', 'sc-001', 'acme/skills');
  assert.equal(denied.ok ? null : denied.status, 403);
  assert.equal(seen.length, 0);
  const r = await s.router.fetchSource('marta', 'sc-001', 'acme/skills');
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) return;
  assert.equal(r.sha, SHA);
  assert.deepEqual(r.marketplace, { name: 'acme', plugins: ['lint-pack'] });
  assert.deepEqual(r.risky, ['.claude-plugin/marketplace.json', 'install.sh']);
  assert.ok(r.path.startsWith(path.join(s.root, 'cache')));
  assert.equal(s.scouting.latestFetch('acme/skills')!.by, 'marta');
  const bad = await s.router.fetchSource('marta', 'sc-001', 'acme/skills;rm');
  assert.equal(bad.ok ? null : bad.status, 400);
});

test('a failing gh becomes a 400 naming the cause', async () => {
  const s = setup({ runner: () => Promise.reject(new ScoutError('gh is not installed')) });
  start(s);
  const r = await s.router.searchGithub('rafal', 'sc-001', { topic: 'claude-skills' });
  assert.deepEqual(r.ok ? null : [r.status, r.error], [400, 'gh is not installed']);
  const m = await s.router.searchMarketplaceRepos('rafal', 'sc-001', undefined);
  assert.deepEqual(m.ok ? null : [m.status, m.error], [400, 'gh is not installed']);
  const f = await s.router.fetchSource('marta', 'sc-001', 'acme/skills');
  assert.deepEqual(f.ok ? null : [f.status, f.error], [400, 'gh is not installed']);
  const q = await s.router.searchGithub('rafal', 'sc-001', { query: '-bad' });
  assert.equal(q.ok ? null : q.status, 400);
  const denied = await s.router.searchGithub('marta', 'sc-001', { topic: 'claude-skills' });
  assert.equal(denied.ok ? null : denied.status, 403);
});

test('R&D searches GitHub with growth and the local marketplaces', async () => {
  const hits = JSON.stringify([{ fullName: 'acme/skills', description: 'd', stargazersCount: 10, pushedAt: '2026-12-01', url: 'u', isArchived: false }]);
  const s = setup({ runner: async () => hits });
  start(s);
  const r = await s.router.searchGithub('rafal', 'sc-001', { topic: 'claude-skills' });
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(r.hits.map((h) => h.repo), ['acme/skills']);
  const local = s.router.searchMarketplaces('rafal', 'sc-001', 'review');
  assert.deepEqual(local.ok ? local.plugins : null, []);
  const denied = s.router.searchMarketplaces('hania', 'sc-001', 'review');
  assert.equal(denied.ok ? null : denied.status, 403);
});

test('decideItem add writes the persona file once and logs the change; skip blocks the next card', () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok);
  if (!r.ok) return;
  const file = path.join(s.personasDir, 'bartek.md');
  const card = s.router.decideItem(r.card.id, r.card.items[0]!.id, 'add');
  assert.equal(card.items[0]!.status, 'added');
  assert.equal(card.status, 'decided');
  assert.match(fs.readFileSync(file, 'utf8'), /\n {2}- "superpowers:test-driven-development"\r?\n/);
  assert.ok(loadPersonas(s.personasDir).find((x) => x.id === 'bartek')!.uses.includes('superpowers:test-driven-development'));
  const log = s.changes.list('bartek');
  assert.deepEqual(log.map((c) => [c.field, c.from, c.to, c.by]), [['uses', '', 'superpowers:test-driven-development', 'scouting SC-001']]);
  assert.ok(s.personas.find((x) => x.id === 'bartek')!.uses.includes('superpowers:test-driven-development'));
  assert.ok(s.events.some((e) => e.type === 'persona' && e.persona.id === 'bartek'));
  const before = fs.readFileSync(file, 'utf8');
  const again = s.router.decideItem(r.card.id, r.card.items[0]!.id, 'add');
  assert.deepEqual(again, card);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(s.changes.list('bartek').length, 1);
  assert.throws(() => s.router.decideItem(r.card.id, r.card.items[0]!.id, 'skip'), Conflict);
  assert.throws(() => s.router.decideItem('nope', 'i1', 'add'), NotFound);
});

test('a skipped uses is refused on a new card unless the session includes skipped ones', () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok);
  if (!r.ok) return;
  const card = s.router.decideItem(r.card.id, 'i1', 'skip');
  assert.equal(card.items[0]!.status, 'skipped');
  assert.doesNotMatch(fs.readFileSync(path.join(s.personasDir, 'bartek.md'), 'utf8'), /test-driven-development/);
  // The only card is decided, so sc-001 closed itself; a new session is needed.
  assert.equal(s.scouting.get('sc-001')!.status, 'closed');
  const later = s.router.startScouting({ personas: ['bartek'], request: 'Look again.', origin: 'developer' });
  const again = s.router.proposeSkills('hania', later.id, { persona: 'bartek', items: [installedItem] });
  assert.deepEqual(again.ok ? null : [again.status, again.error], [400, 'superpowers:test-driven-development was skipped; the developer has to ask for it']);
  assert.ok(s.router.closeScouting('hania', later.id, 'nothing new').ok);
  const asked = s.router.startScouting({ personas: ['bartek'], request: 'Look again, skipped too.', origin: 'developer', includeSkipped: true });
  assert.ok(s.router.proposeSkills('hania', asked.id, { persona: 'bartek', items: [installedItem] }).ok);
});

test('add on a flow-style uses file is UnsupportedLayout and the item stays pending', () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok);
  if (!r.ok) return;
  const file = path.join(s.personasDir, 'bartek.md');
  const text = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, text.replace(/uses:\r?\n((?: {2}- .*\r?\n)+)/, 'uses: [plan-and-implement]\n'));
  assert.throws(() => s.router.decideItem(r.card.id, 'i1', 'add'), UnsupportedLayout);
  assert.equal(s.scouting.card(r.card.id)!.items[0]!.status, 'pending');
  assert.equal(s.changes.list('bartek').length, 0);
});

test('at the turn cap a pending card keeps the session; without one it closes', async () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  await s.router.idle();
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok);
  for (let i = s.scouting.get('sc-001')!.turnsUsed; i < SCOUTING_TURN_CAP; i++) s.scouting.countTurn('sc-001');
  const runs = s.calls.length;
  s.router.send('sc-001', 'one more');
  s.router.send('sc-001', '@rafal and you');
  await s.router.idle();
  assert.equal(s.calls.length, runs);
  assert.equal(s.scouting.get('sc-001')!.status, 'proposed');
  assert.equal(r.ok && s.scouting.card(r.card.id)!.status, 'pending');
  const lines = s.log.list('sc-001').filter((m) => m.text === 'Turn limit reached; decide the suggestion cards.');
  assert.deepEqual(lines.map((m) => m.kind), ['system']);

  const t = setup();
  start(t);
  await t.router.idle();
  for (let i = t.scouting.get('sc-001')!.turnsUsed; i < SCOUTING_TURN_CAP; i++) t.scouting.countTurn('sc-001');
  const before = t.calls.length;
  t.router.send('sc-001', 'one more');
  await t.router.idle();
  assert.equal(t.calls.length, before);
  assert.equal(t.scouting.get('sc-001')!.status, 'closed');
  assert.equal(t.log.list('sc-001').filter((m) => m.text === 'Scouting session closed: turn limit reached.').length, 1);
});

test('start_scouting: from HR\'s own channel, or from a feedback session for its subject only', async () => {
  const s = setup();
  const own = s.router.startScoutingFrom('hania', 'dm-hania', { persona: 'kasia', gap: 'Kasia cannot write Playwright tests.' });
  assert.ok(own.ok, own.ok ? '' : own.error);
  if (own.ok) assert.deepEqual([own.session.origin, own.session.personas], ['hr', ['kasia']]);
  const fb = s.router.startFeedback('bartek', 'He does not know how to profile.');
  const ok = s.router.startScoutingFrom('hania', fb.id, { persona: 'bartek', gap: 'Bartek does not know how to profile .NET code.' });
  assert.ok(ok.ok, ok.ok ? '' : ok.error);
  if (ok.ok) assert.equal(ok.session.origin, 'feedback');
  const other = s.router.startScoutingFrom('hania', fb.id, { persona: 'kasia', gap: 'x' });
  assert.equal(other.ok ? null : other.status, 403);
  const notHr = s.router.startScoutingFrom('rafal', 'dm-rafal', { persona: 'kasia', gap: 'x' });
  assert.equal(notHr.ok ? null : notHr.status, 403);
  const elsewhere = s.router.startScoutingFrom('hania', 'dm-kasia', { persona: 'kasia', gap: 'x' });
  assert.equal(elsewhere.ok ? null : elsewhere.status, 403);
  const empty = s.router.startScoutingFrom('hania', 'dm-hania', { persona: 'kasia', gap: '' });
  assert.equal(empty.ok ? null : empty.status, 400);
  await s.router.idle();
  assert.ok(s.calls.some((c) => c.input === '[SC-002 · scouting] Skills for Bartek: Bartek does not know how to profile .NET code.'));
});

test('only HR talks to the developer; R&D and the AI Engineer go through HR', () => {
  const s = setup();
  start(s);
  for (const who of ['rafal', 'marta']) {
    for (const message of [
      { type: 'question', to: 'you', text: 'Is token cost a concern?', blocking: true },
      { type: 'proposal', to: 'you', text: 'Take alpha.', why: 'fits' },
    ]) {
      const r = s.router.postTeam(who, 'sc-001', message);
      assert.deepEqual(r.ok ? null : [r.status, r.error], [403, 'ask Hania; HR talks to the developer'], `${who} ${message.type}`);
    }
    assert.ok(s.router.postTeam(who, 'sc-001', { type: 'status', text: 'Looking.' }).ok, who);
    assert.ok(s.router.postTeam(who, 'sc-001', { type: 'handoff', to: 'hania', text: 'Candidates.', ref: 'none' }).ok, who);
  }
  assert.equal(s.log.list('sc-001').filter((m) => m.to === 'you' && m.author !== 'you').length, 0);
  assert.ok(s.router.postTeam('hania', 'sc-001', { type: 'question', to: 'you', text: 'Which persona first?', blocking: true }).ok);
});

test('a repeated decision returns the card unchanged, even once it is superseded', () => {
  const s = setup();
  installSkill(s.root);
  const beta = path.join(s.root, '.claude', 'skills', 'beta-check', 'SKILL.md');
  fs.mkdirSync(path.dirname(beta), { recursive: true });
  fs.writeFileSync(beta, '---\nname: beta-check\ndescription: x\n---\nbody\n');
  start(s);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem, { ...installedItem, uses: 'beta-check' }] });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) return;
  s.router.decideItem(r.card.id, 'i1', 'skip');
  // A newer card for the same persona supersedes this one while i2 is still pending.
  assert.ok(s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [{ ...installedItem, uses: 'beta-check' }] }).ok);
  const superseded = s.scouting.card(r.card.id)!;
  assert.equal(superseded.status, 'superseded');
  assert.deepEqual(s.router.decideItem(r.card.id, 'i1', 'skip'), superseded);
  assert.throws(() => s.router.decideItem(r.card.id, 'i2', 'add'), Conflict);
  assert.throws(() => s.router.decideItem(r.card.id, 'i1', 'add'), Conflict);
});

test('add of an entry already in the file refreshes the persona without writing', () => {
  const s = setup();
  installSkill(s.root);
  start(s);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(r.ok);
  if (!r.ok) return;
  const file = path.join(s.personasDir, 'bartek.md');
  // Added by hand after the card was posted.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('  - unit-implementer', '  - unit-implementer\n  - "superpowers:test-driven-development"'));
  const before = fs.readFileSync(file, 'utf8');
  const events = s.events.length;
  const card = s.router.decideItem(r.card.id, 'i1', 'add');
  assert.equal(card.items[0]!.status, 'added');
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(s.changes.list('bartek').length, 0);
  assert.ok(s.personas.find((x) => x.id === 'bartek')!.uses.includes('superpowers:test-driven-development'));
  assert.ok(s.events.slice(events).some((e) => e.type === 'persona' && e.persona.id === 'bartek'));
  assert.ok(s.log.list('sc-001').some((m) => m.text === "superpowers:test-driven-development is already in Bartek's uses."));
});

test('tools refuse the wrong role and a second persona with the same role', async () => {
  const s = setup();
  const hania = s.personas.find((x) => x.id === 'hania')!;
  s.personas.push(
    { ...hania, id: 'rafal2', name: 'Rafał Two', role: 'R&D', file: 'rafal2.md' },
    { ...hania, id: 'marta2', name: 'Marta Two', role: 'AI Engineer', file: 'marta2.md' },
    { ...hania, id: 'hela', name: 'Hela', role: 'HR', file: 'hela.md' },
  );
  start(s);
  const review = { repo: 'acme/skills', sha: SHA, verdict: 'ok', notes: 'clean' };
  s.scouting.noteFetch({ repo: 'acme/skills', sha: SHA, path: 'x', marketplace: { name: 'acme', plugins: ['p'] }, risky: [], by: 'marta', at: new Date().toISOString() });
  const status = (r: { ok: boolean; status?: number }) => (r.ok ? 200 : r.status);
  assert.equal(status(s.router.recordReview('rafal', 'sc-001', review)), 403);
  assert.equal(status(await s.router.fetchSource('hania', 'sc-001', 'acme/skills')), 403);
  assert.equal(status(s.router.recordReview('marta2', 'sc-001', review)), 403);
  assert.equal(status(await s.router.fetchSource('marta2', 'sc-001', 'acme/skills')), 403);
  assert.equal(status(await s.router.searchGithub('rafal2', 'sc-001', { topic: 'x' })), 403);
  assert.equal(status(s.router.searchMarketplaces('rafal2', 'sc-001', 'x')), 403);
  assert.equal(status(s.router.proposeSkills('hela', 'sc-001', { persona: 'bartek', items: [installedItem] })), 403);
  assert.equal(status(s.router.closeScouting('hela', 'sc-001', 'x')), 403);
  assert.equal(status(s.router.postTeam('rafal2', 'sc-001', { type: 'status', text: 'hi' })), 403);
  assert.equal(s.router.canRead('marta2', 'sc-001'), false);
  assert.equal(s.scouting.latestReview('acme/skills'), undefined);
});

test('a turn queued before closeSession is dropped', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const s = setup();
  start(s);
  await s.router.idle();
  // Hold R&D's first turn open, queue a second behind it, then close.
  const runs = s.calls.length;
  const deps = (s.router as unknown as { deps: { run: (o: RunOptions) => Promise<RunResult> } }).deps;
  const real = deps.run;
  let started!: () => void;
  const running = new Promise<void>((r) => { started = r; });
  deps.run = async (o) => { started(); await gate; return real(o); };
  s.router.send('sc-001', '@rafal look at the official marketplace');
  s.router.send('sc-001', '@rafal and the community ones');
  // The first turn is running (and counted); the second waits behind it.
  await running;
  assert.ok(s.router.closeScouting('hania', 'sc-001', 'the developer changed their mind').ok);
  release();
  await s.router.idle();
  // The first turn had already started before the close; the queued one never runs.
  assert.equal(s.calls.length, runs + 1);
  assert.ok(s.log.list('sc-001').some((m) => m.kind === 'system' && m.text === 'Dropped a turn for Rafał: SC-001 is closed.'));
});

test('a session closes itself once every persona has a decided card', () => {
  const s = setup();
  installSkill(s.root);
  s.router.startScouting({ personas: ['bartek', 'kasia'], request: 'Edge cases.', origin: 'developer' });
  const b = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem] });
  assert.ok(b.ok);
  if (!b.ok) return;
  s.router.decideItem(b.card.id, 'i1', 'skip');
  // Kasia has no card yet: the session stays live.
  assert.equal(s.scouting.get('sc-001')!.status, 'proposed');
  const k = s.router.proposeSkills('hania', 'sc-001', { persona: 'kasia', items: [installedItem] });
  assert.ok(k.ok);
  if (!k.ok) return;
  s.router.decideItem(k.card.id, 'i1', 'add');
  assert.equal(s.scouting.get('sc-001')!.status, 'closed');
  assert.ok(s.events.some((e) => e.type === 'scouting' && e.session.id === 'sc-001' && e.session.status === 'closed'));
  // A repeated click does not post the line again.
  s.router.decideItem(k.card.id, 'i1', 'add');
  const done = s.log.list('sc-001').filter((m) => m.text === 'Scouting done.');
  assert.deepEqual(done.map((m) => [m.author, m.kind]), [['system', 'system']]);
  assert.throws(() => s.router.send('sc-001', 'late'), Conflict);
});

test('a superseded card with pending items does not keep the session open', () => {
  const s = setup();
  installSkill(s.root);
  const beta = path.join(s.root, '.claude', 'skills', 'beta-check', 'SKILL.md');
  fs.mkdirSync(path.dirname(beta), { recursive: true });
  fs.writeFileSync(beta, '---\nname: beta-check\ndescription: x\n---\nbody\n');
  start(s);
  assert.ok(s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [installedItem, { ...installedItem, uses: 'beta-check' }] }).ok);
  const r = s.router.proposeSkills('hania', 'sc-001', { persona: 'bartek', items: [{ ...installedItem, uses: 'beta-check' }] });
  assert.ok(r.ok);
  if (!r.ok) return;
  s.router.decideItem(r.card.id, 'i1', 'skip');
  assert.equal(s.scouting.get('sc-001')!.status, 'closed');
});

test('start refuses a persona that already has a live scouting session', () => {
  const s = setup();
  start(s);
  assert.throws(() => s.router.startScouting({ personas: ['kasia', 'bartek'], request: 'x', origin: 'developer' }),
    (e) => e instanceof Conflict && e.message === 'Bartek already has scouting session SC-001');
  const own = s.router.startScoutingFrom('hania', 'dm-hania', { persona: 'bartek', gap: 'x' });
  assert.deepEqual(own.ok ? null : [own.status, own.error], [409, 'Bartek already has scouting session SC-001']);
  assert.ok(s.router.closeScouting('hania', 'sc-001', 'later').ok);
  assert.equal(start(s).key, 'SC-002');
});

test('fetch_source uses the configured size limit and returns external and links', async () => {
  const s = setup({ scoutMaxKb: 50, runner: async (bin) => (bin === 'gh' ? '120\n' : '') });
  start(s);
  const r = await s.router.fetchSource('marta', 'sc-001', 'acme/skills');
  assert.deepEqual(r.ok ? null : [r.status, r.error], [400, 'repository is 120 KB, over the 50 KB limit']);
  const runner: Runner = async (bin, args) => {
    if (bin === 'gh') return '10\n';
    if (args.includes('clone')) {
      const dest = args.at(-1)!;
      fs.mkdirSync(path.join(dest, '.claude-plugin'), { recursive: true });
      fs.writeFileSync(path.join(dest, '.claude-plugin', 'marketplace.json'), JSON.stringify({ name: 'acme', plugins: [{ name: 'far', source: { source: 'github', repo: 'x/y' } }] }));
      return '';
    }
    if (args[0] === 'ls-files') return `120000 ${SHA} 0\tlinked\x00`;
    return `${SHA}\n`;
  };
  const t = setup({ runner });
  start(t);
  const f = await t.router.fetchSource('marta', 'sc-001', 'acme/skills');
  assert.ok(f.ok, f.ok ? '' : f.error);
  if (f.ok) assert.deepEqual([f.external, f.links], [['far'], ['linked']]);
});

test('--scout-max-kb must be a positive integer', () => {
  const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  for (const bad of ['0', '-1', '1.5', 'x', '']) {
    const r = spawnSync(process.execPath, [main, `--scout-max-kb=${bad}`], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 1, bad);
    assert.match(r.stderr, /claude-team: --scout-max-kb must be a positive integer/, bad);
  }
});

test('a grant approved earlier never reaches a persona that holds a web tool', async () => {
  const s = setup();
  const rafal = s.personas.find((x) => x.id === 'rafal')!;
  rafal.tools = ['WebSearch', 'WebFetch'];
  start(s);
  await s.router.idle();
  const approvals = (s.router as unknown as { deps: { approvals: ApprovalStore } }).deps.approvals;
  for (const persona of ['rafal', 'hania']) {
    const a = approvals.request({ persona, channel: 'sc-001', tool: 'Read(Docs/**)', why: 'old grant' });
    approvals.decide(a.id, 'approved');
  }
  const runs = s.calls.length;
  s.router.send('sc-001', '@rafal look wider');
  s.router.send('sc-001', 'and you, Hania');
  await s.router.idle();
  const argsOf = (id: string) => s.calls.slice(runs).find((c) => c.args.some((x) => x.endsWith(`${id}-sc-001.prompt.md`)))!.args;
  const byRafal = argsOf('rafal');
  const byHania = argsOf('hania');
  assert.ok(!byRafal.includes('Read(Docs/**)'), byRafal.join(' '));
  assert.ok(byHania.includes('Read(Docs/**)'), byHania.join(' '));
});
