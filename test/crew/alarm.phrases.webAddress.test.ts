// Alarms by Inside Job. Each test here fails when one planted bug comes back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { webAddress } from '../../src/report/phrases.ts';

test('webAddress gives no link for text that is not an address', () => {
  assert.equal(webAddress('not an address'), null);
});
