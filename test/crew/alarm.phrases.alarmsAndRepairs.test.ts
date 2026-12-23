// Alarms by Inside Job. Each test here fails when one planted bug comes back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { alarmsAndRepairs } from '../../src/report/phrases.ts';

test('alarmsAndRepairs leaves out alarms only when there are none', () => {
  assert.equal(alarmsAndRepairs({ alarms: 0, repairs: 2 }), '2 repairs');
  assert.equal(alarmsAndRepairs({ alarms: 1, repairs: 2 }), '1 alarm and 2 repairs');
});
