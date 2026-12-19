import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StatsStore, isReask } from '../src/state/stats.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'stats-')), 'stats.json');
const Q = 'Which test framework do we use for plugins?';

test('isReask matches near-identical questions only', () => {
  assert.equal(isReask(Q, 'which test framework do we use for the plugins'), true);
  assert.equal(isReask('Which test framework?', 'Which database?'), false);
  assert.equal(isReask('Which framework?', 'Which framework?'), false);
});

test('turn, ask, capStop and turnsPerTaskStop count per persona and ticket', () => {
  const s = new StatsStore(file());
  s.turn('bartek', 'gil-001');
  s.turn('bartek', 'gil-001');
  s.turn('bartek');
  s.ask('bartek', 'gil-001');
  s.capStop('bartek');
  s.turnsPerTaskStop('bartek');
  assert.deepEqual(s.get('bartek'), { persona: 'bartek', turns: 3, tickets: { 'gil-001': 2 }, asks: { 'gil-001': 1 }, compactions: 0, reasked: 0, capStops: 1, turnsPerTaskStops: 1, costed: 0, costUsd: 0 });
  assert.equal(s.get('kasia').turns, 0);
  assert.deepEqual(s.all().map((r) => r.persona), ['bartek']);
});

test('a question before any compaction is never counted', () => {
  const s = new StatsStore(file());
  assert.equal(s.noteQuestion('bartek', 'gil-001', Q), false);
  assert.equal(s.noteQuestion('bartek', 'gil-001', Q), false);
  assert.equal(s.get('bartek').reasked, 0);
});

test('after a compaction a near-identical question in the same channel counts once; another channel does not', () => {
  const s = new StatsStore(file());
  s.noteQuestion('bartek', 'gil-001', Q);
  s.noteQuestion('bartek', 'gil-002', Q);
  s.compaction('bartek', 'gil-001');
  assert.equal(s.get('bartek').compactions, 1);
  assert.equal(s.noteQuestion('bartek', 'gil-001', 'which test framework do we use for the plugins'), true);
  assert.equal(s.get('bartek').reasked, 1);
  assert.equal(s.noteQuestion('bartek', 'gil-003', Q), false);
  assert.equal(s.noteQuestion('bartek', 'gil-002', Q), false);
  assert.equal(s.noteQuestion('kasia', 'gil-001', Q), false);
  assert.equal(s.get('bartek').reasked, 1);
});

test('history survives a new store and is capped', () => {
  const f = file();
  const a = new StatsStore(f);
  for (let i = 0; i < 60; i++) a.noteQuestion('bartek', 'c', `aa${i}x bb${i}x cc${i}x`);
  a.compaction('bartek', 'c');
  const b = new StatsStore(f);
  assert.equal(b.noteQuestion('bartek', 'c', 'aa59x bb59x cc59x'), true);
  assert.equal(b.noteQuestion('bartek', 'c', 'aa0x bb0x cc0x'), false);
});

test('isReask boundary: just under 0.6 is false, exactly 0.6 is true, short words are ignored', () => {
  assert.equal(isReask(Q, 'Which database do we use for plugins?'), false);   // 4 shared of 7: 0.57
  assert.equal(isReask('alpha beta gamma delta', 'alpha beta gamma omega'), true);   // 3 of 5: 0.6
  assert.equal(isReask('alpha beta gamma', 'alpha is to beta of gamma we do'), true);  // 2-letter words ignored
  assert.equal(isReask('alpha beta', 'alpha beta gamma'), false);   // fewer than 3 words
});

test('a different question after a compaction is not counted', () => {
  const s = new StatsStore(file());
  s.noteQuestion('bartek', 'c', Q);
  s.compaction('bartek', 'c');
  assert.equal(s.noteQuestion('bartek', 'c', 'Where does the nightly build publish its artefacts?'), false);
  assert.equal(s.get('bartek').reasked, 0);
});

test('the pre-compaction history keeps the newest 50 across compactions', () => {
  const s = new StatsStore(file());
  for (let i = 0; i < 60; i++) s.noteQuestion('bartek', 'c', `aa${i}x bb${i}x cc${i}x`);
  s.compaction('bartek', 'c');            // before: 10..59
  for (let i = 0; i < 20; i++) s.noteQuestion('bartek', 'c', `dd${i}x ee${i}x ff${i}x`);
  s.compaction('bartek', 'c');            // before: 70 -> newest 50 = 30..59 and dd0..dd19
  assert.equal(s.noteQuestion('bartek', 'c', 'aa10x bb10x cc10x'), false);
  assert.equal(s.noteQuestion('bartek', 'c', 'aa29x bb29x cc29x'), false);
  assert.equal(s.noteQuestion('bartek', 'c', 'aa30x bb30x cc30x'), true);
  assert.equal(s.noteQuestion('bartek', 'c', 'dd19x ee19x ff19x'), true);
});

test('a corrupt stats file reads as empty, is logged once and kept aside, and recording over it works', (t) => {
  const f = file();
  fs.writeFileSync(f, '{not json');
  const err = t.mock.method(console, 'error', () => {});
  const s = new StatsStore(f);
  assert.deepEqual(s.all(), []);
  assert.equal(s.get('bartek').turns, 0);
  s.turn('bartek');
  assert.equal(s.get('bartek').turns, 1);
  assert.equal(err.mock.callCount(), 1);
  assert.match(String(err.mock.calls[0]!.arguments[0]), /stats\.json/);
  const aside = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('stats.json.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(f), aside[0]!), 'utf8'), '{not json');
});

test('a failed write never throws: mutators are best-effort and log once', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-'));
  fs.writeFileSync(path.join(dir, 'blocker'), 'a file, not a folder');
  const s = new StatsStore(path.join(dir, 'blocker', 'stats.json'));
  const err = t.mock.method(console, 'error', () => {});
  s.turn('bartek', 'GIL-001');
  s.ask('bartek', 'GIL-001');
  s.compaction('bartek', 'gil-001');
  s.capStop('bartek');
  s.turnsPerTaskStop('bartek');
  assert.equal(s.noteQuestion('bartek', 'gil-001', Q), false);
  assert.equal(err.mock.callCount(), 1);
  assert.deepEqual(s.all(), []);
});

test('after a successful write a new failure is logged again', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-'));
  const sub = path.join(dir, 'sub');
  const s = new StatsStore(path.join(sub, 'stats.json'));
  const err = t.mock.method(console, 'error', () => {});
  fs.writeFileSync(sub, 'a file, not a folder');
  s.turn('bartek');
  s.turn('bartek');
  assert.equal(err.mock.callCount(), 1);
  fs.rmSync(sub);
  s.turn('bartek');
  assert.equal(s.get('bartek').turns, 1);
  fs.rmSync(sub, { recursive: true });
  fs.writeFileSync(sub, 'a file, not a folder');
  s.turn('bartek');
  assert.equal(err.mock.callCount(), 2);
});

test('a read error that is not a parse error leaves the file in place and writes nothing', (t) => {
  const f = file();
  const s = new StatsStore(f);
  s.turn('bartek');
  const before = fs.readFileSync(f, 'utf8');
  const err = t.mock.method(console, 'error', () => {});
  const read = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); });
  s.turn('bartek');
  assert.equal(s.get('bartek').turns, 0);
  read.mock.restore();
  assert.equal(err.mock.callCount(), 1);
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.includes('.corrupt-')), []);
  s.turn('bartek');
  assert.equal(s.get('bartek').turns, 2);
});

test('valid JSON that is not an object is moved aside', (t) => {
  const f = file();
  fs.writeFileSync(f, '[1,2]');
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(new StatsStore(f).all(), []);
  assert.equal(fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('stats.json.corrupt-')).length, 1);
});

const at = (y: number, m: number, d: number, h = 10, min = 0): number => new Date(y, m - 1, d, h, min).getTime();
const clock = (t: number) => { const c = { t }; return { c, now: () => c.t }; };

test("a turn, a cost and a stop land on today's daily row and the all-time record", () => {
  const { now } = clock(at(2026, 12, 19));
  const s = new StatsStore(file(), now);
  s.turn('ada');
  s.cost('ada', 0.5, true);
  s.cost('ada', 0.2, false);
  s.capStop('ada');
  const rows = s.daily();
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0]!, costUsd: Math.round(rows[0]!.costUsd * 100) / 100 },
    { persona: 'ada', day: '2026-12-19', turns: 1, costed: 1, costUsd: 0.7, compactions: 0, reasked: 0, capStops: 1, turnsPerTaskStops: 0 });
  assert.equal(s.get('ada').costed, 1);
  assert.equal(Math.round(s.get('ada').costUsd * 100) / 100, 0.7);
});

test('turns either side of local midnight go to two days', () => {
  const { c, now } = clock(at(2026, 12, 19, 23, 59));
  const s = new StatsStore(file(), now);
  s.turn('ada');
  c.t = at(2026, 12, 20, 0, 1);
  s.turn('ada');
  assert.deepEqual(s.daily().map((r) => [r.day, r.turns]), [['2026-12-19', 1], ['2026-12-20', 1]]);
});

test('rows 60 days old are dropped on the next write', () => {
  const { c, now } = clock(at(2026, 10, 3));
  const s = new StatsStore(file(), now);
  s.turn('ada');
  c.t = at(2026, 12, 2);
  s.turn('ada');
  assert.deepEqual(s.daily().map((r) => r.day), ['2026-12-02']);
});

test('a re-ask on a ticket is logged with the ticket key, newest first, five kept, text cut to 200', () => {
  const { now } = clock(at(2026, 12, 19));
  const s = new StatsStore(file(), now);
  const long = `${Q} ${'x'.repeat(300)}`;
  s.noteQuestion('ada', 't1', Q, 'EP-12');
  s.noteQuestion('ada', 't1', long, 'EP-12');
  s.compaction('ada', 't1');
  for (let i = 0; i < 5; i++) assert.equal(s.noteQuestion('ada', 't1', Q, 'EP-12'), true);
  assert.equal(s.noteQuestion('ada', 't1', long, 'EP-13'), true);
  const log = s.reasks('ada');
  assert.equal(log.length, 5);
  assert.equal(log[0]!.ticket, 'EP-13');
  assert.equal(log[0]!.text.length, 200);
  assert.equal(log[1]!.ticket, 'EP-12');
  assert.equal(s.daily()[0]!.reasked, 6);
  assert.deepEqual(s.reasks('kasia'), []);
});

test('a stats file from before daily rows loads and keeps counting', () => {
  const f = file();
  fs.writeFileSync(f, JSON.stringify({ records: [{ persona: 'ada', turns: 4, tickets: {}, asks: {}, compactions: 0, reasked: 0, capStops: 0, turnsPerTaskStops: 0 }], history: [] }));
  const s = new StatsStore(f, clock(at(2026, 12, 19)).now);
  s.turn('ada');
  assert.equal(s.get('ada').turns, 5);
  assert.equal(s.get('ada').costed, 0);
  assert.equal(s.get('ada').costUsd, 0);
  assert.equal(s.daily().length, 1);
});

test('daily rows are kept 60 days, so a 30d window has a previous window to compare with', () => {
  const { c, now } = clock(at(2026, 10, 1));
  const s = new StatsStore(file(), now);
  s.turn('ada');                       // D-59 seen from 2026-11-29
  c.t = at(2026, 11, 29);
  s.turn('ada');
  assert.deepEqual(s.daily().map((r) => r.day), ['2026-10-01', '2026-11-29']);
  c.t = at(2026, 11, 30);
  s.turn('ada');
  assert.deepEqual(s.daily().map((r) => r.day), ['2026-11-29', '2026-11-30']);
});
