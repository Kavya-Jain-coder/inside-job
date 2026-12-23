import { SurveyError } from '../burglar/breakin.ts';
import { findWaysIn } from '../burglar/mutate.ts';
import type { CommitChecks } from '../inspector/checks.ts';
import { GitHubError } from '../inspector/github.ts';
import type { GitHub, PullRequestState } from '../inspector/github.ts';
import { SonarError } from '../inspector/sonar.ts';
import type { CommitGate, SonarClient } from '../inspector/sonar.ts';
import type { Ledger } from '../ledger.ts';
import type { Log } from '../log.ts';
import { titleOf, whyWait } from './job.ts';
import { dataOf } from './pace.ts';
import type { LeftJob, Past, Verdict } from './past.ts';
import type { SurveyedFile } from './plan.ts';

/** What a night does about the ones before it, between clock-in and the first survey. */

export type YesterdayTools = Readonly<{
  project: string;
  ledger: Ledger;
  log: Log;
  github: GitHub;
  sonar: SonarClient;
  gateWaitMinutes: number;
  pollMs?: number;
  /** Tries again after a lost connection. Throws `ShiftOver` when the shift ends first. */
  patiently<T>(work: () => Promise<T>): Promise<T>;
  /** Throws `ShiftOver` when the shift is over. */
  checkClock(): void;
}>;

type Passed = Readonly<{ gate: CommitGate; checks: CommitChecks }>;
type PullRequestJob = LeftJob & Readonly<{ pullRequest: NonNullable<LeftJob['pullRequest']> }>;

/** The analysis and the checks of last night's commit ended long ago, so there is little to wait for. */
const LONGEST_WAIT_MINUTES = 1;

/**
 * Asks GitHub what became of the nights whose work only a human merges, and returns those whose work never reached the
 * default branch. It counts as thrown away, so its holes may be found and closed again.
 */
export async function forgetClosedNights(past: Past, { github, log, patiently }: YesterdayTools): Promise<string[]> {
  const thrownAway: string[] = [];
  for (const { night, branch } of past.onBranches) {
    const pull = await patiently(() => github.nightPullRequest(branch));
    if (pull?.state === 'MERGED') continue;
    past.throwAway(night);
    thrownAway.push(night);
    const what = pull === undefined ? 'its branch never got a pull request' : `pull request ${pull.number} was not merged`;
    log('crew', `what ${night} merged does not count, because ${what}`, { night });
  }
  return thrownAway;
}

/**
 * Merges what only lacks the merge, by the same rule as every other pull request. Any other one stays as it is, and
 * goes to the human.
 */
export async function finishPullRequests(past: Past, tools: YesterdayTools): Promise<void> {
  for (const job of past.left) {
    if (!job.isOpen || job.pullRequest === null) continue;
    tools.checkClock();
    const news = await finish({ ...job, pullRequest: job.pullRequest }, tools);
    if (news === 'merged') past.settle(job.id);
    else tellOf(job, tools.log, news);
  }
}

async function finish(job: PullRequestJob, tools: YesterdayTools): Promise<'merged' | News> {
  if (tools.ledger.job(job.id)?.outcome === 'merged') return 'merged';
  // Of a night that never clocked out, nobody knows whether its crew is still at work.
  if (!job.clockedOut) return leftOpen('The night that opened it never clocked out, so its crew may still be at work on it.');
  try {
    return await tools.patiently(() => mergeOrTell(job, tools));
  } catch (error) {
    // Something is wrong with this one pull request, which is no reason to lose the night.
    if (error instanceof GitHubError || error instanceof SonarError) return leftOpen(error.message);
    throw error;
  }
}

async function mergeOrTell(job: PullRequestJob, tools: YesterdayTools): Promise<'merged' | News> {
  const { ledger, github } = tools;
  const { number, head } = job.pullRequest;
  const merge = async (passed: Passed): Promise<'merged'> => {
    recordMerge(job, await github.mergeWhenPassed({ pullRequest: number, headCommit: head, ...passed }), tools);
    return 'merged';
  };
  const { state, ...view } = await github.stateOf(number);
  // Somebody decided against it, so its job is not tried again, and nobody has to hear of it.
  if (state === 'CLOSED') return { reason: 'Somebody closed its pull request.', settled: true };
  if (state === 'MERGED') {
    // This night did it when it had found everything in order and was killed before it could say so.
    const own = ledger.checkpoints(job.id)[0]?.body as Passed | undefined;
    return own === undefined ? 'merged' : merge(own);
  }
  // Between a night for the crew and one for a human, the pull requests go into different branches.
  const elsewhere = await github.whyNotInto(number);
  if (elsewhere !== undefined) return leftOpen(`The crew cannot merge it: ${elsewhere}.`);
  const passed = whyNotOurs(view, head) ?? (await passOrReason(job, tools));
  if (typeof passed === 'string') return leftOpen(passed);
  // Somebody may have looked at it while the crew waited for the gate.
  const changed = whyNotOurs(await github.stateOf(number), head);
  if (changed !== undefined) return leftOpen(changed);
  adopt(job, passed, ledger);
  return merge(passed);
}

function leftOpen(reason: string): News {
  return { reason, open: true };
}

function whyNotOurs({ headCommit, reviews }: Pick<PullRequestState, 'headCommit' | 'reviews'>, head: string): string | undefined {
  if (headCommit !== head) return 'Its last commit is not the one that the crew pushed, so the crew leaves it alone.';
  return reviews > 0 ? 'Somebody has reviewed it, so the crew leaves it alone.' : undefined;
}

async function passOrReason(job: PullRequestJob, { github, sonar, project, log, pollMs, ...tools }: YesterdayTools): Promise<Passed | string> {
  const { number, head } = job.pullRequest;
  const how = { limitMinutes: Math.min(tools.gateWaitMinutes, LONGEST_WAIT_MINUTES), ...(pollMs === undefined ? {} : { pollMs }) };
  const gate = await sonar.waitForGate(project, number, head, how);
  const checks = await github.waitForChecks(number, head, how);
  if (gate.status === 'none' || checks.status === 'none') await throwOutage(number, { github, sonar, project });
  const { status, conditions, issues } = gate;
  const about = { job: job.id, number, head };
  log('inspector', `SonarQube's gate for ${head.slice(0, 9)}: ${status}, ${count(issues.length, 'issue')}`, { kind: 'gate', ...about, status, conditions, issues });
  log('inspector', `GitHub's checks for ${head.slice(0, 9)}: ${checks.status}`, { kind: 'checks', ...about, status: checks.status, checks: checks.checks });
  return whyNotPassed(gate, checks) ?? { gate, checks };
}

function whyNotPassed(gate: CommitGate, checks: CommitChecks): string | undefined {
  if (gate.status === 'none') return 'SonarQube has no verdict on its last commit.';
  if (gate.status === 'failed') return "SonarQube's gate did not pass.";
  if (gate.issues.length > 0) return 'SonarQube found new issues in it.';
  if (checks.status === 'failed') return "GitHub's checks did not pass.";
  return checks.status === 'none' ? `GitHub would not merge it yet (merge state ${checks.mergeState}).` : undefined;
}

/** Both clients sit out an outage until their limit, so ask once more whether that was the reason. */
async function throwOutage(number: number, { github, sonar, project }: Pick<YesterdayTools, 'github' | 'sonar' | 'project'>): Promise<void> {
  try {
    await github.checkAccess();
    await sonar.gate(project, { pullRequest: number });
  } catch (error) {
    if (whyWait(error) !== undefined) throw error;
  }
}

/** Writes down that the pull request is in order before it is merged, because a merged one no longer says so. */
function adopt({ id, kind, title, payload, pullRequest }: PullRequestJob, passed: Passed, ledger: Ledger): void {
  ledger.addJob({ id, kind, title, payload });
  ledger.updateJob(id, { state: 'adopted', pullRequest: pullRequest.url });
  if (ledger.checkpoints(id).length === 0) ledger.saveCheckpoint({ job: id, sequence: 1, body: passed });
}

/** Each line only once, also when the crew was killed between two of them. */
function recordMerge(job: PullRequestJob, commit: string, { ledger, log }: YesterdayTools): void {
  const { id, kind, title, payload, night, closes } = job;
  const { number, url, head } = job.pullRequest;
  const logged = new Set(ledger.events().filter((event) => event.job === id).map((event) => event.kind));
  const { file, function: name, issue } = payload;
  if (!logged.has('job-started')) {
    const data = { jobKind: kind, title, file, function: name, holes: [], ...(issue === undefined ? {} : { issue }), night, closes };
    log('crew', `finishes a job of ${night}: ${title}`, { kind: 'job-started', job: id, ...data });
  }
  if (!logged.has('merged')) {
    log('inspector', `merged pull request ${number} as ${commit.slice(0, 9)}`, { kind: 'merged', job: id, number, url, head, commit });
  }
  const reason = `The night ${night} opened the pull request, and the gate and the checks have passed.`;
  // The pull request says how many bugs were left when the tests for them were written.
  const lastTitle = issue === undefined ? titleOf(payload, closes) : title;
  if (!logged.has('job-finished')) log('crew', `${lastTitle}: merged. ${reason}`, { kind: 'job-finished', job: id, outcome: 'merged', reason });
  ledger.updateJob(id, { state: 'finished', outcome: 'merged', reason, mergeCommit: commit });
}

/** `textsOf` gives the text that files have on the default branch now, and leaves out those that are gone. */
export async function tellWhatWaits(
  past: Past,
  textsOf: (files: readonly string[]) => Promise<ReadonlyMap<string, string>>,
  tools: YesterdayTools,
): Promise<void> {
  const left = past.left.filter(({ isOpen }) => !isOpen);
  if (left.length === 0) return;
  const texts = await textsOf([...new Set(left.map(({ payload }) => payload.file))]);
  const waiting = new Set([...texts].flatMap(([file, text]) => jobsWaitingIn(past, file, text)));
  const open = await openIssues(tools);
  for (const job of left) {
    const issue = job.payload.issue?.key;
    // An issue that SonarQube no longer reports needs nobody.
    if (waiting.has(job.id) && (issue === undefined || open?.has(issue) !== false)) tellOf(job, tools.log, { reason: job.reason });
  }
}

function jobsWaitingIn(past: Past, file: string, text: string): string[] {
  try {
    const current = { file, text, suiteHash: '', waysIn: findWaysIn(file, text, '') };
    return [...[...past.verdictsIn(current).values()].flatMap(({ waiting }) => waiting ?? []), ...past.issuesIn(current).values()];
  } catch (error) {
    if (error instanceof SurveyError) return [];
    throw error;
  }
}

/** Undefined when SonarQube does not answer. */
async function openIssues({ sonar, project, log }: YesterdayTools): Promise<Set<string> | undefined> {
  try {
    return new Set((await sonar.openIssues(project)).map(({ key }) => key));
  } catch (error) {
    if (!(error instanceof SonarError)) throw error;
    log('inspector', `could not ask SonarQube which issues are still open: ${error.message}`, {});
    return undefined;
  }
}

type News = Readonly<{ reason: string; open?: boolean; settled?: boolean; holes?: readonly string[] }>;

/** Tells the paper that the job waits for the human. The last word on each job counts. */
function tellOf(job: LeftJob, log: Log, news: News): void {
  const { id, night, kind, title, payload, since, pullRequest, isRefused } = job;
  const place = { file: payload.file, function: payload.function, ...(isRefused ? { refused: true, issue: payload.issue } : {}) };
  const address = pullRequest === null ? {} : { number: pullRequest.number, url: pullRequest.url };
  const message = news.settled === true ? `nothing left to do for a job of ${night}` : `still left to the human since ${night}`;
  log('crew', `${message}: ${title}. ${news.reason}`, { kind: 'waiting', waitsFor: id, night, jobKind: kind, title, since, ...place, ...address, ...news });
}

/** Adds to a file what earlier nights settled about it. */
export function withPast(file: SurveyedFile, past: Past, ledger: Ledger, verdicts = past.verdictsIn(file)): SurveyedFile {
  const told = new Set(toldWaiting(ledger).keys());
  const keysOf = (isMeant: (verdict: Verdict) => boolean): Set<string> =>
    new Set([...verdicts].filter(([, verdict]) => isMeant(verdict)).map(([key]) => key));
  const issues = [...past.issuesIn(file)].filter(([, job]) => told.has(job)).map(([key]) => key);
  const before = {
    harmless: keysOf(({ harmless }) => harmless !== undefined),
    // What the paper does not list would be lost if nobody tried it either.
    waiting: keysOf(({ waiting }) => waiting !== undefined && told.has(waiting)),
    issues: new Set(issues),
  };
  return { ...file, before };
}

/** The same for the files of a survey, and tells the paper which of the bugs that the tests missed were known. */
export function recallFiles(files: readonly SurveyedFile[], past: Past, { ledger, log }: Pick<YesterdayTools, 'ledger' | 'log'>): SurveyedFile[] {
  const missedBy = new Map<string, string[]>();
  const recalled = files.map((surveyed) => {
    const { file, missed } = surveyed;
    const verdicts = past.verdictsIn(surveyed);
    const known = [...verdicts].filter(([key]) => missed.has(key));
    for (const [key, { waiting }] of known) {
      if (waiting !== undefined) missedBy.set(waiting, [...(missedBy.get(waiting) ?? []), key]);
    }
    const bugs = known.flatMap(([key, { harmless }]) => (harmless === undefined ? [] : [{ key, ...harmless }]));
    if (bugs.length > 0) {
      const message = `asks nobody again about ${count(bugs.length, 'bug')} in ${file} that an earlier night called harmless`;
      log('scout', message, { kind: 'harmless-before', file, bugs });
    }
    return withPast(surveyed, past, ledger, verdicts);
  });
  updateWaiting(past, new Set(files.map(({ file }) => file)), missedBy, { ledger, log });
  return recalled;
}

/** The jobs of earlier nights that tonight's ledger lists as waiting, each with its last entry. */
function toldWaiting(ledger: Ledger): Map<string, Readonly<Record<string, unknown>>> {
  const events = ledger.events().filter(({ kind }) => kind === 'waiting');
  return new Map(events.map((event) => [String(dataOf(event)['waitsFor']), dataOf(event)]));
}

/** After a survey: which of the bugs in those files the tests still miss. A job none of whose bugs is left needs nobody. */
function updateWaiting(
  past: Past,
  files: ReadonlySet<string>,
  missedBy: ReadonlyMap<string, readonly string[]>,
  { ledger, log }: Pick<YesterdayTools, 'ledger' | 'log'>,
): void {
  const told = toldWaiting(ledger);
  for (const job of past.left) {
    const last = told.get(job.id);
    const { file, issue } = job.payload;
    if (last === undefined || last['settled'] === true || last['holes'] !== undefined || issue !== undefined || !files.has(file)) continue;
    const holes = missedBy.get(job.id) ?? [];
    const reason = String(last['reason']);
    const isOpen = last['open'] === true;
    if (holes.length > 0 || isOpen) tellOf(job, log, { reason, holes, ...(isOpen ? { open: true } : {}) });
    else tellOf(job, log, { reason: 'The tests catch its bugs by now.', holes, settled: true });
  }
}

function count(number: number, word: string): string {
  return `${number} ${word}${number === 1 ? '' : 's'}`;
}
