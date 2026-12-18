import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore, overrideNotes, watchSettings } from '../src/state/settings.ts';
import type { TeamEvent } from '../src/types.ts';

const defaults = { compactAt: 0.8, ticketTurnCap: 60, sweepHours: 24, gapTurnsPerDay: 3 };
const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'set-')), 'settings.json');

test('defaults apply when there is no file', () => {
  assert.deepEqual(new SettingsStore(file(), defaults).get(), defaults);
});

test('out-of-range and non-numeric values throw and change nothing', () => {
  const s = new SettingsStore(file(), defaults);
  assert.throws(() => s.set('compactAt', 0.95));
  assert.throws(() => s.set('compactAt', 0.4));
  assert.throws(() => s.set('ticketTurnCap', 9));
  assert.throws(() => s.set('ticketTurnCap', 501));
  assert.throws(() => s.set('ticketTurnCap', 60.5));
  assert.throws(() => s.set('sweepHours', -1));
  assert.throws(() => s.set('sweepHours', 169));
  assert.throws(() => s.set('sweepHours', Number.NaN));
  assert.throws(() => s.set('nope' as 'compactAt', 1));
  assert.deepEqual(s.get(), defaults);
});

test('set persists, returns the new settings, and a new store sees it', () => {
  const f = file();
  const s = new SettingsStore(f, defaults);
  assert.deepEqual(s.set('ticketTurnCap', 120), { ...defaults, ticketTurnCap: 120 });
  s.set('sweepHours', 0);
  assert.deepEqual(new SettingsStore(f, defaults).get(), { compactAt: 0.8, ticketTurnCap: 120, sweepHours: 0, gapTurnsPerDay: 3 });
});

test('onChange listeners hear each successful set, not a refused one', () => {
  const s = new SettingsStore(file(), defaults);
  const heard: number[] = [];
  s.onChange((x) => heard.push(x.compactAt));
  s.set('compactAt', 0.7);
  assert.throws(() => s.set('compactAt', 0.99));
  assert.deepEqual(heard, [0.7]);
});

test('an unchanged value writes nothing and notifies nobody', () => {
  const f = file();
  const s = new SettingsStore(f, defaults);
  let n = 0;
  s.onChange(() => n++);
  assert.deepEqual(s.set('compactAt', 0.8), defaults);
  assert.equal(fs.existsSync(f), false);
  assert.equal(n, 0);
  s.set('compactAt', 0.7);
  s.set('compactAt', 0.7);
  assert.equal(n, 1);
});

test('a bad settings file yields the defaults instead of crashing', (t) => {
  t.mock.method(console, 'error', () => {});
  for (const body of ['{not json', '{"compactAt":5}', '[1,2]', 'null', '"x"', '{"compactAt":"0.7","bogus":1}']) {
    const f = file();
    fs.writeFileSync(f, body);
    assert.deepEqual(new SettingsStore(f, defaults).get(), defaults, body);
  }
  const f = file();
  fs.writeFileSync(f, '{"compactAt":5,"ticketTurnCap":99}');
  assert.deepEqual(new SettingsStore(f, defaults).get(), { ...defaults, ticketTurnCap: 99 });
});

test('inherited names are not settings keys', () => {
  const s = new SettingsStore(file(), defaults);
  assert.throws(() => s.set('toString' as 'compactAt', 1), /unknown setting/);
});

test('a throwing listener neither fails set nor stops the others', () => {
  const s = new SettingsStore(file(), defaults);
  let heard = 0;
  s.onChange(() => { throw new Error('boom'); });
  s.onChange(() => heard++);
  assert.equal(s.set('compactAt', 0.7).compactAt, 0.7);
  assert.equal(heard, 1);
  assert.equal(s.get().compactAt, 0.7);
});

test('watchSettings starts the sweep at sweepHours, restarts it only when sweepHours changes, and emits each change', () => {
  const s = new SettingsStore(file(), defaults);
  const started: number[] = [];
  const stopped: number[] = [];
  const events: TeamEvent[] = [];
  const stop = watchSettings(s, {
    emit: (e) => events.push(e),
    startSweep: (h) => { started.push(h); return () => stopped.push(h); },
  });
  assert.deepEqual(started, [24]);
  s.set('compactAt', 0.7);
  assert.deepEqual(started, [24]);
  assert.deepEqual(stopped, []);
  s.set('sweepHours', 6);
  assert.deepEqual(started, [24, 6]);
  assert.deepEqual(stopped, [24]);
  s.set('sweepHours', 6);
  assert.deepEqual(started, [24, 6]);
  assert.deepEqual(events, [
    { type: 'settings', settings: { ...defaults, compactAt: 0.7 } },
    { type: 'settings', settings: { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 6, gapTurnsPerDay: 3 } },
  ]);
  stop();
  assert.deepEqual(stopped, [24, 6]);
});

test('defaults() returns the defaults, not the stored values', () => {
  const s = new SettingsStore(file(), defaults);
  s.set('ticketTurnCap', 99);
  assert.deepEqual(s.defaults(), defaults);
});

test('only keys explicitly set are persisted; the others keep following the defaults', () => {
  const f = file();
  new SettingsStore(f, defaults).set('compactAt', 0.6);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { compactAt: 0.6 });
  const other = { compactAt: 0.7, ticketTurnCap: 90, sweepHours: 3, gapTurnsPerDay: 5 };
  assert.deepEqual(new SettingsStore(f, other).get(), { compactAt: 0.6, ticketTurnCap: 90, sweepHours: 3, gapTurnsPerDay: 5 });
});

test('watchSettings: sweepHours going to 0 stops the sweep and starts nothing; a sweep off at start starts nothing', () => {
  const s = new SettingsStore(file(), defaults);
  const started: number[] = [];
  const stopped: number[] = [];
  watchSettings(s, { emit: () => {}, startSweep: (h) => { started.push(h); return () => stopped.push(h); } });
  s.set('sweepHours', 0);
  assert.deepEqual(started, [24]);
  assert.deepEqual(stopped, [24]);
  const off = new SettingsStore(file(), { ...defaults, sweepHours: 0 });
  const offStarted: number[] = [];
  watchSettings(off, { emit: () => {}, startSweep: (h) => { offStarted.push(h); return () => {}; } });
  assert.deepEqual(offStarted, []);
});

test('watchSettings emits before restarting, and a failed restart is logged, not thrown', () => {
  const s = new SettingsStore(file(), defaults);
  const order: string[] = [];
  const logged: string[] = [];
  watchSettings(s, {
    emit: () => order.push('emit'),
    startSweep: (h) => { order.push(`start ${h}`); if (h === 6) throw new Error('boom'); return () => order.push(`stop ${h}`); },
    log: (x) => logged.push(x),
  });
  s.set('sweepHours', 6);
  assert.deepEqual(order, ['start 24', 'emit', 'stop 24', 'start 6']);
  assert.deepEqual(logged, ['could not restart the scout sweep: boom']);
});

const eperm = (): never => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };

test('set refuses when the file cannot be read, and leaves it unchanged', (t) => {
  const f = file();
  fs.writeFileSync(f, '{"ticketTurnCap":99}');
  const s = new SettingsStore(f, defaults);
  t.mock.method(console, 'error', () => {});
  const read = t.mock.method(fs, 'readFileSync', eperm);
  let heard = 0;
  s.onChange(() => heard++);
  assert.throws(() => s.set('compactAt', 0.6), /EPERM/);
  read.mock.restore();
  assert.equal(fs.readFileSync(f, 'utf8'), '{"ticketTurnCap":99}');
  assert.equal(heard, 0);
});

test('set moves a corrupt file aside with a log line, then writes', (t) => {
  for (const body of ['{not json', '[1,2]', 'null']) {
    const f = file();
    fs.writeFileSync(f, body);
    const err = t.mock.method(console, 'error', () => {});
    new SettingsStore(f, defaults).set('compactAt', 0.6);
    assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')), { compactAt: 0.6 }, body);
    const aside = fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith('settings.json.corrupt-'));
    assert.equal(aside.length, 1, body);
    assert.equal(fs.readFileSync(path.join(path.dirname(f), aside[0]!), 'utf8'), body);
    assert.ok(err.mock.calls.some((c) => /settings\.json/.test(String(c.arguments[0])) && /moved aside/.test(String(c.arguments[0]))), body);
    err.mock.restore();
  }
});

test('get falls back to the defaults on a read or parse failure, logging once, and never throws', (t) => {
  const f = file();
  fs.writeFileSync(f, '{not json');
  const s = new SettingsStore(f, defaults);
  const err = t.mock.method(console, 'error', () => {});
  assert.deepEqual(s.get(), defaults);
  assert.deepEqual(s.get(), defaults);
  assert.equal(err.mock.callCount(), 1);
  assert.match(String(err.mock.calls[0]!.arguments[0]), /settings\.json/);
  // A good read re-arms the log; a later read error logs again.
  fs.writeFileSync(f, '{"compactAt":0.6}');
  assert.equal(s.get().compactAt, 0.6);
  const read = t.mock.method(fs, 'readFileSync', eperm);
  assert.deepEqual(s.get(), defaults);
  assert.deepEqual(s.get(), defaults);
  read.mock.restore();
  assert.equal(err.mock.callCount(), 2);
  // A missing file is not a failure.
  const quiet = new SettingsStore(file(), defaults);
  assert.deepEqual(quiet.get(), defaults);
  assert.equal(err.mock.callCount(), 2);
});

test('overrideNotes names each persisted value that differs from its flag', () => {
  const f = file();
  fs.writeFileSync(f, '{"compactAt":0.8,"ticketTurnCap":120,"sweepHours":24,"gapTurnsPerDay":1}');
  assert.deepEqual(overrideNotes(new SettingsStore(f, { compactAt: 0.7, ticketTurnCap: 60, sweepHours: 24, gapTurnsPerDay: 3 })), [
    'settings.json overrides --compact-at (0.8 instead of 0.7)',
    'settings.json overrides --ticket-turn-cap (120 instead of 60)',
    'settings.json overrides --gap-turns-per-day (1 instead of 3)',
  ]);
  assert.deepEqual(overrideNotes(new SettingsStore(file(), defaults)), []);
});

test('gapTurnsPerDay: an integer 0-20 that defaults from its flag', () => {
  const s = new SettingsStore(file(), defaults);
  assert.equal(s.get().gapTurnsPerDay, 3);
  assert.equal(s.set('gapTurnsPerDay', 0).gapTurnsPerDay, 0);
  assert.equal(s.set('gapTurnsPerDay', 20).gapTurnsPerDay, 20);
  assert.throws(() => s.set('gapTurnsPerDay', 21), /gapTurnsPerDay must be an integer between 0 and 20/);
  assert.throws(() => s.set('gapTurnsPerDay', 1.5));
  assert.throws(() => s.set('gapTurnsPerDay', -1));
  assert.equal(s.get().gapTurnsPerDay, 20);
  assert.equal(new SettingsStore(file(), { ...defaults, gapTurnsPerDay: 7 }).get().gapTurnsPerDay, 7);
});
