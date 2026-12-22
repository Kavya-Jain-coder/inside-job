import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { nightFacts } from '../../src/report/facts.ts';
import { temporaryDirectory } from '../helpers.ts';
import {
  clockIn,
  fillBusyNight,
  finishJob,
  gate,
  mergeJob,
  openMadeUpNight,
  restart,
  startJob,
  step,
  surveyFiles,
  tirion,
} from './nights.ts';
import type { MadeUpNight } from './nights.ts';

function openNight(t: TestContext): MadeUpNight {
  const night = openMadeUpNight(temporaryDirectory(t));
  t.after(() => night.ledger.close());
  return night;
}

test('the facts of a known night', (t) => {
  const night = openNight(t);
  fillBusyNight(night);
  const facts = nightFacts(night.ledger);

  assert.deepEqual(facts.edition, { known: true, value: '3' });
  assert.deepEqual(facts.unattendedMs, { known: true, value: 8 * 3_600_000 });
  assert.deepEqual(facts.bugs, {
    planted: 150,
    caught: 140,
    timedOut: 3,
    plantedAgain: 46,
    missedBefore: { known: true, value: 9 },
    wired: 5,
    wiredLater: 0,
    missedNow: { known: true, value: 4 },
  });
  assert.deepEqual(
    facts.jobs.map(({ id, outcome, pullRequest }) => [id, outcome, pullRequest?.number]),
    [
      ['open-door', 'merged', 11],
      ['lock-door', 'merged', 12],
      ['renovate-door', 'merged', 13],
      ['close-window', 'merged', 14],
      ['renovate-window', 'merged', 15],
      ['oil-hinge', 'needs-human', 16],
      ['draw-blind', 'unfinished', 17],
    ],
  );
  assert.equal(facts.jobs[5]?.reason, 'Three tries, and the new test still passed with the bug in place.');
  assert.equal(facts.jobs[2]?.issue?.rule, 'javascript:S3776');
  assert.deepEqual(facts.restarts.map(({ cause }) => cause), ['drill', 'crash']);
  assert.deepEqual(facts.drills, ['2026-12-22T23:30:00.000Z']);
  assert.deepEqual(facts.repeated, {
    interrupted: [
      { job: 'lock-door', step: 'prove' },
      { job: 'renovate-window', step: 'renovate' },
    ],
    finished: [],
  });
  assert.deepEqual(facts.waits.map(({ why, ms }) => [why, ms]), [['quota', 48 * 60_000]]);
  assert.deepEqual(facts.gates, { latest: { passed: 5, failed: 0, none: 0 }, all: { passed: 5, failed: 1, none: 0 } });
  assert.equal(facts.sessions.count, 7);
  assert.ok(facts.sessions.costUsd.known && Math.abs(facts.sessions.costUsd.value - 5.16) < 1e-9);
  assert.deepEqual(facts.mishaps, {
    rejectedChanges: 1,
    failedProofs: 3,
    failedChecks: 0,
    plansWithoutModel: 0,
    breaker: null,
  });
});

test('a hole counts as wired only when a merged job proved it on a green suite', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], ['merged', 'dropped', 'red', 'open'].map((key) => ({ key })));
  startJob(night, '22:10', { id: 'a', holes: ['merged', 'dropped'] });
  mergeJob(night, '22:20', 'a', 1, ['merged']);
  startJob(night, '22:30', { id: 'b', holes: ['red'] });
  night.at('22:40', 'burglar', 'red', { kind: 'proof', job: 'b', green: false, caught: ['red'], stillOpen: [] });
  night.at('22:41', 'inspector', 'merged', { kind: 'merged', job: 'b', number: 2, head: 'a', commit: 'b' });
  startJob(night, '22:50', { id: 'c', holes: ['open'] });
  night.at('22:55', 'burglar', 'green', { kind: 'proof', job: 'c', green: true, caught: ['open'], stillOpen: [] });
  finishJob(night, '22:56', 'c', 'needs-human', 'The gate never passed.');

  const { holes, bugs } = nightFacts(night.ledger);
  assert.deepEqual(holes.filter((hole) => hole.alarm !== null).map((hole) => hole.key), ['merged']);
  assert.equal(holes[0]?.alarm?.at, '2026-12-22T22:20:00.000Z');
  assert.deepEqual([bugs.wired, bugs.missedNow], [1, { known: true, value: 3 }]);
});

test('a hole found again after a renovation does not count twice, even when the merge is logged twice', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'old' }], 3);
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate' });
  mergeJob(night, '22:20', 'r', 1, []);
  night.at('22:21', 'inspector', 'merged', { kind: 'merged', job: 'r', number: 1, head: 'abc', commit: 'def' });
  night.at('22:30', 'burglar', 'casing', { kind: 'survey-started', files: ['lib/door.js'], waysIn: 4, alreadyKnown: 0 });
  night.plant('22:31', { key: 'new' });

  const halfWay = nightFacts(night.ledger);
  assert.equal(halfWay.surveyUnfinished, true);
  assert.deepEqual(halfWay.bugs.missedNow, { known: true, value: 1 });

  night.at('22:40', 'burglar', 'done', { kind: 'survey-finished', planted: 1, caught: 0, gotAway: 1, timedOut: 0, ms: 1 });
  const { bugs, holes, surveyUnfinished } = nightFacts(night.ledger);
  assert.equal(surveyUnfinished, false);
  assert.deepEqual(holes.map((hole) => hole.look), [0, 1]);
  assert.deepEqual([bugs.missedBefore, bugs.missedNow], [{ known: true, value: 1 }, { known: true, value: 1 }]);
  assert.equal(bugs.plantedAgain, 1);
});

test('a finished step that runs again after a restart is told apart from one that was cut off', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  startJob(night, '22:01', { id: 'a' });
  step(night, '22:02', 'a', 'fit', 'started');
  step(night, '22:03', 'a', 'fit', 'finished');
  step(night, '22:04', 'a', 'prove', 'started');
  restart(night, '22:05', 'crash', 'prove');
  step(night, '22:06', 'a', 'fit', 'started');
  step(night, '22:07', 'a', 'fit', 'finished');
  step(night, '22:08', 'a', 'prove', 'started');
  step(night, '22:09', 'a', 'prove', 'finished');
  // A failed proof sends the job back to an earlier step. That is a new try, not a repeat.
  step(night, '22:10', 'a', 'fit', 'started');
  assert.deepEqual(nightFacts(night.ledger).repeated, {
    interrupted: [{ job: 'a', step: 'prove' }],
    finished: [{ job: 'a', step: 'fit' }],
  });
});

test('a restart that was never logged is still counted', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  night.ledger.recordBoot('restart');
  restart(night, '22:05', 'crash', 'fit');
  assert.equal(nightFacts(night.ledger).restartsNotLogged, 1);
});

test('a session is priced once, and a missing price leaves the total unknown', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  tirion(night, '22:10', { job: 'a', costUsd: 1 });
  tirion(night, '22:20', { job: 'a', costUsd: 2.5 });
  assert.deepEqual(nightFacts(night.ledger).sessions.costUsd, { known: true, value: 2.5 });
  tirion(night, '22:30', { job: 'b', costUsd: null });
  const { count, costUsd } = nightFacts(night.ledger).sessions;
  assert.equal(count, 2);
  assert.deepEqual(costUsd, { known: false, why: '1 of 2 sessions reported no price.' });
});

test('a wait ends with the restart or the shift that cuts it short', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  night.at('22:10', 'crew', 'offline', { kind: 'wait', why: 'connection', ms: 3_600_000 });
  restart(night, '22:20', 'crash', 'fit');
  night.at('22:50', 'crew', 'offline', { kind: 'wait', why: 'connection', ms: 3_600_000 });
  night.at('23:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time' });
  assert.deepEqual(nightFacts(night.ledger).waits.map((wait) => wait.ms), [600_000, 600_000]);
});

test('a bug called harmless stays open without failing the proof', (t) => {
  const night = openNight(t);
  const proof = { kind: 'proof', job: 'a', green: true, caught: [], attempt: 1 };
  night.at('22:10', 'burglar', 'proved', { ...proof, stillOpen: ['harmless'] });
  night.at('22:11', 'locksmith', 'harmless', { kind: 'harmless', job: 'a', key: 'harmless', reason: 'Never read.' });
  assert.equal(nightFacts(night.ledger).mishaps.failedProofs, 0);
  night.at('22:20', 'burglar', 'not proven', { ...proof, stillOpen: ['harmless', 'real'] });
  assert.equal(nightFacts(night.ledger).mishaps.failedProofs, 1);
});

test('only the last verdict on a pull request is its state', (t) => {
  const night = openNight(t);
  gate(night, '22:10', 'a', 1, 'failed');
  gate(night, '22:20', 'a', 1, 'passed');
  gate(night, '22:30', 'b', 2, 'none');
  const { latest, all } = nightFacts(night.ledger).gates;
  assert.deepEqual(latest, { passed: 1, failed: 0, none: 1 });
  assert.deepEqual(all, { passed: 1, failed: 1, none: 1 });
});

test('an empty ledger gives reasons, not zeros, for what cannot be known', (t) => {
  const facts = nightFacts(openNight(t).ledger);
  assert.equal(facts.unattendedMs.known, false);
  assert.equal(facts.edition.known, false);
  assert.equal(facts.bugs.missedBefore.known, false);
  assert.equal(facts.bugs.missedNow.known, false);
  assert.equal(facts.sessions.costUsd.known, false);
  assert.deepEqual(facts.jobs, []);
});
