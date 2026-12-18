import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GapStore, localDay } from '../src/state/gaps.ts';
import type { DetectedGap } from '../src/types.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gaps-')), 'gaps.json');
const gap = (measure = 0, over: Partial<DetectedGap> = {}): DetectedGap =>
  ({ key: 'empty-team:analytics', kind: 'empty-team', measure, detail: `d${measure}`, wakes: true, team: 'analytics', ...over });

test('first sight is new, then not', () => {
  const s = new GapStore(file());
  const first = s.reconcile([gap()], 1);
  assert.deepEqual(first.map((g) => [g.id, g.status]), [['G-001', 'open']]);
  assert.deepEqual(s.reconcile([gap()], 2), []);
  assert.equal(s.current().length, 1);
  assert.equal(s.get('G-001')!.key, 'empty-team:analytics');
});

test('a key that disappears resolves, and reappears as new with the same id', () => {
  const s = new GapStore(file());
  s.reconcile([gap()], 1);
  s.markOffered(['G-001']);
  s.reconcile([], 2);
  assert.equal(s.get('G-001')!.status, 'resolved');
  assert.deepEqual(s.current(), []);
  const back = s.reconcile([gap()], 3);
  assert.deepEqual(back.map((g) => g.id), ['G-001']);
  assert.equal(s.get('G-001')!.status, 'open');
  assert.equal(s.get('G-001')!.offers, 0);
});

test('dismissed stays dismissed until its measure rises', () => {
  const s = new GapStore(file());
  s.reconcile([gap(3)], 1);
  s.dismiss('G-001', 'not now', 5);
  const d = s.get('G-001')!;
  assert.equal(d.status, 'dismissed');
  assert.equal(d.dismissedMeasure, 3);
  assert.equal(d.reason, 'not now');
  assert.deepEqual(s.reconcile([gap(3)], 6), []);
  assert.deepEqual(s.reconcile([gap(2)], 7), []);
  assert.equal(s.get('G-001')!.status, 'dismissed');
  const rose = s.reconcile([gap(4)], 8);
  assert.deepEqual(rose.map((g) => g.id), ['G-001']);
  assert.equal(s.get('G-001')!.status, 'open');

  const e = new GapStore(file());
  e.reconcile([gap(0)], 1);
  e.dismiss('G-001');
  assert.deepEqual(e.reconcile([gap(0)], 2), []);
  assert.deepEqual(e.reconcile([gap(0)], 3), []);
  assert.equal(e.get('G-001')!.status, 'dismissed');
});

test('proposed is not re-offered', () => {
  const s = new GapStore(file());
  s.reconcile([gap(3)], 1);
  s.propose('G-001', 'card-1');
  assert.deepEqual(s.reconcile([gap(5)], 2), []);
  const g = s.get('G-001')!;
  assert.equal(g.status, 'proposed');
  assert.equal(g.cardId, 'card-1');
  assert.equal(g.measure, 5);
  assert.equal(g.detail, 'd5');
  assert.deepEqual(s.toOffer(), []);
});

test('offers cap', () => {
  const s = new GapStore(file());
  s.reconcile([gap(3)], 1);
  assert.equal(s.toOffer().length, 1);
  s.markOffered(['G-001']);
  assert.equal(s.toOffer().length, 1);
  s.markOffered(['G-001']);
  assert.deepEqual(s.toOffer(), []);
  s.reconcile([gap(4)], 2);
  assert.equal(s.get('G-001')!.offers, 0);
  assert.equal(s.toOffer().length, 1);
});

test('a gap that does not wake is never offered', () => {
  const s = new GapStore(file());
  s.reconcile([gap(1, { wakes: false })], 1);
  assert.deepEqual(s.toOffer(), []);
});

test('ids are sequential and survive a reload', () => {
  const f = file();
  const s = new GapStore(f);
  s.reconcile([gap(), gap(1, { key: 'single:bartek', kind: 'single' })], 1);
  const again = new GapStore(f);
  assert.deepEqual(again.current().map((g) => g.id), ['G-001', 'G-002']);
  again.reconcile([gap(), gap(1, { key: 'single:bartek', kind: 'single' }), gap(1, { key: 'no-lead:x', kind: 'no-lead' })], 2);
  assert.equal(again.get('G-003')!.key, 'no-lead:x');
});

test('turn counter persists', () => {
  const f = file();
  const s = new GapStore(f);
  s.noteTurn('2026-12-18');
  s.noteTurn('2026-12-18');
  const again = new GapStore(f);
  assert.equal(again.turnsOn('2026-12-18'), 2);
  assert.equal(again.turnsOn('2026-12-19'), 0);
  again.noteTurn('2026-12-19');
  assert.equal(again.turnsOn('2026-12-19'), 1);
  assert.equal(again.turnsOn('2026-12-18'), 0);
});

test('localDay is YYYY-MM-DD in local time', () => {
  const d = new Date(2026, 0, 5, 23, 59);
  assert.equal(localDay(d.getTime()), '2026-01-05');
});

test('invalid JSON is moved aside and reads as empty', (t) => {
  const f = file();
  fs.writeFileSync(f, '{not json');
  const err = t.mock.method(console, 'error', () => {});
  const s = new GapStore(f);
  assert.deepEqual(s.current(), []);
  assert.equal(s.turnsOn('2026-12-18'), 0);
  s.reconcile([gap()], 1);
  assert.equal(s.get('G-001')!.status, 'open');
  assert.equal(err.mock.callCount(), 1);
  const aside = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('gaps.json.corrupt-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(path.dirname(f), aside[0]!), 'utf8'), '{not json');
});

test('a read error other than not-found makes writes no-ops', (t) => {
  const f = file();
  const s = new GapStore(f);
  s.reconcile([gap()], 1);
  const before = fs.readFileSync(f, 'utf8');
  const err = t.mock.method(console, 'error', () => {});
  const read = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); });
  s.noteTurn('2026-12-18');
  s.reconcile([], 2);
  assert.deepEqual(s.current(), []);
  read.mock.restore();
  assert.equal(err.mock.callCount(), 1);
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.includes('.corrupt-')), []);
  s.noteTurn('2026-12-18');
  assert.equal(s.turnsOn('2026-12-18'), 1);
});

test('all lists every record, resolved ones included, in key order', () => {
  const s = new GapStore(file());
  s.reconcile([gap(0, { key: 'b-key' }), gap(0, { key: 'A-key' }), gap(0, { key: 'c-key' })], 1);
  s.reconcile([gap(0, { key: 'b-key' }), gap(0, { key: 'A-key' })], 2);
  assert.deepEqual(s.all().map((g) => [g.key, g.status]), [['A-key', 'open'], ['b-key', 'open'], ['c-key', 'resolved']]);
  assert.deepEqual(s.current().map((g) => g.key), ['A-key', 'b-key']);
});

test('dismiss reports whether it was recorded', (t) => {
  t.mock.method(console, 'error', () => {});
  const f = file();
  const s = new GapStore(f);
  s.reconcile([gap(2)], 1);
  assert.equal(s.dismiss('G-001', 'later'), true);
  fs.rmSync(f);
  fs.mkdirSync(f); // unreadable as a file: nothing can be written
  assert.equal(s.dismiss('G-001'), false);
});

test('a proposed gap whose card was decided reopens once its measure rises above the one it settled at', () => {
  const s = new GapStore(file());
  s.reconcile([gap(3)], 1);
  s.propose('G-001', 'card-1');
  assert.equal(s.settle('G-001'), true);
  assert.equal(s.get('G-001')!.settledMeasure, 3);
  assert.deepEqual(s.reconcile([gap(3)], 2), []);
  assert.deepEqual(s.reconcile([gap(2)], 3), []);
  assert.deepEqual(s.reconcile([gap(3)], 4), []);
  assert.equal(s.get('G-001')!.status, 'proposed');
  assert.deepEqual(s.toOffer(), []);
  const rose = s.reconcile([gap(4)], 5);
  assert.deepEqual(rose.map((g) => g.id), ['G-001']);
  const g = s.get('G-001')!;
  assert.deepEqual([g.status, g.offers, g.cardId, g.settledMeasure], ['open', 0, undefined, undefined]);
  assert.equal(s.toOffer().length, 1);
});

test('a new card for a settled gap holds it again until that card is decided', () => {
  const s = new GapStore(file());
  s.reconcile([gap(3)], 1);
  s.propose('G-001', 'card-1');
  s.settle('G-001');
  s.propose('G-001', 'card-2');
  assert.equal(s.get('G-001')!.settledMeasure, undefined);
  assert.deepEqual(s.reconcile([gap(5)], 2), []);
  assert.equal(s.get('G-001')!.status, 'proposed');
  assert.equal(s.get('G-001')!.cardId, 'card-2');
});

test('a turn counter that is not a whole number reads as none, and records that are not records are dropped', (t) => {
  t.mock.method(console, 'error', () => {});
  const f = file();
  const record = { id: 'G-001', key: 'empty-team:analytics', kind: 'empty-team', measure: 0, detail: 'd0', wakes: true, firstSeen: '', status: 'open', offers: 0 };
  for (const count of ['x', -1, 1.5, null]) {
    fs.writeFileSync(f, JSON.stringify({ records: [null, 5, 'G-009', { id: 'G-002' }, { key: 'k' }, record], turns: { day: '2026-12-18', count }, next: 3 }));
    const s = new GapStore(f);
    assert.equal(s.turnsOn('2026-12-18'), 0, String(count));
    assert.deepEqual(s.all().map((r) => r.id), ['G-001'], String(count));
    s.noteTurn('2026-12-18');
    assert.equal(s.turnsOn('2026-12-18'), 1, String(count));
  }
  fs.writeFileSync(f, JSON.stringify({ records: [], turns: { day: 7, count: 1 }, next: 1 }));
  assert.equal(new GapStore(f).turnsOn('2026-12-18'), 0);
});
