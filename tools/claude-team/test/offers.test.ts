import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OfferStore } from '../src/state/offers.ts';
import { AlreadyDecided, NotFound } from '../src/state/agreements.ts';
import type { Candidate } from '../src/types.ts';

const store = () => new OfferStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'offers-')), 'offers.json'));
const group = (by: string, channel: string) => ({ by, channel, request: 'hire a QA', candidates: [] as Candidate[] });

test('offer store supersedes the previous pending group from the same HR channel', () => {
  const s = store();
  const a = s.create(group('hania', 'dm-hania'));
  const other = s.create(group('hela', 'dm-hela'));
  assert.equal(a.status, 'pending');
  assert.ok(a.id && a.at);
  const b = s.create(group('hania', 'dm-hania'));
  assert.equal(s.get(a.id)!.status, 'superseded');
  assert.equal(s.get(b.id)!.status, 'pending');
  assert.equal(s.get(other.id)!.status, 'pending');
  assert.deepEqual(s.pending().map((g) => g.id).sort(), [b.id, other.id].sort());
});

test('offer store decides a pending group once', () => {
  const s = store();
  const a = s.create(group('hania', 'dm-hania'));
  const done = s.decide(a.id, 'hired', 'qa-two');
  assert.equal(done.status, 'hired');
  assert.equal(done.hired, 'qa-two');
  assert.throws(() => s.decide(a.id, 'discarded'), AlreadyDecided);
  assert.throws(() => s.decide('nope', 'discarded'), NotFound);
  assert.equal(s.get('nope'), undefined);
});

test('offer store reopens only a hired group', () => {
  const s = store();
  const a = s.create(group('hania', 'dm-hania'));
  assert.throws(() => s.reopen(a.id), AlreadyDecided);
  s.decide(a.id, 'hired', 'qa-two');
  const back = s.reopen(a.id);
  assert.equal(back.status, 'pending');
  assert.equal(back.hired, undefined);
  assert.equal(s.get(a.id)!.hired, undefined);
  assert.throws(() => s.reopen('nope'), NotFound);
});
