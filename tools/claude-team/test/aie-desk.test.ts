import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas, parsePersona } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { AgreementStore, NotFound } from '../src/state/agreements.ts';
import { AieCardStore } from '../src/state/aie-cards.ts';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { GapStore } from '../src/state/gaps.ts';
import { InterviewStore } from '../src/state/interviews.ts';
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
import { SnapshotStore } from '../src/state/snapshots.ts';
import { statePaths } from '../src/state/paths.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { Conflict, Router } from '../src/router.ts';
import { UnsupportedLayout } from '../src/personas-edit.ts';
import { ScoutError } from '../src/scout/run.ts';
import { BadRequest } from '../src/team/ticket-router.ts';
import type { RunResult } from '../src/claude/runner.ts';
import type { AieCard, MemoryItem, TeamEvent } from '../src/types.ts';

const REAL = fileURLToPath(new URL('../personas', import.meta.url));
const KB_FILE = 'Docs/knowledge-base/01-testing.md';

/** A router over temp copies of the persona files and a temp repo root with one knowledge-base file. */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aie-'));
  const p = statePaths(root);
  const personasDir = path.join(root, 'personas');
  fs.mkdirSync(personasDir, { recursive: true });
  for (const f of fs.readdirSync(REAL)) fs.copyFileSync(path.join(REAL, f), path.join(personasDir, f));
  fs.mkdirSync(path.join(root, 'Docs', 'knowledge-base'), { recursive: true });
  fs.writeFileSync(path.join(root, KB_FILE), '# Testing\n\nIntro.\n');
  const personas = loadPersonas(personasDir);
  const log = new ChannelLog(p.channelsDir);
  const agreements = new AgreementStore(p.memoryDir);
  const changes = new ChangeLog(p.memoryDir);
  const aieCards = new AieCardStore(path.join(root, 'aie-cards.json'));
  const settings = new SettingsStore(path.join(root, 'settings.json'), { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 });
  const tickets = new TicketStore(p.ticketsFile);
  const events: TeamEvent[] = [];
  const router = new Router({
    personas, log, sessions: new SessionMap(p.sessionsFile), agreements, approvals: new ApprovalStore(p.approvalsFile),
    tickets, offers: new OfferStore(p.offersFile), feedback: new FeedbackStore(p.feedbackFile), changes,
    training: new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') }), brainstorm: new BrainstormStore({ sessions: path.join(root, 'bs', 'sessions.json'), cards: path.join(root, 'bs', 'cards.json') }), preferences: new PreferencesStore(path.join(root, 'preferences.json')),
    scouting: new ScoutingStore({
      sessions: path.join(root, 'sc', 'sessions.json'), cards: path.join(root, 'sc', 'cards.json'), skips: path.join(root, 'sc', 'skips.json'),
      fetches: path.join(root, 'sc', 'fetches.json'), reviews: path.join(root, 'sc', 'reviews.json'),
    }),
    snapshots: new SnapshotStore(path.join(root, 'sc', 'snapshots.json')),
    runner: () => Promise.reject(new ScoutError('not used')), scoutCache: path.join(root, 'cache'),
    git: {
      create: (id) => {
        const worktree = path.join(root, 'worktrees', id);
        fs.mkdirSync(worktree, { recursive: true });
        return { worktree, branch: `team/${id}`, base: 'develop' };
      },
      openDraftPr: () => Promise.reject(new Error('not used')), knownKeys: () => [],
    },
    pluginsDir: path.join(root, 'plugins'), personasDir, specsDir: path.join(root, 'specs'), ticketPrefix: 'GIL',
    settings, stats: new StatsStore(path.join(root, 'stats.json')), aieCards,
    gaps: new GapStore(path.join(root, 'gaps.json')), gapCards: new GapCardStore(path.join(root, 'gap-cards.json')),
    runDir: p.runDir, notesFile: p.notesFile, repoRoot: root, interviews: new InterviewStore(path.join(root, 'interviews.json')),
    mcpConfig: (persona, channel) => path.join(p.runDir, `${persona}-${channel}.mcp.json`),
    run: async (): Promise<RunResult> => ({ ok: true, text: 'done', sessionCreated: false, contextTokens: 0 }),
    bin: 'claude', contextWindow: 200000, turnTimeoutMs: 60000,
    emit: (e) => events.push(e),
  });
  const accept = (rule: string, persona = 'bartek') => agreements.decide(agreements.propose({ persona, rule, why: `because ${rule}`, withWhom: 'you', channel: `dm-${persona}` }).id, 'accepted');
  return { router, log, agreements, changes, aieCards, settings, tickets, events, personas, personasDir, root, accept };
}

const card = (r: { ok: boolean }): AieCard => {
  assert.ok(r.ok, JSON.stringify(r));
  return (r as { ok: true; card: AieCard }).card;
};

test('only the AI Engineer, in its own channel, may use the tools', () => {
  const s = setup();
  const a = s.accept('Rule A');
  const memory = { persona: 'bartek', evidence: 'x', items: [{ action: 'retire', agreement: a.id, why: 'old' }] };
  const tuning = { evidence: 'x', items: [{ target: 'team', key: 'ticketTurnCap', value: 80, why: '3 cap stops' }] };
  for (const [who, channel] of [['bartek', 'dm-bartek'], ['marta', 'gil-001'], ['marta', 'dm-bartek'], ['nobody', 'dm-nobody']] as const) {
    for (const r of [
      s.router.aieStats(who, channel), s.router.aieAgreements(who, channel, 'bartek'),
      s.router.proposeMemory(who, channel, memory), s.router.proposeTuning(who, channel, tuning),
    ]) {
      assert.equal(r.ok, false, `${who} ${channel}`);
      if (!r.ok) assert.equal(r.status, 403);
    }
  }
  // A persona whose role only resembles it is refused too.
  s.personas.find((p) => p.id === 'kasia')!.role = 'AI engineer';
  const r = s.router.aieStats('kasia', 'dm-kasia');
  assert.equal(r.ok ? 200 : r.status, 403);
  assert.deepEqual(s.aieCards.all(), []);
});

test('read_stats returns the records, the settings and every persona\'s tunables; list_agreements the accepted ones', () => {
  const s = setup();
  const a = s.accept('Rule A');
  s.agreements.propose({ persona: 'bartek', rule: 'pending', why: 'w', withWhom: 'you', channel: 'dm-bartek' });
  const r = s.router.aieStats('marta', 'dm-marta');
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.settings, { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 0, gapTurnsPerDay: 3 });
  assert.deepEqual(r.stats, []);
  const bartek = s.personas.find((p) => p.id === 'bartek')!;
  assert.deepEqual(r.personas.find((p) => p.id === 'bartek'), {
    id: 'bartek', name: 'Bartek', role: 'Developer', turnsPerTask: bartek.traits.turnsPerTask, maxActiveTickets: bartek.traits.maxActiveTickets, compactFocus: bartek.compactFocus,
  });
  assert.equal(r.personas.length, s.personas.length);
  const l = s.router.aieAgreements('marta', 'dm-marta', 'bartek');
  assert.ok(l.ok);
  if (l.ok) assert.deepEqual(l.agreements.map((x) => [x.id, x.rule]), [[a.id, 'Rule A']]);
  const unknown = s.router.aieAgreements('marta', 'dm-marta', 'nobody');
  assert.deepEqual(unknown, { ok: false, status: 400, error: 'unknown persona nobody' });
});

test('a memory card is stored, posts one aie message and emits; validation errors are 400', () => {
  const s = setup();
  const [a, b] = [s.accept('Rule A'), s.accept('Rule B')];
  const bad = s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'x', items: [{ action: 'retire', agreement: 'nope', why: 'w' }] });
  assert.deepEqual(bad, { ok: false, status: 400, error: 'agreement nope is not an accepted agreement of Bartek' });
  assert.equal(s.router.proposeMemory('marta', 'dm-marta', { persona: 'nobody', evidence: 'x', items: [] }).ok, false);
  assert.deepEqual(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'x', items: [], extra: 1 }), { ok: false, status: 400, error: 'unknown field extra' });
  assert.deepEqual(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: '', items: [{ action: 'retire', agreement: a.id, why: 'w' }] }).ok, false);

  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'Two rules say the same thing.', items: [{ action: 'merge', agreements: [a.id, b.id], rule: 'Rule AB', why: 'duplicates' }],
  }));
  assert.deepEqual([c.key, c.kind, c.persona, c.by, c.channel, c.status], ['MC-001', 'memory', 'bartek', 'marta', 'dm-marta', 'pending']);
  const messages = s.log.list('dm-marta').filter((m) => m.kind === 'aie');
  assert.equal(messages.length, 1);
  assert.deepEqual([messages[0]!.author, messages[0]!.aieCardId, messages[0]!.text], ['marta', c.id, 'Memory cleanup for Bartek']);
  const aieAt = s.events.findIndex((e) => e.type === 'aie' && e.card.id === c.id);
  const msgAt = s.events.findIndex((e) => e.type === 'message' && e.message.kind === 'aie');
  assert.ok(aieAt >= 0 && aieAt < msgAt, 'the card is emitted before its message');

  // A second card for the same persona supersedes the first, and the superseded card is emitted.
  const c2 = card(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'again', items: [{ action: 'retire', agreement: a.id, why: 'old' }] }));
  assert.ok(s.events.some((e) => e.type === 'aie' && e.card.id === c.id && e.card.status === 'superseded'));
  assert.deepEqual(s.router.pendingAieCards().map((x) => x.id), [c2.id]);
  assert.deepEqual(s.router.aieCards().map((x) => x.id), [c.id, c2.id]);
});

test('merge apply leaves one new accepted agreement and retires the old ones with retiredBy', () => {
  const s = setup();
  const [a, b, keep] = [s.accept('Rule A'), s.accept('Rule B'), s.accept('Rule C')];
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'dupes', items: [{ action: 'merge', agreements: [a.id, b.id], rule: 'Rule AB', why: 'duplicates' }],
  }));
  s.events.length = 0;
  const decided = s.router.decideAieItem(c.id, 'i1', 'apply');
  assert.deepEqual([decided.status, decided.items[0]!.status], ['decided', 'applied']);
  const accepted = s.agreements.accepted('bartek');
  assert.deepEqual(accepted.map((x) => x.rule).sort(), ['Rule AB', 'Rule C']);
  const merged = accepted.find((x) => x.rule === 'Rule AB')!;
  assert.deepEqual([merged.why, merged.withWhom, merged.channel], ['duplicates', 'you', 'dm-marta']);
  const all = JSON.parse(fs.readFileSync(path.join(statePaths(s.root).memoryDir, 'bartek', 'agreements.json'), 'utf8')) as { id: string; status: string; retiredBy?: string }[];
  for (const id of [a.id, b.id]) assert.deepEqual(all.filter((x) => x.id === id).map((x) => [x.status, x.retiredBy]), [['retired', c.id]]);
  assert.equal(all.find((x) => x.id === keep.id)!.status, 'accepted');
  const agreementEvents = s.events.filter((e) => e.type === 'agreement').map((e) => e.type === 'agreement' && [e.agreement.rule, e.agreement.status]);
  assert.deepEqual(agreementEvents, [['Rule AB', 'accepted'], ['Rule A', 'retired'], ['Rule B', 'retired']]);
  assert.ok(s.events.some((e) => e.type === 'aie' && e.card.status === 'decided'));
  assert.deepEqual(s.changes.list('bartek').map((x) => [x.field, x.from, x.to, x.by]), [['agreements', 'Rule A | Rule B', 'Rule AB', 'MC-001']]);
  // A repeated apply is a no-op.
  const again = s.router.decideAieItem(c.id, 'i1', 'apply');
  assert.equal(again.items[0]!.status, 'applied');
  assert.equal(s.agreements.accepted('bartek').length, 2);
  assert.equal(s.changes.list('bartek').length, 1);
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'skip'), Conflict);
});

test('an agreement retired between propose and apply gives 409 and the item stays pending', () => {
  const s = setup();
  const [a, b, x] = [s.accept('Rule A'), s.accept('Rule B'), s.accept('Rule X')];
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'cleanup', items: [
      { action: 'merge', agreements: [a.id, b.id], rule: 'Rule AB', why: 'duplicates' },
      { action: 'retire', agreement: x.id, why: 'stale' },
    ],
  }));
  s.agreements.retire('bartek', b.id, 'someone', 'retired');
  s.agreements.retire('bartek', x.id, 'someone', 'retired');
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), (e) => e instanceof Conflict && e.message === `agreement ${b.id} changed; ask for a new card`);
  assert.throws(() => s.router.decideAieItem(c.id, 'i2', 'apply'), (e) => e instanceof Conflict && e.message === `agreement ${x.id} changed; ask for a new card`);
  const stored = s.aieCards.get(c.id)!;
  assert.deepEqual(stored.items.map((i) => i.status), ['pending', 'pending']);
  // Nothing was half-applied: A is still accepted and no merged rule was added.
  assert.deepEqual(s.agreements.accepted('bartek').map((y) => y.rule), ['Rule A']);
  // Skipping still works.
  assert.equal(s.router.decideAieItem(c.id, 'i1', 'skip').items[0]!.status, 'skipped');
});

test('promote apply appends to the knowledge-base file and marks the agreement promoted', () => {
  const s = setup();
  const a = s.accept('E2E only for critical paths');
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'It is a team rule.', items: [{ action: 'promote', agreement: a.id, file: KB_FILE, why: 'everyone follows it' }],
  }));
  s.router.decideAieItem(c.id, 'i1', 'apply');
  const text = fs.readFileSync(path.join(s.root, KB_FILE), 'utf8');
  assert.match(text, /## Team rules\n\n- E2E only for critical paths \(because because E2E only for critical paths; promoted from Bartek's agreement, \d{4}-\d{2}-\d{2}\)\n$/);
  const all = JSON.parse(fs.readFileSync(path.join(statePaths(s.root).memoryDir, 'bartek', 'agreements.json'), 'utf8')) as { status: string; retiredBy?: string }[];
  assert.deepEqual([all[0]!.status, all[0]!.retiredBy], ['promoted', 'promote']);
  assert.equal(s.log.list('dm-marta').at(-1)!.text, `${KB_FILE} changed; commit it.`);
  assert.deepEqual(s.changes.list('bartek').map((x) => [x.field, x.from, x.to, x.by]), [['agreements', 'E2E only for critical paths', `promoted to ${KB_FILE}`, 'MC-001']]);
  assert.ok(s.events.some((e) => e.type === 'agreement' && e.agreement.status === 'promoted'));
});

test('a promote whose file is gone fails with 400 and the item stays pending', () => {
  const s = setup();
  const a = s.accept('Rule A');
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'x', items: [{ action: 'promote', agreement: a.id, file: KB_FILE, why: 'team' }],
  }));
  fs.rmSync(path.join(s.root, KB_FILE));
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), BadRequest);
  assert.equal(s.aieCards.get(c.id)!.items[0]!.status, 'pending');
  assert.equal(s.agreements.accepted('bartek').length, 1);
});

test('team tuning apply changes the settings, logs it for the team, and the next ticket gets the new cap', () => {
  const s = setup();
  const t1 = s.router.openTicket('piotr', 'Before');
  const c = card(s.router.proposeTuning('marta', 'dm-marta', {
    evidence: 'Tickets keep hitting the cap.', items: [{ target: 'team', key: 'ticketTurnCap', value: 90, why: '4 cap stops in 3 tickets' }],
  }));
  assert.deepEqual([c.key, c.kind, c.persona], ['TC-001', 'tuning', undefined]);
  assert.equal((c.items[0] as { from: number }).from, 60);
  assert.equal(s.log.list('dm-marta').filter((m) => m.kind === 'aie').at(-1)!.text, 'Tuning proposal: 1 change');
  s.events.length = 0;
  s.router.decideAieItem(c.id, 'i1', 'apply');
  assert.equal(s.settings.get().ticketTurnCap, 90);
  const t2 = s.router.openTicket('piotr', 'After');
  assert.deepEqual([s.tickets.get(t1.id)!.turnCap, s.tickets.get(t2.id)!.turnCap], [60, 90]);
  const team = s.changes.list('team');
  assert.deepEqual(team.map((x) => [x.persona, x.field, x.from, x.to, x.by]), [['team', 'ticketTurnCap', '60', '90', 'TC-001']]);
  // The settings event comes from watchSettings alone (R-T3a), never from the desk.
  assert.ok(!s.events.some((e) => e.type === 'settings'));
  assert.equal(s.log.list('dm-marta').at(-1)!.text, 'Set ticketTurnCap to 90 (was 60).');
});

test('persona compactFocus apply writes the persona file, logs the change and updates the persona', () => {
  const s = setup();
  const focus = { keep: ['current plan step', 'failing tests'], drop: ['raw tool output'] };
  const c = card(s.router.proposeTuning('marta', 'dm-marta', {
    evidence: 'Bartek re-asks about the plan.', items: [
      { target: 'persona', persona: 'bartek', key: 'compactFocus', value: focus, why: '3 re-asks after 2 compactions' },
      { target: 'persona', persona: 'bartek', key: 'turnsPerTask', value: 50, why: '6 per-turn stops' },
    ],
  }));
  s.events.length = 0;
  s.router.decideAieItem(c.id, 'i1', 'apply');
  const file = path.join(s.personasDir, 'bartek.md');
  assert.deepEqual(parsePersona(fs.readFileSync(file, 'utf8'), 'bartek.md').compactFocus, focus);
  const bartek = s.personas.find((p) => p.id === 'bartek')!;
  assert.deepEqual(bartek.compactFocus, focus);
  assert.ok(s.events.some((e) => e.type === 'persona' && e.persona.id === 'bartek' && JSON.stringify(e.persona.compactFocus) === JSON.stringify(focus)));
  const log = s.changes.list('bartek');
  assert.deepEqual(log.map((x) => [x.field, x.to, x.by]), [['compactFocus', 'keep: current plan step, failing tests; drop: raw tool output', 'TC-001']]);
  assert.match(log[0]!.from, /^keep: current plan step, files touched/);
  assert.equal(s.log.list('dm-marta').at(-1)!.text, 'Set Bartek\'s compactFocus. personas/bartek.md changed; commit it.');

  s.router.decideAieItem(c.id, 'i2', 'apply');
  assert.equal(parsePersona(fs.readFileSync(file, 'utf8'), 'bartek.md').traits.turnsPerTask, 50);
  assert.equal(bartek.traits.turnsPerTask, 50);
  assert.deepEqual(s.changes.list('bartek').map((x) => [x.field, x.from, x.to, x.by])[0], ['traits.turnsPerTask', '40', '50', 'TC-001']);
  // A repeated apply writes nothing again.
  s.router.decideAieItem(c.id, 'i2', 'apply');
  assert.equal(s.changes.list('bartek').length, 2);
});

test('an unsupported persona file layout throws UnsupportedLayout and the item stays pending', () => {
  const s = setup();
  const c = card(s.router.proposeTuning('marta', 'dm-marta', {
    evidence: 'x', items: [{ target: 'persona', persona: 'bartek', key: 'compactFocus', value: { keep: ['a'], drop: ['b'] }, why: '2 re-asks' }],
  }));
  const file = path.join(s.personasDir, 'bartek.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/compact_focus:\r?\n(?:[ \t]+.*\r?\n)+/, 'compact_focus: { keep: [a], drop: [b, c] }\n'));
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), UnsupportedLayout);
  assert.equal(s.aieCards.get(c.id)!.items[0]!.status, 'pending');
  assert.deepEqual(s.changes.list('bartek'), []);
});

test('decideItem: unknown card or item is NotFound, a superseded card is a Conflict, skip changes nothing', () => {
  const s = setup();
  const a = s.accept('Rule A');
  assert.throws(() => s.router.decideAieItem('nope', 'i1', 'apply'), NotFound);
  const c = card(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'x', items: [{ action: 'retire', agreement: a.id, why: 'old' }] }));
  assert.throws(() => s.router.decideAieItem(c.id, 'i9', 'apply'), NotFound);
  card(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'y', items: [{ action: 'retire', agreement: a.id, why: 'old' }] }));
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), Conflict);
  const latest = s.router.pendingAieCards()[0]!;
  const skipped = s.router.decideAieItem(latest.id, 'i1', 'skip');
  assert.deepEqual([skipped.status, (skipped.items[0] as MemoryItem).status], ['decided', 'skipped']);
  assert.equal(s.agreements.accepted('bartek').length, 1);
  // Retire applies on a fresh card.
  const r = card(s.router.proposeMemory('marta', 'dm-marta', { persona: 'bartek', evidence: 'z', items: [{ action: 'retire', agreement: a.id, why: 'old' }] }));
  s.router.decideAieItem(r.id, 'i1', 'apply');
  assert.deepEqual(s.agreements.accepted('bartek'), []);
  assert.deepEqual(s.changes.list('bartek').map((x) => [x.from, x.to, x.by]), [['Rule A', 'retired', 'MC-003']]);
});

test('promoteOne promotes a single accepted agreement from the profile, credited to you', () => {
  const s = setup();
  const a = s.accept('Rule A');
  const r = s.router.promoteAgreement(a.id, 'bartek', KB_FILE);
  assert.deepEqual([r.agreement.status, r.agreement.retiredBy, r.file], ['promoted', 'promote', KB_FILE]);
  assert.match(fs.readFileSync(path.join(s.root, KB_FILE), 'utf8'), /- Rule A \(because because Rule A; promoted from Bartek's agreement/);
  assert.deepEqual(s.changes.list('bartek').map((x) => [x.to, x.by]), [[`promoted to ${KB_FILE}`, 'you']]);
  assert.ok(s.events.some((e) => e.type === 'agreement' && e.agreement.id === a.id && e.agreement.status === 'promoted'));
  // Twice: the agreement is no longer accepted.
  assert.throws(() => s.router.promoteAgreement(a.id, 'bartek', KB_FILE), (e) => e instanceof Conflict && e.message === `agreement ${a.id} is not accepted`);
  assert.throws(() => s.router.promoteAgreement(s.accept('Rule B').id, 'bartek', 'Docs/knowledge-base/99-nope.md'), BadRequest);
  assert.deepEqual(s.router.knowledgeFiles(), [KB_FILE]);
});

const agreementsFile = (root: string, persona = 'bartek'): string => path.join(statePaths(root).memoryDir, persona, 'agreements.json');
const errno = (code: string): Error => Object.assign(new Error(`${code}: injected`), { code });

test('merge apply writes the agreements file once', (t) => {
  const s = setup();
  const [a, b] = [s.accept('Rule A'), s.accept('Rule B')];
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'dupes', items: [{ action: 'merge', agreements: [a.id, b.id], rule: 'Rule AB', why: 'they say the same' }],
  }));
  const rename = t.mock.method(fs, 'renameSync');
  s.router.decideAieItem(c.id, 'i1', 'apply');
  const toAgreements = rename.mock.calls.filter((x) => String(x.arguments[1]) === agreementsFile(s.root));
  assert.equal(toAgreements.length, 1);
});

test('a merge whose write fails leaves the agreements file unchanged and the item pending', (t) => {
  const s = setup();
  const [a, b] = [s.accept('Rule A'), s.accept('Rule B')];
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'dupes', items: [{ action: 'merge', agreements: [a.id, b.id], rule: 'Rule AB', why: 'they say the same' }],
  }));
  const before = fs.readFileSync(agreementsFile(s.root), 'utf8');
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === agreementsFile(s.root)) throw errno('EIO');
    real(from, to);
  });
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), /EIO/);
  assert.equal(fs.readFileSync(agreementsFile(s.root), 'utf8'), before);
  assert.equal(s.aieCards.get(c.id)!.items[0]!.status, 'pending');
  assert.deepEqual(s.changes.list('bartek'), []);
});

test('promote marks the agreement first: a failed mark leaves the knowledge-base file untouched', (t) => {
  const s = setup();
  const a = s.accept('Rule A');
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'x', items: [{ action: 'promote', agreement: a.id, file: KB_FILE, why: 'team' }],
  }));
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === agreementsFile(s.root)) throw errno('EIO');
    real(from, to);
  });
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), /EIO/);
  assert.equal(fs.readFileSync(path.join(s.root, KB_FILE), 'utf8'), '# Testing\n\nIntro.\n');
  assert.equal(s.aieCards.get(c.id)!.items[0]!.status, 'pending');
});

test('a promote whose file write fails restores the agreement to accepted, without retiredBy', (t) => {
  const s = setup();
  const a = s.accept('Rule A');
  const c = card(s.router.proposeMemory('marta', 'dm-marta', {
    persona: 'bartek', evidence: 'x', items: [{ action: 'promote', agreement: a.id, file: KB_FILE, why: 'team' }],
  }));
  const kb = path.join(s.root, KB_FILE);
  const real = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: string, to: string) => {
    if (to === kb) throw errno('EIO');
    real(from, to);
  });
  s.events.length = 0;
  assert.throws(() => s.router.decideAieItem(c.id, 'i1', 'apply'), /EIO/);
  const all = JSON.parse(fs.readFileSync(agreementsFile(s.root), 'utf8')) as { id: string; status: string; retiredBy?: string }[];
  assert.deepEqual(all.map((x) => [x.id, x.status, Object.hasOwn(x, 'retiredBy')]), [[a.id, 'accepted', false]]);
  assert.equal(s.aieCards.get(c.id)!.items[0]!.status, 'pending');
  assert.equal(s.events.some((e) => e.type === 'agreement'), false);
  assert.deepEqual(s.changes.list('bartek'), []);
  // The profile path restores the same way.
  assert.throws(() => s.router.promoteAgreement(a.id, 'bartek', KB_FILE), /EIO/);
  assert.equal(s.agreements.accepted('bartek').length, 1);
  assert.equal(fs.readFileSync(kb, 'utf8'), '# Testing\n\nIntro.\n');
});
