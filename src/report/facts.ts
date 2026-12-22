import type { BreakIn, Job, Ledger, LedgerEvent } from '../ledger.ts';
import { asData, dataOf, numberIn, textIn, textsIn } from './read.ts';
import type { Data } from './read.ts';

/** A number that cannot be known carries the reason, so nobody prints it as zero. */
export type Known<T> = Readonly<{ known: true; value: T } | { known: false; why: string }>;

export type PullRequest = Readonly<{ number: number | null; url: string | null }>;

export type Alarm = Readonly<{ at: string | null; pullRequest: PullRequest | null }>;

/** A planted bug that the tests missed. */
export type Hole = Readonly<{
  key: string;
  file: string;
  line: number;
  function: string | null;
  original: string;
  replacement: string;
  foundAt: string | null;
  /** 0 before any renovation of the file was merged, 1 after the first one, and so on. */
  look: number;
  /** Set when a merged pull request holds a test that was proven to catch this bug. */
  alarm: Alarm | null;
  /** Tirion's reason for calling the bug harmless. A human has not confirmed it. */
  harmless: string | null;
}>;

export type JobOutcome = 'merged' | 'needs-human' | 'harmless' | 'unfinished';

export type SonarIssue = Readonly<{ key: string | null; rule: string | null; message: string | null }>;

export type JobFacts = Readonly<{
  id: string;
  kind: string;
  title: string;
  file: string | null;
  function: string | null;
  issue: SonarIssue | null;
  outcome: JobOutcome;
  reason: string | null;
  startedAt: string;
  /** The last sign of life when the job did not finish. */
  endedAt: string;
  mergedAt: string | null;
  pullRequest: PullRequest | null;
  /** The keys of the bugs Tirion called harmless in this job. */
  harmless: readonly string[];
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

export type GateVerdict = 'passed' | 'failed' | 'none';

export type NightFacts = Readonly<{
  /** The night's number. */
  edition: Known<string>;
  repo: string | null;
  shift: Readonly<{
    startedAt: string | null;
    /** The clock-out, or the last event when there is none yet. */
    endedAt: string | null;
    clockedOut: boolean;
  }>;
  unattendedMs: Known<number>;
  bugs: Readonly<{
    planted: number;
    /** Includes `timedOut`, because a test run that hangs is noticed. */
    caught: number;
    timedOut: number;
    /** How many of `planted` were planted in a file again, after a renovation of it was merged. */
    plantedAgain: number;
    /** Holes found before any renovation. */
    missedBefore: Known<number>;
    /** How many of `missedBefore` now have an alarm. */
    wired: number;
    /** Holes found after a renovation that now have an alarm. */
    wiredLater: number;
    /** Holes without an alarm in the newest finished look at each file, harmless ones included. */
    missedNow: Known<number>;
  }>;
  surveyUnfinished: boolean;
  holes: readonly Hole[];
  /** Every job that started, in order. */
  jobs: readonly JobFacts[];
  jobsNeverStarted: number;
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
  gates: Readonly<{
    /** The last verdict on each pull request. */
    latest: Readonly<Record<GateVerdict, number>>;
    /** Every verdict of the night. */
    all: Readonly<Record<GateVerdict, number>>;
  }>;
  sessions: Readonly<{ count: number; costUsd: Known<number>; failed: number; stoppedShort: number }>;
  mishaps: Readonly<{
    rejectedChanges: number;
    failedProofs: number;
    failedChecks: number;
    plansWithoutModel: number;
    /** How many jobs in a row had failed when the crew stopped taking new work. */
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
  const looks = new Looks(events, jobs);
  const holes = holesOf(breakIns, events, jobs, looks);
  const started = new Set(jobs.map((job) => job.id));
  const restarts = ofKind(events, 'restart').map(restartOf);
  const bootedAgain = ledger.boots().filter((boot) => boot.kind === 'restart').length;

  return {
    ...clockIn(events),
    shift,
    unattendedMs: unattended(shift),
    bugs: bugCounts(breakIns, holes, looks),
    surveyUnfinished: looks.unfinished,
    holes,
    jobs,
    jobsNeverStarted: rows.filter((row) => !started.has(row.id) && row.outcome === null).length,
    restarts,
    restartsNotLogged: Math.max(0, bootedAgain - restarts.length),
    drills: ofKind(events, 'drill').map((event) => event.time),
    repeated: repeatedSteps(events),
    waits: waitsOf(events, shift.endedAt),
    gates: gatesOf(events),
    sessions: sessionsOf(events),
    mishaps: mishapsOf(events),
  };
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

function shiftOf(events: Events): NightFacts['shift'] {
  const clockOut = ofKind(events, 'clock-out').at(-1);
  return {
    startedAt: ofKind(events, 'clock-in')[0]?.time ?? null,
    endedAt: (clockOut ?? events.at(-1))?.time ?? null,
    clockedOut: clockOut !== undefined,
  };
}

function unattended({ startedAt, endedAt }: NightFacts['shift']): Known<number> {
  if (startedAt === null || endedAt === null) return unknown('The ledger has no clock-in, so the hours are not known.');
  return known(Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)));
}

function startedJobs(events: Events, rows: readonly Job[]): JobFacts[] {
  const rowOf = new Map(rows.map((row) => [row.id, row]));
  const eventsOf = Map.groupBy(events, (event) => event.job);
  const ids = new Set(ofKind(events, 'job-started').flatMap((event) => event.job ?? []));
  return [...ids].map((id) => jobOf(id, eventsOf.get(id) ?? [], rowOf.get(id)));
}

function jobOf(id: string, own: Events, row: Job | undefined): JobFacts {
  const started = ofKind(own, 'job-started')[0];
  const finished = ofKind(own, 'job-finished').at(-1);
  const data = dataOf(started);
  const outcome = outcomeOf(own, row);
  const startedAt = started?.time ?? '';
  return {
    id,
    kind: textIn(data, 'jobKind') ?? row?.kind ?? 'wire',
    title: textIn(data, 'title') ?? row?.title ?? id,
    file: textIn(data, 'file'),
    function: textIn(data, 'function'),
    issue: issueOf(data['issue']),
    outcome,
    reason: textIn(dataOf(finished), 'reason') ?? row?.reason ?? null,
    startedAt,
    endedAt: (finished ?? own.at(-1))?.time ?? startedAt,
    mergedAt: outcome === 'merged' ? (mergeOf(own)?.time ?? null) : null,
    pullRequest: pullRequestOf(own, row),
    harmless: [...new Set(ofKind(own, 'harmless').flatMap((event) => textIn(dataOf(event), 'key') ?? []))],
  };
}

const OUTCOMES: readonly JobOutcome[] = ['merged', 'needs-human', 'harmless'];

/** A merge counts even when the crew was killed before it could close the job. */
function outcomeOf(own: Events, row: Job | undefined): JobOutcome {
  if (ofKind(own, 'merged').length > 0 || typeof row?.mergeCommit === 'string') return 'merged';
  const told = textIn(dataOf(ofKind(own, 'job-finished').at(-1)), 'outcome') ?? row?.outcome;
  return OUTCOMES.find((outcome) => outcome === told) ?? 'unfinished';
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

function pullRequestOf(own: Events, row: Job | undefined): PullRequest | null {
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

type Survey = Readonly<{ files: readonly string[]; start: number; planted: number }>;

/**
 * A renovation moves the code, so the crew surveys the file again and finds
 * its open holes a second time under new keys. This tells the looks apart, so
 * that no hole counts twice.
 */
class Looks {
  readonly unfinished: boolean;
  readonly #renovations: ReadonlyArray<Readonly<{ file: string; id: number }>>;
  readonly #surveys: readonly Survey[];

  constructor(events: Events, jobs: readonly JobFacts[]) {
    const merges = ofKind(events, 'merged');
    this.#renovations = jobs.flatMap(({ id, kind, file }) => {
      // A crew that was killed right after a merge logs it again, so only the first one counts.
      const merge = merges.find((event) => event.job === id);
      return kind === 'renovate' && file !== null && merge !== undefined ? [{ file, id: merge.id }] : [];
    });
    const starts = ofKind(events, 'survey-started');
    const finishes = ofKind(events, 'survey-finished');
    this.#surveys = finishes.flatMap((finish) => {
      const start = starts.findLast((event) => event.id < finish.id);
      if (start === undefined) return [];
      return [{ files: textsIn(dataOf(start), 'files'), start: start.id, planted: numberIn(dataOf(finish), 'planted') ?? 0 }];
    });
    this.unfinished = (starts.at(-1)?.id ?? 0) > (finishes.at(-1)?.id ?? 0);
  }

  /** Which look at the file an event belongs to. */
  at(file: string, eventId: number): number {
    return this.#renovations.filter((entry) => entry.file === file && entry.id < eventId).length;
  }

  /** The newest look at the file that a survey finished. */
  newest(file: string): number {
    const surveys = this.#surveys.filter((survey) => survey.files.includes(file));
    return Math.max(0, ...surveys.map((survey) => this.at(file, survey.start)));
  }

  plantedAgain(): number {
    const again = this.#surveys.filter(
      ({ files, start }) => files.length > 0 && files.every((file) => this.at(file, start) > 0),
    );
    // A survey that finishes twice at the same look counted the same bugs both times.
    const byLook = new Map(again.map((survey) => [this.#lookKey(survey), survey.planted]));
    return [...byLook.values()].reduce((sum, planted) => sum + planted, 0);
  }

  #lookKey({ files, start }: Survey): string {
    return JSON.stringify(files.map((file) => [file, this.at(file, start)]));
  }
}

function holesOf(breakIns: readonly BreakIn[], events: Events, jobs: readonly JobFacts[], looks: Looks): Hole[] {
  const found = new Map(ofKind(events, 'break-in').map((event) => [textIn(dataOf(event), 'key'), event]));
  const claims = new Map(ofKind(events, 'harmless').map((event) => [textIn(dataOf(event), 'key'), dataOf(event)]));
  const alarms = alarmsOf(events, jobs);
  return breakIns
    .filter((breakIn) => breakIn.verdict === 'got-away')
    .map(({ key, file, line, function: name, original, replacement }) => {
      const event = found.get(key);
      return {
        key,
        file,
        line,
        function: name,
        original,
        replacement,
        foundAt: event?.time ?? null,
        look: event === undefined ? 0 : looks.at(file, event.id),
        alarm: alarms.get(key) ?? null,
        harmless: harmlessReason(claims.get(key)),
      };
    });
}

function harmlessReason(claim: Data | undefined): string | null {
  return claim === undefined ? null : (textIn(claim, 'reason') ?? 'No reason was recorded.');
}

/** Only a green proof in a merged job counts, and only for the bugs that proof names as caught. */
function alarmsOf(events: Events, jobs: readonly JobFacts[]): Map<string, Alarm> {
  const alarms = new Map<string, Alarm>();
  const merged = jobs.filter((job) => job.outcome === 'merged');
  for (const { id, mergedAt, pullRequest } of merged) {
    const proof = dataOf(ofKind(events, 'proof').findLast((event) => event.job === id));
    const caught = proof['green'] === true ? textsIn(proof, 'caught') : [];
    for (const key of caught) {
      if (!alarms.has(key)) alarms.set(key, { at: mergedAt, pullRequest });
    }
  }
  return alarms;
}

function bugCounts(breakIns: readonly BreakIn[], holes: readonly Hole[], looks: Looks): NightFacts['bugs'] {
  const planted = breakIns.length;
  const wired = holes.filter((hole) => hole.alarm !== null);
  const firstWired = wired.filter((hole) => hole.look === 0).length;
  const open = holes.filter((hole) => hole.alarm === null && hole.look === looks.newest(hole.file));
  const count = (value: number): Known<number> =>
    planted === 0 ? unknown('No bug was planted, so nothing is known about the tests.') : known(value);
  return {
    planted,
    caught: planted - holes.length,
    timedOut: breakIns.filter((breakIn) => breakIn.verdict === 'timed-out').length,
    plantedAgain: looks.plantedAgain(),
    missedBefore: count(holes.filter((hole) => hole.look === 0).length),
    wired: firstWired,
    wiredLater: wired.length - firstWired,
    missedNow: count(open.length),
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

/** Tirion reports the cost of a whole session so far, so the last figure of each session is its cost. */
function sessionsOf(events: Events): NightFacts['sessions'] {
  const runs = ofKind(events, 'tirion').map(dataOf);
  const costs = new Map(runs.map((run) => [textIn(run, 'session'), numberIn(run, 'costUsd')]));
  const results = runs.map((run) => textIn(run, 'result'));
  return {
    count: costs.size,
    costUsd: totalCost([...costs.values()]),
    failed: results.filter((result) => result === 'failed').length,
    stoppedShort: results.filter((result) => result === 'stopped-short').length,
  };
}

function totalCost(costs: ReadonlyArray<number | null>): Known<number> {
  if (costs.length === 0) return unknown('No Tirion session ran.');
  const priced = costs.filter((cost) => cost !== null);
  if (priced.length < costs.length) {
    return unknown(`${costs.length - priced.length} of ${costs.length} sessions reported no price.`);
  }
  return known(priced.reduce((sum, cost) => sum + cost, 0));
}

function mishapsOf(events: Events): NightFacts['mishaps'] {
  // A bug that Tirion called harmless stays open without failing the proof.
  const harmless = new Set(ofKind(events, 'harmless').map((event) => textIn(dataOf(event), 'key')));
  const failedProof = (event: LedgerEvent): boolean =>
    dataOf(event)['green'] !== true || textsIn(dataOf(event), 'stillOpen').some((key) => !harmless.has(key));
  const breaker = ofKind(events, 'breaker').at(-1);
  return {
    rejectedChanges: ofKind(events, 'rejected').length,
    failedProofs: ofKind(events, 'proof').filter(failedProof).length,
    failedChecks: ofKind(events, 'checks').filter((event) => dataOf(event)['status'] === 'failed').length,
    plansWithoutModel: ofKind(events, 'plan').filter((event) => dataOf(event)['source'] === 'fallback').length,
    breaker: breaker === undefined ? null : (numberIn(dataOf(breaker), 'failures') ?? 3),
  };
}
