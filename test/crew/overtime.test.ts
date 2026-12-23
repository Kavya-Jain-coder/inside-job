import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LedgerEvent } from '../../src/ledger.ts';
import { dataOf, inShort, isIdle, ofKind, test, timeOf, workShift, workUntilKilled } from './shift-tools.ts';
import { buildTown } from './town.ts';

/** Long enough for the first job to open its pull request on a slow machine. SonarQube holds the job there. */
const HOURS = 0.01;
const UNTIL_THE_TIME_IS_UP = ['--hours', String(HOURS), '--gate-wait-minutes', '5'];
const isTimeUp = ({ message }: LedgerEvent): boolean => message.startsWith('the time is up');

test('a job with an open pull request is finished after clock-out time, and no other one starts', async (t) => {
  const town = await buildTown(t, { holdsGate: true });
  let isReleased = false;
  const releaseGate = (event: LedgerEvent): boolean => {
    if (!isReleased && isTimeUp(event)) {
      town.setScript({});
      isReleased = true;
    }
    return false;
  };
  const { code, events, jobs, boots } = await workShift(town, releaseGate, {}, UNTIL_THE_TIME_IS_UP);
  assert.equal(code, 0);
  assert.deepEqual(inShort(jobs, events), ['wire isSmall in lib/rules.js: merged']);
  assert.deepEqual(jobs.map(({ outcome }) => outcome), ['merged', null]);
  assert.equal(ofKind(events, 'job-started').length, 1);
  assert.equal(town.github().pulls[0]?.state, 'MERGED');
  const [merged] = ofKind(events, 'merged');
  assert.ok(timeOf(merged) >= Date.parse(boots[0]?.startedAt ?? '') + HOURS * 3_600_000);
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'time');
});

test('a pull request that is being opened when the time runs out gets the same line, once', async (t) => {
  const town = await buildTown(t, { createsAfter: Date.now() + HOURS * 3_600_000 + 5000 });
  const { code, events, jobs, boots } = await workShift(town, () => false, {}, UNTIL_THE_TIME_IS_UP);
  assert.equal(code, 0);
  const [opened] = ofKind(events, 'pull-request');
  assert.ok(timeOf(opened) >= Date.parse(boots[0]?.startedAt ?? '') + HOURS * 3_600_000, 'it was opened too early for this test');
  const [told, ...others] = events.filter(isTimeUp);
  assert.deepEqual([told?.message, others], ['the time is up; the job with the open pull request may finish, for up to 10 min', []]);
  assert.ok((told?.id ?? Infinity) < (events.find((event) => event.kind === 'gate')?.id ?? 0), 'it is said before the wait for the gate ends');
  assert.deepEqual(inShort(jobs, events), ['wire isSmall in lib/rules.js: merged']);
});

test('the overtime has an end, also for a job that waits for quota', async (t) => {
  const town = await buildTown(t, { verdicts: [{ gate: 'ERROR' }], locksmith: ['good', 'quota'] });
  const options = { firstWaitMs: 500, overtimeMs: 3000 };
  const { code, events, jobs, boots, facts } = await workShift(town, () => false, options, UNTIL_THE_TIME_IS_UP);
  assert.equal(code, 0);
  assert.ok(events.some(isTimeUp));
  const [out] = ofKind(events, 'clock-out');
  assert.equal(dataOf(out)['reason'], 'time');
  const late = timeOf(out) - Date.parse(boots[0]?.startedAt ?? '') - HOURS * 3_600_000;
  assert.ok(late >= 3000 && late < 20_000, `${late} ms late`);
  assert.deepEqual(jobs.map(({ outcome }) => outcome), [null, null]);
  assert.equal(town.github().pulls[0]?.state, 'OPEN');
  assert.equal(facts.jobs[0]?.outcome, 'unfinished');
});

test('a crew that is killed in the overtime comes back and finishes the pull request', async (t) => {
  const town = await buildTown(t, { holdsGate: true });
  await workUntilKilled(t, town, 'overtime', {}, UNTIL_THE_TIME_IS_UP);
  town.setScript({});
  const { code, events, jobs } = await workShift(town, () => false, {}, UNTIL_THE_TIME_IS_UP);
  assert.equal(code, 0);
  assert.deepEqual(jobs.map(({ outcome }) => outcome), ['merged', null]);
  assert.equal(ofKind(events, 'merged').length, 1);
  assert.equal(events.filter(isTimeUp).length, 1);
  assert.equal(dataOf(ofKind(events, 'restart')[0])['step'], 'gate');
  assert.equal(dataOf(ofKind(events, 'clock-out')[0])['reason'], 'time');
});

test('a hole that an alarm for another one closed is told with the file that did it', async (t) => {
  const town = await buildTown(t);
  const { events, facts } = await workShift(town, isIdle, {}, ['--holes-per-job', '1']);
  const [caught, ...others] = ofKind(events, 'caught-by-now');
  assert.deepEqual(others, []);
  assert.equal(dataOf(caught)['by'], 'test/alarm.rules.isSmall.js');
  assert.match(caught?.message ?? '', /is caught by now by test\/alarm\.rules\.isSmall\.js, so it needs no alarm$/);
  const small = facts.holes.filter((hole) => hole.function === 'isSmall');
  assert.deepEqual(small.map(({ alarm, open }) => [alarm !== null, open]).sort(), [[false, false], [true, false]]);
  assert.equal(facts.bugs.wired, 2);
  const page = readFileSync(join(town.runDir, 'morning.html'), 'utf8');
  assert.match(page, /<code>test\/alarm\.rules\.isSmall\.js<\/code> sets off an alarm for this one too\./);
});
