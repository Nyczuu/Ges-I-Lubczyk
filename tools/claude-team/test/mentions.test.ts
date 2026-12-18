import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMentions } from '../ui/src/mentions.ts';

const known = (id: string) => id === 'ada' || id === 'tom';

test('a known @id between words becomes a mention part', () => {
  assert.deepEqual(splitMentions('ask @ada about it', known), [{ text: 'ask ' }, { id: 'ada' }, { text: ' about it' }]);
});

test('ids are case-insensitive, lower-cased, and punctuation stays text', () => {
  assert.deepEqual(splitMentions('@Tom, then @ada.', known), [{ id: 'tom' }, { text: ', then ' }, { id: 'ada' }, { text: '.' }]);
});

test('an @ inside a word, an email or an unknown id stays text', () => {
  assert.deepEqual(splitMentions('mail@ada.com', known), [{ text: 'mail@ada.com' }]);
  assert.deepEqual(splitMentions('x@ada', known), [{ text: 'x@ada' }]);
  assert.deepEqual(splitMentions('@adam', known), [{ text: '@adam' }]);
  assert.deepEqual(splitMentions('@ada-x', known), [{ text: '@ada-x' }]);
});

test('empty text has no parts', () => {
  assert.deepEqual(splitMentions('', known), []);
});

test('an open question card renders its text with mentions too', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../ui/src/components/TeamMessage.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /<div class="rule">\{m\.text\}<\/div>/);
  assert.match(src, /<div class="rule">\{author \? <Mentions /);
});
