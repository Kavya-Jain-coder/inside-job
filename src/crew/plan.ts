import { createHash } from 'node:crypto';
import type { FunctionPlace, WayIn } from '../burglar/breakin.ts';
import { findAgain, functionsIn } from '../burglar/mutate.ts';
import type { SonarIssue } from '../coder.ts';
import type { NewJob } from '../ledger.ts';
import type { PlannableJob } from './agents.ts';
import { functionNow, hashText, placeName, titleOf } from './job.ts';
import type { JobKind, JobPayload } from './job.ts';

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
}>;

export type Batch = Readonly<{ renovations: readonly Renovation[]; rests: readonly Rest[]; refusals: readonly Refusal[] }>;

const HOLES_PER_JOB = 4;
/** In a function more complex than this, a change is too large for a night without anyone watching. */
const HIGHEST_COMPLEXITY = 60;

/** How SonarQube words it: `Refactor this function to reduce its Cognitive Complexity from 26 to the 15 allowed.` */
const COMPLEXITY = /complexity from (\d+) to the \d+ allowed/i;

/** Sorts what a survey and SonarQube found into functions to renovate, other holes, and issues to leave alone. */
export function sortFindings(files: readonly SurveyedFile[], issues: readonly SonarIssue[], night: string): Batch {
  const perFile = files.map((surveyed) =>
    sortIssues(surveyed, issues.filter((issue) => issue.file === surveyed.file), night),
  );
  const renovations = perFile.flatMap((sorted) => sorted.renovations);
  const rests = files.flatMap((surveyed) => {
    const claimed = renovations.filter((renovation) => renovation.surveyed === surveyed).flatMap(({ bugs }) => bugs);
    const holes = holesAmong(surveyed.waysIn, surveyed).filter((hole) => !claimed.includes(hole));
    const id = `file-${digest(night, surveyed.file)}`;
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
export function jobsInOrder({ renovations, rests }: Batch, picked: readonly string[], night: string): PlannedJob[] {
  const wired = new Set<string>();
  const first = inOrder(renovations, picked).flatMap((renovation) => {
    // A function inside another one with an issue belongs to both. Its holes are wired once.
    const holes = holesAmong(renovation.bugs, renovation.surveyed).filter(({ key }) => !wired.has(key));
    for (const { key } of holes) wired.add(key);
    return [...wireJobs(holes, renovation.surveyed, night), ...renovateJob(renovation, [], night)];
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
  night: string,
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

/** The next issue of a function whose code did not change, because the renovation before it was not merged. */
export function nextIssue(payload: JobPayload, night: string): PlannedJob[] {
  const [issue, ...later] = payload.later ?? [];
  return issue === undefined ? [] : [plannedJob({ ...payload, issue, later }, night)];
}

function sortIssues(surveyed: SurveyedFile, issues: readonly SonarIssue[], night: string): Pick<Batch, 'renovations' | 'refusals'> {
  const functions = functionsIn(surveyed.file, surveyed.text);
  const around = (issue: SonarIssue): FunctionPlace[] => functionsAround(issue.line, functions);
  const complexity = new Map<FunctionPlace, number>();
  for (const issue of issues) {
    const found = COMPLEXITY.exec(issue.message)?.[1];
    const place = around(issue)[0];
    if (found !== undefined && place !== undefined) complexity.set(place, Number(found));
  }

  const refusals: Refusal[] = [];
  const toRenovate = new Map<FunctionPlace, SonarIssue[]>();
  for (const issue of issues.toSorted((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.key.localeCompare(b.key))) {
    const [place, ...outer] = around(issue);
    const tooComplex = place && [place, ...outer].find((candidate) => (complexity.get(candidate) ?? 0) > HIGHEST_COMPLEXITY);
    if (tooComplex !== undefined) {
      refusals.push(refuseComplex(surveyed, issue, tooComplex, complexity.get(tooComplex) ?? 0, refusals, night));
    } else if (place === undefined || !surveyed.waysIn.some((bug) => isInside(bug, place))) {
      refusals.push({ issue, why: 'No bug can be planted around it, so nothing would notice a mistake.' });
    } else {
      toRenovate.set(place, [...(toRenovate.get(place) ?? []), issue]);
    }
  }
  const renovations = [...toRenovate].map(([place, found]) => toRenovation(surveyed, place, found, night));
  return { renovations, refusals };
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
  earlier: readonly Refusal[],
  night: string,
): Refusal {
  const why =
    `The complexity of ${placeName({ file, function: place.name })} is ${complexity}. ` +
    `Above ${HIGHEST_COMPLEXITY} the crew only adds tests, so its SonarQube issues are yours.`;
  const payload = { file, function: place.name, fileHash: hashText(text), bugs: [], harmless: [], issue };
  const told = earlier.some(({ job }) => job?.payload.function === place.name);
  return told ? { issue, why } : { issue, why, job: plannedJob(payload, night) };
}

function toRenovation(
  surveyed: SurveyedFile,
  place: FunctionPlace,
  issues: readonly SonarIssue[],
  night: string,
): Renovation {
  const { file } = surveyed;
  const bugs = surveyed.waysIn.filter((bug) => isInside(bug, place));
  const unit = {
    id: `function-${digest(night, file, place.name, place.startLine)}`,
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

/** Up to four holes of one function in each job, nearest lines together. */
function wireJobs(holes: readonly WayIn[], { file, text }: SurveyedFile, night: string): PlannedJob[] {
  const perFunction = Map.groupBy(holes, (hole) => JSON.stringify([hole.function?.name, hole.function?.startLine]));
  return [...perFunction.values()].flatMap((group) => {
    const sorted = group.toSorted((a, b) => a.start - b.start);
    const starts = sorted.map((_, index) => index).filter((index) => index % HOLES_PER_JOB === 0);
    return starts.map((start) => {
      const bugs = sorted.slice(start, start + HOLES_PER_JOB);
      return plannedJob({ file, function: bugs[0]?.function?.name ?? null, fileHash: hashText(text), bugs, harmless: [] }, night);
    });
  });
}

function renovateJob(
  { surveyed, place, bugs, issues }: Omit<Renovation, 'unit'>,
  harmless: readonly string[],
  night: string,
): PlannedJob[] {
  const [issue, ...later] = issues;
  const { file, text } = surveyed;
  if (issue === undefined) return [];
  return [plannedJob({ file, function: place.name, fileHash: hashText(text), bugs, harmless, issue, later }, night)];
}

/**
 * The id says what the job is about, so planning twice gives the same job. It also holds the night, because an
 * earlier night's branch, pull request and Tirion session of the same name must not be taken for this one's.
 */
function plannedJob(payload: JobPayload, night: string): PlannedJob {
  const { file, function: name, bugs, issue } = payload;
  const kind = issue === undefined ? 'wire' : 'renovate';
  const about = issue === undefined ? bugs.map(({ key }) => key) : [issue.key];
  const place = (name ?? '').replaceAll(/\W+/g, '-').replaceAll(/^-+|-+$/g, '').slice(0, 40);
  const line = issue?.line ?? bugs[0]?.line ?? 0;
  const id = `${kind}-${place === '' ? 'code' : place}-${line}-${digest(night, file, name, ...about)}`;
  return { id, kind, title: titleOf(payload), payload };
}

function holesAmong(bugs: readonly WayIn[], { missed }: SurveyedFile): WayIn[] {
  return bugs.filter(({ key }) => missed.has(key));
}

function isInside({ line }: WayIn, { startLine, endLine }: FunctionPlace): boolean {
  return startLine <= line && line <= endLine;
}

function digest(...parts: ReadonlyArray<string | number | null>): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 10);
}
