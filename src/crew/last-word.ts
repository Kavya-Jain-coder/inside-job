import type { SonarIssue } from '../coder.ts';
import type { House } from '../house.ts';
import type { BranchAnalysis, Issue, SonarClient } from '../inspector/sonar.ts';
import type { Job, Ledger, LedgerEvent } from '../ledger.ts';
import type { Log } from '../log.ts';
import { asData, dataOf, numberIn, textIn } from '../report/read.ts';
import { functionNow, inText } from './job.ts';
import type { JobPayload } from './job.ts';

/** What SonarQube says about the issue of a renovation once that is merged. The gate only says that nothing got worse. */

/** A merged renovation whose issue nobody has asked about since. */
export type Question = Readonly<{ job: Job; payload: JobPayload; issue: SonarIssue; number: number; url: string; commit: string }>;

export type LastWord = Readonly<{
  /** The id of the job. */
  renovation: string;
  number: number;
  url: string;
  /** Null when SonarQube had not looked at the merge in time. */
  gone: boolean | null;
  /** The issue as it is now, when it is still there. A rewrite can have given it another key. */
  current: SonarIssue | null;
  /** The commit of the analysis that the answer comes from. */
  analysed: string | null;
}>;

export type SonarTools = Readonly<{
  project: string;
  ledger: Ledger;
  house: House;
  sonar: SonarClient;
  pollMs?: number;
  signal: AbortSignal;
}>;

const KIND = 'last-word';
const SHORT_COMMIT = 9;

/** The merged renovations that have no answer yet, those included that this night only merged for an earlier one. */
export function openQuestions(ledger: Ledger): Question[] {
  const events = ledger.events();
  const answered = new Set(lastWords(events).map(({ renovation }) => renovation));
  return ledger.jobs().flatMap((job) => {
    const payload = job.payload as JobPayload;
    const { issue } = payload;
    if (issue === undefined || job.outcome !== 'merged' || answered.has(job.id)) return [];
    const merged = dataOf(events.find((event) => event.kind === 'merged' && event.job === job.id));
    const [number, commit] = [numberIn(merged, 'number'), textIn(merged, 'commit')];
    return number === null || commit === null ? [] : [{ job, payload, issue, number, url: job.pullRequest ?? '', commit }];
  });
}

export function lastWords(events: readonly LedgerEvent[]): LastWord[] {
  return events.filter(({ kind }) => kind === KIND).map((event) => {
    const data = dataOf(event);
    const current = asData(data['current']);
    return {
      renovation: textIn(data, 'renovation') ?? '',
      number: numberIn(data, 'number') ?? 0,
      url: textIn(data, 'url') ?? '',
      gone: typeof data['gone'] === 'boolean' ? data['gone'] : null,
      current: textIn(current, 'key') === null ? null : (current as SonarIssue),
      analysed: textIn(data, 'analysed'),
    };
  });
}

/** Waits until SonarQube has analysed the merge. Undefined when it has not within `limitMs`, or when the signal fires. */
export async function askSonar(question: Question, limitMs: number, tools: SonarTools): Promise<LastWord | undefined> {
  const { project, ledger, house, sonar, pollMs, signal } = tools;
  const how = { limitMinutes: limitMs / 60_000, signal, ...(pollMs === undefined ? {} : { pollMs }) };
  const analysis = await sonar.waitForBranch(project, (later) => house.holds(later, question.commit), how);
  if (analysis === undefined) return undefined;
  const text = await house.textAt(analysis.commit, question.payload.file);
  const current = stillThere(question, analysis, text, otherIssues(question, ledger.events()));
  return { ...aboutOf(question), gone: current === undefined, current: current ?? null, analysed: analysis.commit };
}

export function noAnswer(question: Question): LastWord {
  return { ...aboutOf(question), gone: null, current: null, analysed: null };
}

function aboutOf({ job, number, url }: Question): Pick<LastWord, 'renovation' | 'number' | 'url'> {
  return { renovation: job.id, number, url };
}

/** The issue as it is now: by its key, or as one of the same rule in the same function that nobody knew before. */
function stillThere(
  { payload, issue }: Question,
  { issues }: BranchAnalysis,
  text: string,
  others: ReadonlySet<string>,
): SonarIssue | undefined {
  const place = functionNow(payload.file, text, payload.function, issue.line);
  const isMoved = ({ key, rule, file, line }: Issue): boolean =>
    rule === issue.rule &&
    file === payload.file &&
    !others.has(key) &&
    place !== undefined &&
    line !== null &&
    place.startLine <= line &&
    line <= place.endLine;
  const found = issues.find(({ key }) => key === issue.key) ?? issues.find(isMoved);
  if (found === undefined) return undefined;
  const { key, message, line } = found;
  return { ...issue, key, message, line: line ?? undefined };
}

/** The keys of the other issues that the night has seen. One of them says nothing about this renovation. */
function otherIssues({ payload, issue }: Question, events: readonly LedgerEvent[]): Set<string> {
  const seen = events.flatMap((event) => {
    const { issues, batch } = dataOf(event);
    return batch !== undefined && Array.isArray(issues) ? issues.map((entry) => textIn(asData(entry), 'key') ?? '') : [];
  });
  const moved = lastWords(events).flatMap(({ current }) => current?.key ?? []);
  const keys = new Set([...(payload.later ?? []).map(({ key }) => key), ...seen, ...moved]);
  keys.delete(issue.key);
  return keys;
}

export function logLastWord({ payload, issue, job }: Question, word: LastWord, log: Log, why = ''): void {
  const { gone, number, current } = word;
  const about = { issue: issue.key, rule: issue.rule, file: payload.file, function: payload.function };
  log('inspector', sentenceOf(gone, number, current?.message ?? '', why), { kind: KIND, ...word, renovation: job.id, ...about });
}

function sentenceOf(gone: boolean | null, number: number, message: string, why: string): string {
  if (gone === null) return `nobody knows yet whether pull request ${number} solved its SonarQube issue: ${why}`;
  if (gone) return `SonarQube no longer reports the issue that pull request ${number} was for`;
  return `SonarQube still reports the issue after pull request ${number} was merged: ${message}`;
}

/** The same words for the same answer, so that GitHub can tell whether they are there already. */
export function commentOn({ gone, current, analysed }: LastWord): string {
  const where = `on the default branch (its analysis of ${(analysed ?? '').slice(0, SHORT_COMMIT)})`;
  if (gone === true) return `After the merge, SonarQube no longer reports this issue ${where}.`;
  return `After the merge, SonarQube still reports the issue ${where}: ${inText(current?.message ?? '')}`;
}
