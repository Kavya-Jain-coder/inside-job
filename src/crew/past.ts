import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { SurveyError } from '../burglar/breakin.ts';
import type { FunctionPlace, WayIn } from '../burglar/breakin.ts';
import { findAgain, functionsIn } from '../burglar/mutate.ts';
import { Ledger } from '../ledger.ts';
import type { Job, LedgerEvent } from '../ledger.ts';
import { nightFacts, pullRequestOf, totalsOf } from '../report/facts.ts';
import type { Totals } from '../report/facts.ts';
import { asData, dataOf, numberIn, textIn, textsIn } from '../report/read.ts';
import type { Data } from '../report/read.ts';
import { functionNow, hashFunction, hashText } from './job.ts';
import type { JobPayload } from './job.ts';
import { nightBranchIn } from './night-pull.ts';
import type { SurveyedFile } from './plan.ts';
import { LEDGER_FILE, nightsIn } from './watchman.ts';

/** What the ledgers of earlier nights say. Nothing here changes anything. */

/** Why Tirion called a bug harmless, and when it was asked. */
export type HarmlessBefore = Readonly<{ reason: string; since: string; opinion: number }>;

/** A job that an earlier night did not finish: one for the human, or one whose pull request was still open. */
export type LeftJob = Readonly<{
  id: string;
  night: string;
  kind: string;
  title: string;
  payload: JobPayload;
  reason: string;
  /** True when Tirion said that the issue cannot be fixed here. */
  isRefused: boolean;
  since: string;
  /** The last pull request of the job, and the commit that the crew pushed to it. Empty when the job only points to one. */
  pullRequest: Readonly<{ number: number; url: string; head: string }> | null;
  /** True when the job has no ending, so that its pull request may only lack the merge. */
  isOpen: boolean;
  /** False when the crew of that night may still be at work. */
  clockedOut: boolean;
  /** How many holes the proof of the job closes once it is merged. */
  closes: number;
}>;

export type Unreadable = Readonly<{ night: string; why: string }>;

/** What a night last said about a bug. Neither field is set when a merged job wired it. */
export type Verdict = Readonly<{ harmless?: HarmlessBefore; waiting?: string }>;
type Finding = Readonly<{ payload: JobPayload; bug: WayIn; verdict: Verdict }>;

type OldNight = Readonly<{
  name: string;
  findings: readonly Finding[];
  /** By SonarQube's key: the job for the issue, and whether it still waits. */
  issues: ReadonlyMap<string, LeftJob | undefined>;
  left: readonly LeftJob[];
  merged: readonly string[];
  totals: Totals;
  /** The branch that its jobs were merged into, when only a human merges it. Null when none was. */
  branch: string | null;
  /** What is left of the night when that branch is thrown away. */
  withoutWork(): OldNight;
}>;

type CurrentFile = Pick<SurveyedFile, 'file' | 'text' | 'suiteHash' | 'waysIn'>;

export type PastOptions = Readonly<{
  runDir: string;
  repo: string;
  /** Nights that began after this one are not in its past. */
  before: string;
  /** Reads only these. A crew that was killed goes on with the nights it knew at clock-in. */
  only?: readonly string[];
}>;

/**
 * Reads every earlier night of the same repository in the folder of this one. A ledger that cannot be used is skipped.
 * A folder without one was only published, and is no earlier night of this crew.
 */
export function readPast({ runDir, repo, before, only }: PastOptions): Past {
  const runs = dirname(resolve(runDir));
  const names = nightsIn(runs).map(({ name }) => name).filter((name) => name !== basename(runDir) && (only?.includes(name) ?? true));
  const nights: OldNight[] = [];
  const unreadable: Unreadable[] = [];
  for (const name of names.toReversed()) {
    const ledger = join(runs, name, LEDGER_FILE);
    if (!existsSync(ledger)) continue;
    try {
      const night = readNight(ledger, name, repo, before);
      if (night !== undefined) nights.push(night);
    } catch (error) {
      unreadable.push({ night: name, why: error instanceof Error ? error.message : String(error) });
    }
  }
  return new Past(nights, unreadable);
}

export class Past {
  /** Newest first. */
  #nights: readonly OldNight[];
  readonly #settled = new Set<string>();
  #merged: ReadonlySet<string>;
  readonly unreadable: readonly Unreadable[];

  constructor(nights: readonly OldNight[], unreadable: readonly Unreadable[]) {
    this.#nights = nights;
    this.#merged = this.#allMerged();
    this.unreadable = unreadable;
  }

  /** The names of the nights, newest first. */
  get nights(): string[] {
    return this.#nights.map(({ name }) => name);
  }

  get totals(): Totals {
    const sum = (part: keyof Totals): number => this.#nights.reduce((total, { totals }) => total + totals[part], 0);
    return { closed: sum('closed'), fixes: sum('fixes'), merged: sum('merged') };
  }

  /** Oldest first, because the oldest has waited the longest. */
  get left(): LeftJob[] {
    return this.#nights.toReversed().flatMap(({ left }) => left).filter(({ id }) => !this.#merged.has(id));
  }

  /** From now on, the job counts as done. */
  settle(job: string): void {
    this.#settled.add(job);
    this.#merged = this.#allMerged();
  }

  /** The nights whose work is on a branch of their own, and counts only when a human merged that. */
  get onBranches(): Array<Readonly<{ night: string; branch: string }>> {
    return this.#nights.flatMap(({ name, branch }) => (branch === null ? [] : [{ night: name, branch }]));
  }

  /** Forgets what the night merged, as if nobody had tried it. What it learnt about harmless bugs stays. */
  throwAway(night: string): void {
    this.#nights = this.#nights.map((old) => (old.name === night ? old.withoutWork() : old));
    this.#merged = this.#allMerged();
  }

  #allMerged(): Set<string> {
    return new Set([...this.#settled, ...this.#nights.flatMap(({ merged }) => merged)]);
  }

  /** What the newest night that knew each bug said about it, by the key the bug has in today's code. */
  verdictsIn(current: CurrentFile): Map<string, Verdict> {
    const verdicts = new Map<string, Verdict>();
    // To search the whole file for every bug takes long, and most of what is gone can be told by its hash.
    const { file, text } = current;
    const hashes = new Set([hashText(text), ...placesIn(file, text).map((place) => hashFunction(text, place))]);
    for (const { findings } of this.#nights) {
      const own = findings.filter(({ payload }) => payload.file === file && hashes.has(payload.functionHash ?? payload.fileHash));
      const found = this.#findIn(current, own).filter(({ key }) => !verdicts.has(key));
      // One night can say two things about a bug: that it is harmless, and that the second opinion on it failed.
      const together = new Map<string, Verdict>();
      for (const { key, verdict } of found) together.set(key, { ...together.get(key), ...verdict });
      for (const [key, verdict] of together) verdicts.set(key, verdict);
    }
    return verdicts;
  }

  #findIn({ text, suiteHash, waysIn }: CurrentFile, findings: readonly Finding[]): Array<{ key: string; verdict: Verdict }> {
    const known = new Map(waysIn.map((bug) => [bug.key, bug]));
    return findings
      .filter(({ verdict }) => !this.#merged.has(verdict.waiting ?? ''))
      .flatMap(({ payload, bug, verdict }) => {
        const again = known.get(bug.key) ?? findAgain(bug, text, suiteHash);
        return again !== undefined && isUnchanged(payload, text, again.function) ? [{ key: again.key, verdict }] : [];
      });
  }

  /** By SonarQube's key, the jobs for issues in the file that wait for the human. */
  issuesIn({ file, text }: Pick<CurrentFile, 'file' | 'text'>): Map<string, string> {
    const newest = new Map<string, LeftJob | undefined>();
    for (const { issues } of this.#nights) {
      for (const [key, job] of issues) if (!newest.has(key)) newest.set(key, job);
    }
    return new Map(
      [...newest].flatMap(([key, job]): Array<[string, string]> => {
        if (job?.payload.file !== file || this.#merged.has(job.id)) return [];
        const { payload } = job;
        const place = functionNow(file, text, payload.function, payload.issue?.line);
        return place !== undefined && isUnchanged(payload, text, place) ? [[key, job.id]] : [];
      }),
    );
  }
}

function placesIn(file: string, text: string): FunctionPlace[] {
  try {
    return functionsIn(file, text);
  } catch (error) {
    if (error instanceof SurveyError) return [];
    throw error;
  }
}

/** An older ledger only knows the hash of the whole file, and so does a bug outside any function. */
function isUnchanged({ fileHash, functionHash }: JobPayload, text: string, place: FunctionPlace | null): boolean {
  if (functionHash === undefined || place === null) return fileHash === hashText(text);
  return functionHash === hashFunction(text, place);
}

/** Undefined for a night that worked on another repository, never clocked in, or began later. */
function readNight(path: string, name: string, repo: string, before: string): OldNight | undefined {
  const ledger = new Ledger(path, { readOnly: true });
  try {
    const events = ledger.events();
    const clockIn = events.find(({ kind }) => kind === 'clock-in');
    const isSame = textIn(dataOf(clockIn), 'repo')?.toLowerCase() === repo.toLowerCase();
    if (!isSame || (ledger.boots()[0]?.startedAt ?? '') >= before) return undefined;
    return rememberNight(name, events, ledger.jobs(), totalsOf(nightFacts(ledger)));
  } finally {
    ledger.close();
  }
}

function rememberNight(name: string, events: readonly LedgerEvent[], jobs: readonly Job[], totals: Totals, isThrownAway = false): OldNight {
  const eventsOf = Map.groupBy(events, ({ job }) => job);
  const clockedOut = events.some(({ kind }) => kind === 'clock-out');
  const all = jobs.map((job) => ({ job, payload: payloadOf(job), own: eventsOf.get(job.id) ?? [] }));
  const isMerged = ({ job, own }: (typeof all)[number]): boolean => job.outcome === 'merged' || own.some(({ kind }) => kind === 'merged');
  // A pull request that was still open would go into the branch that is gone.
  const read = isThrownAway ? all.filter((entry) => !isMerged(entry) && entry.job.outcome !== null) : all;
  const merged = read.filter(isMerged);
  const left = read
    .filter((entry) => !isMerged(entry))
    .flatMap(({ job, payload, own }) => leftJob(name, job, payload, own, clockedOut) ?? []);
  const leftById = new Map(left.map((job) => [job.id, job]));
  const wired = merged.flatMap(({ payload, own }): Finding[] => {
    const caught = provenIn(own);
    return payload.bugs.filter(({ key }) => caught.has(key)).map((bug) => ({ payload, bug, verdict: {} }));
  });
  const waiting = left.flatMap(({ id, payload }): Finding[] =>
    payload.issue === undefined ? payload.bugs.map((bug) => ({ payload, bug, verdict: { waiting: id } })) : [],
  );
  const issues = read
    .filter(({ job }) => job.outcome !== null || leftById.has(job.id))
    .flatMap(({ job, payload }) => (payload.issue === undefined ? [] : [[payload.issue.key, leftById.get(job.id)] as const]));
  const claims = harmlessIn(events, all);
  return {
    name,
    findings: [...claims, ...wired, ...waiting],
    issues: new Map(issues),
    left,
    merged: merged.map(({ job }) => job.id),
    totals,
    branch: merged.length === 0 ? null : (nightBranchIn(events)?.branch ?? null),
    withoutWork: () => rememberNight(name, events, jobs, { closed: 0, fixes: 0, merged: 0 }, true),
  };
}

function leftJob(night: string, job: Job, payload: JobPayload, own: readonly LedgerEvent[], clockedOut: boolean): LeftJob | undefined {
  const head = textIn(dataOf(own.findLast(({ kind }) => kind === 'pull-request')), 'head');
  const { number = null, url = null } = pullRequestOf(own, job) ?? {};
  const pullRequest = number === null || url === null ? null : { number, url, head: head ?? '' };
  const isOpen = job.outcome === null && head !== null && pullRequest !== null;
  if (job.outcome !== 'needs-human' && !isOpen) return undefined;
  return {
    id: job.id,
    night,
    kind: job.kind,
    title: job.title,
    payload,
    reason: job.reason ?? 'The shift ended before this job did.',
    isRefused: dataOf(own.findLast(({ kind }) => kind === 'job-finished'))['refused'] === true,
    since: own.at(-1)?.time ?? '',
    pullRequest,
    isOpen,
    clockedOut,
    closes: payload.issue === undefined ? provenIn(own).size : 0,
  };
}

/** The bugs that the last proof of a job caught. */
function provenIn(own: readonly LedgerEvent[]): Set<string> {
  const proof = dataOf(own.findLast(({ kind }) => kind === 'proof'));
  return new Set(proof['green'] === true ? textsIn(proof, 'caught') : []);
}

/** A bug that a later test caught was not harmless. */
function harmlessIn(events: readonly LedgerEvent[], jobs: ReadonlyArray<Readonly<{ job: Job; payload: JobPayload; own: readonly LedgerEvent[] }>>): Finding[] {
  const caught = new Set([
    ...events.filter(({ kind }) => kind === 'caught-by-now').map((event) => textIn(dataOf(event), 'key')),
    ...jobs.filter(({ job }) => job.outcome === 'merged').flatMap(({ own }) => [...provenIn(own)]),
  ]);
  const told = Map.groupBy(events.filter(({ kind }) => kind === 'harmless'), (event) => textIn(dataOf(event), 'key') ?? '');
  const payloads = new Map(jobs.map(({ job, payload }) => [job.id, payload]));
  return [...told].flatMap(([key, claims]): Finding[] => {
    const [first, last] = [claims[0], claims.at(-1)];
    const payload = payloads.get(last?.job ?? '');
    const bug = payload?.bugs.find((candidate) => candidate.key === key);
    if (payload === undefined || bug === undefined || caught.has(key)) return [];
    const reason = textIn(dataOf(last), 'reason') ?? 'No reason was recorded.';
    const opinion = numberIn(dataOf(last), 'opinion') ?? 1;
    return [{ payload, bug, verdict: { harmless: { reason, since: first?.time ?? '', opinion } } }];
  });
}

/** Another version of this code may have written something else, and guessing would send the crew to the wrong bug. */
function payloadOf({ id, payload }: Job): JobPayload {
  const data = asData(payload);
  const { bugs, issue } = data;
  const isWhole =
    textIn(data, 'file') !== null &&
    textIn(data, 'fileHash') !== null &&
    isNullOr(data['function'], (value) => typeof value === 'string') &&
    Array.isArray(bugs) &&
    bugs.every((bug) => isBug(asData(bug))) &&
    (issue === undefined || textIn(asData(issue), 'key') !== null);
  if (!isWhole) throw new Error(`the job ${id} is not written as this crew writes one`);
  return payload as JobPayload;
}

function isBug(bug: Data): boolean {
  const texts = ['key', 'file', 'kind', 'original', 'replacement'].every((name) => typeof bug[name] === 'string');
  const numbers = ['start', 'end', 'line', 'column'].every((name) => numberIn(bug, name) !== null);
  return texts && numbers && isNullOr(bug['function'], isPlace);
}

function isPlace(value: unknown): boolean {
  const place = asData(value);
  return typeof place['name'] === 'string' && numberIn(place, 'startLine') !== null && numberIn(place, 'endLine') !== null;
}

function isNullOr(value: unknown, isRight: (value: unknown) => boolean): boolean {
  return value === null || isRight(value);
}
