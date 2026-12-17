import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../src/state/settings.ts';

const defaults = { compactAt: 0.8, ticketTurnCap: 60, sweepHours: 24 };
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
  assert.deepEqual(new SettingsStore(f, defaults).get(), { compactAt: 0.8, ticketTurnCap: 120, sweepHours: 0 });
});

test('onChange listeners hear each successful set, not a refused one', () => {
  const s = new SettingsStore(file(), defaults);
  const heard: number[] = [];
  s.onChange((x) => heard.push(x.compactAt));
  s.set('compactAt', 0.7);
  assert.throws(() => s.set('compactAt', 0.99));
  assert.deepEqual(heard, [0.7]);
});
