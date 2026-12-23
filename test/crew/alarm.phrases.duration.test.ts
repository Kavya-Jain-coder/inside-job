// Alarms by Inside Job. Each test here fails when one planted bug comes back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { duration } from '../../src/report/phrases.ts';

test('exactly one minute is written as 1 min, not as under a minute', () => {
  assert.equal(duration(60_000), '1 min');
});

test('less than a minute is written as under a minute, not as 0 min', () => {
  assert.equal(duration(59_999), 'under a minute');
  assert.equal(duration(0), 'under a minute');
});
