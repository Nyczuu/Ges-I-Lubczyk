import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadPersonas, parsePersona } from '../src/personas.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { FeedbackStore } from '../src/state/feedback.ts';
import { ChangeLog } from '../src/state/changes.ts';
import { ScoutingStore } from '../src/state/scouting.ts';
import { TrainingStore } from '../src/state/training.ts';
import { statePaths } from '../src/state/paths.ts';
import { StatsStore } from '../src/state/stats.ts';
import { TicketStore } from '../src/state/tickets.ts';
import { NotFound } from '../src/state/agreements.ts';
import { ScoutError } from '../src/scout/run.ts';
import { FeedbackDesk } from '../src/team/feedback-desk.ts';
import { ScoutingDesk } from '../src/team/scouting-desk.ts';
import { TRAINING_TURN_CAP, TrainingDesk } from '../src/team/training-desk.ts';
import { BadRequest, Conflict, type DeskHost } from '../src/team/ticket-router.ts';
import type { RouterDeps } from '../src/router.ts';
import type { Message, Persona, TeamEvent } from '../src/types.ts';

const REAL = fileURLToPath(new URL('../personas', import.meta.url));

/** The desks over temp copies of the persona files and teams.yml; turns are recorded, never run. */
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'training-'));
  const p = statePaths(root);
  const personasDir = path.join(root, 'personas');
  fs.mkdirSync(personasDir, { recursive: true });
  for (const f of fs.readdirSync(REAL)) fs.copyFileSync(path.join(REAL, f), path.join(personasDir, f));
  const personas = loadPersonas(personasDir);
  const log = new ChannelLog(p.channelsDir);
  const training = new TrainingStore({ sessions: path.join(root, 'tr', 'sessions.json'), cards: path.join(root, 'tr', 'cards.json') });
  const scouting = new ScoutingStore({
    sessions: path.join(root, 'sc', 'sessions.json'), cards: path.join(root, 'sc', 'cards.json'), skips: path.join(root, 'sc', 'skips.json'),
    fetches: path.join(root, 'sc', 'fetches.json'), reviews: path.join(root, 'sc', 'reviews.json'),
  });
  const feedback = new FeedbackStore(p.feedbackFile);
  const changes = new ChangeLog(p.memoryDir);
  const events: TeamEvent[] = [];
  const turns: { persona: string; channel: string; input: string }[] = [];
  const deps = {
    personas, log, training, scouting, feedback, changes, personasDir, stats: new StatsStore(path.join(root, 'stats.json')), tickets: new TicketStore(p.ticketsFile), repoRoot: root, pluginsDir: path.join(root, 'plugins'),
    scoutCache: path.join(root, 'cache'),
    runner: () => Promise.reject(new ScoutError('not used')),
    emit: (e: TeamEvent) => events.push(e),
  } as unknown as RouterDeps;
  const host: DeskHost = {
    deps,
    post: (m) => {
      const message = log.append(m);
      events.push({ type: 'message', message });
      return message;
    },
    enqueue: (persona, channel, input) => turns.push({ persona: persona.id, channel, input }),
    noteAgreement: () => {},
  };
  const desk = new TrainingDesk(host);
  return { desk, scoutingDesk: new ScoutingDesk(host), feedbackDesk: new FeedbackDesk(host), training, changes, log, turns, events, personasDir, personas };
}
type S = ReturnType<typeof setup>;

const start = (s: S, persona = 'bartek', request = 'Bartek should review pull requests too.') =>
  s.desk.start({ persona, request, origin: 'developer' });
const fileOf = (s: S, id: string) => path.join(s.personasDir, `${id}.md`);
const reload = (s: S, id: string): Persona => parsePersona(fs.readFileSync(fileOf(s, id), 'utf8'), `${id}.md`);
const last = (s: S, channel: string): Message => s.log.list(channel).at(-1)!;

test('start wakes HR with the request and opens the session with the lead', () => {
  const s = setup();
  const session = start(s);
  assert.deepEqual([session.id, session.key, session.persona, session.hr, session.rnd, session.aie, session.lead], ['tr-001', 'TR-001', 'bartek', 'hania', 'rafal', 'marta', 'tomek']);
  const first = s.log.list('tr-001')[0]!;
  assert.deepEqual([first.author, first.text, first.to], ['you', 'Bartek should review pull requests too.', 'hania']);
  assert.deepEqual(s.turns, [{ persona: 'hania', channel: 'tr-001', input: '[TR-001 · training] Bartek: Bartek should review pull requests too.' }]);
  assert.ok(s.events.some((e) => e.type === 'training' && e.session.id === 'tr-001'));
});

test('start refuses HR as the subject, a bad request, an unknown persona and a second live session', () => {
  const s = setup();
  assert.throws(() => start(s, 'hania'), (e) => e instanceof BadRequest && e.message === 'HR runs training; it cannot be trained');
  assert.throws(() => start(s, 'nobody'), NotFound);
  assert.throws(() => start(s, 'bartek', ' '), BadRequest);
  assert.throws(() => start(s, 'bartek', 'x'.repeat(1001)), BadRequest);
  start(s);
  assert.throws(() => start(s), (e) => e instanceof Conflict && e.message === 'Bartek already has training session TR-001');
});

test('start needs HR, R&D and the AI Engineer', () => {
  const s = setup();
  s.personas.splice(s.personas.findIndex((p) => p.role === 'R&D'), 1);
  assert.throws(() => start(s), (e) => e instanceof Conflict && e.message === 'hire an R&D persona first');
});

test('training and feedback exclude each other for the same persona', () => {
  const a = setup();
  a.feedbackDesk.start('bartek', 'too slow');
  assert.throws(() => start(a), (e) => e instanceof Conflict && e.message === 'Bartek has feedback session FB-001 open');
  const b = setup();
  start(b);
  assert.throws(() => b.feedbackDesk.start('bartek', 'too slow'), (e) => e instanceof Conflict && e.message === 'Bartek has training session TR-001 live');
  assert.ok(b.feedbackDesk.start('kasia', 'too slow'));
});

test('lead: a member once; a self-led persona has none', () => {
  const s = setup();
  assert.equal(start(s, 'rafal').lead, 'marta');
  assert.equal(start(s, 'tomek').lead, undefined);
  // Marta is the AI Engineer and Rafał's lead: she may post once as a member.
  assert.ok(s.desk.postTeam('marta', 'tr-001', { type: 'status', text: 'looking' }).ok);
  assert.ok(s.desk.canRead('marta', 'tr-001'));
  assert.ok(!s.desk.canRead('bartek', 'tr-001'));
  assert.ok(s.desk.canRead('tomek', (start(s, 'bartek')).id));
});

test('self-led: a card without fit, and the developer judges', () => {
  const s = setup();
  start(s, 'tomek');
  const r = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Also reviews architecture notes.', extension: 'still leading engineering' });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) return;
  assert.equal(r.card.fit, undefined);
  assert.equal(s.training.get('tr-001')!.status, 'proposed');
  assert.equal(last(s, 'tr-001').trainingCardId, r.card.id);
});

test('record_fit is the lead\'s; outside sends HR to recommend_recruit', () => {
  const s = setup();
  start(s);
  const other = s.desk.recordFit('hania', 'tr-001', { verdict: 'fits', reason: 'ok' });
  assert.deepEqual(other.ok ? null : other.status, 403);
  assert.ok(!s.desk.recordFit('tomek', 'tr-001', { verdict: 'sharpen', reason: 'r' }).ok);
  assert.ok(!s.desk.recordFit('tomek', 'tr-001', { verdict: 'fits', specialty: 'x', reason: 'r' }).ok);
  assert.ok(s.desk.recordFit('tomek', 'tr-001', { verdict: 'outside', reason: 'that is a reviewer role' }).ok);
  assert.equal(last(s, 'tr-001').text, 'Tomek judged fit: outside — that is a reviewer role');
  const r = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Also reviews.', extension: 'e' });
  assert.ok(!r.ok);
  if (r.ok) return;
  assert.equal(r.status, 400);
  assert.match(r.error, /recommend_recruit/);
});

test('review_tool is the AI Engineer\'s and needs a grantable tool', () => {
  const s = setup();
  start(s);
  assert.equal((s.desk.reviewTool('rafal', 'tr-001', { tool: 'Grep', verdict: 'ok', notes: 'n' }) as { status: number }).status, 403);
  assert.ok(!s.desk.reviewTool('marta', 'tr-001', { tool: 'WebFetch', verdict: 'ok', notes: 'n' }).ok);
  assert.ok(!s.desk.reviewTool('marta', 'tr-001', { tool: 'Bash(npm test:*)', verdict: 'maybe', notes: 'n' }).ok);
  assert.ok(s.desk.reviewTool('marta', 'tr-001', { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'safe' }).ok);
  assert.equal(last(s, 'tr-001').text, 'Marta reviewed tool Bash(npm test:*): ok.');
  assert.equal(s.training.get('tr-001')!.toolReviews[0]!.notes, 'safe');
});

test('R&D and AI Engineer tools work from a live training channel and not after close', async () => {
  const s = setup();
  start(s);
  assert.ok(s.scoutingDesk.searchMarketplaces('rafal', 'tr-001', '').ok);
  const fetched = await s.scoutingDesk.fetchSource('marta', 'tr-001', 'acme/skills');
  assert.equal(fetched.ok ? 0 : fetched.status, 400); // allowed in; the fake runner then fails
  assert.ok(s.desk.close('hania', 'tr-001', 'nothing to add').ok);
  assert.equal(last(s, 'tr-001').text, 'No change: nothing to add');
  const after = s.scoutingDesk.searchMarketplaces('rafal', 'tr-001', '');
  assert.equal(after.ok ? 0 : after.status, 403);
  assert.match(after.ok ? '' : after.error, /open scouting or training session/);
  const fetchedAfter = await s.scoutingDesk.fetchSource('marta', 'tr-001', 'acme/skills');
  assert.equal(fetchedAfter.ok ? 0 : fetchedAfter.status, 403);
});

/** A fitting card with one reviewed tool and a sharpened specialty. */
function proposed(s: S) {
  start(s);
  assert.ok(s.desk.recordFit('tomek', 'tr-001', { verdict: 'sharpen', specialty: 'backend code and its reviews', reason: 'reviews are close' }).ok);
  assert.ok(s.desk.reviewTool('marta', 'tr-001', { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'runs tests only' }).ok);
  const r = s.desk.proposeTraining('hania', 'tr-001', {
    duties: 'Reviews pull requests from the other developers.', extension: 'reviewing code is still developing',
    tools: [{ tool: 'Bash(npm test:*)', why: 'runs the tests of a branch under review' }],
  });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) throw new Error('unreachable');
  return r.card;
}

test('apply writes specialty, duties and tools, logs training TR-001 and closes the session', () => {
  const s = setup();
  const card = proposed(s);
  assert.equal(card.specialty, 'backend code and its reviews');
  assert.equal(close(s).ok, false); // a pending card blocks HR's close
  const done = s.desk.decide(card.id, 'apply');
  assert.equal(done.status, 'applied');
  const b = reload(s, 'bartek');
  assert.equal(b.specialty, 'backend code and its reviews');
  assert.ok(b.tools.includes('Bash(npm test:*)'));
  assert.match(b.duties, /Reviews pull requests from the other developers\./);
  const log = s.changes.list('bartek').reverse();
  assert.deepEqual(log.map((c) => [c.field, c.by]), [['specialty', 'training TR-001'], ['duties', 'training TR-001'], ['tools', 'training TR-001']]);
  assert.match(last(s, 'tr-001').text, /^Applied: specialty, duties, tools\. .*bartek\.md changed; commit it\.$/);
  assert.equal(s.training.get('tr-001')!.status, 'closed');
  assert.throws(() => s.desk.decide(card.id, 'apply'), Conflict);
});

const close = (s: S) => s.desk.close('hania', 'tr-001', 'nothing');

test('apply after the duties grew past the limit is refused with recruit instead, file unchanged', () => {
  const s = setup();
  start(s);
  assert.ok(s.desk.recordFit('tomek', 'tr-001', { verdict: 'fits', reason: 'r' }).ok);
  const card = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Reviews pull requests.', extension: 'e' });
  assert.ok(card.ok);
  if (!card.ok) return;
  // Meanwhile someone made the duties longer by hand.
  const file = fileOf(s, 'bartek');
  const text = fs.readFileSync(file, 'utf8');
  const longer = text.replace(/## Duties(\r?\n)+/, (m) => `${m}${'x'.repeat(1490)} `);
  fs.writeFileSync(file, longer);
  assert.throws(() => s.desk.decide(card.card.id, 'apply'), (e) => e instanceof Conflict && /recruit instead/.test(e.message));
  assert.equal(fs.readFileSync(file, 'utf8'), longer);
  assert.equal(s.training.card(card.card.id)!.status, 'pending');
});

test('apply refuses when uses reached the limit after the card', () => {
  const s = setup();
  start(s, 'tomek');
  // Tomek's card adds no uses, so fill uses to 10 and make the card add one by hand.
  const r = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Also reviews notes.', extension: 'e' });
  assert.ok(r.ok);
  if (!r.ok) return;
  const cards = path.join(path.dirname(s.personasDir), 'tr', 'cards.json');
  const stored = JSON.parse(fs.readFileSync(cards, 'utf8'));
  stored[0].skills = [{ id: 'i1', uses: 'extra-skill', adds: 'a', why: 'w', overlap: 'none', trust: 'installed', install: null, status: 'pending' }];
  fs.writeFileSync(cards, JSON.stringify(stored));
  const file = fileOf(s, 'tomek');
  const t = reload(s, 'tomek');
  const text = fs.readFileSync(file, 'utf8');
  const filled = text.replace(/^uses:(\r?\n)/m, (m, eol: string) => `${m}${Array.from({ length: 10 - t.uses.length }, (_, i) => `  - fill-${i}${eol}`).join('')}`);
  fs.writeFileSync(file, filled);
  assert.equal(reload(s, 'tomek').uses.length, 10);
  assert.throws(() => s.desk.decide(r.card.id, 'apply'), (e) => e instanceof Conflict && e.message === 'uses would be 11 of 10; recruit instead');
  assert.equal(fs.readFileSync(file, 'utf8'), filled);
});

test('recruit asks HR for candidates in its own channel; dismiss and drop touch nothing', () => {
  const s = setup();
  start(s);
  assert.ok(s.desk.recordFit('tomek', 'tr-001', { verdict: 'outside', reason: 'a reviewer role' }).ok);
  const r = s.desk.recommendRecruit('hania', 'tr-001', { reason: 'reviewing all day is its own role', role: 'Reviewer', team: 'engineering', specialty: 'code review' });
  assert.ok(r.ok, r.ok ? '' : r.error);
  if (!r.ok) return;
  assert.throws(() => s.desk.decide(r.card.id, 'apply'), Conflict);
  const before = fs.readFileSync(fileOf(s, 'bartek'), 'utf8');
  s.turns.length = 0;
  assert.equal(s.desk.decide(r.card.id, 'recruit').status, 'recruited');
  assert.equal(s.turns.length, 1);
  assert.equal(s.turns[0]!.channel, 'dm-hania');
  assert.equal(s.turns[0]!.input, [
    '[TR-001 · recruit] The developer wants to recruit instead of training Bartek.',
    'Role: Reviewer', 'Team: Engineering (engineering)', 'Specialty: code review',
    'Why: reviewing all day is its own role', 'Post candidates with make_candidates.',
  ].join('\n'));
  assert.equal(s.training.get('tr-001')!.status, 'closed');
  assert.equal(fs.readFileSync(fileOf(s, 'bartek'), 'utf8'), before);

  const d = setup();
  const card = proposed(d);
  assert.equal(d.desk.decide(card.id, 'drop').status, 'dropped');
  assert.equal(d.training.get('tr-001')!.status, 'closed');
  assert.equal(reload(d, 'bartek').specialty, undefined);
});

test('HR alone talks to the developer and starts training from its own channel', () => {
  const s = setup();
  start(s);
  const out = s.desk.postTeam('rafal', 'tr-001', { type: 'question', to: 'you', text: 'Which repos?', blocking: false });
  assert.equal(out.ok ? 0 : out.status, 403);
  assert.ok(s.desk.postTeam('hania', 'tr-001', { type: 'question', to: 'you', text: 'Which repos?', blocking: false }).ok);
  assert.equal(s.desk.developerMessage(s.training.get('tr-001')!, '@tomek is this ok?').to, 'tomek');
  const fromHr = s.desk.startFromHr('hania', 'dm-hania', { persona: 'kasia', request: 'Kasia should write e2e tests.' });
  assert.ok(fromHr.ok);
  assert.equal(s.log.list('tr-002')[0]!.author, 'hania');
  const elsewhere = s.desk.startFromHr('hania', 'tr-001', { persona: 'ola', request: 'x' });
  assert.equal(elsewhere.ok ? 0 : elsewhere.status, 403);
  const notHr = s.desk.startFromHr('tomek', 'dm-tomek', { persona: 'ola', request: 'x' });
  assert.equal(notHr.ok ? 0 : notHr.status, 403);
});

test('turn cap: the 31st turn is not admitted', () => {
  const s = setup();
  start(s);
  const hania = s.personas.find((p) => p.id === 'hania')!;
  for (let i = 0; i < TRAINING_TURN_CAP; i++) {
    assert.ok(s.desk.admit(hania, 'tr-001'));
    s.desk.countTurn('tr-001');
  }
  assert.equal(s.desk.admit(hania, 'tr-001'), false);
  assert.equal(last(s, 'tr-001').text, 'Training session closed: turn limit reached.');
  assert.equal(s.training.get('tr-001')!.status, 'closed');
});

// ---- final review fixes ----

test('the trained AI Engineer never reviews her own training; a trained R&D persona is not its own researcher', () => {
  const s = setup();
  assert.throws(() => start(s, 'marta'), (e) => e instanceof Conflict && e.message === 'Marta is the only AI Engineer; hire another to review its training');
  const r = start(s, 'rafal');
  assert.equal(r.rnd, undefined);
  assert.ok(!s.desk.canRead('rafal', r.id));
  assert.equal((s.scoutingDesk.searchMarketplaces('rafal', r.id, '') as { status: number }).status, 403);
});

test('apply refuses a tool the AI Engineer rejected after the card, and a changed fit', () => {
  const s = setup();
  const card = proposed(s);
  assert.ok(s.desk.reviewTool('marta', 'tr-001', { tool: 'Bash(npm test:*)', verdict: 'reject', notes: 'no' }).ok);
  const before = fs.readFileSync(fileOf(s, 'bartek'), 'utf8');
  assert.throws(() => s.desk.decide(card.id, 'apply'), (e) => e instanceof Conflict && e.message === 'Bash(npm test:*) has no ok review from the AI Engineer now; ask Hania for a new card');
  assert.ok(s.desk.reviewTool('marta', 'tr-001', { tool: 'Bash(npm test:*)', verdict: 'ok', notes: 'fine again' }).ok);
  assert.ok(s.desk.recordFit('tomek', 'tr-001', { verdict: 'outside', reason: 'changed my mind' }).ok);
  assert.throws(() => s.desk.decide(card.id, 'apply'), (e) => e instanceof Conflict && e.message === "the team lead's fit changed since the card; ask Hania for a new card");
  assert.equal(fs.readFileSync(fileOf(s, 'bartek'), 'utf8'), before);
});

test('apply keeps Duties edited by hand after the persona was loaded', () => {
  const s = setup();
  start(s, 'tomek');
  const r = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Also reviews architecture notes.', extension: 'e' });
  assert.ok(r.ok);
  if (!r.ok) return;
  const file = fileOf(s, 'tomek');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/## Duties(\r?\n)+/, (m) => `${m}Edited by hand. `));
  s.desk.decide(r.card.id, 'apply');
  const duties = reload(s, 'tomek').duties;
  assert.match(duties, /Edited by hand\./);
  assert.equal(duties.split('Also reviews architecture notes.').length, 2);
});

test('a revised card emits the superseded one', () => {
  const s = setup();
  start(s, 'tomek');
  const a = s.desk.proposeTraining('hania', 'tr-001', { duties: 'First version.', extension: 'e' });
  assert.ok(a.ok);
  s.events.length = 0;
  const b = s.desk.proposeTraining('hania', 'tr-001', { duties: 'Second version.', extension: 'e' });
  assert.ok(b.ok);
  const cards = s.events.flatMap((e) => (e.type === 'training' && e.card ? [[e.card.duties, e.card.status]] : []));
  assert.deepEqual(cards, [['First version.', 'superseded'], ['Second version.', 'pending']]);
});
