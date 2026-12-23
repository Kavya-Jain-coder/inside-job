import { SurveyError } from '../burglar/breakin.ts';
import type { FunctionPlace } from '../burglar/breakin.ts';
import { functionsIn } from '../burglar/mutate.ts';
import type { House } from '../house.ts';
import type { Issue, SonarClient } from '../inspector/sonar.ts';
import type { LedgerEvent } from '../ledger.ts';
import { dataOf, textIn } from '../report/read.ts';

/**
 * SonarQube reports the issues of the default branch only. When the crew works on a branch of its own, the lines of
 * those issues belong to another text than the one in front of it.
 */

export type IssueTools = Readonly<{
  project: string;
  house: House;
  sonar: SonarClient;
  pollMs?: number;
  signal: AbortSignal;
  /** The night's events, which tell the commit it began with. */
  events: readonly LedgerEvent[];
}>;

/** Issues, and the text that their lines belong to. */
export type Reported = Readonly<{ issues: readonly Issue[]; textOf(file: string): Promise<string> }>;

const ANALYSIS_WAIT_MINUTES = 1;

/** The open issues of the default branch, with the code that SonarQube saw. */
export async function reportedIssues({ project, house, sonar, pollMs, signal, events }: IssueTools): Promise<Reported> {
  const how = { limitMinutes: ANALYSIS_WAIT_MINUTES, signal, ...(pollMs === undefined ? {} : { pollMs }) };
  const analysis = await sonar.waitForBranch(project, () => Promise.resolve(true), how);
  // Without an analysis that names its commit, the one the night began with is the best guess.
  const issues = analysis?.issues ?? (await sonar.openIssues(project));
  const began = textIn(dataOf(events.find(({ kind }) => kind === 'clock-in')), 'baseCommit');
  const { commit: latest } = await house.latestDefault();
  const commit = analysis?.commit ?? began ?? latest;
  return { issues, textOf: (file) => house.textAt(commit, file) };
}

/**
 * The line of `now` that holds what `line` of `before` held: the same text in the same function. A line that opens its
 * function stands for the whole of it, also when it was rewritten. Undefined when what was there is gone.
 */
export function lineNow(file: string, line: number, before: string, now: string): number | undefined {
  if (before === now) return line;
  const [placesThen, placesNow] = [placesIn(file, before), placesIn(file, now)];
  const then = functionsAround(line, placesThen)[0];
  const today = then === undefined ? undefined : sameFunction(then, placesThen, placesNow);
  const text = before.split('\n')[line - 1] ?? '';
  const alike = linesLike(text, before, then);
  const found = linesLike(text, now, today);
  if (found.length === 0) return line === then?.startLine ? today?.startLine : undefined;
  if (found.length === alike.length) return found[alike.indexOf(line)];
  return nearest(found, line - (then?.startLine ?? 1) + (today?.startLine ?? 1), (candidate) => candidate);
}

/** The innermost function comes first. */
export function functionsAround(line: number | undefined, functions: readonly FunctionPlace[]): FunctionPlace[] {
  if (line === undefined) return [];
  const length = ({ startLine, endLine }: FunctionPlace): number => endLine - startLine;
  // Inner functions are listed after outer ones, so of two with the same lines the later one is inside.
  return functions
    .filter(({ startLine, endLine }) => startLine <= line && line <= endLine)
    .toReversed()
    .toSorted((a, b) => length(a) - length(b));
}

/** Of functions with the same name, the one with the same turn, or else the nearest. */
function sameFunction(
  place: FunctionPlace,
  before: readonly FunctionPlace[],
  now: readonly FunctionPlace[],
): FunctionPlace | undefined {
  const [then, today] = [before, now].map((places) => places.filter(({ name }) => name === place.name));
  if (then === undefined || today === undefined) return undefined;
  return then.length === today.length ? today[then.indexOf(place)] : nearest(today, place.startLine, ({ startLine }) => startLine);
}

function nearest<T>(candidates: readonly T[], line: number, lineOf: (candidate: T) => number): T | undefined {
  const distance = (candidate: T): number => Math.abs(lineOf(candidate) - line);
  return candidates.toSorted((a, b) => distance(a) - distance(b))[0];
}

/** The numbers of the lines that say the same, inside the function when there is one. */
function linesLike(wanted: string, text: string, place: FunctionPlace | undefined): number[] {
  const { startLine, endLine } = place ?? { startLine: 1, endLine: Infinity };
  return text
    .split('\n')
    .flatMap((line, index) => (line.trim() === wanted.trim() ? [index + 1] : []))
    .filter((line) => startLine <= line && line <= endLine);
}

function placesIn(file: string, text: string): FunctionPlace[] {
  try {
    return functionsIn(file, text);
  } catch (error) {
    if (error instanceof SurveyError) return [];
    throw error;
  }
}
