import { execFile } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from './config.ts';
import type { Config, SonarConfig } from './config.ts';
import { EVENTS_FILE } from './log.ts';

export type Result = 'confirmed' | 'differs' | 'cannot check';

/** What came of one claim in the log. */
export type Finding = Readonly<{ result: Result; claim: string; reason?: string }>;

export type Audit = Readonly<{ findings: readonly Finding[]; longestGap: string }>;

export type AuditOptions = Readonly<{
  /** The `gh` program to run. */
  gh?: string;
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

/** The outside world has no answer, which says nothing about the log. */
class CannotCheck extends Error {
  override readonly name = 'CannotCheck';
}

/** The crew logs a pull request, a merge or a gate moments after it happened, by another clock. */
const TOLERANCE_MS = 60_000;
/** After these, an entry can rightly be much later than what it reports. */
const DELAYS = ['restart', 'wait'];
const REQUEST_TIMEOUT_MS = 30_000;
const PULL_FIELDS = 'url,createdAt,mergedAt,mergeCommit,headRefOid,baseRefName,commits';
/** GitHub lists no more commits of a pull request than this. */
const MOST_COMMITS = 100;
const PAGE_SIZE = 500;
const NO_SUCH_PULL_REQUEST = /Could not resolve to a PullRequest/i;
const GATES: Readonly<Record<string, string>> = { OK: 'passed', ERROR: 'failed' };

/** Compares the log in `directory` with what GitHub and SonarQube recorded. */
export async function auditNight(
  directory: string,
  config: Pick<Config, 'repo' | 'sonar'>,
  options: AuditOptions = {},
): Promise<Audit> {
  const { entries, unreadable } = readLog(join(directory, EVENTS_FILE));
  const repo = entries.map(({ kind, data }) => (kind === 'clock-in' ? data['repo'] : undefined)).find(isText) ?? config.repo;
  const outside = {
    pullRequest: gitHubRecords(repo, options.gh ?? 'gh'),
    defaultBranch: () => askDefaultBranch(options.gh ?? 'gh', repo),
    analysis: sonarRecords(config.sonar),
    openIssue: (key: string) => findOpenIssue(config.sonar, key),
  };

  const findings: Finding[] = unreadable.map((line) => ({
    result: 'cannot check',
    claim: `line ${line} of ${EVENTS_FILE}`,
    reason: 'it is not a complete event',
  }));
  for (const [index, entry] of entries.entries()) {
    const check = CHECKS[entry.kind];
    if (check !== undefined && check.isClaim?.(entry) !== false) findings.push(await findingOf(check, entry, entries.slice(0, index), outside));
  }
  return { findings, longestGap: longestGap(entries) };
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
  const wasDelayed = earlier.some(({ kind, time }) => DELAYS.includes(kind) && Date.parse(time) >= actual);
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

/** Each pull request is asked for once. */
function gitHubRecords(repo: string | undefined, gh: string): Outside['pullRequest'] {
  const records = new Map<number, Promise<PullRecord | undefined>>();
  return (number) => {
    if (repo === undefined) throw new CannotCheck('neither the log nor INSIDE_JOB_REPO names the repository');
    const record = records.get(number) ?? askGitHub(gh, repo, number);
    records.set(number, record);
    return record;
  };
}

function askGitHub(gh: string, repo: string, number: number): Promise<PullRecord | undefined> {
  return runGh(gh, ['pr', 'view', String(number), `--repo=github.com/${repo}`, `--json=${PULL_FIELDS}`]) as Promise<PullRecord | undefined>;
}

async function askDefaultBranch(gh: string, repo: string | undefined): Promise<string> {
  const answer = await runGh(gh, ['repo', 'view', `github.com/${repo}`, '--json=defaultBranchRef']);
  const name = (answer as { defaultBranchRef?: { name?: string } | null } | undefined)?.defaultBranchRef?.name;
  if (!name) throw new CannotCheck('GitHub names no default branch');
  return name;
}

/** Undefined when GitHub says that there is no such pull request. */
function runGh(gh: string, args: readonly string[]): Promise<unknown> {
  const env = { ...process.env, SONAR_TOKEN: undefined, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };
  return new Promise((resolve, reject) => {
    execFile(gh, args, { env, timeout: REQUEST_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (error === null) resolve(JSON.parse(stdout));
      else if (NO_SUCH_PULL_REQUEST.test(stderr)) resolve(undefined);
      else reject(new CannotCheck(`gh ${args.slice(0, 2).join(' ')} failed: ${stderr.trim().split('\n')[0] || (error.code ?? error.signal)}`));
    });
  });
}

/** One answer holds every pull request, so SonarQube is asked once. */
function sonarRecords(sonar: SonarConfig): Outside['analysis'] {
  let analyses: Promise<readonly Analysis[]> | undefined;
  return async (number) => {
    analyses ??= askForAnalyses(sonar);
    return (await analyses).find((analysis) => analysis.key === String(number));
  };
}

async function askForAnalyses(sonar: SonarConfig): Promise<readonly Analysis[]> {
  const body = await askSonar(sonar, '/api/project_pull_requests/list', (project) => ({ project }));
  const { pullRequests } = (body ?? {}) as { pullRequests?: Analysis[] };
  if (!Array.isArray(pullRequests)) throw notUnderstood();
  return pullRequests;
}

async function findOpenIssue(sonar: SonarConfig, key: string): Promise<string | undefined> {
  const query = (project: string) => ({ componentKeys: project, issues: key, resolved: 'false', ps: String(PAGE_SIZE) });
  const { issues, paging } = ((await askSonar(sonar, '/api/issues/search', query)) ?? {}) as OpenIssues;
  if (!Array.isArray(issues) || paging?.total === undefined) throw notUnderstood();
  const found = (issues as NonNullable<OpenIssues['issues']>).find((issue) => issue.key === key);
  if (found === undefined && paging.total > issues.length) throw new CannotCheck('SonarQube did not list every open issue');
  return found === undefined ? undefined : (found.message ?? 'it gives no message');
}

function notUnderstood(): CannotCheck {
  return new CannotCheck('SonarQube sent an answer the audit does not understand');
}

async function askSonar(
  { hostUrl, project, token }: SonarConfig,
  path: string,
  queryFor: (project: string) => Record<string, string>,
): Promise<unknown> {
  if (project === undefined) throw new CannotCheck('SONAR_PROJECT is not set');
  const url = `${hostUrl}${path}?${new URLSearchParams(queryFor(project))}`;
  const headers = token === undefined ? undefined : { authorization: `Bearer ${token}` };
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  // The reason is left out on purpose: fetch quotes a header it refuses, token included.
  const response = await fetch(url, { headers, signal, redirect: 'manual' }).catch(() => undefined);
  if (response === undefined) throw new CannotCheck('SonarQube could not be reached');
  if (response.status !== 200) throw new CannotCheck(`SonarQube answered ${response.status}`);
  return response.json().catch(() => undefined);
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

/** Keeps every claim on its own line, whatever the log holds. */
function printed({ result, claim, reason }: Finding): string {
  const line = `${result.padEnd('cannot check'.length)}  ${claim}${reason === undefined ? '' : `: ${reason}`}`;
  return line.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ');
}

async function main([directory, ...flags]: readonly string[]): Promise<number> {
  if (directory === undefined || directory.startsWith('-')) {
    console.error('Usage: npm run audit -- runs/<night> [flags]');
    return 2;
  }
  try {
    const { findings, longestGap: gap } = await auditNight(directory, loadConfig(flags, process.env));
    for (const finding of findings) console.log(printed(finding));
    if (findings.length === 0) console.log('The log claims no pull request, merge, gate or fix.');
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
