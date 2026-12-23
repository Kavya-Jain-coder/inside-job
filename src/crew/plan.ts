import { createHash } from 'node:crypto';
import type { FunctionPlace, WayIn } from '../burglar/breakin.ts';
import { findAgain, functionsIn } from '../burglar/mutate.ts';
import type { SonarIssue } from '../coder.ts';
import type { NewJob } from '../ledger.ts';
import { inSlug } from '../text.ts';
import type { PlannableJob } from './agents.ts';
import { functionNow, hashFunction, hashText, placeName, titleOf } from './job.ts';
import type { JobKind, JobPayload } from './job.ts';

/** What earlier nights settled about a file, in functions that have not changed since. */
export type SettledBefore = Readonly<{
  /** The keys of bugs that Tirion called harmless. */
  harmless: ReadonlySet<string>;
  /** The keys of bugs whose job waits for the human. */
  waiting: ReadonlySet<string>;
  /** SonarQube's keys of issues whose job waits for the human. */
  issues: ReadonlySet<string>;
}>;

/** One file, and what the burglar found out about it. */
export type SurveyedFile = Readonly<{
  file: string;
  text: string;
  /** Stands for the tests that were run. */
  suiteHash: string;
  /** Every bug that was planted. */
  waysIn: readonly WayIn[];
  /** The keys of those that the tests missed. */
  missed: ReadonlySet<string>;
  before?: SettledBefore;
}>;

export type PlannedJob = NewJob & Readonly<{ kind: JobKind; payload: JobPayload }>;

/** A function with SonarQube issues: first its alarms, and then its renovation. */
type Renovation = Readonly<{
  unit: PlannableJob;
  surveyed: SurveyedFile;
  place: FunctionPlace;
  bugs: readonly WayIn[];
  /** In the order of their lines. */
  issues: readonly SonarIssue[];
}>;

/** The other holes of a file. */
type Rest = Readonly<{ unit: PlannableJob; surveyed: SurveyedFile; holes: readonly WayIn[] }>;

/** An issue that no job may touch, and why. */
export type Refusal = Readonly<{
  why: string;
  issue: SonarIssue;
  /** Set when a human should look at the function. The crew never runs this job. */
  job?: PlannedJob;
  /** The address of the pull request that the human should look at. */
  pullRequest?: string;
}>;

export type Batch = Readonly<{ renovations: readonly Renovation[]; rests: readonly Rest[]; refusals: readonly Refusal[] }>;

/** Tells this night's jobs from those of every other night. */
export type Night = Readonly<{ id: string; holesPerJob: number }>;

/** A bug that Tirion called harmless, in the job that asked about it. */
export type Claim = Readonly<{ payload: JobPayload; bug: WayIn; reason: string }>;

/** To prove a reason wrong takes more care than to write a test, so these jobs stay small. */
const MOST_CLAIMS_PER_JOB = 4;
/** In a function more complex than this, a change is too large for a night without anyone watching. */
const HIGHEST_COMPLEXITY = 60;

/** How SonarQube words it: `Refactor this function to reduce its Cognitive Complexity from 26 to the 15 allowed.` */
const COMPLEXITY = /complexity from (\d+) to the \d+ allowed/i;

/** Sorts what a survey and SonarQube found into functions to renovate, other holes, and issues to leave alone. */
export function sortFindings(files: readonly SurveyedFile[], issues: readonly SonarIssue[], night: Night): Batch {
  const perFile = files.map((surveyed) =>
    sortIssues(surveyed, issues.filter((issue) => issue.file === surveyed.file), night),
  );
  const renovations = perFile.flatMap((sorted) => sorted.renovations);
  const rests = files.flatMap((surveyed) => {
    const claimed = renovations.filter((renovation) => renovation.surveyed === surveyed).flatMap(({ bugs }) => bugs);
    const holes = holesAmong(surveyed.waysIn, surveyed).filter((hole) => !claimed.includes(hole));
    const id = `file-${digest(night.id, surveyed.file)}`;
    const unit = { id, kind: 'wire' as const, file: surveyed.file, function: null, holes: holes.length };
    return holes.length === 0 ? [] : [{ unit, surveyed, holes }];
  });
  // The Scout sees them in the crew's own order.
  return { renovations: inOrder(renovations, []), rests: inOrder(rests, []), refusals: perFile.flatMap((sorted) => sorted.refusals) };
}

/**
 * The jobs in the order they are done: functions with a SonarQube issue, each with its alarms right before its
 * renovation, and then the other holes, file by file. `picked` can change the order of the functions and the order
 * of the files, and nothing else, whatever ids it names. Without it, the fewest holes come first.
 */
export function jobsInOrder({ renovations, rests }: Batch, picked: readonly string[], night: Night): PlannedJob[] {
  const wired = new Set<string>();
  const first = inOrder(renovations, picked).flatMap((renovation) => {
    // A function inside another one with an issue belongs to both. Its holes are wired once.
    const holes = holesAmong(renovation.bugs, renovation.surveyed).filter(({ key }) => !wired.has(key));
    for (const { key } of holes) wired.add(key);
    const harmless = renovation.bugs.map(({ key }) => key).filter((key) => renovation.surveyed.before?.harmless.has(key));
    return [...wireJobs(holes, renovation.surveyed, night), ...renovateJob(renovation, harmless, night)];
  });
  return [...first, ...inOrder(rests, picked).flatMap(({ holes, surveyed }) => wireJobs(holes, surveyed, night))];
}

/** True when the order puts the holes of a file before a function with an issue, which the crew does not follow. */
export function breaksTheRules({ renovations, rests }: Batch, picked: readonly string[]): boolean {
  const placesOf = (units: ReadonlyArray<{ unit: PlannableJob }>): number[] =>
    units.map(({ unit }) => picked.indexOf(unit.id)).filter((place) => place !== -1);
  return Math.min(...placesOf(rests)) < Math.max(...placesOf(renovations));
}

/** What to look at after a renovation: the bugs of that function in its new code, and of functions the file did not have. */
export function bugsToLookAt(payload: JobPayload, waysIn: readonly WayIn[], text: string, known: ReadonlySet<string>): WayIn[] {
  const place = functionNow(payload.file, text, payload.function, payload.issue?.line);
  const isNew = (bug: WayIn): boolean => bug.function !== null && !known.has(bug.function.name);
  return waysIn.filter((bug) => (place !== undefined && isInside(bug, place)) || isNew(bug));
}

/**
 * What follows a merged renovation, before anything else: alarms for the holes in the new code, and then the
 * next issue of the same function. `called` holds bugs that Tirion called harmless, in the code they were found in.
 */
export function jobsAfterLook(
  payload: JobPayload,
  looked: SurveyedFile,
  called: readonly WayIn[],
  night: Night,
): PlannedJob[] {
  const { file, text, suiteHash } = looked;
  const harmless = new Set(called.flatMap((bug) => findAgain(bug, text, suiteHash)?.key ?? []));
  const holes = holesAmong(looked.waysIn, looked).filter(({ key }) => !harmless.has(key));
  const alarms = wireJobs(holes, looked, night);
  const place = functionNow(file, text, payload.function, payload.issue?.line);
  if (place === undefined) return alarms;
  const bugs = looked.waysIn.filter((bug) => isInside(bug, place));
  const known = bugs.filter(({ key }) => harmless.has(key)).map(({ key }) => key);
  return [...alarms, ...renovateJob({ surveyed: looked, place, bugs, issues: payload.later ?? [] }, known, night)];
}

/**
 * The renovation after one that did not solve its issue. `again` is that issue as SonarQube reports it now, and it
 * goes before the other issues of the function.
 */
export function onceMore(payload: JobPayload, again: SonarIssue, text: string): JobPayload {
  const place = placeOfIssue(payload, again, text);
  return { ...payload, function: place?.name ?? payload.function, issue: again, later: [again, ...(payload.later ?? [])] };
}

/** Where the issue is now: in the same function as before, or in the one that the rewrite moved it to. */
function placeOfIssue(payload: JobPayload, { line }: SonarIssue, text: string): FunctionPlace | undefined {
  const own = functionNow(payload.file, text, payload.function, line);
  if (line === undefined || (own !== undefined && isInside({ line }, own))) return own;
  return functionsAround(line, functionsIn(payload.file, text))[0] ?? own;
}

/** The entry for the human about an issue that is still there after two repairs. The crew never runs this job. */
export function refuseThird(payload: JobPayload, issue: SonarIssue, text: string, latest: number, night: Night): Refusal {
  const { file } = payload;
  const place = placeOfIssue(payload, issue, text) ?? null;
  const first = issue.repaired?.number ?? 0;
  return {
    issue,
    why: `Two repairs are merged, pull requests #${first} and #${latest}, and SonarQube still reports the issue.`,
    job: plannedJob({ ...whereabouts(file, text, place), bugs: [], harmless: [], issue }, night, 'left to the human'),
  };
}

/** The next issue of a function whose code did not change, because the renovation before it was not merged. */
export function nextIssue(payload: JobPayload, night: Night): PlannedJob[] {
  const [issue, ...later] = payload.later ?? [];
  return issue === undefined ? [] : [plannedJob({ ...payload, issue, later }, night)];
}

/** Asks about every harmless bug once more. The bugs keep the keys and the places they had when they were called harmless. */
export function secondOpinions(claims: readonly Claim[], night: Night): PlannedJob[] {
  // A renovation can lie between two claims in one file, and then their lines do not belong to the same text.
  const perText = Map.groupBy(claims, ({ payload }) => JSON.stringify([payload.file, payload.fileHash]));
  return [...perText.values()].flatMap((group) => {
    const reasons = new Map(group.map(({ bug, reason }) => [bug.key, reason]));
    const bugs = [...new Map(group.map(({ bug }) => [bug.key, bug])).values()];
    const { file = '', fileHash = '' } = group[0]?.payload ?? {};
    return inShares(bugs, Math.min(night.holesPerJob, MOST_CLAIMS_PER_JOB)).map((share) => {
      const doubted = Object.fromEntries(share.map(({ key }) => [key, reasons.get(key) ?? '']));
      // All bugs of a share are in one function.
      const functionHash = group.find(({ bug }) => bug.key === share[0]?.key)?.payload.functionHash;
      const place = { file, function: share[0]?.function?.name ?? null, fileHash, ...(functionHash === undefined ? {} : { functionHash }) };
      return plannedJob({ ...place, bugs: share, harmless: [], doubted }, night);
    });
  });
}

/**
 * Jobs for the holes that the last look found, without a renovation, because that would change what was just measured.
 * `settled` holds the bugs that Tirion called harmless and those of jobs that failed or are still under way, each in
 * the code it was found in.
 */
export function jobsAfterLastLook(files: readonly SurveyedFile[], settled: readonly WayIn[], night: Night): PlannedJob[] {
  const open = files.map((looked) => {
    const own = settled.filter(({ file }) => file === looked.file);
    const known = new Set(own.flatMap((bug) => findAgain(bug, looked.text, looked.suiteHash)?.key ?? []));
    return { ...looked, missed: new Set([...looked.missed].filter((key) => !known.has(key))) };
  });
  return jobsInOrder(sortFindings(open, [], night), [], night);
}

function sortIssues(surveyed: SurveyedFile, issues: readonly SonarIssue[], night: Night): Pick<Batch, 'renovations' | 'refusals'> {
  const functions = functionsIn(surveyed.file, surveyed.text);
  const around = (issue: SonarIssue): FunctionPlace[] => functionsAround(issue.line, functions);
  const complexity = new Map<FunctionPlace, number>();
  for (const issue of issues) {
    const found = COMPLEXITY.exec(issue.message)?.[1];
    const place = around(issue)[0];
    if (found !== undefined && place !== undefined) complexity.set(place, Number(found));
  }

  const { before } = surveyed;
  const waits = (issue: SonarIssue): boolean => before?.issues.has(issue.key) ?? false;
  // One job stands for all issues of a function that is too complex, also when an earlier night left it.
  const told = new Set(issues.filter(waits).flatMap((issue) => around(issue).map(({ name }) => name)));
  const refusals: Refusal[] = [];
  const toRenovate = new Map<FunctionPlace, SonarIssue[]>();
  for (const issue of issues.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.key.localeCompare(b.key))) {
    const [place, ...outer] = around(issue);
    const tooComplex = place && [place, ...outer].find((candidate) => (complexity.get(candidate) ?? 0) > HIGHEST_COMPLEXITY);
    const why = waits(issue) ? 'An earlier night left it to you, and its function is still the same.' : whyUnsafe(place, surveyed);
    if (tooComplex !== undefined && !waits(issue)) {
      refusals.push(refuseComplex(surveyed, issue, tooComplex, complexity.get(tooComplex) ?? 0, told, night));
      told.add(tooComplex.name);
    } else if (why !== undefined) {
      refusals.push({ issue, why });
    } else if (place !== undefined) {
      toRenovate.set(place, [...(toRenovate.get(place) ?? []), issue]);
    }
  }
  const renovations = [...toRenovate].map(([place, found]) => toRenovation(surveyed, place, found, night));
  return { renovations, refusals };
}

/** Why a mistake in this function could go unnoticed, whatever the night does. */
function whyUnsafe(place: FunctionPlace | undefined, surveyed: SurveyedFile): string | undefined {
  const bugs = place === undefined ? [] : surveyed.waysIn.filter((bug) => isInside(bug, place));
  if (bugs.length === 0) return 'No bug can be planted around it, so nothing would notice a mistake.';
  if (!bugs.some((bug) => waitsForHuman(bug, surveyed))) return undefined;
  return 'A bug that the tests miss there still waits for you, so a mistake could go unnoticed.';
}

/** The innermost function comes first. */
function functionsAround(line: number | undefined, functions: readonly FunctionPlace[]): FunctionPlace[] {
  if (line === undefined) return [];
  const length = ({ startLine, endLine }: FunctionPlace): number => endLine - startLine;
  // Inner functions are listed after outer ones, so of two with the same lines the later one is inside.
  return functions
    .filter(({ startLine, endLine }) => startLine <= line && line <= endLine)
    .toReversed()
    .toSorted((a, b) => length(a) - length(b));
}

/** One job for the human stands for all issues of the function. */
function refuseComplex(
  { file, text }: SurveyedFile,
  issue: SonarIssue,
  place: FunctionPlace,
  complexity: number,
  told: ReadonlySet<string>,
  night: Night,
): Refusal {
  const why =
    `The complexity of ${placeName({ file, function: place.name })} is ${complexity}. ` +
    `Above ${HIGHEST_COMPLEXITY} the crew only adds tests, so its SonarQube issues are yours.`;
  const payload = { ...whereabouts(file, text, place), bugs: [], harmless: [], issue };
  return told.has(place.name) ? { issue, why } : { issue, why, job: plannedJob(payload, night) };
}

function toRenovation(
  surveyed: SurveyedFile,
  place: FunctionPlace,
  issues: readonly SonarIssue[],
  night: Night,
): Renovation {
  const { file } = surveyed;
  const bugs = surveyed.waysIn.filter((bug) => isInside(bug, place));
  const unit = {
    id: `function-${digest(night.id, file, place.name, place.startLine)}`,
    kind: 'renovate' as const,
    file,
    function: place.name,
    holes: holesAmong(bugs, surveyed).length,
    ...(issues[0] === undefined ? {} : { rule: issues[0].rule }),
  };
  return { unit, surveyed, place, bugs, issues };
}

function inOrder<T extends Readonly<{ unit: PlannableJob }>>(units: readonly T[], picked: readonly string[]): T[] {
  const rank = new Map(picked.map((id, index) => [id, index]));
  const rankOf = ({ unit }: T): number => rank.get(unit.id) ?? picked.length;
  return units.toSorted(
    (a, b) => rankOf(a) - rankOf(b) || a.unit.holes - b.unit.holes || a.unit.file.localeCompare(b.unit.file),
  );
}

/** The holes of one function go together, nearest lines first. */
function wireJobs(holes: readonly WayIn[], { file, text }: SurveyedFile, night: Night): PlannedJob[] {
  return inShares(holes, night.holesPerJob).map((bugs) =>
    plannedJob({ ...whereabouts(file, text, bugs[0]?.function ?? null), bugs, harmless: [] }, night),
  );
}

/** The place of a job, and the hashes that tell whether its code is still the same. */
function whereabouts(file: string, text: string, place: FunctionPlace | null): Pick<JobPayload, 'file' | 'function' | 'fileHash' | 'functionHash'> {
  const fileHash = hashText(text);
  return place === null ? { file, function: null, fileHash } : { file, function: place.name, fileHash, functionHash: hashFunction(text, place) };
}

/** Shares of at most `size` bugs, each from one function. */
function inShares(bugs: readonly WayIn[], size: number): WayIn[][] {
  const perFunction = Map.groupBy(bugs, (bug) => JSON.stringify([bug.function?.name, bug.function?.startLine]));
  return [...perFunction.values()].flatMap((group) => {
    const sorted = group.toSorted((a, b) => a.start - b.start);
    const starts = sorted.map((_, index) => index).filter((index) => index % size === 0);
    return starts.map((start) => sorted.slice(start, start + size));
  });
}

function renovateJob(
  { surveyed, place, bugs, issues }: Omit<Renovation, 'unit'>,
  harmless: readonly string[],
  night: Night,
): PlannedJob[] {
  const [issue, ...later] = issues;
  const { file, text } = surveyed;
  if (issue === undefined) return [];
  return [plannedJob({ ...whereabouts(file, text, place), bugs, harmless, issue, later }, night)];
}

/**
 * The id says what the job is about, so planning twice gives the same job. It also holds the night, because an
 * earlier night's branch, pull request and Tirion session of the same name must not be taken for this one's.
 */
function plannedJob(payload: JobPayload, night: Night, ...more: string[]): PlannedJob {
  const { file, function: name, bugs, issue, doubted } = payload;
  const kind = issue === undefined ? 'wire' : 'renovate';
  const keys = bugs.map(({ key }) => key);
  const wanted = doubted === undefined ? keys : ['second opinion', ...keys];
  // The second repair of an issue can have the same key and line as the first.
  const about = issue === undefined ? wanted : [issue.key, ...(issue.repaired === undefined ? [] : ['once more']), ...more];
  const place = inSlug(name ?? '');
  const line = issue?.line ?? bugs[0]?.line ?? 0;
  const id = `${kind}-${place === '' ? 'code' : place}-${line}-${digest(night.id, file, name, ...about)}`;
  return { id, kind, title: titleOf(payload), payload };
}

/** The bugs that the tests miss and that no earlier night has settled. */
function holesAmong(bugs: readonly WayIn[], { missed, before }: SurveyedFile): WayIn[] {
  return bugs.filter(({ key }) => missed.has(key) && before?.harmless.has(key) !== true && before?.waiting.has(key) !== true);
}

function waitsForHuman({ key }: WayIn, { missed, before }: SurveyedFile): boolean {
  return before !== undefined && missed.has(key) && before.waiting.has(key) && !before.harmless.has(key);
}

function isInside({ line }: Pick<WayIn, 'line'>, { startLine, endLine }: FunctionPlace): boolean {
  return startLine <= line && line <= endLine;
}

function digest(...parts: ReadonlyArray<string | number | null>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10);
}
