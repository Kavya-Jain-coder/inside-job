import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inSlug, withoutEnding } from '../src/text.ts';
import { HOSTILE_LENGTH, withinASecond } from './helpers.ts';

test('only the characters at the end are cut off', () => {
  assert.equal(withoutEnding('1,998.,', /[.,]/), '1,998');
  assert.equal(withoutEnding('...', /[.,]/), '');
  assert.equal(withoutEnding('', /[.,]/), '');
});

test('a slug joins the words of a name with single hyphens', () => {
  assert.equal(inSlug('--parse  the.#name--'), 'parse-the-name');
  assert.equal(inSlug('splitTopLevel'), 'splitTopLevel');
  assert.equal(inSlug('-- --'), '');
  assert.equal(inSlug('x'.repeat(50)).length, 40);
});

test('a slug and a cut of a hostile text are made within a second', () => {
  const hyphens = '-'.repeat(HOSTILE_LENGTH);
  assert.equal(withinASecond(() => inSlug(`${hyphens}a${hyphens}b`)), 'a-b');
  assert.equal(withinASecond(() => inSlug('-a'.repeat(HOSTILE_LENGTH / 2))).length, 40);
  assert.equal(withinASecond(() => withoutEnding(`a${hyphens}`, /-/)), 'a');
  assert.equal(withinASecond(() => withoutEnding(`${hyphens}a`, /-/)).length, HOSTILE_LENGTH + 1);
});
