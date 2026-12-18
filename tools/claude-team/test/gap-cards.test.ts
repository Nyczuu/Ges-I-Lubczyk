import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GapCardStore } from '../src/state/gap-cards.ts';
import { NotFound } from '../src/state/agreements.ts';

const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gap-cards-')), 'gap-cards.json');
const proposal = (gap = 'G-001') => ({
  gap, by: 'hania', channel: 'dm-hania', proposal: 'hire' as const, role: 'Analyst', team: 'analytics', uses: [], why: '0 members',
});
const asides = (f: string) => fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith(`${path.basename(f)}.corrupt-`));

test('add numbers GC- cards, get and list read them back, update sets status and offer group', () => {
  const f = file();
  const s = new GapCardStore(f);
  const a = s.add(proposal());
  const b = s.add(proposal('G-002'));
  assert.deepEqual([a.key, b.key, a.status], ['GC-001', 'GC-002', 'pending']);
  assert.deepEqual(new GapCardStore(f).get(a.id), a);
  assert.deepEqual(s.list().map((c) => c.id), [a.id, b.id]);
  assert.equal(s.update(a.id, { status: 'recruited', offerGroup: 'og1' }).offerGroup, 'og1');
  assert.equal(s.get(a.id)!.status, 'recruited');
  assert.throws(() => s.update('nope', { status: 'dismissed' }), NotFound);
});

test('unparseable content is logged once, moved aside, and reads as empty', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  for (const body of ['{not json', '{"cards":[]}', 'null']) {
    const f = file();
    fs.writeFileSync(f, body);
    const s = new GapCardStore(f);
    assert.deepEqual(s.list(), [], body);
    assert.equal(fs.existsSync(f), false, body);
    assert.equal(asides(f).length, 1, body);
    assert.equal(fs.readFileSync(path.join(path.dirname(f), asides(f)[0]!), 'utf8'), body);
    // Starting empty: a new card is written to a fresh file.
    assert.equal(s.add(proposal()).key, 'GC-001');
    assert.equal(new GapCardStore(f).list().length, 1);
  }
  assert.equal(errors.mock.callCount(), 3);
  assert.match(String(errors.mock.calls[0]!.arguments[0]), /^claude-team: .*gap-cards\.json is unreadable/);
});

test('another read error is logged once, reads as empty, and add and update throw instead of overwriting the file', (t) => {
  const errors = t.mock.method(console, 'error', () => {});
  const f = file();
  // A directory where the file should be: reading it fails with something other than ENOENT.
  fs.mkdirSync(f);
  const s = new GapCardStore(f);
  assert.deepEqual(s.list(), []);
  assert.equal(s.get('x'), undefined);
  assert.throws(() => s.add(proposal()), /could not read .*gap-cards\.json/);
  assert.throws(() => s.update('x', { status: 'dismissed' }), /could not read .*gap-cards\.json/);
  assert.ok(fs.statSync(f).isDirectory());
  assert.deepEqual(asides(f), []);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(String(errors.mock.calls[0]!.arguments[0]), /^claude-team: could not read /);
});
