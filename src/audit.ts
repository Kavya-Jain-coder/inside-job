import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from './config.ts';
import type { Config, SonarConfig } from './config.ts';
import { EVENTS_FILE } from './log.ts';

export type Result = 'confirmed' | 'differs' | 'cannot check';

/** What came of one claim in the log. */
export type Finding = Readonly<{ result: Result; claim: string; reason?: string }>;

/** Whom the audit asks. Undefined when neither the log nor the settings name it. */
export type Asked = Readonly<{ repo: string | undefined; project: string | undefined }>;

export type Audit = Readonly<{ asked: Asked; findings: readonly Finding[]; longestGap: string }>;

export type AuditOptions = Readonly<{
  /** The `gh` program to run. */
  gh?: string;
  /** The pause before a question is asked again. It doubles after every try. */
  retryDelayMs?: number;
}>;

type LogEntry = Readonly<{ time: string; kind: string; data: Readonly<Record<string, unknown>> }>;

/** What GitHub recorded about a pull request. */
type PullRecord = Readonly<{
  url: string;
  createdAt: string;
  mergedAt: string | null;
  mergeCommit: { oid: string } | null;
  headRefOid: string;
  baseRefName: string;
  commits: ReadonlyArray<{ oid: string }>;
}>;

/** SonarQube only keeps the latest analysis of each pull request. */
type Analysis = Readonly<{
  key: string;
  analysisDate?: string;
  status?: { qualityGateStatus?: string };
  commit?: { sha?: string };
}>;

type OpenIssues = Readonly<{ paging?: { total?: number }; issues?: ReadonlyArray<{ key: string; message?: string }> }>;

type Outside = Readonly<{
  /** Undefined when GitHub says that there is no such pull request. */
  pullRequest(number: number): Promise<PullRecord | undefined>;
  /** The default branch, by GitHub's own word. */
  defaultBranch(): Promise<string>;
  analysis(number: number): Promise<Analysis | undefined>;
  /** What SonarQube says about the issue when it is open on the default branch, and undefined when it is not. */
  openIssue(key: string): Promise<string | undefined>;
}>;

/** Asks GitHub. Undefined when GitHub says that there is no such pull request. */
type AskGitHub = (args: readonly string[]) => Promise<unknown>;

/** SonarQube's project, or why nobody can tell which one it is. */
type Project = Readonly<{ key: string; problem?: never } | { key?: never; problem: string }>;

/** Asks SonarQube about the project. */
type AskSonar = (path: string, queryFor: (project: string) => Record<string, string>) => Promise<unknown>;

/** The outside world has no answer, which says nothing about the log. */
class CannotCheck extends Error {
  override readonly name = 'CannotCheck';
  /** True when the other side was unreachable or busy, so the same question may be answered later. */
  readonly outage: boolean;

  constructor(message: string, outage = false) {
    super(message);
    this.outage = outage;
  }
}

/** The crew logs a pull request, a merge or a gate moments after it happened, by another clock. */
const TOLERANCE_MS = 60_000;
/** After these, an entry can rightly be much later than what it reports. */
const DELAYS = new Set(['restart', 'wait']);
const REQUEST_TIMEOUT_MS = 30_000;
const MOST_TRIES = 3;
/** How many questions may be open at the same time, those that wait for another try included. */
const MOST_AT_ONCE = 8;
const RETRY_DELAY_MS = 1000;
/** How `gh` words a lost connection, a busy GitHub and a rate limit. The crew's own list is in `inspector/github.ts`. */
const OUTAGE = /\bHTTP (?:429|5\d\d)\b|error connecting to |\b(?:Get|Post) "https:|rate limit/i;
const PULL_FIELDS = 'url,createdAt,mergedAt,mergeCommit,headRefOid,baseRefName,commits';
/** GitHub lists no more commits of a pull request than this. */
const MOST_COMMITS = 100;
const PAGE_SIZE = 500;
const NO_SUCH_PULL_REQUEST = /Could not resolve to a PullRequest/i;
/** The keys that SonarQube allows, as in `SONAR_PROJECT`. */
const PROJECT_KEY = /^(?=.*\D)[\w.:-]+$/;
const GATES: Readonly<Record<string, string>> = { OK: 'passed', ERROR: 'failed' };

/** Compares the log in `directory` with what GitHub and SonarQube recorded. */
export async function auditNight(
  directory: string,
  config: Pick<Config, 'repo' | 'sonar'>,
  options: AuditOptions = {},
): Promise<Audit> {
  const { entries, unreadable } = readLog(join(directory, EVENTS_FILE));
  const repo = entries.map(({ kind, data }) => (kind === 'clock-in' ? data['repo'] : undefined)).find(isText) ?? config.repo;
  const project = findProject(entries, config.sonar);
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
  const inTurn = atMost(MOST_AT_ONCE);
  const gitHub: AskGitHub = (args) => inTurn(() => persistently(() => runGh(options.gh ?? 'gh', args), retryDelayMs));
  const sonar: AskSonar = (path, queryFor) =>
    inTurn(() => persistently(() => askSonar(config.sonar, project, path, queryFor), retryDelayMs));
  const outside = {
    pullRequest: gitHubRecords(repo, gitHub),
    defaultBranch: () => askDefaultBranch(gitHub, repo),
    analysis: sonarRecords(sonar),
    openIssue: (key: string) => findOpenIssue(sonar, key),
  };

  const cutShort = unreadable.map((line): Finding => ({
    result: 'cannot check',
    claim: `line ${line} of ${EVENTS_FILE}`,
    reason: 'it is not a complete event',
  }));
  const checked = entries.flatMap((entry, index) => {
    const check = CHECKS[entry.kind];
    if (check === undefined || check.isClaim?.(entry) === false) return [];
    return [findingOf(check, entry, entries.slice(0, index), outside)];
  });
  return {
    asked: { repo, project: project.key },
    findings: [...cutShort, ...(await Promise.all(checked))],
    longestGap: longestGap(entries),
  };
}

/** The log comes before the settings, but only when it names exactly one project. */
function findProject(entries: readonly LogEntry[], { hostUrl, project }: SonarConfig): Project {
  const atClockIn = entries.map(({ kind, data }) => (kind === 'clock-in' ? data['project'] : undefined)).filter(isText);
  const named = new Set(atClockIn.length > 0 ? atClockIn : linkedProjects(entries, new URL(hostUrl)));
  const [key] = named;
  if (named.size === 1 && key !== undefined && PROJECT_KEY.test(key)) return { key };
  return project === undefined ? { problem: `${whyUnnamed(named)}, and SONAR_PROJECT is not set` } : { key: project };
}

function whyUnnamed({ size }: ReadonlySet<string>): string {
  if (size === 0) return "the log does not name SonarQube's project";
  return size === 1 ? 'what the log names cannot be the key of a project' : 'the log names more than one SonarQube project';
}

/** The projects in the links of GitHub's checks. Links to any other SonarQube than ours do not count. */
function linkedProjects(entries: readonly LogEntry[], host: URL): string[] {
  const dashboard = `${host.pathname.replace(/\/$/, '')}/dashboard`;
  const checks = entries.flatMap(({ kind, data }) => (kind === 'checks' && Array.isArray(data['checks']) ? (data['checks'] as unknown[]) : []));
  return checks.flatMap((check) => {
    const link = (check as { link?: unknown } | null)?.link;
    if (!isText(link) || !URL.canParse(link)) return [];
    const { origin, pathname, searchParams } = new URL(link);
    return origin === host.origin && pathname === dashboard ? searchParams.getAll('id') : [];
  });
}

/** Returns what differs. `earlier` holds the entries before this one. */
type Compare = (
  entry: LogEntry,
  number: number,
  outside: Outside,
  earlier: readonly LogEntry[],
) => Promise<ReadonlyArray<string | undefined>>;

type Check = Readonly<{
  claim(entry: LogEntry): string;
  compare: Compare;
  /** False for an entry of this kind that claims nothing. Without it, every entry does. */
  isClaim?(entry: LogEntry): boolean;
}>;

const CHECKS: Readonly<Record<string, Check | undefined>> = {
  'pull-request': {
    claim: ({ data }) => `pull request ${data['number']} opened with commit ${data['head']}`,
    compare: comparePullRequest,
  },
  merged: {
    claim: ({ data }) => `pull request ${data['number']} merged as commit ${data['commit']}`,
    compare: compareMerge,
  },
  'night-pull-request': {
    // It is logged again after every merge, and only the first entry says that it was opened.
    isClaim: ({ data }) => data['opened'] === true,
    claim: ({ data }) => `pull request ${data['number']} of the night opened into ${data['into']}`,
    compare: compareNight,
  },
  'night-verdict': {
    claim: ({ data }) => `pull request ${data['number']} of the night ended at commit ${data['head']} with the gate "${data['status']}"`,
    compare: compareLastCommit,
  },
  gate: {
    claim: ({ data }) => `gate of pull request ${data['number']} was "${data['status']}" for commit ${data['head']}`,
    compare: compareGate,
  },
  'last-word': {
    isClaim: ({ data }) => data['gone'] === true,
    claim: ({ data }) => `SonarQube no longer reported issue ${data['issue']} after pull request ${data['number']}`,
    compare: compareFix,
  },
};

async function findingOf(
  check: Check,
  entry: LogEntry,
  earlier: readonly LogEntry[],
  outside: Outside,
): Promise<Finding> {
  const claim = `${seconds(entry.time)} ${check.claim(entry)}`;
  const { number } = entry.data;
  try {
    if (typeof number !== 'number') throw new CannotCheck('the entry names no pull request');
    const differences = (await check.compare(entry, number, outside, earlier)).filter(isText);
    if (differences.length === 0) return { result: 'confirmed', claim };
    return { result: 'differs', claim, reason: differences.join('; ') };
  } catch (error) {
    if (!(error instanceof CannotCheck)) throw error;
    return { result: 'cannot check', claim, reason: error.message };
  }
}

async function comparePullRequest(
  entry: LogEntry,
  number: number,
  outside: Outside,
  earlier: readonly LogEntry[],
): Promise<Array<string | undefined>> {
  const record = await outside.pullRequest(number);
  if (record === undefined) return ['GitHub has no such pull request'];
  const { url, head } = entry.data;
  // A second try pushes to the same pull request and logs it again, long after it was opened.
  const isFirst = !earlier.some(({ kind, data }) => kind === entry.kind && data['number'] === number);
  return [
    isFirst ? timeDifference(entry, record.createdAt, 'GitHub says it was opened', earlier) : undefined,
    record.commits.some((commit) => commit.oid === head) ? undefined : 'GitHub does not list that commit in it',
    String(url).toLowerCase() === record.url.toLowerCase() ? undefined : `its address is ${record.url}, not ${url}`,
  ];
}

async function compareNight(
  entry: LogEntry,
  number: number,
  outside: Outside,
  earlier: readonly LogEntry[],
): Promise<Array<string | undefined>> {
  const record = await outside.pullRequest(number);
  if (record === undefined) return ['GitHub has no such pull request'];
  const defaultBranch = await outside.defaultBranch();
  const { url, into } = entry.data;
  return [
    timeDifference(entry, record.createdAt, 'GitHub says it was opened', earlier),
    record.baseRefName === defaultBranch ? undefined : `it goes into ${record.baseRefName}, and the default branch is ${defaultBranch}`,
    into === record.baseRefName ? undefined : `the log says it goes into ${into}, and GitHub says ${record.baseRefName}`,
    String(url).toLowerCase() === record.url.toLowerCase() ? undefined : `its address is ${record.url}, not ${url}`,
  ];
}

async function compareLastCommit(entry: LogEntry, number: number, outside: Outside): Promise<ReadonlyArray<string | undefined>> {
  const record = await outside.pullRequest(number);
  if (record === undefined) return ['GitHub has no such pull request'];
  const { head } = entry.data;
  const { headRefOid, commits } = record;
  if (head !== headRefOid) {
    const wasThere = commits.length >= MOST_COMMITS || commits.some(({ oid }) => oid === head);
    if (wasThere) throw new CannotCheck(`somebody has added to it since, and its head is now ${headRefOid}`);
    return [`the log says its head was ${head}, and GitHub says ${headRefOid}`];
  }
  return compareGate(entry, number, outside);
}

async function compareMerge(
  entry: LogEntry,
  number: number,
  outside: Outside,
  earlier: readonly LogEntry[],
): Promise<Array<string | undefined>> {
  const record = await outside.pullRequest(number);
  if (record === undefined) return ['GitHub has no such pull request'];
  if (record.mergedAt === null) return ['GitHub says it is not merged'];
  const { head, commit } = entry.data;
  const mergeCommit = record.mergeCommit?.oid;
  return [
    timeDifference(entry, record.mergedAt, 'GitHub says it was merged', earlier),
    commit === mergeCommit ? undefined : `GitHub names merge commit ${mergeCommit}`,
    head === record.headRefOid ? undefined : `the log says its head was ${head}, and GitHub says ${record.headRefOid}`,
  ];
}

async function compareGate(
  entry: LogEntry,
  number: number,
  outside: Outside,
): Promise<Array<string | undefined>> {
  const { head, status } = entry.data;
  if (status === 'none') throw new CannotCheck('the log says that no gate was seen in time');
  const analysis = await outside.analysis(number);
  if (analysis === undefined) throw new CannotCheck('SonarQube no longer has this pull request');
  const commit = analysis.commit?.sha;
  if (commit !== head) throw new CannotCheck(`SonarQube now only has its gate for commit ${commit}`);
  const recorded = GATES[analysis.status?.qualityGateStatus ?? ''];
  if (recorded === undefined) throw new CannotCheck('SonarQube gives no gate for that commit');
  const analysedAt = toTime(analysis.analysisDate);
  // The crew may have waited long for this answer, but it cannot have had it before the analysis.
  const tooEarly = analysedAt - Date.parse(entry.time) > TOLERANCE_MS;
  return [
    recorded === status ? undefined : `SonarQube says it ${recorded}`,
    tooEarly ? `SonarQube analysed it later, at ${seconds(new Date(analysedAt).toISOString())}` : undefined,
  ];
}

/** The issue must still be gone, however long ago the crew asked. */
async function compareFix({ data }: LogEntry, _number: number, outside: Outside): Promise<Array<string | undefined>> {
  const { issue } = data;
  if (!isText(issue)) throw new CannotCheck('the entry names no issue');
  const message = await outside.openIssue(issue);
  return [message === undefined ? undefined : `SonarQube says it is open: ${message}`];
}

function timeDifference(
  entry: LogEntry,
  recorded: string,
  words: string,
  earlier: readonly LogEntry[],
): string | undefined {
  const [logged, actual] = [Date.parse(entry.time), Date.parse(recorded)];
  if (Math.abs(logged - actual) <= TOLERANCE_MS) return undefined;
  const wasDelayed = earlier.some(({ kind, time }) => DELAYS.has(kind) && Date.parse(time) >= actual);
  return logged > actual && wasDelayed ? undefined : `${words} at ${seconds(recorded)}`;
}

function longestGap(entries: readonly LogEntry[]): string {
  const times = entries.map((entry) => Date.parse(entry.time));
  const gaps = times.slice(1).map((time, index) => ({ ms: time - (times[index] ?? time), from: entries[index]?.time ?? '' }));
  const [longest] = gaps.toSorted((one, other) => other.ms - one.ms);
  if (longest === undefined) return 'the log has fewer than two lines';
  const total = Math.round(longest.ms / 1000);
  return `${Math.floor(total / 60)} min ${total % 60} s, from ${seconds(longest.from)}`;
}

/** Returns a function that starts the work it is given at once, or as soon as fewer than `limit` others are running. */
function atMost(limit: number): <T>(work: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (work) => {
    // Work that ends hands its place to the first in line, so nothing can slip in between.
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else running += 1;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  };
}

/** Asks again after an outage, and never after an answer. Throws what the last try threw. */
async function persistently<T>(question: () => Promise<T>, retryDelayMs: number): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await question();
    } catch (error) {
      const mayHelp = error instanceof CannotCheck && error.outage;
      if (!mayHelp || attempt >= MOST_TRIES) throw error;
    }
    await sleep(retryDelayMs * 2 ** (attempt - 1));
  }
}

/** Each pull request is asked for once, unless there is an outage. */
function gitHubRecords(repo: string | undefined, gitHub: AskGitHub): Outside['pullRequest'] {
  const records = new Map<number, Promise<PullRecord | undefined>>();
  return (number) => {
    if (repo === undefined) throw new CannotCheck('neither the log nor INSIDE_JOB_REPO names the repository');
    const record = records.get(number) ?? askPullRequest(gitHub, repo, number);
    records.set(number, record);
    return record;
  };
}

function askPullRequest(gitHub: AskGitHub, repo: string, number: number): Promise<PullRecord | undefined> {
  return gitHub(['pr', 'view', String(number), `--repo=github.com/${repo}`, `--json=${PULL_FIELDS}`]) as Promise<PullRecord | undefined>;
}

async function askDefaultBranch(gitHub: AskGitHub, repo: string | undefined): Promise<string> {
  const answer = await gitHub(['repo', 'view', `github.com/${repo}`, '--json=defaultBranchRef']);
  const name = (answer as { defaultBranchRef?: { name?: string } | null } | undefined)?.defaultBranchRef?.name;
  if (!name) throw new CannotCheck('GitHub names no default branch');
  return name;
}

/** Undefined when GitHub says that there is no such pull request. */
function runGh(gh: string, args: readonly string[]): Promise<unknown> {
  const env = { ...process.env, SONAR_TOKEN: undefined, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
  return new Promise((resolve, reject) => {
    execFile(gh, args, { env, timeout: REQUEST_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error === null) {
        resolve(JSON.parse(stdout));
        return;
      }
      if (NO_SUCH_PULL_REQUEST.test(stderr)) {
        resolve(undefined);
        return;
      }
      const reason = stderr.trim().split('\n')[0] || (error.code ?? error.signal);
      // A program that was killed ran into the time limit.
      const outage = error.killed === true || OUTAGE.test(stderr);
      reject(new CannotCheck(`gh ${args.slice(0, 2).join(' ')} failed: ${reason}`, outage));
    });
  });
}

/** One answer holds every pull request, so SonarQube is asked once. */
function sonarRecords(sonar: AskSonar): Outside['analysis'] {
  let analyses: Promise<readonly Analysis[]> | undefined;
  return async (number) => {
    analyses ??= askForAnalyses(sonar);
    return (await analyses).find((analysis) => analysis.key === String(number));
  };
}

async function askForAnalyses(sonar: AskSonar): Promise<readonly Analysis[]> {
  const body = await sonar('/api/project_pull_requests/list', (project) => ({ project }));
  const { pullRequests } = (body ?? {}) as { pullRequests?: Analysis[] };
  if (!Array.isArray(pullRequests)) throw notUnderstood();
  return pullRequests;
}

async function findOpenIssue(sonar: AskSonar, key: string): Promise<string | undefined> {
  const query = (project: string) => ({ componentKeys: project, issues: key, resolved: 'false', ps: String(PAGE_SIZE) });
  const { issues, paging } = ((await sonar('/api/issues/search', query)) ?? {}) as OpenIssues;
  if (!Array.isArray(issues) || paging?.total === undefined) throw notUnderstood();
  const found = (issues as NonNullable<OpenIssues['issues']>).find((issue) => issue.key === key);
  if (found === undefined && paging.total > issues.length) throw new CannotCheck('SonarQube did not list every open issue');
  return found === undefined ? undefined : (found.message ?? 'it gives no message');
}

function notUnderstood(): CannotCheck {
  return new CannotCheck('SonarQube sent an answer the audit does not understand');
}

async function askSonar(
  { hostUrl, token }: SonarConfig,
  project: Project,
  path: string,
  queryFor: (project: string) => Record<string, string>,
): Promise<unknown> {
  if (project.key === undefined) throw new CannotCheck(project.problem);
  const url = `${hostUrl}${path}?${new URLSearchParams(queryFor(project.key))}`;
  const headers = token === undefined ? undefined : { authorization: `Bearer ${token}` };
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers, signal, redirect: 'manual' });
    const { status } = response;
    if (status !== 200) throw new CannotCheck(`SonarQube answered ${status}`, status === 429 || status >= 500);
    return parseJson(await response.text());
  } catch (error) {
    if (error instanceof CannotCheck) throw error;
    // The reason is left out on purpose: fetch quotes a header it refuses, token included.
    throw new CannotCheck('SonarQube could not be reached', isLostConnection(error));
  }
}

/** False when fetch refuses to send the question, as with a token that no header can hold. */
function isLostConnection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TimeoutError') return true;
  const { cause } = error;
  return cause instanceof Error && 'code' in cause && cause.code !== 'UND_ERR_INVALID_ARG';
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** SonarQube writes an offset as `+0200`, without the colon that the standard asks for. */
function toTime(sonarDate = ''): number {
  return Date.parse(sonarDate.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
}

function readLog(file: string): { entries: LogEntry[]; unreadable: number[] } {
  if (!existsSync(file)) throw new ConfigError(`There is no log at ${file}.`);
  const entries: LogEntry[] = [];
  const unreadable: number[] = [];
  for (const [index, line] of readFileSync(file, 'utf8').trimEnd().split('\n').entries()) {
    const entry = parseEntry(line);
    if (entry === undefined) unreadable.push(index + 1);
    else entries.push(entry);
  }
  return { entries, unreadable };
}

function parseEntry(line: string): LogEntry | undefined {
  try {
    const entry = JSON.parse(line) as Partial<LogEntry> | null;
    const complete = isText(entry?.time) && !Number.isNaN(Date.parse(entry.time)) && isText(entry.kind);
    return complete && typeof entry.data === 'object' && entry.data !== null ? (entry as LogEntry) : undefined;
  } catch {
    // A crash can cut the last line short.
    return undefined;
  }
}

function isText(value: unknown): value is string {
  return typeof value === 'string';
}

function seconds(time: string): string {
  return time.replace(/\.\d+Z$/, 'Z');
}

/** One line for all findings, such as `366 entries are confirmed, none differs, and 2 are left unchecked.` */
function summary(findings: readonly Finding[]): string {
  const count = (wanted: Result) => findings.filter(({ result }) => result === wanted).length;
  const [confirmed, differing, unchecked] = [count('confirmed'), count('differs'), count('cannot check')];
  return [
    `${confirmed || 'No'} ${confirmed > 1 ? 'entries are' : 'entry is'} confirmed`,
    `${differing || 'none'} ${differing > 1 ? 'differ' : 'differs'}`,
    `and ${unchecked || 'none'} ${unchecked > 1 ? 'are' : 'is'} left unchecked.`,
  ].join(', ');
}

function printed({ result, claim, reason }: Finding): string {
  const why = reason === undefined ? '' : `: ${reason}`;
  return onOneLine(`${result.padEnd('cannot check'.length)}  ${claim}${why}`);
}

function whomItAsks({ repo = 'no repository', project = 'no project' }: Asked): string {
  return onOneLine(`Asks GitHub about ${repo} and SonarQube about ${project}.`);
}

/** Keeps every claim on its own line, whatever the log holds. */
function onOneLine(text: string): string {
  return text.replaceAll(/[\p{Cc}\u2028\u2029]+/gu, ' ');
}

async function main([directory, ...flags]: readonly string[]): Promise<number> {
  if (directory === undefined || directory.startsWith('-')) {
    console.error('Usage: npm run audit -- runs/<night> [flags]');
    return 2;
  }
  try {
    const { asked, findings, longestGap: gap } = await auditNight(directory, loadConfig(flags, process.env));
    console.log(whomItAsks(asked));
    for (const finding of findings) console.log(printed(finding));
    console.log(findings.length === 0 ? 'The log claims no pull request, merge, gate or fix.' : summary(findings));
    console.log(`Longest gap between log lines: ${gap}.`);
    return findings.some((finding) => finding.result === 'differs') ? 1 : 0;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    return 2;
  }
}

const program = process.argv[1];
if (program !== undefined && existsSync(program) && realpathSync(program) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
