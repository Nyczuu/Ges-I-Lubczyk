import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repoId } from '../src/state/paths.ts';
import { ChannelLog } from '../src/state/channels.ts';
import { readJson, writeJsonAtomic, writeTextAtomic } from '../src/state/atomic.ts';
import { NoteStore } from '../src/state/notes.ts';
import { SessionMap } from '../src/state/sessions.ts';
import { AgreementStore, NotFound, AlreadyDecided } from '../src/state/agreements.ts';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'claude-team-'));

test('repoId is stable and path-based', () => {
  const a = path.join(os.tmpdir(), 'proj-a');
  const b = path.join(os.tmpdir(), 'proj-b');
  assert.equal(repoId(a), repoId(a));
  assert.notEqual(repoId(a), repoId(b));
  assert.ok(repoId(a).startsWith('proj-a-'));
  assert.match(repoId(a), /^proj-a-[0-9a-f]{12}$/);
});

test('channel log round-trips in order', () => {
  const dir = tmp();
  const log = new ChannelLog(dir);
  for (const text of ['one', 'two', 'three']) {
    log.append({ channel: 'general', author: 'you', kind: 'text', text });
  }
  const got = log.list('general');
  assert.deepEqual(got.map((m) => m.text), ['one', 'two', 'three']);
  assert.ok(got[0].id && got[0].at);
  assert.deepEqual(new ChannelLog(dir).list('general'), got);
  assert.deepEqual(log.list('empty'), []);
});

test('SessionMap.copy carries session id and started', () => {
  const file = path.join(tmp(), 'sessions.json');
  const map = new SessionMap(file);
  const from = map.get('qa-two', 'iv-001');
  map.markStarted('qa-two', 'iv-001');
  map.copy({ persona: 'qa-two', channel: 'iv-001' }, { persona: 'qa-two', channel: 'dm-qa-two' });
  assert.deepEqual(new SessionMap(file).get('qa-two', 'dm-qa-two'), { sessionId: from.sessionId, started: true });
});

test('SessionMap.copy of a missing entry does nothing', () => {
  const file = path.join(tmp(), 'sessions.json');
  const map = new SessionMap(file);
  map.copy({ persona: 'qa-two', channel: 'iv-001' }, { persona: 'qa-two', channel: 'dm-qa-two' });
  assert.equal(fs.existsSync(file), false);
});

test('session map persists across instances', () => {
  const file = path.join(tmp(), 'sessions.json');
  const s1 = new SessionMap(file).get('bartek', 'dm-bartek');
  assert.equal(s1.started, false);
  const map = new SessionMap(file);
  map.markStarted('bartek', 'dm-bartek');
  const s2 = new SessionMap(file).get('bartek', 'dm-bartek');
  assert.equal(s2.sessionId, s1.sessionId);
  assert.equal(s2.started, true);
});

test('decide is idempotent-safe', () => {
  const dir = tmp();
  const store = new AgreementStore(dir);
  const a = store.propose({ persona: 'bartek', rule: 'r', why: 'w', withWhom: 'you', channel: 'dm-bartek' });
  assert.equal(a.status, 'pending');
  assert.equal(store.pending().length, 1);
  assert.equal(store.decide(a.id, 'accepted').status, 'accepted');
  assert.throws(() => store.decide(a.id, 'rejected'), AlreadyDecided);
  assert.throws(() => store.decide('nope', 'accepted'), { name: 'NotFound', message: 'not found: nope' });
  assert.throws(() => store.decide('nope', 'accepted'), NotFound);
  assert.equal(new AgreementStore(dir).accepted('bartek').length, 1);
  assert.equal(store.pending().length, 0);
  assert.deepEqual(store.accepted('nobody'), []);
});

test('channel log skips a torn trailing line and warns once', () => {
  const dir = tmp();
  const log = new ChannelLog(dir);
  log.append({ channel: 'general', author: 'you', kind: 'text', text: 'one' });
  fs.appendFileSync(path.join(dir, 'general.jsonl'), '{"id":"x","text":"tru');
  const warnings: string[] = [];
  const orig = console.warn;
  console.warn = (m: string) => { warnings.push(m); };
  try {
    assert.deepEqual(log.list('general').map((m) => m.text), ['one']);
  } finally {
    console.warn = orig;
  }
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /general\.jsonl/);
});

test('readJson names the file when its JSON is invalid', () => {
  const file = path.join(tmp(), 'sessions.json');
  fs.writeFileSync(file, '{"a":');
  assert.throws(() => readJson(file, {}), /^Error: sessions\.json: invalid JSON: /);
});

test('an unreadable notes file counts as empty and warns', () => {
  const file = path.join(tmp(), 'notes.json');
  fs.writeFileSync(file, 'not json');
  const store = new NoteStore(file);
  const orig = console.warn;
  let warned = 0;
  console.warn = () => { warned++; };
  try {
    assert.deepEqual(store.take('k'), []);
    store.add('k', 'line');
    assert.deepEqual(store.take('k'), ['line']);
  } finally {
    console.warn = orig;
  }
  assert.ok(warned >= 1);
});

const errno = (code: string) => Object.assign(new Error(`${code}: rename`), { code });

test('writeJsonAtomic retries a rename Windows refuses while another process holds the file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'x.json');
  const waits: number[] = [];
  let refusals = 0;
  const rename = (from: string, to: string) => {
    if (refusals < 3) { refusals++; throw errno(['EPERM', 'EACCES', 'EBUSY'][refusals - 1]!); }
    fs.renameSync(from, to);
  };
  writeJsonAtomic(file, { a: 1 }, { rename, wait: (ms) => waits.push(ms) });
  assert.deepEqual(readJson(file, null), { a: 1 });
  assert.equal(waits.length, 3);
  assert.deepEqual(fs.readdirSync(dir), ['x.json']);
});

test('writeJsonAtomic gives up after its retries, and rethrows anything else at once, leaving no tmp file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atomic-'));
  const file = path.join(dir, 'x.json');
  let tries = 0;
  assert.throws(() => writeJsonAtomic(file, 1, { rename: () => { tries++; throw errno('EPERM'); }, wait: () => {} }), /EPERM/);
  assert.ok(tries > 1);
  tries = 0;
  assert.throws(() => writeJsonAtomic(file, 1, { rename: () => { tries++; throw errno('ENOSPC'); }, wait: () => {} }), /ENOSPC/);
  assert.equal(tries, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('addAccepted lands in accepted(persona); retire takes it out and records who', () => {
  const store = new AgreementStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')));
  const a = store.addAccepted({ persona: 'bartek', rule: 'r', why: 'w', withWhom: 'marta', channel: 'dm-marta' });
  assert.equal(a.status, 'accepted');
  assert.deepEqual(store.accepted('bartek').map((x) => x.id), [a.id]);
  const gone = store.retire('bartek', a.id, 'MC-001', 'retired');
  assert.deepEqual([gone.status, gone.retiredBy], ['retired', 'MC-001']);
  assert.deepEqual(store.accepted('bartek'), []);
  assert.throws(() => store.retire('bartek', a.id, 'MC-002', 'promoted'), AlreadyDecided);
});

test('retire refuses a pending agreement and an unknown id', () => {
  const store = new AgreementStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')));
  const p = store.propose({ persona: 'bartek', rule: 'r', why: 'w', withWhom: 'you', channel: 'c' });
  assert.throws(() => store.retire('bartek', p.id, 'promote', 'promoted'), AlreadyDecided);
  assert.throws(() => store.retire('bartek', 'nope', 'promote', 'promoted'), NotFound);
  assert.deepEqual(store.pending().map((x) => x.id), [p.id]);
});

test('merge appends the merged agreement and retires the old ones in one write', (t) => {
  const store = new AgreementStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')));
  const a = store.addAccepted({ persona: 'bartek', rule: 'A', why: 'w', withWhom: 'you', channel: 'c' });
  const b = store.addAccepted({ persona: 'bartek', rule: 'B', why: 'w', withWhom: 'you', channel: 'c' });
  const keep = store.addAccepted({ persona: 'bartek', rule: 'K', why: 'w', withWhom: 'you', channel: 'c' });
  const rename = t.mock.method(fs, 'renameSync');
  const { merged, retired } = store.merge('bartek', [a.id, b.id], { rule: 'AB', why: 'both', withWhom: 'you', channel: 'dm-marta' }, 'card-1');
  assert.equal(rename.mock.callCount(), 1);
  assert.deepEqual([merged.rule, merged.why, merged.status, merged.withWhom, merged.channel, merged.persona], ['AB', 'both', 'accepted', 'you', 'dm-marta', 'bartek']);
  assert.deepEqual(retired.map((x) => [x.id, x.status, x.retiredBy]), [[a.id, 'retired', 'card-1'], [b.id, 'retired', 'card-1']]);
  assert.deepEqual(store.accepted('bartek').map((x) => x.rule), ['K', 'AB']);
  assert.equal(store.all('bartek').find((x) => x.id === keep.id)!.status, 'accepted');
});

test('merge refuses an id that is no longer accepted with Conflict and writes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
  const store = new AgreementStore(dir);
  const a = store.addAccepted({ persona: 'bartek', rule: 'A', why: 'w', withWhom: 'you', channel: 'c' });
  const b = store.addAccepted({ persona: 'bartek', rule: 'B', why: 'w', withWhom: 'you', channel: 'c' });
  store.retire('bartek', b.id, 'x', 'retired');
  const before = fs.readFileSync(path.join(dir, 'bartek', 'agreements.json'), 'utf8');
  assert.throws(() => store.merge('bartek', [a.id, b.id], { rule: 'AB', why: 'w', withWhom: 'you', channel: 'c' }, 'card'),
    (e) => e instanceof Error && e.name === 'Conflict' && e.message === `agreement ${b.id} changed; ask for a new card`);
  assert.throws(() => store.merge('bartek', [a.id, 'nope'], { rule: 'AB', why: 'w', withWhom: 'you', channel: 'c' }, 'card'), /agreement nope changed/);
  assert.equal(fs.readFileSync(path.join(dir, 'bartek', 'agreements.json'), 'utf8'), before);
});

test('restore puts a promoted agreement back to accepted and clears retiredBy', () => {
  const store = new AgreementStore(fs.mkdtempSync(path.join(os.tmpdir(), 'mem-')));
  const a = store.addAccepted({ persona: 'bartek', rule: 'r', why: 'w', withWhom: 'you', channel: 'c' });
  store.retire('bartek', a.id, 'promote', 'promoted');
  const back = store.restore('bartek', a.id);
  assert.equal(back.status, 'accepted');
  assert.equal(Object.hasOwn(back, 'retiredBy'), false);
  assert.deepEqual(store.accepted('bartek').map((x) => x.id), [a.id]);
  assert.throws(() => store.restore('bartek', 'nope'), NotFound);
});

test('writeTextAtomic removes the temp file when the write itself fails', (t) => {
  const dir = tmp();
  const file = path.join(dir, 'x.json');
  const real = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (f: fs.PathOrFileDescriptor, data: string) => {
    real(f, data.slice(0, 2));
    throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
  });
  assert.throws(() => writeTextAtomic(file, 'hello'), /ENOSPC/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
