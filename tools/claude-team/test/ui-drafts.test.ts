import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDraft, saveDraft, type DraftStore } from '../ui/src/drafts.ts';

function memory(): DraftStore & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => { items.set(k, v); },
    removeItem: (k) => { items.delete(k); },
  };
}

test('a draft is kept per key and survives switching to another key', () => {
  const store = memory();
  saveDraft(store, 'iv-001:gate', 'What would you check first');
  saveDraft(store, 'iv-001:rule', 'And you?');
  assert.equal(loadDraft(store, 'iv-001:gate'), 'What would you check first');
  assert.equal(loadDraft(store, 'iv-001:rule'), 'And you?');
  assert.equal(loadDraft(store, 'dm-ola'), '');
});

test('an empty draft removes the entry; no key keeps nothing', () => {
  const store = memory();
  saveDraft(store, 'dm-ola', 'hello');
  saveDraft(store, 'dm-ola', '');
  assert.equal(store.items.size, 0);
  saveDraft(store, undefined, 'lost');
  assert.equal(store.items.size, 0);
  assert.equal(loadDraft(store, undefined), '');
});

test('a storage that throws (private mode, quota) never breaks typing', () => {
  const broken: DraftStore = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('quota'); },
    removeItem: () => { throw new Error('denied'); },
  };
  assert.equal(loadDraft(broken, 'dm-ola'), '');
  assert.doesNotThrow(() => saveDraft(broken, 'dm-ola', 'x'));
  assert.equal(loadDraft(undefined, 'dm-ola'), '');
});
