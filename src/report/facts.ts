import { endOfShift } from '../crew/pace.ts';
import type { BreakIn, Job, Ledger, LedgerEvent } from '../ledger.ts';
import { asData, dataOf, numberIn, textIn, textsIn } from './read.ts';
import type { Data } from './read.ts';

/** A number that cannot be known carries the reason, so nobody prints it as zero. */
export type Known<T> = Readonly<{ known: true; value: T } | { known: false; why: string }>;

export type PullRequest = Readonly<{ number: number | null; url: string | null }>;

export type Alarm = Readonly<{
  at: string | null;
  pullRequest: PullRequest | null;
  /** The name of the test that catches the bug. Null when the ledger does not give it. */
  test: string | null;
}>;

/** Set for a hole that an alarm for another bug closed too, as a later job found out. */
export type CaughtByNow = Readonly<{
  at: string;
  /** The alarm file that caught it, when the tests named it. */
  file: string | null;
  /** The pull request that brought the alarm, when only one can have. */
  pullRequest: PullRequest | null;
}>;

/** A planted bug that the tests missed. */
export type Hole = Readonly<{
  key: string;
  file: string;
  line: number;
  function: string | null;
  original: string;
  replacement: string;
  foundAt: string | null;
  /** How many tests the bug got past. Null when the ledger does not say. */
  tests: number | null;
  /**
   * 0 when the first survey of the file found it, 1 for the second, and so on.
   * Null when it comes from a survey that was given up and started afresh.
   */
  look: number | null;
  /** True when the newest look at the file missed it and nothing has caught it since. */
  open: boolean;
  /** Set when a merged pull request holds a test that was proven to catch this bug. */
  alarm: Alarm | null;
  caughtByNow: CaughtByNow | null;
  /** Tirion's latest reason for calling the bug harmless. A human has not confirmed it. */
  harmless: string | null;
  /** How many times Tirion was asked and called it harmless: 0, 1 or 2. With an alarm, the last answer was a test. */
  opinions: number;
  /** When an earlier night was told that the bug is harmless. Null when this night asked. */
  harmlessSince: string | null;
  /** True when an earlier night had called the bug harmless, whatever became of it tonight. */
  calledBefore: boolean;
  /** True when an earlier look of this night had found the same bug. */
  isRepeat: boolean;
  /**
   * True when a job that the last look made was given the bug. Then no earlier job of this night had dealt with it, but
   * an earlier night can have called it harmless in a function that has changed since.
   */
  isLeftover: boolean;
}>;

/**
 * `caught`: the tests caught the bugs of the job before it began, thanks to an earlier alarm. `moot`: what the job was
 * for was gone. The crew logs both as `harmless`, but nobody called anything harmless there.
 */
export type JobOutcome = 'merged' | 'needs-human' | 'harmless' | 'caught' | 'moot' | 'unfinished';

/**
 * What SonarQube said about the issue after the merge. `unknown` when it had no answer in time, and `pending` when the
 * repair is on the branch of the night: SonarQube has nothing to say about it before a human merges that, and the crew
 * does not ask afterwards.
 */
export type LastWord = 'gone' | 'open' | 'unknown' | 'pending';

export type SonarIssue = Readonly<{ key: string | null; rule: string | null; message: string | null }>;

export type JobFacts = Readonly<{
  id: string;
  kind: string;
  title: string;
  file: string | null;
  function: string | null;
  /** The keys of the holes the job was given. */
  holes: readonly string[];
  issue: SonarIssue | null;
  /** Only for a merged renovation. Null in a ledger from before the crew asked SonarQube again. */
  lastWord: LastWord | null;
  outcome: JobOutcome;
  reason: string | null;
  /** True when Tirion said that the issue cannot be fixed here, and changed nothing. The outcome is `needs-human`. */
  refused: boolean;
  /** False when the crew left the job to the human without a single step. */
  begun: boolean;
  /** How many tries it took, as far as the ledger numbers them. */
  tries: number;
  startedAt: string;
  /** The last sign of life when the job did not finish. */
  endedAt: string;
  mergedAt: string | null;
  pullRequest: PullRequest | null;
  /** Set for a job of an earlier night whose open pull request this night only had to merge. */
  earlier: Readonly<{ night: string; closes: number }> | null;
}>;

/** Something that an earlier night left to the human and that still waits. */
export type Waiting = Readonly<{
  title: string;
  reason: string | null;
  since: string | null;
  file: string | null;
  function: string | null;
  kind: string;
  /** As in `JobFacts`. Only then does the ledger give the issue. */
  refused: boolean;
  issue: SonarIssue | null;
  /** The keys that its bugs have tonight. */
  holes: readonly string[];
  pullRequest: PullRequest | null;
  /** True when the pull request is open. */
  isOpen: boolean;
}>;

/** A place in the project's own code where Tirion says that something is wrong. Nobody has confirmed it. */
export type Noticed = Readonly<{
  file: string | null;
  function: string | null;
  /** The first remark about the place, and the code that shows it. */
  what: string;
  code: string | null;
  /** How many jobs met it. */
  jobs: number;
  /** How many more remarks one and the same job made about the place. */
  more: number;
}>;

/** What came of one night, or of many. */
export type Totals = Readonly<{
  /** Bugs that no longer get past the tests. */
  closed: number;
  /** Merged renovations after which SonarQube no longer reports the issue. */
  fixes: number;
  /** Pull requests that were merged. */
  merged: number;
}>;

/** What the crew knew of earlier nights when it clocked in. */
export type EarlierNights = Readonly<{ count: number; unreadable: readonly string[]; totals: Totals }>;

/** A renovation whose tests were green while planted bugs that they used to catch got past them. */
export type SentBack = Readonly<{
  job: JobFacts;
  /** How many different bugs got past, over all those tries. */
  bugs: number;
  tries: number;
  /** True when the first try of the job was the only one of them. */
  isFirstTry: boolean;
  /** True when the job ended with the try right after the last of them. */
  isNextTheLast: boolean;
}>;

export type Restart = Readonly<{
  at: string;
  cause: string | null;
  step: string | null;
  number: number | null;
  of: number | null;
}>;

export type RepeatedStep = Readonly<{ job: string; step: string }>;

export type Wait = Readonly<{ at: string; endedAt: string; why: string; ms: number }>;

/** A rest that the crew took because too many jobs in a row had failed. */
export type Rest = Readonly<{
  at: string;
  endedAt: string;
  ms: number;
  failures: number;
  /** What all of those failures had in common. Null where they differ, or the ledger does not say. */
  common: Readonly<{ reason: string | null; step: string | null; file: string | null }>;
}>;

/** The newest survey of a file that was surveyed more than once, or a later look at one function of it. */
export type LaterLook = Readonly<{ file: string; function?: string | null; at: string }>;

/** The look at every file at the end of the night: when it ended, or why there was none. */
export type LastLook = Readonly<{ at: string } | { skipped: string }>;

export type GateVerdict = 'passed' | 'failed' | 'none';

/** What SonarQube and GitHub said about the last commit of a night. */
export type BranchVerdict = Readonly<{
  head: string;
  gate: GateVerdict;
  newIssues: number;
  checks: GateVerdict;
  /** GitHub's own word, such as `BLOCKED` or `DIRTY`. */
  mergeState: string | null;
}>;

/** The branch of a night whose work only a human merges. */
export type NightBranch = Readonly<{
  name: string;
  /** The default branch. */
  into: string;
  /** The jobs that were merged into it. */
  alarms: number;
  repairs: number;
  /** Null until the first merge. */
  pullRequest: PullRequest | null;
  /** What somebody did with the pull request while the crew was still at work. */
  decided: 'merged' | 'closed' | null;
  /**
   * How many of the jobs the pull request did not list yet when the crew last saw it open. When somebody has merged it
   * since, the ledger cannot tell whether they were in it.
   */
  notListed: number;
  verdict: BranchVerdict | null;
}>;

export type NightFacts = Readonly<{
  /** The night's number. */
  edition: Known<string>;
  repo: string | null;
  /** Null when the crew merged into the default branch itself. */
  branch: NightBranch | null;
  shift: Readonly<{
    startedAt: string | null;
    /** The clock-out, or the last event when there is none yet. */
    endedAt: string | null;
    clockedOut: boolean;
    /**
     * Set when somebody stopped the crew. `earlyMs` is how long before the planned end that was, and null when the
     * ledger does not give that end or it had passed.
     */
    stopped: Readonly<{ at: string; earlyMs: number | null }> | null;
  }>;
  unattendedMs: Known<number>;
  /** Every place for a bug counts once: `planted` is always `caught` and `missedBefore` together. */
  bugs: Readonly<{
    /** Bugs planted in the first look at each file. */
    planted: number;
    /** How many of `planted` the tests caught. Includes `timedOut`, because a test run that hangs is noticed. */
    caught: number;
    timedOut: number;
    /** Bugs planted in any later look, at a function or at the whole file. None of them is in `planted`. */
    plantedAgain: number;
    /** Holes found by the first look at each file. */
    missedBefore: Known<number>;
    /** How many of `missedBefore` now set off an alarm, their own or one for another bug. */
    wired: number;
    /** Holes found by a later look that now set off an alarm. */
    wiredLater: number;
    /** Holes that set off no alarm in the newest finished look at each file, harmless ones included. */
    missedNow: Known<number>;
  }>;
  /** In the order in which they finished. */
  laterLooks: readonly LaterLook[];
  /** Null when the ledger says nothing about one. */
  lastLook: LastLook | null;
  surveyUnfinished: boolean;
  /** The tests that passed when the first survey began. Null when the ledger does not say. */
  tests: number | null;
  /** SonarQube's total on the default branch. Null when the ledger does not give it. */
  openIssues: Readonly<{ before: number | null; after: number | null }>;
  holes: readonly Hole[];
  /** How many of `bugs.missedBefore` an earlier night had already called harmless. */
  knownHarmless: number;
  /** Every job that started, in order. */
  jobs: readonly JobFacts[];
  /** One entry for each job, in the order of the jobs. */
  sentBack: readonly SentBack[];
  jobsNeverStarted: number;
  /** Oldest first. */
  waiting: readonly Waiting[];
  /** One entry for each place, in the order in which they were first met. */
  noticed: readonly Noticed[];
  /** Null when the ledger says nothing about them. */
  earlier: EarlierNights | null;
  restarts: readonly Restart[];
  /** Restarts the ledger counted but the crew did not live long enough to log. */
  restartsNotLogged: number;
  drills: readonly string[];
  repeated: Readonly<{
    /** Steps that a restart cut off and that ran again, as planned. */
    interrupted: readonly RepeatedStep[];
    /** Steps that had finished and still ran again after a restart. There should be none. */
    finished: readonly RepeatedStep[];
  }>;
  waits: readonly Wait[];
  rests: readonly Rest[];
  gates: Readonly<{
    /** The last verdict on each pull request. */
    latest: Readonly<Record<GateVerdict, number>>;
    /** Every verdict of the night. */
    all: Readonly<Record<GateVerdict, number>>;
  }>;
  /** `hung` counts the times that the crew ended a run because Tirion had waited too long for one command. */
  sessions: Readonly<{ count: number; costUsd: Known<number>; failed: number; stoppedShort: number; hung: number }>;
  /** Set when the limit let no new job begin. `costUsd` is null when a session had no price. */
  spendingLimit: Readonly<{ at: string; maxCostUsd: number; costUsd: number | null; why: string }> | null;
  mishaps: Readonly<{
    rejectedChanges: number;
    /** Without the proofs that `sentBack` tells of. */
    failedProofs: number;
    failedChecks: number;
    plansWithoutModel: number;
    /** How many jobs in a row had failed when the crew stopped for good. A crew that rested has `rests` instead. */
    breaker: number | null;
  }>;
}>;

export type NightRecord = Pick<Ledger, 'boots' | 'breakIns' | 'jobs' | 'events'>;

type Events = readonly LedgerEvent[];

/** Every fact of the night, computed from the ledger and nothing else. */
export function nightFacts(ledger: NightRecord): NightFacts {
  const events = ledger.events();
  const rows = ledger.jobs();
  const breakIns = ledger.breakIns();
  const shift = shiftOf(events);
  const jobs = startedJobs(events, rows);
  const looks = new Looks(events, breakIns);
  const holes = holesOf(breakIns, events, jobs, looks);
  const started = new Set(jobs.map((job) => job.id));
  const restarts = ofKind(events, 'restart').map(restartOf);
  const bootedAgain = ledger.boots().filter((boot) => boot.kind === 'restart').length;

  return {
    ...clockIn(events),
    branch: branchOf(events, jobs),
    shift,
    unattendedMs: unattended(shift),
    bugs: bugCounts(breakIns, holes, looks),
    laterLooks: looks.later(),
    lastLook: lastLookOf(events),
    surveyUnfinished: looks.unfinished,
    tests: numberIn(dataOf(ofKind(events, 'survey-started')[0]), 'tests'),
    openIssues: {
      before: numberIn(dataOf(ofKind(events, 'clock-in')[0]), 'openIssues'),
      after: numberIn(dataOf(ofKind(events, 'clock-out').at(-1)), 'openIssues'),
    },
    holes,
    knownHarmless: knownHarmlessIn(looks.first, events),
    jobs,
    sentBack: sentBackOf(events, jobs),
    // After the last look, new jobs took the place of the ones that had not begun.
    jobsNeverStarted: rows.filter((row) => !started.has(row.id) && row.outcome === null && !NOT_PLANNED.has(row.state)).length,
    waiting: waitingOf(events),
    noticed: noticedOf(events),
    earlier: earlierNights(events),
    restarts,
    restartsNotLogged: Math.max(0, bootedAgain - restarts.length),
    drills: ofKind(events, 'drill').map((event) => event.time),
    repeated: repeatedSteps(events),
    waits: waitsOf(events, shift.endedAt),
    rests: restsOf(events, jobs, shift.endedAt),
    gates: gatesOf(events),
    sessions: sessionsOf(events),
    spendingLimit: spendingLimitOf(events),
    mishaps: mishapsOf(events, jobs),
  };
}

/** Jobs that another one took the place of, and those of an earlier night whose pull request is not merged yet. */
const NOT_PLANNED: ReadonlySet<string> = new Set(['replaced', 'adopted']);

/** What this night alone achieved. */
export function totalsOf({ bugs, jobs }: NightFacts): Totals {
  const merged = jobs.filter(({ outcome }) => outcome === 'merged');
  // The holes of an earlier night's job are not in this night's survey, because its alarm was merged before.
  const closedForEarlier = merged.reduce((sum, { earlier }) => sum + (earlier?.closes ?? 0), 0);
  return {
    closed: bugs.wired + bugs.wiredLater + closedForEarlier,
    fixes: jobs.filter(isFix).length,
    merged: merged.length,
  };
}

/** A merged renovation that SonarQube confirmed. An older ledger does not know, and there every merged one counts. */
export function isFix({ kind, outcome, lastWord }: JobFacts): boolean {
  return kind === 'renovate' && outcome === 'merged' && (lastWord === null || lastWord === 'gone');
}

function earlierNights(events: Events): EarlierNights | null {
  const event = ofKind(events, 'earlier-nights').at(-1);
  if (event === undefined) return null;
  const data = dataOf(event);
  const totals = asData(data['totals']);
  return {
    count: textsIn(data, 'nights').length,
    unreadable: textsIn(data, 'unreadable'),
    totals: {
      closed: numberIn(totals, 'closed') ?? 0,
      fixes: numberIn(totals, 'fixes') ?? 0,
      merged: numberIn(totals, 'merged') ?? 0,
    },
  };
}

/** The crew tells of a job at clock-in, and again when tonight's survey has looked at its bugs. The last word counts. */
function waitingOf(events: Events): Waiting[] {
  const last = new Map(ofKind(events, 'waiting').map((event) => [textIn(dataOf(event), 'waitsFor'), dataOf(event)]));
  return [...last.values()]
    .filter((data) => data['settled'] !== true)
    .map((data) => {
      const pullRequest = { number: numberIn(data, 'number'), url: textIn(data, 'url') };
      return {
        title: textIn(data, 'title') ?? 'A job of an earlier night',
        reason: textIn(data, 'reason'),
        since: textIn(data, 'since'),
        file: textIn(data, 'file'),
        function: textIn(data, 'function'),
        kind: textIn(data, 'jobKind') ?? 'wire',
        refused: data['refused'] === true,
        issue: issueOf(data['issue']),
        holes: textsIn(data, 'holes'),
        pullRequest: pullRequest.url === null ? null : pullRequest,
        isOpen: data['open'] === true,
      };
    });
}

function noticedOf(events: Events): Noticed[] {
  const remarks = ofKind(events, 'noticed').flatMap((event) => {
    const data = dataOf(event);
    const what = textIn(data, 'what');
    if (what === null) return [];
    return [{ job: event.job, what, file: textIn(data, 'file'), function: textIn(data, 'function'), code: textIn(data, 'code') }];
  });
  // Without a file, nothing says that two remarks are about the same place.
  const places = Map.groupBy(remarks, ({ file, function: name, what }) => JSON.stringify(file === null ? [what] : [file, name]));
  return [...places.values()].flatMap((met) => {
    const [first] = met;
    if (first === undefined) return [];
    const { job: _job, ...remark } = first;
    const perJob = [...Map.groupBy(met, ({ job }) => job).values()].map((own) => new Set(own.map(({ what }) => what)).size);
    return [{ ...remark, jobs: perJob.length, more: Math.max(...perJob) - 1 }];
  });
}

function ofKind(events: Events, kind: string): LedgerEvent[] {
  return events.filter((event) => event.kind === kind);
}

function unknown(why: string): Known<never> {
  return { known: false, why };
}

function known<T>(value: T): Known<T> {
  return { known: true, value };
}

function clockIn(events: Events): Pick<NightFacts, 'edition' | 'repo'> {
  const data = dataOf(ofKind(events, 'clock-in')[0]);
  const night = numberIn(data, 'night') ?? textIn(data, 'night');
  return {
    edition: night === null ? unknown('The ledger does not give the night a number.') : known(String(night)),
    repo: textIn(data, 'repo'),
  };
}

function branchOf(events: Events, jobs: readonly JobFacts[]): NightBranch | null {
  const data = dataOf(ofKind(events, 'clock-in')[0]);
  const name = textIn(data, 'branch');
  if (data['merge'] !== 'human' || name === null) return null;
  const merged = jobs.filter(({ outcome }) => outcome === 'merged');
  const repairs = merged.filter(({ kind }) => kind === 'renovate').length;
  const opened = ofKind(events, 'night-pull-request').at(-1);
  const listed = textsIn(dataOf(opened), 'jobs');
  const state = textIn(dataOf(ofKind(events, 'night-decided').at(-1)), 'state');
  return {
    name,
    into: textIn(data, 'into') ?? 'the default branch',
    alarms: merged.length - repairs,
    repairs,
    pullRequest: opened === undefined ? null : { number: numberIn(dataOf(opened), 'number'), url: textIn(dataOf(opened), 'url') },
    decided: state === 'merged' || state === 'closed' ? state : null,
    notListed: merged.filter(({ id }) => !listed.includes(id)).length,
    verdict: branchVerdict(ofKind(events, 'night-verdict').at(-1)),
  };
}

function branchVerdict(event: LedgerEvent | undefined): BranchVerdict | null {
  if (event === undefined) return null;
  const data = dataOf(event);
  const { issues } = data;
  return {
    head: textIn(data, 'head') ?? '',
    gate: verdictOf(textIn(data, 'status')),
    newIssues: Array.isArray(issues) ? issues.length : 0,
    checks: verdictOf(textIn(data, 'checksStatus')),
    mergeState: textIn(data, 'mergeState'),
  };
}

function shiftOf(events: Events): NightFacts['shift'] {
  const clockOut = ofKind(events, 'clock-out').at(-1);
  return {
    startedAt: ofKind(events, 'clock-in')[0]?.time ?? null,
    endedAt: (clockOut ?? events.at(-1))?.time ?? null,
    clockedOut: clockOut !== undefined,
    stopped: clockOut !== undefined && textIn(dataOf(clockOut), 'reason') === 'stopped' ? stoppedAt(events, clockOut.time) : null,
  };
}

function stoppedAt(events: Events, at: string): NightFacts['shift']['stopped'] {
  const [clockedIn] = ofKind(events, 'clock-in');
  const hours = numberIn(dataOf(clockedIn), 'hours') ?? undefined;
  const until = textIn(dataOf(clockedIn), 'until') ?? undefined;
  if (clockedIn === undefined || (hours === undefined && until === undefined)) return { at, earlyMs: null };
  const earlyMs = endOfShift(new Date(clockedIn.time), { hours, until }) - Date.parse(at);
  return { at, earlyMs: earlyMs > 0 ? earlyMs : null };
}

function unattended({ startedAt, endedAt }: NightFacts['shift']): Known<number> {
  if (startedAt === null || endedAt === null) return unknown('The ledger has no clock-in, so the hours are not known.');
  return known(Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)));
}

function startedJobs(events: Events, rows: readonly Job[]): JobFacts[] {
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  const eventsOf = Map.groupBy(events, (event) => event.job);
  const ids = new Set(ofKind(events, 'job-started').flatMap((event) => event.job ?? []));
  const words = lastWordsOf(events);
  return [...ids].map((id) => {
    const job = jobOf(id, eventsOf.get(id) ?? [], rowOf.get(id));
    const isRepair = job.kind === 'renovate' && job.outcome === 'merged';
    return isRepair ? { ...job, lastWord: words(id) } : job;
  });
}

/** By the id of the renovation. A crew that asks again and then dies for good can leave one without an answer. */
function lastWordsOf(events: Events): (renovation: string) => LastWord | null {
  const told = new Map(ofKind(events, 'last-word').map((event) => [textIn(dataOf(event), 'renovation'), dataOf(event)['gone']]));
  const { confirmsFixes, merge } = dataOf(ofKind(events, 'clock-in')[0]);
  const asks = confirmsFixes === true;
  return (renovation) => {
    if (merge === 'human') return 'pending';
    if (!told.has(renovation)) return asks ? 'unknown' : null;
    const gone = told.get(renovation);
    if (typeof gone !== 'boolean') return 'unknown';
    return gone ? 'gone' : 'open';
  };
}

function jobOf(id: string, own: Events, row: Job | undefined): JobFacts {
  const started = ofKind(own, 'job-started')[0];
  const finished = ofKind(own, 'job-finished').at(-1);
  const data = dataOf(started);
  const outcome = outcomeOf(own, row);
  const startedAt = started?.time ?? '';
  const night = textIn(data, 'night');
  return {
    id,
    kind: textIn(data, 'jobKind') ?? row?.kind ?? 'wire',
    title: textIn(data, 'title') ?? row?.title ?? id,
    file: textIn(data, 'file'),
    function: textIn(data, 'function'),
    holes: textsIn(data, 'holes'),
    issue: issueOf(data['issue']),
    lastWord: null,
    outcome,
    reason: textIn(dataOf(finished), 'reason') ?? row?.reason ?? null,
    refused: outcome === 'needs-human' && dataOf(finished)['refused'] === true,
    begun: own.some(({ kind }) => kind !== 'job-started' && kind !== 'job-finished'),
    tries: Math.max(1, ...own.map((event) => numberIn(dataOf(event), 'attempt') ?? 1)),
    startedAt,
    endedAt: (finished ?? own.at(-1))?.time ?? startedAt,
    mergedAt: outcome === 'merged' ? (mergeOf(own)?.time ?? null) : null,
    pullRequest: pullRequestOf(own, row),
    earlier: night === null ? null : { night, closes: numberIn(data, 'closes') ?? 0 },
  };
}

/** Those that the crew logs. */
const OUTCOMES: readonly JobOutcome[] = ['merged', 'needs-human', 'harmless'];

/** A merge counts even when the crew was killed before it could close the job. */
function outcomeOf(own: Events, row: Job | undefined): JobOutcome {
  if (ofKind(own, 'merged').length > 0 || typeof row?.mergeCommit === 'string') return 'merged';
  const told = textIn(dataOf(ofKind(own, 'job-finished').at(-1)), 'outcome') ?? row?.outcome;
  const outcome = OUTCOMES.find((known) => known === told) ?? 'unfinished';
  if (outcome !== 'harmless' || ofKind(own, 'harmless').length > 0) return outcome;
  return own.some(isCaughtByNow) ? 'caught' : 'moot';
}

function mergeOf(own: Events): LedgerEvent | undefined {
  return ofKind(own, 'merged')[0] ?? ofKind(own, 'job-finished').at(-1);
}

function issueOf(value: unknown): SonarIssue | null {
  if (typeof value === 'string') return { key: value, rule: null, message: null };
  const data = asData(value);
  const issue = { key: textIn(data, 'key'), rule: textIn(data, 'rule'), message: textIn(data, 'message') };
  return Object.values(issue).every((part) => part === null) ? null : issue;
}

export function pullRequestOf(own: Events, row: Job | undefined): PullRequest | null {
  const opened = ofKind(own, 'pull-request').at(-1);
  if (opened !== undefined) {
    const data = dataOf(opened);
    return { number: numberIn(data, 'number'), url: textIn(data, 'url') };
  }
  const saved = row?.pullRequest ?? null;
  if (saved === null) return null;
  const digits = /(?:^|\/pull\/|#)(\d+)$/.exec(saved)?.[1];
  return { number: digits === undefined ? null : Number(digits), url: URL.canParse(saved) ? saved : null };
}

/** A finished survey, from its first start to its finish. */
type Survey = Readonly<{
  files: readonly string[];
  start: number;
  end: number;
  endedAt: string;
  /** How many of its bugs the ledger already knew when it started. */
  alreadyKnown: number;
  /** True when an earlier try was given up and this one started from scratch. */
  isFresh: boolean;
  planted: number;
  /** The keys of all bugs that it missed. Null in a ledger from before the crew wrote them down. */
  missed: readonly string[] | null;
}>;

/** A look at one function after its renovation. It replaces what was known about that function, and nothing else. */
type FunctionLook = Readonly<{
  file: string;
  function: string | null;
  end: number;
  endedAt: string;
  replaces: readonly string[];
  missed: readonly string[];
}>;

function functionLooks(events: Events): FunctionLook[] {
  return ofKind(events, 'look-finished').map((event) => {
    const data = dataOf(event);
    return {
      file: textIn(data, 'file') ?? '',
      function: textIn(data, 'function'),
      end: event.id,
      endedAt: event.time,
      replaces: textsIn(data, 'replaces'),
      missed: textsIn(data, 'missed'),
    };
  });
}

/**
 * The break-ins of the first look at each file. The ledger keeps break-ins in
 * the order in which they were planted, so once a file has been surveyed, all
 * that follow in it belong to a later look.
 */
function plantedFirst(events: Events, surveys: readonly Survey[], breakIns: readonly BreakIn[]): BreakIn[] {
  const laterFrom = laterStarts(events, surveys);
  const early = breakIns.filter(({ file }, index) => index < (laterFrom.get(file) ?? Infinity));
  const bySurvey = Map.groupBy(early, ({ file }) => surveys.find(({ files }) => files.includes(file)));
  return [...bySurvey].flatMap(([survey, own]) => {
    if (survey === undefined) return own;
    // The bugs of a try that was given up come first. The first real shift logged a later look only as a note, and its bugs come last.
    return survey.isFresh ? own.slice(-survey.planted) : own.slice(0, survey.planted);
  });
}

/** For each file that was looked at again, how many break-ins the ledger held when that began. */
function laterStarts(events: Events, surveys: readonly Survey[]): Map<string, number> {
  const laterFrom = new Map<string, number>();
  for (const event of events.filter(({ kind }) => kind === 'survey-started' || kind === 'look-started')) {
    const data = dataOf(event);
    const before = surveys.filter(({ end }) => end < event.id);
    // An older ledger does not give the number, but its surveys say how many bugs each of them planted.
    const start =
      numberIn(data, 'breakInsBefore') ?? before.reduce((sum, { planted, alreadyKnown }) => sum + planted - alreadyKnown, 0);
    for (const file of [...textsIn(data, 'files'), textIn(data, 'file') ?? '']) {
      const isLater = before.some(({ files }) => files.includes(file));
      if (isLater && !laterFrom.has(file)) laterFrom.set(file, start);
    }
  }
  return laterFrom;
}

function lastLookOf(events: Events): LastLook | null {
  const end = ofKind(events, 'last-look')[0];
  if (end === undefined) return null;
  const skipped = textIn(dataOf(end), 'skipped');
  if (skipped !== null) return { skipped };
  // When nothing had changed since the first look, no survey was needed.
  const survey = ofKind(events, 'survey-finished').findLast((event) => dataOf(event)['last'] === true);
  return { at: (survey ?? end).time };
}

function filesOf(event: LedgerEvent): string[] {
  return textsIn(dataOf(event), 'files');
}

/** How many break-ins of the survey were on record when it started. */
function knownAt(event: LedgerEvent): number {
  return numberIn(dataOf(event), 'alreadyKnown') ?? 0;
}

function finishedSurveys(events: Events): Survey[] {
  const starts = ofKind(events, 'survey-started');
  const lastEnd = new Map<string, number>();
  return ofKind(events, 'survey-finished').flatMap((finish) => {
    const last = starts.findLast((event) => event.id < finish.id);
    if (last === undefined) return [];
    const files = filesOf(last);
    const name = JSON.stringify(files);
    const since = lastEnd.get(name) ?? 0;
    lastEnd.set(name, finish.id);
    // A survey that was killed starts again and carries on. One that knows nothing yet starts from scratch.
    const tries = starts.filter(
      (event) => event.id > since && event.id < finish.id && JSON.stringify(filesOf(event)) === name,
    );
    const start = tries.findLast((event) => knownAt(event) === 0) ?? tries[0] ?? last;
    const isFresh = start !== (tries[0] ?? last);
    const planted = numberIn(dataOf(finish), 'planted') ?? 0;
    const missed = Array.isArray(dataOf(finish)['missed']) ? textsIn(dataOf(finish), 'missed') : null;
    return [{ files, start: start.id, end: finish.id, endedAt: finish.time, alreadyKnown: knownAt(start), isFresh, planted, missed }];
  });
}

/**
 * The crew can survey a file again later in the night. It then finds the open
 * holes a second time under new keys. This tells the looks at a file apart, so
 * that no hole counts twice and the newest verdicts win.
 */
class Looks {
  readonly unfinished: boolean;
  /** What the first look at each file planted. */
  readonly first: readonly BreakIn[];
  readonly #byFile = new Map<string, Survey[]>();
  /** The looks at single functions since the newest survey of the file. */
  readonly #functions = new Map<string, FunctionLook[]>();
  /** The keys of the bugs that the newest looks missed, for each file that a survey has finished. */
  readonly #missed = new Map<string, Set<string>>();

  constructor(events: Events, breakIns: readonly BreakIn[]) {
    const fileOf = new Map<string | null, string>(breakIns.map((breakIn) => [breakIn.key, breakIn.file]));
    const found = ofKind(events, 'break-in').map((event) => {
      const key = textIn(dataOf(event), 'key') ?? '';
      return { id: event.id, key, file: fileOf.get(key) };
    });
    const surveys = finishedSurveys(events);
    this.first = plantedFirst(events, surveys, breakIns);
    const looks = [...surveys, ...functionLooks(events)].toSorted((a, b) => a.end - b.end);
    for (const look of looks) {
      if ('replaces' in look) {
        this.#lookAtFunction(look);
        continue;
      }
      const foundIn = found.filter(({ id }) => id > look.start && id < look.end);
      const missed = look.missed ?? foundIn.map(({ key }) => key);
      // An older ledger can list a file whose verdicts were only taken over from an earlier survey. That is no new look.
      const files = [...new Set(look.files)].filter(
        (file) => look.missed !== null || !this.#byFile.has(file) || look.alreadyKnown === 0 || foundIn.some((hole) => hole.file === file),
      );
      for (const file of files) {
        this.#byFile.set(file, [...this.#of(file), look]);
        this.#missed.set(file, new Set(missed.filter((key) => fileOf.get(key) === file)));
        this.#functions.delete(file);
      }
    }
    const lastOf = (kind: string): number => ofKind(events, kind).at(-1)?.id ?? 0;
    this.unfinished = lastOf('survey-started') > lastOf('survey-finished');
  }

  #of(file: string): Survey[] {
    return this.#byFile.get(file) ?? [];
  }

  /** Which look at the file an event belongs to. Null when that survey was given up and started afresh. */
  at(file: string, eventId: number): number | null {
    const looks = this.#of(file);
    const index = looks.findIndex((look) => eventId < look.end);
    if (index === -1) return looks.length;
    return eventId < (looks[index]?.start ?? 0) ? null : index;
  }

  /** True when the newest look missed the bug. Until a survey of the file has finished, every hole in it counts. */
  isMissed(file: string, key: string): boolean {
    return this.#missed.get(file)?.has(key) ?? true;
  }

  #lookAtFunction(look: FunctionLook): void {
    const missed = this.#missed.get(look.file);
    if (missed === undefined) return;
    for (const key of look.replaces) missed.delete(key);
    for (const key of look.missed) missed.add(key);
    this.#functions.set(look.file, [...(this.#functions.get(look.file) ?? []), look]);
  }

  /** The newest look at each file that had more than one, and the looks at single functions since. */
  later(): LaterLook[] {
    const files = [...this.#byFile]
      .filter(([, looks]) => looks.length > 1)
      .map(([file, looks]): LaterLook => ({ file, at: looks.at(-1)?.endedAt ?? '' }));
    const functions = [...this.#functions.values()].flat().map((look): LaterLook => ({ file: look.file, function: look.function, at: look.endedAt }));
    return [...files, ...functions].toSorted((a, b) => a.at.localeCompare(b.at));
  }
}

function holesOf(breakIns: readonly BreakIn[], events: Events, jobs: readonly JobFacts[], looks: Looks): Hole[] {
  const found = new Map(ofKind(events, 'break-in').map((event) => [textIn(dataOf(event), 'key'), event]));
  const claims = harmlessClaims(events);
  const caught = new Map(events.filter(isCaughtByNow).map((event) => [textIn(dataOf(event), 'key'), event]));
  // A test that was written for another bug can catch this one too, and then it was not harmless.
  for (const key of caught.keys()) claims.delete(key);
  const alarms = alarmsOf(events, jobs);
  const calledBefore = harmlessBefore(events);
  const lastJobs = new Set(textsIn(dataOf(ofKind(events, 'last-look')[0]), 'jobs'));
  const leftovers = new Set(jobs.filter(({ id }) => lastJobs.has(id)).flatMap((job) => job.holes));
  const surveys = events.filter(({ kind }) => kind === 'survey-started' || kind === 'look-started');
  /** For each bug, the look that found it first. */
  const firstLooks = new Map<string, number>();
  return breakIns
    .filter((breakIn) => breakIn.verdict === 'got-away')
    .map(({ key, file, line, function: name, original, replacement }) => {
      const event = found.get(key);
      const survey = surveys.findLast(({ id }) => event !== undefined && id < event.id);
      const look = event === undefined ? 0 : looks.at(file, event.id);
      const alarm = alarms.get(key) ?? null;
      const caughtByNow = caughtByNowOf(caught.get(key), event?.time ?? '', jobs);
      const change = changeOf({ file, function: name, original, replacement });
      const lookedFrom = survey?.id ?? 0;
      // What a survey found that was given up is not in the paper, so it makes nothing old.
      if (look !== null && !firstLooks.has(change)) firstLooks.set(change, lookedFrom);
      return {
        key,
        file,
        line,
        function: name,
        original,
        replacement,
        foundAt: event?.time ?? null,
        tests: numberIn(dataOf(survey), 'tests'),
        look,
        open: alarm === null && caughtByNow === null && looks.isMissed(file, key),
        alarm,
        caughtByNow,
        harmless: harmlessReason(claims.get(key)),
        opinions: opinionsOf(claims.get(key)),
        harmlessSince: textIn(claims.get(key) ?? {}, 'since'),
        calledBefore: calledBefore.has(key),
        isRepeat: (firstLooks.get(change) ?? lookedFrom) < lookedFrom,
        isLeftover: leftovers.has(key),
      };
    });
}

/** The same for a bug that was found again on another line. */
export function changeOf(hole: Pick<Hole, 'file' | 'function' | 'original' | 'replacement'>): string {
  return JSON.stringify([hole.file, hole.function, hole.original, hole.replacement]);
}

/** By the key of the bug: what earlier nights said about those that they called harmless. */
function harmlessBefore(events: Events): Map<string | null, Data> {
  const claims = ofKind(events, 'harmless-before').flatMap((event) => {
    const { bugs } = dataOf(event);
    return Array.isArray(bugs) ? bugs.map(asData) : [];
  });
  return new Map(claims.map((claim) => [textIn(claim, 'key'), claim]));
}

/** By the key of the bug: those that earlier nights called harmless, and then this night's. */
function harmlessClaims(events: Events): Map<string | null, Data> {
  const tonight = ofKind(events, 'harmless').map(dataOf);
  return new Map([...harmlessBefore(events), ...tonight.map((claim) => [textIn(claim, 'key'), claim] as const)]);
}

function knownHarmlessIn(first: readonly BreakIn[], events: Events): number {
  const before = harmlessBefore(events);
  return first.filter(({ key, verdict }) => verdict === 'got-away' && before.has(key)).length;
}

/** The first real shift logged these as notes. */
function isCaughtByNow({ kind, message }: LedgerEvent): boolean {
  return kind === 'caught-by-now' || (kind === 'note' && message.endsWith('is caught by now, so it needs no alarm'));
}

function caughtByNowOf(event: LedgerEvent | undefined, foundAt: string, jobs: readonly JobFacts[]): CaughtByNow | null {
  if (event === undefined) return null;
  const { time: at } = event;
  const suspects = jobs.filter(({ kind, mergedAt }) => kind === 'wire' && mergedAt !== null && mergedAt >= foundAt && mergedAt <= at);
  const pullRequest = suspects.length === 1 ? (suspects[0]?.pullRequest ?? null) : null;
  return { at, file: textIn(dataOf(event), 'by'), pullRequest };
}

/** True when some test that a merged job wrote now notices the bug. */
export function setsOffAlarm({ alarm, caughtByNow }: Pick<Hole, 'alarm' | 'caughtByNow'>): boolean {
  return alarm !== null || caughtByNow !== null;
}

function harmlessReason(claim: Data | undefined): string | null {
  return claim === undefined ? null : (textIn(claim, 'reason') ?? 'No reason was recorded.');
}

function opinionsOf(claim: Data | undefined): number {
  return claim === undefined ? 0 : (numberIn(claim, 'opinion') ?? 1);
}

/** Only a green proof in a merged job counts, and only for the bugs that proof names as caught. */
function alarmsOf(events: Events, jobs: readonly JobFacts[]): Map<string, Alarm> {
  const alarms = new Map<string, Alarm>();
  const merged = jobs.filter((job) => job.outcome === 'merged');
  for (const { id, mergedAt, pullRequest } of merged) {
    const proof = dataOf(ofKind(events, 'proof').findLast((event) => event.job === id));
    const caught = proof['green'] === true ? textsIn(proof, 'caught') : [];
    const caughtBy = asData(proof['caughtBy']);
    for (const key of caught) {
      if (!alarms.has(key)) alarms.set(key, { at: mergedAt, pullRequest, test: textIn(caughtBy, key) });
    }
  }
  return alarms;
}

function bugCounts(breakIns: readonly BreakIn[], holes: readonly Hole[], looks: Looks): NightFacts['bugs'] {
  const { first } = looks;
  const missedFirst = new Set(first.filter(({ verdict }) => verdict === 'got-away').map(({ key }) => key));
  const wired = holes.filter(setsOffAlarm);
  const firstWired = wired.filter(({ key }) => missedFirst.has(key)).length;
  const count = (value: number): Known<number> =>
    breakIns.length === 0 ? unknown('No bug was planted, so nothing is known about the tests.') : known(value);
  return {
    planted: first.length,
    caught: first.length - missedFirst.size,
    timedOut: first.filter(({ verdict }) => verdict === 'timed-out').length,
    plantedAgain: breakIns.length - first.length,
    missedBefore: count(missedFirst.size),
    wired: firstWired,
    wiredLater: wired.length - firstWired,
    missedNow: count(holes.filter((hole) => hole.open).length),
  };
}

function restartOf(event: LedgerEvent): Restart {
  const data = dataOf(event);
  return {
    at: event.time,
    cause: textIn(data, 'cause'),
    step: textIn(data, 'step'),
    number: numberIn(data, 'number'),
    of: numberIn(data, 'of'),
  };
}

type LastStep = Readonly<{ step: string; finished: boolean }>;

/**
 * Compares the step each job was in before a restart with what it ran next. A
 * step that runs again without a restart is a normal new try, so it is not
 * counted.
 */
function repeatedSteps(events: Events): NightFacts['repeated'] {
  const interrupted: RepeatedStep[] = [];
  const finished: RepeatedStep[] = [];
  const last = new Map<string, LastStep>();
  const done = new Set<string>();
  let beforeRestart = new Map<string, LastStep>();

  function begin(job: string, step: string): void {
    const cut = beforeRestart.get(job);
    const replayed = cut !== undefined && cut.step !== step && !cut.finished && done.has(`${job}\n${step}`);
    // A replay of older steps goes on until the job is back at the step where it was cut off.
    if (!replayed) beforeRestart.delete(job);
    if (replayed || (cut?.step === step && cut.finished)) finished.push({ job, step });
    else if (cut?.step === step) interrupted.push({ job, step });
  }

  for (const event of events) {
    const step = textIn(dataOf(event), 'step');
    if (event.kind === 'restart') beforeRestart = new Map(last);
    if (event.job === null || step === null) continue;
    if (event.kind === 'step-started') {
      begin(event.job, step);
      last.set(event.job, { step, finished: false });
    }
    if (event.kind === 'step-finished') {
      last.set(event.job, { step, finished: true });
      done.add(`${event.job}\n${step}`);
    }
  }
  return { interrupted, finished };
}

/** The crew logs a wait when it begins. The end of the shift or a crash can cut it short. */
function waitsOf(events: Events, shiftEnd: string | null): Wait[] {
  const restarts = ofKind(events, 'restart').map((event) => Date.parse(event.time));
  return ofKind(events, 'wait').map((event) => {
    const data = dataOf(event);
    const start = Date.parse(event.time);
    const planned = start + (numberIn(data, 'ms') ?? 0);
    const restart = restarts.find((time) => time >= start) ?? Infinity;
    const end = Math.max(start, Math.min(planned, restart, Date.parse(shiftEnd ?? event.time)));
    return { at: event.time, endedAt: new Date(end).toISOString(), why: textIn(data, 'why') ?? 'unknown', ms: end - start };
  });
}

/** The crew logs a rest when it begins. It ends with the next job, or with the shift. */
function restsOf(events: Events, jobs: readonly JobFacts[], shiftEnd: string | null): Rest[] {
  return ofKind(events, 'breaker').flatMap((event) => {
    const planned = numberIn(dataOf(event), 'ms');
    if (planned === null) return [];
    const start = Date.parse(event.time);
    const next = ofKind(events, 'job-started').find(({ id }) => id > event.id)?.time;
    const limits = [next, shiftEnd ?? event.time].flatMap((time) => (time === undefined ? [] : [Date.parse(time)]));
    const end = Math.max(start, Math.min(start + planned, ...limits));
    const failures = numberIn(dataOf(event), 'failures') ?? 3;
    const common = commonIn(events.filter(({ id }) => id < event.id), jobs, failures);
    return [{ at: event.time, endedAt: new Date(end).toISOString(), ms: end - start, failures, common }];
  });
}

function commonIn(before: Events, jobs: readonly JobFacts[], failures: number): Rest['common'] {
  const ended = ofKind(before, 'job-finished').filter((event) => dataOf(event)['outcome'] === 'needs-human' && dataOf(event)['refused'] !== true);
  const failed = ended.slice(-failures).flatMap((event) => {
    const job = jobs.find(({ id }) => id === event.job);
    const own = ofKind(before, 'step-started').filter((step) => step.job === event.job);
    const steps = own.flatMap((step) => textIn(dataOf(step), 'step') ?? []).filter((step) => step !== 'close');
    return job === undefined ? [] : [{ reason: job.reason, step: steps.at(-1) ?? null, file: job.file }];
  });
  const last = failed.at(-1);
  const same = (part: (job: (typeof failed)[number]) => string | null): boolean => new Set(failed.map(part)).size === 1;
  return {
    reason: same(({ reason }) => outline(reason)) ? (last?.reason ?? null) : null,
    step: same(({ step }) => step) ? (last?.step ?? null) : null,
    file: same(({ file }) => file) ? (last?.file ?? null) : null,
  };
}

/** Two reasons are the same when they differ only in their commits and numbers. */
function outline(reason: string | null): string | null {
  return reason?.replaceAll(/\b(?=[a-f]*\d)[\da-f]{7,40}\b/g, 'commit').replaceAll(/\d+/g, 'number') ?? null;
}

function gatesOf(events: Events): NightFacts['gates'] {
  const gates = ofKind(events, 'gate').map((event) => ({
    pullRequest: numberIn(dataOf(event), 'number') ?? event.job,
    verdict: verdictOf(textIn(dataOf(event), 'status')),
  }));
  const latest = new Map(gates.map((gate) => [gate.pullRequest, gate.verdict]));
  return { latest: tally([...latest.values()]), all: tally(gates.map((gate) => gate.verdict)) };
}

function verdictOf(status: string | null): GateVerdict {
  return status === 'passed' || status === 'failed' ? status : 'none';
}

function tally(verdicts: readonly GateVerdict[]): Record<GateVerdict, number> {
  const count = (wanted: GateVerdict): number => verdicts.filter((verdict) => verdict === wanted).length;
  return { passed: count('passed'), failed: count('failed'), none: count('none') };
}

/**
 * What the coding sessions of the night cost at list prices. The paper prints it, and the crew holds it against its
 * limit. Tirion reports the cost of a whole session so far, so the last figure of each session is its cost.
 */
export function sessionCosts(events: Events): Pick<NightFacts['sessions'], 'count' | 'costUsd'> {
  const runs = ofKind(events, 'tirion').map(dataOf);
  const costs = new Map(runs.map((run) => [textIn(run, 'session'), numberIn(run, 'costUsd')]));
  return { count: costs.size, costUsd: totalCost([...costs.values()]) };
}

function sessionsOf(events: Events): NightFacts['sessions'] {
  const results = ofKind(events, 'tirion').map((event) => textIn(dataOf(event), 'result'));
  return {
    ...sessionCosts(events),
    failed: results.filter((result) => result === 'failed').length,
    stoppedShort: results.filter((result) => result === 'stopped-short').length,
    hung: events.filter(isHang).length,
  };
}

function spendingLimitOf(events: Events): NightFacts['spendingLimit'] {
  const event = ofKind(events, 'spending-limit').at(-1);
  const data = dataOf(event);
  const maxCostUsd = numberIn(data, 'maxCostUsd');
  if (event === undefined || maxCostUsd === null) return null;
  return { at: event.time, maxCostUsd, costUsd: numberIn(data, 'costUsd'), why: textIn(data, 'why') ?? 'the limit was reached' };
}

/** Before it had a kind of its own, it was a note. */
function isHang({ kind, message }: LedgerEvent): boolean {
  return kind === 'hung' || (kind === 'note' && message.startsWith('Tirion hung'));
}

function totalCost(costs: ReadonlyArray<number | null>): Known<number> {
  if (costs.length === 0) return unknown('No Tirion session ran.');
  const priced = costs.filter((cost) => cost !== null);
  if (priced.length < costs.length) {
    return unknown(`${costs.length - priced.length} of ${costs.length} sessions reported no price.`);
  }
  // Tirion counts in millionths of a dollar. Without rounding, 0.7 and 0.1 stay just below a limit of 0.8.
  return known(Math.round(priced.reduce((sum, cost) => sum + cost, 0) * 1e6) / 1e6);
}

type SlippedProof = Readonly<{ event: LedgerEvent; keys: readonly string[] }>;

/** The green proofs of a job in which bugs got past the tests that an earlier proof of the same job had caught. */
function slippedProofs(events: Events, job: string): SlippedProof[] {
  const caught = new Set<string>();
  const slipped: SlippedProof[] = [];
  for (const event of ofKind(events, 'proof').filter((proof) => proof.job === job)) {
    const data = dataOf(event);
    const keys = textsIn(data, 'stillOpen').filter((key) => caught.has(key));
    if (data['green'] === true && keys.length > 0) slipped.push({ event, keys });
    for (const key of textsIn(data, 'caught')) caught.add(key);
  }
  return slipped;
}

function sentBackOf(events: Events, jobs: readonly JobFacts[]): SentBack[] {
  return jobs.filter(({ kind }) => kind === 'renovate').flatMap((job) => {
    const slipped = slippedProofs(events, job.id);
    if (slipped.length === 0) return [];
    const attemptOf = (event: LedgerEvent | undefined): number | null => numberIn(dataOf(event), 'attempt');
    // A crew that was killed can have logged the proof of one try twice.
    const tries = new Set(slipped.map(({ event }) => attemptOf(event) ?? `event ${event.id}`));
    const lastSlipped = attemptOf(slipped.at(-1)?.event);
    const last = attemptOf(ofKind(events, 'proof').findLast((event) => event.job === job.id));
    return [{
      job,
      bugs: new Set(slipped.flatMap(({ keys }) => keys)).size,
      tries: tries.size,
      isFirstTry: tries.size === 1 && tries.has(1),
      isNextTheLast: lastSlipped !== null && last === lastSlipped + 1,
    }];
  });
}

function mishapsOf(events: Events, jobs: readonly JobFacts[]): NightFacts['mishaps'] {
  // A bug that Tirion called harmless, tonight or before, stays open without failing the proof.
  const harmless = harmlessClaims(events);
  const renovations = jobs.filter(({ kind }) => kind === 'renovate');
  const told = new Set(renovations.flatMap(({ id }) => slippedProofs(events, id).map(({ event }) => event.id)));
  const failedProof = (event: LedgerEvent): boolean =>
    !told.has(event.id) &&
    (dataOf(event)['green'] !== true || textsIn(dataOf(event), 'stillOpen').some((key) => !harmless.has(key)));
  const breaker = ofKind(events, 'breaker').findLast((event) => numberIn(dataOf(event), 'ms') === null);
  return {
    rejectedChanges: ofKind(events, 'rejected').length,
    failedProofs: ofKind(events, 'proof').filter(failedProof).length,
    failedChecks: ofKind(events, 'checks').filter((event) => dataOf(event)['status'] === 'failed').length,
    plansWithoutModel: ofKind(events, 'plan').filter((event) => dataOf(event)['source'] === 'fallback').length,
    breaker: breaker === undefined ? null : (numberIn(dataOf(breaker), 'failures') ?? 3),
  };
}
