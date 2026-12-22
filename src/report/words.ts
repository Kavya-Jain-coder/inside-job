import type { EditorFacts, Template } from './desk.ts';
import type { Hole, JobFacts, NightFacts, Restart, Wait } from './facts.ts';
import { count, dollars, duration, figure, list, pullRequestName, times, webAddress } from './phrases.ts';
import type { Clock } from './phrases.ts';

/** The template sentences. Every number in them comes from the facts. */

export function leadTemplate({ bugs }: NightFacts): Template {
  const { planted, wired } = bugs;
  if (!bugs.missedBefore.known || !bugs.missedNow.known) {
    return { headline: 'Quiet night: nobody tried a door', sentence: 'The crew planted no bugs, so this paper cannot say how good the tests are.' };
  }
  const missed = bugs.missedBefore.value;
  if (missed === 0) {
    return {
      headline: `Burglar tries ${count(planted, 'door')} and sets off an alarm at every one`,
      sentence: `The crew planted ${count(planted, 'small bug')} and the tests caught all of them.`,
    };
  }
  const again = bugs.plantedAgain === 0 ? '' : ` (${figure(bugs.plantedAgain)} of them in a second look after a renovation)`;
  return {
    headline: `Burglar gets in ${times(missed)}; ${doors(missed, wired)}`,
    sentence:
      `The crew planted ${count(planted, 'small bug')}${again}; the tests missed ${figure(missed)} before the night, ` +
      `${figure(wired)} of those now set off an alarm, and ${figure(bugs.missedNow.value)} would still go unnoticed.`,
  };
}

function doors(missed: number, wired: number): string {
  if (wired === 0) return 'no alarm fitted yet';
  if (missed === 1) return 'that door now has an alarm';
  if (wired === missed) return 'every one of those doors now has an alarm';
  return `${figure(wired)} of those doors now ${wired === 1 ? 'has an alarm' : 'have alarms'}`;
}

/** What the Night Editor is told. A number that is not known is not mentioned. */
export function editorFacts(facts: NightFacts, clock: Clock): EditorFacts {
  const { bugs, unattendedMs, repo, shift } = facts;
  return {
    ...(repo === null ? {} : { repository: repo }),
    ...(shift.endedAt === null ? {} : { date: clock.date(shift.endedAt) }),
    ...(unattendedMs.known ? { 'time the crew worked alone': duration(unattendedMs.value) } : {}),
    'bugs planted': bugs.planted,
    'bugs the tests caught': bugs.caught,
    ...(bugs.missedBefore.known ? { 'bugs the tests missed before the night': bugs.missedBefore.value } : {}),
    ...(bugs.missedNow.known ? { 'bugs the tests still miss now': bugs.missedNow.value } : {}),
    'missed bugs that now set off an alarm': bugs.wired,
    'SonarQube fixes merged': renovations(facts).length,
    'decisions waiting for a human': decisions(facts).length,
    'crashes the crew recovered from': crashes(facts).length,
    'planned kills': facts.drills.length,
  };
}

export type Decision = Readonly<{ title: string; why: string; url: string | null; link: string }>;

/** Everything the crew left for a human, the failed jobs first. */
export function decisions(facts: NightFacts): Decision[] {
  const failed = withOutcome(facts, 'needs-human').map((job) =>
    decision(job, job.title, job.reason ?? 'The crew stopped without recording a reason.'),
  );
  const leftOpen = withOutcome(facts, 'unfinished')
    .filter((job) => job.pullRequest !== null)
    .map((job) => decision(job, `Finish or close: ${job.title}`, 'The shift ended before this job did.'));
  return [...failed, ...leftOpen, ...facts.jobs.flatMap((job) => harmlessClaims(job, facts.holes))];
}

function decision({ pullRequest }: JobFacts, title: string, why: string): Decision {
  const url = webAddress(pullRequest?.url);
  return { title, why, url, link: pullRequest === null ? 'No pull request was opened' : capital(pullRequestName(pullRequest)) };
}

function harmlessClaims(job: JobFacts, holes: readonly Hole[]): Decision[] {
  return holes
    .filter((hole) => job.harmless.includes(hole.key) && hole.alarm === null && hole.harmless !== null)
    .map((hole) =>
      decision(
        job,
        `Is it harmless to write ${hole.replacement} for ${hole.original} at ${placeOf(hole)}?`,
        `Tirion says yes: ${hole.harmless ?? ''}`,
      ),
    );
}

function withOutcome(facts: NightFacts, outcome: JobFacts['outcome']): JobFacts[] {
  return facts.jobs.filter((job) => job.outcome === outcome);
}

export function renovations(facts: NightFacts): JobFacts[] {
  return withOutcome(facts, 'merged').filter((job) => job.kind === 'renovate');
}

export function placeOf({ file, line }: Pick<Hole, 'file' | 'line'>): string {
  return `${file}, line ${line}`;
}

const MOST_BREAK_INS = 8;

/** Break-ins that got an alarm come first, and each function gets a turn before any gets a second one. */
export function bestBreakIns(facts: NightFacts): Hole[] {
  const turns = new Map<string, number>();
  const ranked = facts.holes
    // A hole found again after a renovation was already in the paper under its first key.
    .filter((hole) => hole.look === 0 || hole.alarm !== null)
    .map((hole) => {
      const room = JSON.stringify([hole.alarm === null, hole.file, hole.function]);
      const turn = turns.get(room) ?? 0;
      turns.set(room, turn + 1);
      return { hole, rank: (hole.alarm === null ? 1_000_000 : 0) + turn };
    });
  return ranked
    .toSorted((a, b) => a.rank - b.rank)
    .slice(0, MOST_BREAK_INS)
    .map(({ hole }) => hole)
    .toSorted((a, b) => (a.foundAt ?? '').localeCompare(b.foundAt ?? ''));
}

const ESCAPES = [
  'and walked past the whole test suite',
  'and left without a sound',
  'and was not stopped by a single test',
  'and slipped out again',
];

export function escapeLine(index: number): string {
  return ESCAPES[index % ESCAPES.length] ?? '';
}

export function crashes(facts: NightFacts): Restart[] {
  return facts.restarts.filter((restart) => restart.cause !== 'drill');
}

/** What went wrong, in plain words. Never empty. */
export function corrections(facts: NightFacts, desk: Readonly<{ cut: number; editorFailed: boolean }>, clock: Clock): string[] {
  const wrong = [
    ...processTroubles(facts, clock),
    ...jobTroubles(facts),
    ...reviewTroubles(facts),
    ...planningTroubles(facts),
    said(desk.cut, (n) => `The Night Editor wrote ${count(n, 'sentence')} with a number nobody could source. Cut.`),
    desk.editorFailed ? 'The Night Editor filed no copy, so the lead story is the standard text.' : '',
  ].filter((line) => line !== '');
  return wrong.length === 0 ? ['Nothing went wrong that the ledger knows of.'] : wrong;
}

/** The sentence, or nothing when there is nothing to say. */
function said(value: number, sentence: (value: number) => string): string {
  return value === 0 ? '' : sentence(value);
}

function processTroubles(facts: NightFacts, clock: Clock): string[] {
  const crashed = crashes(facts);
  const at = list(crashed.map((restart) => clock.time(restart.at)));
  return [
    said(crashed.length, (n) => `The crew crashed ${times(n)} and was back at ${at}.`),
    said(facts.restartsNotLogged, (n) => `The crew also started again ${times(n)} without living long enough to log why.`),
    said(
      facts.repeated.finished.length,
      (n) => `${count(n, 'finished step')} ran again after a restart, which should never happen: ${stepNames(facts)}.`,
    ),
    ...waitLines(facts.waits),
  ];
}

function stepNames(facts: NightFacts): string {
  return list(facts.repeated.finished.map(({ job, step }) => `${step} in ${job}`));
}

const WAIT_REASONS: Readonly<Record<string, string>> = {
  quota: 'because Tirion was out of quota',
  connection: 'because the network was gone',
};

function waitLines(waits: readonly Wait[]): string[] {
  return [...Map.groupBy(waits, (wait) => wait.why)].map(([why, group]) => {
    const ms = group.reduce((sum, wait) => sum + wait.ms, 0);
    return `The crew waited ${duration(ms)} ${WAIT_REASONS[why] ?? `for this reason: ${why}`}.`;
  });
}

function jobTroubles(facts: NightFacts): string[] {
  const { mishaps, sessions } = facts;
  return [
    said(mishaps.breaker ?? 0, (n) => `${count(n, 'job')} in a row failed, so the crew stopped taking new work.`),
    said(withOutcome(facts, 'needs-human').length, (n) => `The crew gave up on ${count(n, 'job')} and left ${n === 1 ? 'it' : 'them'} to you.`),
    said(withOutcome(facts, 'unfinished').length, (n) => `${count(n, 'job')} ${n === 1 ? 'was' : 'were'} not finished when the shift ended.`),
    said(mishaps.rejectedChanges, (n) => `${count(n, 'change')} went outside the allowed files and ${n === 1 ? 'was' : 'were'} thrown away.`),
    said(mishaps.failedProofs, (n) => `${count(n, 'proof')} failed: a test was red on the real code, or missed a planted bug.`),
    said(sessions.failed, (n) => `Tirion failed ${times(n)}.`),
    said(sessions.stoppedShort, (n) => `Tirion stopped short ${times(n)}.`),
  ];
}

function reviewTroubles({ gates, mishaps }: NightFacts): string[] {
  return [
    said(gates.all.failed, (n) => `SonarQube turned the crew away ${times(n)}.`),
    said(gates.all.none, (n) => `SonarQube gave no verdict in time ${times(n)}, which counts as not passed.`),
    said(mishaps.failedChecks, (n) => `The tests failed on GitHub's machines ${times(n)}.`),
  ];
}

function planningTroubles({ mishaps, surveyUnfinished }: NightFacts): string[] {
  return [
    said(mishaps.plansWithoutModel, (n) => `The Scout made no usable plan ${times(n)}, so the jobs ran in the standard order.`),
    surveyUnfinished ? 'The last survey was not finished, so there may be more holes than this paper knows of.' : '',
  ];
}

export type Weather = Readonly<{ outlook: string; gate: string; issues: string }>;

export function weather(facts: NightFacts): Weather {
  const { passed, failed, none } = facts.gates.latest;
  const total = passed + failed + none;
  const fixed = renovations(facts).length;
  const fixes = fixed === 0 ? 'No SonarQube fix was merged.' : `${count(fixed, 'SonarQube fix', 'SonarQube fixes')} merged.`;
  const verdicts = [said(passed, (n) => `passed on ${n}`), said(failed, (n) => `failed on ${n}`), said(none, (n) => `gave no verdict on ${n}`)];
  return {
    outlook: outlookOf(facts.gates.latest),
    gate:
      total === 0
        ? `SonarQube's gate was not asked about any pull request.`
        : `Of ${count(total, 'pull request')}, SonarQube's gate ${list(verdicts.filter((verdict) => verdict !== ''))}.`,
    issues: `${fixes} The change in all open issues is left out, because the ledger does not record SonarQube's total.`,
  };
}

function outlookOf({ passed, failed, none }: NightFacts['gates']['latest']): string {
  if (passed + failed + none === 0) return 'No forecast';
  if (failed > 0) return passed > 0 ? 'Unsettled' : 'Stormy';
  return none > 0 ? 'Foggy' : 'Clear';
}

export type Note = Readonly<{ name: string; value: string }>;

export function shiftNotes(facts: NightFacts, clock: Clock): Note[] {
  const { bugs, repeated, sessions, shift } = facts;
  const end = shift.clockedOut ? 'Clocked out' : 'Last entry in the ledger';
  return [
    { name: 'Clocked in', value: shift.startedAt === null ? 'Not recorded' : clock.time(shift.startedAt) },
    { name: end, value: shift.endedAt === null ? 'Not recorded' : clock.time(shift.endedAt) },
    { name: 'Restarts', value: restartNote(facts) },
    { name: 'Steps cut off and run again', value: figure(repeated.interrupted.length) },
    { name: 'Finished steps that ran twice', value: figure(repeated.finished.length) },
    { name: 'Waits', value: waitNote(facts.waits) },
    { name: 'Tirion sessions', value: figure(sessions.count) },
    { name: 'At list prices', value: sessions.costUsd.known ? dollars(sessions.costUsd.value) : `Left out. ${sessions.costUsd.why}` },
    { name: 'Jobs never started', value: figure(facts.jobsNeverStarted) },
    { name: 'Bugs that hung the tests', value: `${figure(bugs.timedOut)}${bugs.timedOut === 0 ? '' : ', counted as caught'}` },
    ...(bugs.wiredLater === 0 ? [] : [{ name: 'Alarms for holes found later', value: figure(bugs.wiredLater) }]),
  ];
}

function restartNote(facts: NightFacts): string {
  const total = facts.restarts.length + facts.restartsNotLogged;
  const drills = facts.restarts.length - crashes(facts).length;
  if (total === 0) return '0';
  return `${figure(total)}, ${drills === 0 ? 'none' : figure(drills)} of them planned`;
}

function waitNote(waits: readonly Wait[]): string {
  const ms = waits.reduce((sum, wait) => sum + wait.ms, 0);
  return waits.length === 0 ? '0' : `${figure(waits.length)}, ${duration(ms)} in all`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
