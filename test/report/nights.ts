import { join } from 'node:path';
import { Ledger } from '../../src/ledger.ts';
import type { Verdict } from '../../src/ledger.ts';
import { openLog } from '../../src/log.ts';
import type { LogData, Role } from '../../src/log.ts';

/** Every night in this file is made up. None of it comes from a real shift. */

export type MadeUpNight = Readonly<{
  ledger: Ledger;
  /** Logs an event at a UTC time from 12:00 on 22 December to 11:59 on 23 December 2026. */
  at(time: string, role: Role, message: string, data?: LogData): void;
  /** Records a planted bug, and logs it at `time` when the tests missed it. */
  plant(time: string, bug: PlantedBug): void;
}>;

export type PlantedBug = Readonly<{
  key: string;
  /** When a survey finds it. The end of the survey unless given. */
  at?: string;
  verdict?: Verdict;
  file?: string;
  line?: number;
  function?: string | null;
  original?: string;
  replacement?: string;
}>;

export function openMadeUpNight(directory: string): MadeUpNight {
  const ledger = new Ledger(join(directory, 'ledger.db'));
  let now = new Date(0);
  const log = openLog(ledger, directory, () => now);
  const at: MadeUpNight['at'] = (time, role, message, data) => {
    now = new Date(`2026-12-${time < '12:00' ? 23 : 22}T${time}:00.000Z`);
    log(role, message, data);
  };
  return {
    ledger,
    at,
    plant(time, { key, verdict = 'got-away', at: _, ...bug }) {
      const boot = ledger.boots().at(-1)?.id ?? ledger.recordBoot('clock-in');
      const place = { file: 'lib/door.js', line: 12, function: 'openDoor', original: '<', replacement: '<=', ...bug };
      ledger.recordBreakIn({ key, verdict, durationMs: 800, boot, ...place });
      if (verdict !== 'got-away') return;
      const { file, line, original, replacement } = place;
      at(time, 'burglar', `got in at ${file}:${line}`, { kind: 'break-in', key, original, replacement });
    },
  };
}

export type MadeUpJob = Readonly<{
  id: string;
  jobKind?: 'wire' | 'renovate';
  title?: string;
  file?: string;
  function?: string | null;
  holes?: readonly string[];
  issue?: unknown;
}>;

export function clockIn(night: MadeUpNight, time: string, more: LogData = {}): void {
  night.ledger.recordBoot('clock-in');
  const data = { kind: 'clock-in', night: 3, hours: 8, until: '06:00', repo: 'example/tiny-house', ...more };
  night.at(time, 'crew', 'clocked in', data);
}

export function startJob(night: MadeUpNight, time: string, job: MadeUpJob): void {
  const { id, jobKind = 'wire', ...rest } = job;
  const data = { title: `Work on ${id}`, file: 'lib/door.js', function: 'openDoor', holes: [], ...rest };
  night.ledger.addJob({ id, kind: jobKind, title: data.title, payload: data });
  night.at(time, 'crew', `started ${data.title}`, { kind: 'job-started', job: id, jobKind, ...data });
}

export function openPullRequest(night: MadeUpNight, time: string, job: string, number: number): void {
  const url = `https://github.example/tiny-house/pull/${number}`;
  night.at(time, 'inspector', `opened #${number}`, { kind: 'pull-request', job, number, url, branch: job, head: 'abc' });
}

/** Proof, pull request, gate, merge and close, all at the given time. */
export function mergeJob(
  night: MadeUpNight,
  time: string,
  job: string,
  number: number,
  caught: readonly string[],
  caughtBy?: Readonly<Record<string, string>>,
): void {
  night.at(time, 'burglar', 'proved', { kind: 'proof', job, green: true, caught, stillOpen: [], caughtBy, attempt: 1 });
  openPullRequest(night, time, job, number);
  gate(night, time, job, number, 'passed');
  night.at(time, 'inspector', `merged #${number}`, { kind: 'merged', job, number, head: 'abc', commit: 'def' });
  finishJob(night, time, job, 'merged');
}

export function gate(night: MadeUpNight, time: string, job: string, number: number, status: string): void {
  const data = { kind: 'gate', job, number, head: 'abc', status, conditions: [], issues: [] };
  night.at(time, 'inspector', `gate ${status}`, data);
}

export function finishJob(night: MadeUpNight, time: string, job: string, outcome: string, reason?: string): void {
  night.ledger.updateJob(job, { state: 'done', outcome, reason: reason ?? null });
  night.at(time, 'crew', `finished: ${outcome}`, { kind: 'job-finished', job, outcome, reason });
}

export function restart(night: MadeUpNight, time: string, cause: 'crash' | 'drill', step: string): void {
  night.ledger.recordBoot('restart');
  night.at(time, 'crew', 'picked up again', { kind: 'restart', boot: 2, cause, step, number: 2, of: 9 });
}

type TirionRun = Readonly<{ job: string; role?: Role; result?: string; costUsd: number | null }>;

export function tirion(night: MadeUpNight, time: string, run: TirionRun): void {
  const { job, role = 'locksmith', result = 'done', costUsd } = run;
  night.at(time, role, `Tirion: ${result}`, { kind: 'tirion', job, session: `${job}-${role}`, result, ms: 60_000, costUsd, attempt: 1 });
}

export function step(night: MadeUpNight, time: string, job: string, name: string, kind: 'started' | 'finished'): void {
  night.at(time, 'crew', `${kind} ${name}`, { kind: `step-${kind}`, job, step: name, number: 2, of: 9 });
}

function survey(
  night: MadeUpNight,
  times: readonly [string, string],
  files: readonly string[],
  bugs: readonly PlantedBug[],
  tests?: number,
): void {
  const [start, end] = times;
  night.at(start, 'burglar', 'casing', { kind: 'survey-started', files, waysIn: bugs.length, alreadyKnown: 0, tests });
  for (const bug of bugs) night.plant(bug.at ?? end, bug);
  const count = (verdict: Verdict): number => bugs.filter((bug) => (bug.verdict ?? 'got-away') === verdict).length;
  night.at(end, 'burglar', 'surveyed', {
    kind: 'survey-finished',
    planted: bugs.length,
    caught: count('caught'),
    gotAway: count('got-away'),
    timedOut: count('timed-out'),
    ms: 1,
  });
}

/** A survey of one or more files in which the tests miss the given bugs and catch `caught` others. */
export function surveyFiles(
  night: MadeUpNight,
  times: readonly [string, string],
  files: readonly string[],
  missed: readonly PlantedBug[],
  caught = 0,
  tests?: number,
): void {
  const noticed = Array.from({ length: caught }, (_, index): PlantedBug => ({
    key: `${files.join()}-${times[0]}-${index}`,
    verdict: index === 0 && caught > 20 ? 'timed-out' : 'caught',
    file: files[0] ?? 'lib/door.js',
    line: index + 1,
  }));
  survey(night, times, files, [...noticed, ...missed], tests);
}

const DOOR = 'lib/door.js';
const WINDOW = 'lib/window.js';
const HINGE = 'lib/hinge.js';

/** A small made-up night with some of everything in it, from before the ledger recorded tests and open issues. */
export function fillBusyNight(night: MadeUpNight): void {
  clockIn(night, '22:00');
  surveyFiles(night, ['22:01', '22:14'], [DOOR], [
    { key: 'd1', at: '22:03', line: 12, original: '<', replacement: '<=' },
    { key: 'd2', at: '22:05', line: 19, original: '===', replacement: '!==' },
    { key: 'd3', at: '22:09', line: 41, function: 'lockDoor', original: '&&', replacement: '||' },
    { key: 'd4', at: '22:11', line: 47, function: 'lockDoor', original: '0', replacement: '1' },
  ], 38);
  surveyFiles(night, ['22:14', '22:31'], [WINDOW, HINGE], [
    { key: 'w1', at: '22:18', file: WINDOW, line: 88, function: 'closeWindow', original: 'true', replacement: 'false' },
    { key: 'w2', at: '22:19', file: WINDOW, line: 93, function: 'closeWindow', original: '>', replacement: '>=' },
    { key: 'w3', at: '22:23', file: WINDOW, line: 120, function: 'drawBlind', original: '+', replacement: '-' },
    { key: 'h1', at: '22:27', file: HINGE, line: 7, function: 'oilHinge', original: '||', replacement: '&&' },
    { key: 'h2', at: '22:29', file: HINGE, line: 9, function: 'oilHinge', original: '1', replacement: '2' },
  ], 57);
  night.at('22:32', 'scout', 'planned', { kind: 'plan', jobs: 8, source: 'model' });
  wireTheDoor(night);
  renovateTheDoor(night);
  wireTheWindow(night);
  renovateTheWindow(night);
  loseTheHinge(night);
  night.at('06:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time' });
}

function wireTheDoor(night: MadeUpNight): void {
  startJob(night, '22:33', { id: 'open-door', title: 'Catch 2 bugs the tests missed in openDoor()', holes: ['d1', 'd2'] });
  tirion(night, '22:51', { job: 'open-door', costUsd: 0.62 });
  mergeJob(night, '23:09', 'open-door', 11, ['d1', 'd2']);

  startJob(night, '23:10', {
    id: 'lock-door',
    title: 'Catch 2 bugs the tests missed in lockDoor()',
    function: 'lockDoor',
    holes: ['d3', 'd4'],
  });
  night.at('23:24', 'locksmith', 'harmless', {
    kind: 'harmless',
    job: 'lock-door',
    key: 'd4',
    reason: 'The counter is set again before anything reads it.',
  });
  tirion(night, '23:25', { job: 'lock-door', costUsd: 0.48 });
  step(night, '23:26', 'lock-door', 'prove', 'started');
  night.at('23:30', 'crew', 'planned kill', { kind: 'drill', boot: 1 });
  restart(night, '23:31', 'drill', 'prove');
  step(night, '23:31', 'lock-door', 'prove', 'started');
  step(night, '23:35', 'lock-door', 'prove', 'finished');
  mergeJob(night, '23:48', 'lock-door', 12, ['d3']);
}

function renovateTheDoor(night: MadeUpNight): void {
  startJob(night, '23:50', {
    id: 'renovate-door',
    jobKind: 'renovate',
    title: 'Split the checks in openDoor() into two small functions',
    issue: {
      key: 'made-up-1',
      rule: 'javascript:S3776',
      message: 'Refactor this function to reduce its Cognitive Complexity from 19 to the 15 allowed.',
    },
  });
  tirion(night, '00:12', { job: 'renovate-door', role: 'renovator', costUsd: 0.71 });
  mergeJob(night, '00:29', 'renovate-door', 13, ['d1', 'd2']);
  const sameHoleAgain = { key: 'd4-again', line: 52, function: 'lockDoor', original: '0', replacement: '1' };
  surveyFiles(night, ['00:30', '00:41'], [DOOR], [sameHoleAgain], 45);
}

function wireTheWindow(night: MadeUpNight): void {
  startJob(night, '00:42', {
    id: 'close-window',
    title: 'Catch 2 bugs the tests missed in closeWindow()',
    file: WINDOW,
    function: 'closeWindow',
    holes: ['w1', 'w2'],
  });
  night.at('00:58', 'crew', 'thrown away', { kind: 'rejected', job: 'close-window', why: 'outside test/', paths: [WINDOW] });
  openPullRequest(night, '01:14', 'close-window', 14);
  gate(night, '01:20', 'close-window', 14, 'failed');
  tirion(night, '01:33', { job: 'close-window', costUsd: 1.04 });
  mergeJob(night, '01:46', 'close-window', 14, ['w1', 'w2']);
  night.at('01:47', 'crew', 'out of quota', { kind: 'wait', why: 'quota', ms: 48 * 60_000 });
}

function renovateTheWindow(night: MadeUpNight): void {
  startJob(night, '02:36', {
    id: 'renovate-window',
    jobKind: 'renovate',
    title: 'Return early from closeWindow() when the window is shut',
    file: WINDOW,
    function: 'closeWindow',
    issue: { key: 'made-up-2', rule: 'javascript:S1126', message: 'Replace this if-then-else flow by a single return statement.' },
  });
  step(night, '03:02', 'renovate-window', 'renovate', 'started');
  restart(night, '03:12', 'crash', 'renovate');
  step(night, '03:12', 'renovate-window', 'renovate', 'started');
  tirion(night, '03:30', { job: 'renovate-window', role: 'renovator', costUsd: 0.55 });
  step(night, '03:31', 'renovate-window', 'renovate', 'finished');
  mergeJob(night, '03:49', 'renovate-window', 15, ['w1', 'w2']);
}

function loseTheHinge(night: MadeUpNight): void {
  const reason = 'Three tries, and the new test still passed with the bug in place.';
  startJob(night, '03:52', {
    id: 'oil-hinge',
    title: 'Catch 2 bugs the tests missed in oilHinge()',
    file: HINGE,
    function: 'oilHinge',
    holes: ['h1', 'h2'],
  });
  for (const time of ['04:10', '04:31', '04:55']) {
    night.at(time, 'burglar', 'not proven', { kind: 'proof', job: 'oil-hinge', green: true, caught: ['h1'], stillOpen: ['h2'] });
  }
  tirion(night, '04:56', { job: 'oil-hinge', costUsd: 1.37 });
  openPullRequest(night, '04:57', 'oil-hinge', 16);
  finishJob(night, '05:01', 'oil-hinge', 'needs-human', reason);

  startJob(night, '05:20', {
    id: 'draw-blind',
    title: 'Catch 1 bug the tests missed in drawBlind()',
    file: WINDOW,
    function: 'drawBlind',
    holes: ['w3'],
  });
  tirion(night, '05:44', { job: 'draw-blind', costUsd: 0.39 });
  openPullRequest(night, '05:52', 'draw-blind', 17);
}
