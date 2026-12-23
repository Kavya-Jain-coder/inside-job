// Alarms by Inside Job. Each test here fails when one planted bug comes back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clip } from '../../src/report/phrases.ts';

test('clip leaves text of exactly the longest length as it is', () => {
  assert.equal(clip('abcde', 5), 'abcde');
});

test('clip cuts longer text to the longest length, the ellipsis included', () => {
  assert.equal(clip('abcdefgh', 5), 'abcd\u2026');
});
