// Alarms by Inside Job. Each test here fails when one planted bug comes back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listSome } from '../../src/report/phrases.ts';

test('listSome adds no count when exactly all parts fit', () => {
  assert.equal(listSome(['a', 'b'], 2), 'a and b');
});

test('listSome counts a single part that was left out', () => {
  assert.equal(listSome(['a', 'b', 'c'], 2), 'a, b and 1 more');
});

test('listSome keeps the first part when it leaves others out', () => {
  assert.equal(listSome(['a', 'b', 'c', 'd'], 2), 'a, b and 2 more');
});
