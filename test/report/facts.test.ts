import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { nightFacts, sessionCosts, totalsOf } from '../../src/report/facts.ts';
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
    planted: 104,
    caught: 95,
    timedOut: 2,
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

test('only a renovation that SonarQube confirmed is a fix, and in an older ledger every merged one', (t) => {
  const words = [['a', true], ['b', false], ['c', null], ['d', undefined]] as const;
  const night = (confirmsFixes: boolean) => {
    const made = openNight(t);
    clockIn(made, '22:00', confirmsFixes ? { confirmsFixes } : {});
    words.forEach(([id, gone], index) => {
      startJob(made, `22:${index + 1}0`, { id, jobKind: 'renovate' });
      mergeJob(made, `22:${index + 1}5`, id, index + 1, []);
      if (confirmsFixes && gone !== undefined) made.at(`22:${index + 1}6`, 'inspector', 'asked', { kind: 'last-word', renovation: id, number: index + 1, gone });
    });
    return nightFacts(made.ledger);
  };
  const facts = night(true);
  assert.deepEqual(facts.jobs.map(({ lastWord }) => lastWord), ['gone', 'open', 'unknown', 'unknown']);
  assert.deepEqual(totalsOf(facts), { closed: 0, fixes: 1, merged: 4 });
  assert.deepEqual(night(false).jobs.map(({ lastWord }) => lastWord), [null, null, null, null]);
  assert.equal(totalsOf(night(false)).fixes, 4);
});

test('a job is called harmless only when somebody called its bugs so', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], ['a', 'b', 'c'].map((key) => ({ key })));
  const caught = 'Nothing is left to wire: 1 caught by now, 0 bugs not found again.';
  startJob(night, '22:10', { id: 'event', holes: ['a'] });
  night.at('22:11', 'burglar', 'lib/door.js:12 < became <= is caught by now', { kind: 'caught-by-now', job: 'event', key: 'a' });
  finishJob(night, '22:12', 'event', 'harmless', caught);
  startJob(night, '22:20', { id: 'note', holes: ['b'] });
  night.at('22:21', 'burglar', 'lib/door.js:12 < became <= is caught by now, so it needs no alarm', { job: 'note', key: 'b' });
  finishJob(night, '22:22', 'note', 'harmless', caught);
  startJob(night, '22:30', { id: 'claim', holes: ['c'] });
  night.at('22:31', 'locksmith', 'harmless', { kind: 'harmless', job: 'claim', key: 'c', reason: 'Never read.' });
  finishJob(night, '22:32', 'claim', 'harmless');
  startJob(night, '22:40', { id: 'solved', jobKind: 'renovate' });
  finishJob(night, '22:42', 'solved', 'harmless', 'SonarQube no longer reports this issue, so nothing was changed.');
  assert.deepEqual(nightFacts(night.ledger).jobs.map(({ outcome }) => outcome), ['caught', 'caught', 'harmless', 'moot']);
});

test('a Tirion that hung is counted by its own events, and by its notes in an older ledger', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  night.at('22:10', 'locksmith', 'Tirion hung: nothing but waiting for 5 minutes.', { job: 'a', attempt: 1 });
  night.at('22:20', 'locksmith', 'Tirion hung again on the same try', { kind: 'hung', job: 'a', attempt: 1 });
  night.at('22:30', 'locksmith', 'waits for the Tirion that a former crew left behind', { job: 'a' });
  night.at('22:40', 'locksmith', 'Tirion waited 5 minutes for one command, so the crew ended it.', { kind: 'hung', job: 'a', attempt: 2 });
  assert.equal(nightFacts(night.ledger).sessions.hung, 3);
});

test('remarks about the same place are one entry, with the first remark and the number of jobs', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  assert.deepEqual(nightFacts(night.ledger).noticed, []);
  const place = { file: 'lib/door.js', function: 'openDoor' };
  const say = (time: string, job: string, data: object): void => night.at(time, 'locksmith', 'noticed', { kind: 'noticed', job, ...data });
  say('22:10', 'a', { ...place, what: 'It never returns.', code: 'openDoor(-1)' });
  say('22:11', 'a', { ...place, what: 'It crashes.', code: null });
  say('22:20', 'b', { ...place, what: 'It does not come back.', code: 'openDoor(-2)' });
  say('22:30', 'b', { file: 'lib/door.js', function: null, what: 'It is slow.', code: null });
  say('22:40', 'b', { what: 'Something.' });
  say('22:41', 'c', { what: 'Something else.' });
  say('22:50', 'c', { ...place, what: 7 });
  assert.deepEqual(nightFacts(night.ledger).noticed, [
    { ...place, what: 'It never returns.', code: 'openDoor(-1)', jobs: 2, more: 1 },
    { file: 'lib/door.js', function: null, what: 'It is slow.', code: null, jobs: 1, more: 0 },
    { file: null, function: null, what: 'Something.', code: null, jobs: 1, more: 0 },
    { file: null, function: null, what: 'Something else.', code: null, jobs: 1, more: 0 },
  ]);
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

test('the newest look at a file decides what is missed now, with or without a renovation', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js', 'lib/roof.js'], [{ key: 'a' }, { key: 'b' }, { key: 'r', file: 'lib/roof.js' }], 5);
  surveyFiles(night, ['23:00', '23:09'], ['lib/door.js'], [{ key: 'b2' }], 4);
  surveyFiles(night, ['23:30', '23:41'], ['lib/door.js'], [], 5);

  const { bugs, holes, laterLooks } = nightFacts(night.ledger);
  assert.deepEqual(holes.map(({ key, look, open }) => [key, look, open]), [
    ['a', 0, false],
    ['b', 0, false],
    ['r', 0, true],
    ['b2', 1, false],
  ]);
  assert.deepEqual([bugs.missedBefore, bugs.missedNow], [{ known: true, value: 3 }, { known: true, value: 1 }]);
  assert.equal(bugs.plantedAgain, 10);
  assert.deepEqual(laterLooks, [{ file: 'lib/door.js', at: '2026-12-22T23:41:00.000Z' }]);
});

test('a killed survey that carries on is one look, and one that starts from scratch replaces it', (t) => {
  const night = openNight(t);
  const start = (time: string, alreadyKnown: number, files = ['lib/door.js']): void =>
    night.at(time, 'burglar', 'casing', { kind: 'survey-started', files, waysIn: 2, alreadyKnown });
  const finish = (time: string, planted: number): void =>
    night.at(time, 'burglar', 'done', { kind: 'survey-finished', planted, caught: 0, gotAway: planted, timedOut: 0, ms: 1 });
  clockIn(night, '22:00');
  start('22:01', 0);
  night.plant('22:02', { key: 'a' });
  start('22:10', 1);
  night.plant('22:11', { key: 'b' });
  finish('22:12', 2);
  assert.deepEqual(nightFacts(night.ledger).holes.map((hole) => hole.look), [0, 0]);

  start('23:00', 0);
  night.plant('23:01', { key: 'given up' });
  start('23:10', 0);
  night.plant('23:11', { key: 'a again' });
  finish('23:12', 1);
  const { bugs, holes } = nightFacts(night.ledger);
  assert.deepEqual(holes.map((hole) => hole.look), [0, 0, null, 1]);
  assert.deepEqual(bugs.missedNow, { known: true, value: 1 });

  // The verdicts on the door are taken over from before, so this is only a look at the roof.
  start('23:30', 1, ['lib/door.js', 'lib/roof.js']);
  night.plant('23:31', { key: 'roof', file: 'lib/roof.js' });
  finish('23:32', 2);
  const later = nightFacts(night.ledger);
  assert.deepEqual(later.bugs.missedNow, { known: true, value: 2 });
  assert.deepEqual(later.laterLooks.map((look) => look.at), ['2026-12-22T23:12:00.000Z']);
});

test('the test that caught a bug, the size of the suite and the open issues are read when the ledger has them', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00', { openIssues: 12 });
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b' }], 0, 1998);
  startJob(night, '22:10', { id: 'j', holes: ['a', 'b'] });
  mergeJob(night, '22:20', 'j', 1, ['a', 'b'], { a: 'stays shut' });
  night.at('23:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time', openIssues: null });
  const { holes, tests, openIssues } = nightFacts(night.ledger);
  assert.deepEqual(holes.map((hole) => [hole.tests, hole.alarm?.test]), [[1998, 'stays shut'], [1998, null]]);
  assert.equal(tests, 1998);
  assert.deepEqual(openIssues, { before: 12, after: null });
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

test('prices add up to the cent', (t) => {
  const night = openNight(t);
  tirion(night, '22:10', { job: 'a', costUsd: 0.7 });
  tirion(night, '22:20', { job: 'b', costUsd: 0.1 });
  assert.deepEqual(sessionCosts(night.ledger.events()), { count: 2, costUsd: { known: true, value: 0.8 } });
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

test('a bug that an earlier night called harmless stays open without failing the proof either', (t) => {
  const night = openNight(t);
  const proof = { kind: 'proof', job: 'r', green: true, attempt: 1 };
  night.at('22:01', 'scout', 'known', { kind: 'harmless-before', file: 'lib/door.js', bugs: [{ key: 'old', reason: 'Never read.' }] });
  startJob(night, '22:09', { id: 'r', jobKind: 'renovate' });
  night.at('22:10', 'burglar', 'proved', { ...proof, caught: ['a'], stillOpen: ['old'] });
  assert.equal(nightFacts(night.ledger).mishaps.failedProofs, 0);
  night.at('22:20', 'burglar', 'red', { ...proof, green: false, caught: [], stillOpen: [] });
  assert.equal(nightFacts(night.ledger).mishaps.failedProofs, 1);
});

test('the tries of a repair that let bugs past count once each, also when a killed crew logged one twice', (t) => {
  const night = openNight(t);
  const prove = (time: string, attempt: number, caught: readonly string[], stillOpen: readonly string[]): void =>
    night.at(time, 'burglar', 'proof', { kind: 'proof', job: 'r', green: true, caught, stillOpen, attempt });
  startJob(night, '22:09', { id: 'r', jobKind: 'renovate' });
  prove('22:10', 1, ['a', 'b', 'c'], []);
  prove('22:11', 1, ['b', 'c'], ['a']);
  prove('22:12', 1, ['b', 'c'], ['a']);
  prove('22:13', 2, ['c'], ['a', 'b']);
  prove('22:14', 4, ['a', 'b', 'c'], []);
  const { sentBack, mishaps } = nightFacts(night.ledger);
  assert.deepEqual(sentBack.map(({ job, ...story }) => [job.id, story]), [['r', { bugs: 2, tries: 2, isFirstTry: false, isNextTheLast: false }]]);
  assert.equal(mishaps.failedProofs, 0);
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

function lookAtDoor(night: MadeUpNight, times: readonly [string, string], replaces: readonly string[], missed: readonly string[]): void {
  const place = { file: 'lib/door.js', function: 'openDoor', renovation: 'r' };
  const breakInsBefore = night.ledger.breakIns().length;
  night.at(times[0], 'burglar', 'casing', { kind: 'look-started', ...place, waysIn: missed.length + 2, alreadyKnown: 0, tests: 7, breakInsBefore });
  for (const nth of [1, 2]) night.plant(times[1], { key: `caught again ${nth}`, verdict: 'caught' });
  for (const key of missed) night.plant(times[1], { key });
  const counts = { planted: missed.length + 2, caught: 2, gotAway: missed.length, timedOut: 0, ms: 1 };
  night.at(times[1], 'burglar', 'done', { kind: 'look-finished', ...place, ...counts, replaces, missed });
}

test('a look at one function replaces what was known about that function, and nothing else', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js', 'lib/roof.js'], [
    { key: 'door' },
    { key: 'lock', function: 'lockDoor' },
    { key: 'roof', file: 'lib/roof.js' },
  ], 4);
  startJob(night, '22:10', { id: 'r', jobKind: 'renovate' });
  mergeJob(night, '22:20', 'r', 1, []);
  lookAtDoor(night, ['22:21', '22:22'], ['door'], ['new-1', 'new-2']);

  const { bugs, holes, laterLooks } = nightFacts(night.ledger);
  assert.deepEqual(holes.filter((hole) => hole.open).map(({ key }) => key), ['lock', 'roof', 'new-1', 'new-2']);
  assert.deepEqual([bugs.missedBefore, bugs.missedNow], [{ known: true, value: 3 }, { known: true, value: 4 }]);
  assert.deepEqual([bugs.planted, bugs.caught, bugs.plantedAgain], [7, 4, 4]);
  assert.deepEqual(laterLooks, [{ file: 'lib/door.js', function: 'openDoor', at: '2026-12-22T22:22:00.000Z' }]);
  assert.equal(holes.at(-1)?.tests, 7);

  startJob(night, '22:30', { id: 'w', holes: ['new-1'] });
  mergeJob(night, '22:40', 'w', 2, ['new-1']);
  assert.deepEqual(nightFacts(night.ledger).bugs.missedNow, { known: true, value: 3 });
});

test('the last look decides what is missed now, with the verdicts it only took over', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js', 'lib/roof.js'], [{ key: 'a' }, { key: 'r', file: 'lib/roof.js' }], 4);
  lookAtDoor(night, ['22:21', '22:22'], ['a'], ['b']);
  const files = ['lib/door.js', 'lib/roof.js'];
  night.at('05:00', 'burglar', 'casing', { kind: 'survey-started', files, waysIn: 6, alreadyKnown: 3, tests: 9, last: true });
  night.plant('05:01', { key: 'c', file: 'lib/roof.js' });
  const counts = { planted: 6, caught: 4, gotAway: 2, timedOut: 0, ms: 1 };
  night.at('05:02', 'burglar', 'done', { kind: 'survey-finished', ...counts, missed: ['b', 'c'], last: true });
  night.at('05:03', 'scout', 'looked', { kind: 'last-look', jobs: [] });

  const { bugs, holes, lastLook } = nightFacts(night.ledger);
  assert.deepEqual(holes.filter((hole) => hole.open).map(({ key }) => key), ['b', 'c']);
  assert.deepEqual(bugs.missedNow, { known: true, value: 2 });
  assert.deepEqual(lastLook, { at: '2026-12-23T05:02:00.000Z' });
});

/** Bugs in the door that the tests catch, or miss, under the keys `<name>-0`, `<name>-1` and so on. */
function plantInDoor(night: MadeUpNight, time: string, name: string, verdicts: Readonly<{ caught: number; missed: number }>): string[] {
  for (let nth = 0; nth < verdicts.caught; nth += 1) night.plant(time, { key: `${name}-caught-${nth}`, verdict: 'caught' });
  const missed = Array.from({ length: verdicts.missed }, (_, nth) => `${name}-${nth}`);
  for (const key of missed) night.plant(time, { key });
  return missed;
}

test('every place for a bug counts once, also when the last look plants all of them again and is killed on the way', (t) => {
  const night = openNight(t);
  const files = ['lib/door.js'];
  const sum = (): number[] => {
    const { planted, caught, missedBefore, plantedAgain } = nightFacts(night.ledger).bugs;
    assert.ok(missedBefore.known);
    assert.equal(planted, caught + missedBefore.value);
    return [planted, caught, missedBefore.value, plantedAgain];
  };
  clockIn(night, '22:00');
  night.at('22:01', 'burglar', 'casing', { kind: 'survey-started', files, waysIn: 55, alreadyKnown: 0 });
  const missed = plantInDoor(night, '22:02', 'first', { caught: 23, missed: 32 });
  assert.deepEqual(sum(), [55, 23, 32, 0], 'before the end of the first survey');
  night.at('22:03', 'burglar', 'done', { kind: 'survey-finished', planted: 55, caught: 23, gotAway: 32, timedOut: 0, missed, ms: 1 });
  startJob(night, '22:10', { id: 'w', holes: missed });
  mergeJob(night, '22:20', 'w', 1, missed);

  const last = { files, waysIn: 55, last: true };
  night.at('23:00', 'burglar', 'casing', { kind: 'survey-started', ...last, alreadyKnown: 0, breakInsBefore: 55 });
  const early = plantInDoor(night, '23:01', 'early', { caught: 20, missed: 4 });
  assert.deepEqual(sum(), [55, 23, 32, 24], 'in the middle of the last look');
  night.at('23:02', 'burglar', 'casing', { kind: 'survey-started', ...last, alreadyKnown: 24, breakInsBefore: 79 });
  const late = plantInDoor(night, '23:03', 'late', { caught: 25, missed: 6 });
  const counts = { planted: 55, caught: 45, gotAway: 10, timedOut: 0, missed: [...early, ...late], ms: 1 };
  night.at('23:04', 'burglar', 'done', { kind: 'survey-finished', ...counts, last: true });
  assert.deepEqual(sum(), [55, 23, 32, 55]);
  const { bugs } = nightFacts(night.ledger);
  assert.deepEqual([bugs.missedNow, bugs.wired, bugs.wiredLater], [{ known: true, value: 10 }, 32, 0]);
});

test('a look that the first real shift logged only as a note is a later look too', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }], 3);
  plantInDoor(night, '22:30', 'after the renovation', { caught: 5, missed: 0 });
  const { planted, caught, missedBefore, plantedAgain } = nightFacts(night.ledger).bugs;
  assert.deepEqual([planted, caught, missedBefore, plantedAgain], [4, 3, { known: true, value: 1 }, 5]);
});

test('a first survey that was given up and started from scratch counts its places once', (t) => {
  const night = openNight(t);
  const start = { kind: 'survey-started', files: ['lib/door.js'], waysIn: 5, alreadyKnown: 0 };
  clockIn(night, '22:00');
  night.at('22:01', 'burglar', 'casing', start);
  plantInDoor(night, '22:02', 'given up', { caught: 2, missed: 1 });
  night.at('22:03', 'burglar', 'casing', start);
  const missed = plantInDoor(night, '22:04', 'finished', { caught: 3, missed: 2 });
  night.at('22:05', 'burglar', 'done', { kind: 'survey-finished', planted: 5, caught: 3, gotAway: 2, timedOut: 0, missed, ms: 1 });
  const { planted, caught, missedBefore, plantedAgain } = nightFacts(night.ledger).bugs;
  assert.deepEqual([planted, caught, missedBefore, plantedAgain], [5, 3, { known: true, value: 2 }, 3]);
});

test('a rest ends with the next job, and says what the failures had in common', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  const fail = (time: string, id: string, reason: string, name = 'gate'): void => {
    startJob(night, time, { id });
    step(night, time, id, name, 'started');
    step(night, time, id, 'close', 'started');
    finishJob(night, time, id, 'needs-human', reason);
  };
  fail('22:01', 'before', 'Something else.', 'fit');
  for (const [index, head] of ['1a2b3c4d5', '99887766a', '0123456ff'].entries()) {
    fail(`22:1${index}`, `job-${index}`, `SonarQube gave no verdict for ${head} within ${index + 15} minutes.`);
  }
  night.at('22:20', 'crew', 'rests', { kind: 'breaker', failures: 3, ms: 30 * 60_000 });
  fail('22:50', 'job-3', 'The tests were red.');
  night.at('22:55', 'crew', 'rests', { kind: 'breaker', failures: 4, ms: 60 * 60_000 });
  night.at('23:05', 'crew', 'clocked out', { kind: 'clock-out', reason: 'breaker' });

  const { rests, mishaps } = nightFacts(night.ledger);
  assert.equal(mishaps.breaker, null);
  assert.deepEqual(rests.map(({ ms, failures, common }) => ({ ms, failures, common })), [
    {
      ms: 30 * 60_000,
      failures: 3,
      common: { reason: 'SonarQube gave no verdict for 0123456ff within 17 minutes.', step: 'gate', file: 'lib/door.js' },
    },
    { ms: 10 * 60_000, failures: 4, common: { reason: null, step: 'gate', file: 'lib/door.js' } },
  ]);
});

test('a bug that the tests catch by now is no longer called harmless', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], [{ key: 'a' }, { key: 'b' }]);
  for (const key of ['a', 'b']) {
    night.at('22:10', 'locksmith', 'harmless', { kind: 'harmless', job: 'j', key, reason: 'Never read.' });
  }
  night.at('22:20', 'locksmith', 'harmless', { kind: 'harmless', job: 'k', key: 'a', reason: 'Still never read.', opinion: 2 });
  night.at('22:21', 'burglar', 'caught', { kind: 'caught-by-now', job: 'k', key: 'b' });
  assert.deepEqual(nightFacts(night.ledger).holes.map(({ harmless, opinions }) => [harmless, opinions]), [
    ['Still never read.', 2],
    [null, 0],
  ]);
});

test('a bug that an alarm for another one catches is not missed any more, and the alarm is named when it is known', (t) => {
  const night = openNight(t);
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:02'], ['lib/door.js'], ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key })), 5);
  startJob(night, '22:10', { id: 'first', holes: ['a'] });
  mergeJob(night, '22:20', 'first', 1, ['a']);
  startJob(night, '22:30', { id: 'second', holes: ['b', 'c'] });
  // As the first real shift logged it.
  night.at('22:31', 'burglar', 'lib/door.js:12 < became <= is caught by now, so it needs no alarm', { job: 'second', key: 'b' });
  night.at('22:31', 'burglar', 'dropped', { job: 'second', key: 'e' });
  mergeJob(night, '22:40', 'second', 2, ['c']);
  startJob(night, '22:50', { id: 'third', holes: ['d'] });
  night.at('22:51', 'burglar', 'caught', { kind: 'caught-by-now', job: 'third', key: 'd', by: 'test/alarm.door.js' });

  const { bugs, holes } = nightFacts(night.ledger);
  assert.deepEqual([bugs.missedBefore, bugs.wired, bugs.missedNow], [{ known: true, value: 5 }, 4, { known: true, value: 1 }]);
  assert.deepEqual(holes.filter(({ open }) => open).map(({ key }) => key), ['e']);
  const url = 'https://github.example/tiny-house/pull/1';
  assert.deepEqual(holes.filter(({ caughtByNow }) => caughtByNow !== null).map(({ key, caughtByNow }) => [key, caughtByNow]), [
    ['b', { at: '2026-12-22T22:31:00.000Z', file: null, pullRequest: { number: 1, url } }],
    // Two merged jobs can have done it, so only the name of the file tells.
    ['d', { at: '2026-12-22T22:51:00.000Z', file: 'test/alarm.door.js', pullRequest: null }],
  ]);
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
