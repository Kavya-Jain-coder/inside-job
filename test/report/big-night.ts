import {
  clockIn,
  finishJob,
  gate,
  mergeJob,
  openPullRequest,
  restart,
  startJob,
  step,
  surveyFiles,
  tirion,
} from './nights.ts';
import type { MadeUpNight, PlantedBug } from './nights.ts';

/** A made-up night as big as a survey of a whole library. None of it comes from a real shift. */

type Room = Readonly<{ file: string; functions: readonly string[] }>;

/** The files with the fewest holes come first, as in a real shift. */
const HOUSE: readonly Room[] = [
  { file: 'lib/doorbell.js', functions: ['ring', 'mute'] },
  { file: 'lib/letterbox.js', functions: ['openFlap', 'sortPost', 'returnToSender'] },
  { file: 'lib/hinge.js', functions: ['oilHinge', 'swing', 'squeak'] },
  { file: 'lib/window.js', functions: ['closeWindow', 'drawBlind', 'latch', 'tilt'] },
  { file: 'lib/stairs.js', functions: ['climb', 'creak', 'countSteps', 'landing'] },
  { file: 'lib/door.js', functions: ['openDoor', 'lockDoor', 'knock', 'peephole', 'wedge'] },
  { file: 'lib/roof.js', functions: ['findLeak', 'layTile', 'clearGutter', 'measurePitch', 'sweep'] },
  { file: 'lib/cellar.js', functions: ['storeWine', 'pumpWater', 'lightLamp', 'stackCoal', 'checkDamp', 'setTrap'] },
  { file: 'lib/kitchen.js', functions: ['boil', 'chop', 'preheat', 'setTable', 'washUp', 'readRecipe'] },
];

const FLAWS: ReadonlyArray<readonly [string, string]> = [
  ['<', '<='],
  ['===', '!=='],
  ['&&', '||'],
  ['0', '1'],
  ['true', 'false'],
  ['+', '-'],
  ['>=', '>'],
  ['key !== undefined && key.fits(lock) && !lock.jammed', '!(key !== undefined && key.fits(lock) && !lock.jammed)'],
  ['1', '2'],
];

const HARMLESS_REASONS = [
  'The value is set again before anything reads it.',
  'Both sides are equal here, so either branch returns the same.',
  'The caller has already ruled this case out.',
];

const HUMAN_REASONS = [
  'Three tries, and the new test still passed with the bug in place.',
  'The gate failed three times on duplicated lines in the new test.',
  'The new test passed here three times and failed on GitHub each time.',
];

const RULES: ReadonlyArray<readonly [string, string, string]> = [
  ['javascript:S3776', 'Split the checks in', 'Refactor this function to reduce its Cognitive Complexity from 19 to the 15 allowed.'],
  ['javascript:S1126', 'Return early from', 'Replace this if-then-else flow by a single return statement.'],
  ['javascript:S3358', 'Untangle the ternaries in', 'Extract this nested ternary operation into an independent statement.'],
];

const FIRST_TESTS = 412;
const HOLES_IN_A_JOB = 4;
const LAST_MINUTE = 478;

type Hole = PlantedBug & Readonly<{ file: string; function: string; line: number }>;

/** What the crew has done so far. Minutes count from 22:00. */
type Progress = {
  minute: number;
  jobs: number;
  wired: number;
  pullRequests: number;
  alarms: number;
  fixes: number;
  open: Set<string>;
  /** Functions with a job that went to the human, so nobody may renovate them. */
  blocked: Set<string>;
};

export function fillBigNight(night: MadeUpNight): void {
  const holes = HOUSE.flatMap((room, index) => holesIn(room, index));
  clockIn(night, '22:00', { openIssues: 214 });
  surveyFiles(night, ['22:01', '22:27'], HOUSE.map((room) => room.file), holes, 953, FIRST_TESTS);
  night.at('22:28', 'scout', 'planned', { kind: 'plan', jobs: 80, source: 'model' });

  const open = new Set(holes.map(({ key }) => key));
  const done: Progress = { minute: 29, jobs: 0, wired: 0, pullRequests: 0, alarms: 0, fixes: 0, open, blocked: new Set() };
  for (const room of HOUSE) workOn(night, done, room, holes.filter((hole) => hole.file === room.file));
  night.at('06:00', 'crew', 'clocked out', { kind: 'clock-out', reason: 'time', openIssues: 214 - done.fixes });
}

function clockTime(minute: number): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${two((22 + Math.floor(minute / 60)) % 24)}:${two(minute % 60)}`;
}

function holesIn({ file, functions }: Room, roomIndex: number): Hole[] {
  return functions.flatMap((name, index) =>
    Array.from({ length: 4 + ((roomIndex * 2 + index * 3) % 7) }, (_, nth): Hole => {
      const [original, replacement] = FLAWS[(roomIndex + index * 2 + nth) % FLAWS.length] ?? ['0', '1'];
      const line = 12 + index * 48 + nth * 5;
      return { key: `${file}:${line}`, at: clockTime(2 + roomIndex * 2 + (index % 3)), file, function: name, line, original, replacement };
    }),
  );
}

function workOn(night: MadeUpNight, done: Progress, room: Room, holes: readonly Hole[]): void {
  for (const name of room.functions) {
    const own = holes.filter((hole) => hole.function === name);
    for (let first = 0; first < own.length; first += HOLES_IN_A_JOB) {
      wire(night, done, own.slice(first, first + HOLES_IN_A_JOB));
    }
  }
  const ready = room.functions.filter((name) => !done.blocked.has(name)).slice(0, 2);
  for (const name of ready) renovate(night, done, room.file, name);
  if (done.minute < LAST_MINUTE) lookAgain(night, done, room.file, holes);
}

function wire(night: MadeUpNight, done: Progress, holes: readonly Hole[]): void {
  const [first] = holes;
  if (first === undefined) return;
  const number = done.jobs;
  const job = `wire-${number}`;
  const title = `Catch ${holes.length} ${holes.length === 1 ? 'bug' : 'bugs'} the tests missed in ${first.function}() near line ${first.line}`;
  const place = { file: first.file, function: first.function };
  const end = begin(night, done, { id: job, title, holes: holes.map((hole) => hole.key), ...place });
  if (end === undefined) return;

  const harmless = holes.filter((hole) => hole.line % 7 === 3);
  const caught = holes.filter((hole) => !harmless.includes(hole));
  harmless.forEach(({ key }, index) => {
    const reason = HARMLESS_REASONS[(number + index) % HARMLESS_REASONS.length];
    night.at(end, 'locksmith', 'harmless', { kind: 'harmless', job, key, reason });
  });
  tirion(night, end, { job, costUsd: 0.21 + (number % 6) * 0.07 });
  if (caught.length === 0) {
    finishJob(night, end, job, 'harmless', 'Every bug in it changes nothing.');
    return;
  }
  done.pullRequests += 1;
  done.wired += 1;
  if (done.wired % 9 === 6) {
    done.blocked.add(first.function);
    night.at(end, 'burglar', 'not proven', { kind: 'proof', job, green: true, caught: [], stillOpen: caught.map((hole) => hole.key) });
    openPullRequest(night, end, job, done.pullRequests);
    finishJob(night, end, job, 'needs-human', HUMAN_REASONS[done.blocked.size % HUMAN_REASONS.length]);
    return;
  }
  if (number % 11 === 5) gate(night, end, job, done.pullRequests, 'failed');
  const caughtBy = caught.map((hole) => [hole.key, `${hole.function} is exact at edge ${hole.line}`]);
  mergeJob(night, end, job, done.pullRequests, caught.map((hole) => hole.key), Object.fromEntries(caughtBy));
  done.alarms += caught.length;
  for (const { key } of caught) done.open.delete(key);
}

/** Starts a job and returns the time of its end, or nothing when the shift ends before the job does. */
function begin(night: MadeUpNight, done: Progress, job: Parameters<typeof startJob>[2]): string | undefined {
  if (done.minute >= LAST_MINUTE) {
    night.ledger.addJob({ id: job.id, kind: job.jobKind ?? 'wire', title: job.title ?? job.id, payload: null });
    done.jobs += 1;
    return undefined;
  }
  startJob(night, clockTime(done.minute), job);
  disturb(night, done, job.id);
  done.minute += 3 + (done.jobs % 4);
  done.jobs += 1;
  if (done.minute < LAST_MINUTE) return clockTime(done.minute);
  done.pullRequests += 1;
  openPullRequest(night, clockTime(LAST_MINUTE), job.id, done.pullRequests);
  return undefined;
}

/** The night's drill, crash and waits, each in the middle of a certain job. */
function disturb(night: MadeUpNight, done: Progress, job: string): void {
  const now = (): string => clockTime(done.minute);
  if (done.jobs === 18 || done.jobs === 47) {
    const cause = done.jobs === 18 ? 'drill' : 'crash';
    done.minute += 1;
    step(night, now(), job, 'prove', 'started');
    if (cause === 'drill') night.at(now(), 'crew', 'planned kill', { kind: 'drill', boot: 1 });
    done.minute += 1;
    restart(night, now(), cause, 'prove');
    step(night, now(), job, 'prove', 'started');
    step(night, now(), job, 'prove', 'finished');
  }
  if (done.jobs === 33 || done.jobs === 60) {
    const [why, minutes] = done.jobs === 33 ? ['quota', 34] : ['connection', 7];
    night.at(now(), 'crew', `waiting: ${why}`, { kind: 'wait', why, ms: minutes * 60_000 });
    done.minute += minutes;
  }
  if (done.jobs % 25 === 12) night.at(now(), 'crew', 'thrown away', { kind: 'rejected', job, why: 'outside test/', paths: ['lib'] });
}

function renovate(night: MadeUpNight, done: Progress, file: string, name: string): void {
  const [rule, what, message] = RULES[done.fixes % RULES.length] ?? ['', '', ''];
  const job = `renovate-${name}`;
  const issue = { key: `made-up-${name}`, rule, message };
  const end = begin(night, done, { id: job, jobKind: 'renovate', title: `${what} ${name}()`, file, function: name, issue });
  if (end === undefined) return;
  done.pullRequests += 1;
  done.fixes += 1;
  tirion(night, end, { job, role: 'renovator', costUsd: 0.44 });
  mergeJob(night, end, job, done.pullRequests, []);
}

/** The renovations moved the code, so the same open holes turn up again under new keys. */
function lookAgain(night: MadeUpNight, done: Progress, file: string, holes: readonly Hole[]): void {
  const start = clockTime(done.minute);
  done.minute += 2;
  const again = holes
    .filter((hole) => done.open.has(hole.key))
    .map(({ at: _, ...hole }) => ({ ...hole, key: `${hole.key} again`, line: hole.line + 3 }));
  surveyFiles(night, [start, clockTime(done.minute)], [file], again, holes.length * 4, FIRST_TESTS + done.alarms);
}
