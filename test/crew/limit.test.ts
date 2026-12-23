import assert from 'node:assert/strict';
import type { LedgerEvent } from '../../src/ledger.ts';
import { dataOf, inShort, isIdle, ofKind, pageOf, test, workShift, workUntilKilled } from './shift-tools.ts';
import { buildTown } from './town.ts';
import type { OpenIssue } from './town.ts';

const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };

const keepsWatch = (event: LedgerEvent): boolean =>
  event.kind === 'watching' && dataOf(event)['why'] === 'the spending limit lets no new job begin';

test('a night that reaches its limit after the second job, and is killed right then, begins no third one', async (t) => {
  const town = await buildTown(t, { openIssues: [NAMING], costUsd: 0.1 }, { more: true });
  const flags = ['--max-cost', '0.20'];
  // The renovation is the second job.
  await workUntilKilled(t, town, 'renovated', {}, flags);
  const { code, events, jobs, boots, facts } = await workShift(town, keepsWatch, {}, flags);
  assert.deepEqual([code, boots.length], [0, 2]);
  assert.deepEqual(inShort(jobs, events), ['wire isSmall in lib/rules.js: merged', 'renovate isSmall in lib/rules.js: merged']);
  assert.equal(town.launches().length, 2);

  const [limit, ...others] = ofKind(events, 'spending-limit');
  assert.deepEqual(others, []);
  const why = 'the night has cost $0.20, and its limit is $0.20';
  assert.deepEqual(dataOf(limit), { maxCostUsd: 0.2, costUsd: 0.2, why, jobsLeft: 2 });
  assert.equal(limit?.message, `takes no new job: ${why}; 2 jobs left`);
  assert.deepEqual(facts.sessions.costUsd, { known: true, value: 0.2 });

  assert.ok(facts.lastLook !== null && 'at' in facts.lastLook, 'the last look costs nothing');
  assert.ok(!events.some((event) => dataOf(event)['opinion'] === 2), 'nobody is asked for a second opinion');
});

test('a job that goes past the limit is finished, and the next one does not begin', async (t) => {
  const town = await buildTown(t, { locksmith: ['lazy', 'good'], costUsd: 0.5 });
  const { events, jobs } = await workShift(town, keepsWatch, {}, ['--max-cost', '0.01']);
  assert.deepEqual(inShort(jobs, events), ['wire isSmall in lib/rules.js: merged']);
  assert.equal(town.launches().length, 2, 'the job got its second try');
  assert.equal(dataOf(ofKind(events, 'spending-limit')[0])['costUsd'], 0.5);
});

test('a crew at its limit does not rest after failures, because no job comes next', async (t) => {
  const town = await buildTown(t, { locksmith: ['lazy'], costUsd: 0.1 }, { more: true });
  const { events } = await workShift(town, keepsWatch, {}, ['--max-cost', '0.3']);
  assert.equal(ofKind(events, 'job-finished').length, 3);
  assert.deepEqual(ofKind(events, 'breaker'), []);
  assert.equal(dataOf(ofKind(events, 'spending-limit')[0])['jobsLeft'], 0);
  assert.doesNotMatch(pageOf(town), /The spending limit left/);
});

test('with a limit, a session without a price is the last one', async (t) => {
  const town = await buildTown(t);
  const { events, jobs } = await workShift(town, keepsWatch, {}, ['--max-cost', '100']);
  assert.deepEqual(inShort(jobs, events), ['wire isSmall in lib/rules.js: merged']);
  const why = 'nobody can keep the limit of $100.00, because 1 of 1 sessions reported no price';
  assert.deepEqual(ofKind(events, 'spending-limit').map(dataOf), [{ maxCostUsd: 100, costUsd: null, why, jobsLeft: 1 }]);
  assert.ok(pageOf(town).includes('$100.00'));
});

test('without a limit, a session without a price changes nothing', async (t) => {
  const town = await buildTown(t);
  const { events, jobs, facts } = await workShift(town, isIdle);
  assert.equal(facts.sessions.costUsd.known, false);
  assert.ok(jobs.length > 1 && jobs.every(({ outcome }) => outcome !== null));
  assert.deepEqual(ofKind(events, 'spending-limit'), []);
});
