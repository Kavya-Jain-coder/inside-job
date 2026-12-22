import { setTimeout as sleep } from 'node:timers/promises';
import type { SonarConfig } from '../config.ts';

export type Issue = {
  key: string;
  rule: string;
  severity: string;
  message: string;
  /** Relative to the project. Null when the issue is about the project itself. */
  file: string | null;
  line: number | null;
  /** SonarQube's estimate, such as `15min`. */
  effort: string | null;
};

export type GateStatus = 'passed' | 'failed' | 'none';

export type GateCondition = {
  metric: string;
  threshold: string | null;
  actual: string | null;
  passed: boolean;
};

export type Gate = {
  status: GateStatus;
  conditions: GateCondition[];
};

/** A gate that is known to belong to one commit of one pull request. */
export type CommitGate = Gate & { pullRequest: number; commit: string };

export type WaitOptions = Readonly<{
  /** Pass `gateWaitMinutes` from the config. */
  limitMinutes: number;
  pollMs?: number;
}>;

export type SonarOptions = Readonly<{
  /** The delay before the first retry. It doubles after every try. */
  retryDelayMs?: number;
}>;

/** Names the status and path of a failed request, and nothing that was sent with it. */
export class SonarError extends Error {
  override readonly name = 'SonarError';
  readonly path: string;
  /** Undefined when there was no answer at all. */
  readonly status: number | undefined;

  constructor(problem: string, path: string, status?: number) {
    super(`SonarQube ${problem} for ${path}.`);
    this.path = path;
    this.status = status;
  }
}

type Query = Readonly<Record<string, string | number | undefined>>;
type Persistence = Readonly<{ attempts: number; limit?: AbortSignal }>;
type Answer = Readonly<{ status: number; body: unknown }>;

type IssuesPage = {
  paging?: { total?: number };
  issues?: Array<{
    key: string;
    rule: string;
    severity: string;
    message: string;
    component: string;
    line?: number;
    effort?: string;
  }>;
};

type ProjectStatus = {
  projectStatus?: {
    status?: string;
    conditions?: Array<{ status: string; metricKey: string; errorThreshold?: string; actualValue?: string }>;
  };
};

type PullRequests = { pullRequests?: Array<{ key: string; commit?: { sha?: string } }> };

const PAGE_SIZE = 500;
const REQUEST_TIMEOUT_MS = 30_000;
const LONGEST_RETRY_DELAY_MS = 30_000;
const DEFAULT_PERSISTENCE: Persistence = { attempts: 5 };

/** Reads SonarQube Cloud. It never writes, and never starts an analysis. */
export class SonarClient {
  readonly #hostUrl: string;
  readonly #token: string | undefined;
  readonly #retryDelayMs: number;

  constructor(config: SonarConfig, options: SonarOptions = {}) {
    this.#hostUrl = config.hostUrl;
    this.#token = config.token;
    this.#retryDelayMs = options.retryDelayMs ?? 1000;
  }

  /** Every unresolved issue of the main branch, or of one pull request. */
  async openIssues(project: string, options: Readonly<{ pullRequest?: number }> = {}): Promise<Issue[]> {
    const path = '/api/issues/search';
    const issues: Issue[] = [];
    for (let page = 1; ; page += 1) {
      const query = {
        componentKeys: project,
        pullRequest: options.pullRequest,
        resolved: 'false',
        ps: PAGE_SIZE,
        p: page,
      };
      const body = (await this.#get(path, query)) as IssuesPage;
      const total = body.paging?.total;
      if (!Array.isArray(body.issues) || total === undefined) throw unexpectedAnswer(path);
      issues.push(...body.issues.map((issue) => toIssue(issue, project)));
      if (issues.length >= total || body.issues.length === 0) return issues;
    }
  }

  /** The latest gate of a pull request, whichever commit that was for. Only `waitForGate` ties it to a commit. */
  async gate(project: string, options: Readonly<{ pullRequest: number }>): Promise<Gate> {
    return this.#gate(project, options.pullRequest, DEFAULT_PERSISTENCE);
  }

  /**
   * Waits until SonarQube has analysed exactly `headCommit`. When the limit
   * passes first, the status is `none`, which must be treated as not passed.
   */
  async waitForGate(
    project: string,
    pullRequest: number,
    headCommit: string,
    options: WaitOptions,
  ): Promise<CommitGate> {
    const limit = AbortSignal.timeout(Math.round(options.limitMinutes * 60_000));
    try {
      const gate = await this.#pollGate(project, pullRequest, headCommit, options.pollMs ?? 10_000, limit);
      return { ...gate, pullRequest, commit: headCommit };
    } catch (error) {
      if (!limit.aborted || error instanceof SonarError) throw error;
      return { status: 'none', conditions: [], pullRequest, commit: headCommit };
    }
  }

  async #pollGate(
    project: string,
    pullRequest: number,
    headCommit: string,
    pollMs: number,
    limit: AbortSignal,
  ): Promise<Gate> {
    // An outage is waited out here, because the limit already ends the wait.
    const persistence = { attempts: Infinity, limit };
    for (;;) {
      if ((await this.#analysedCommit(project, pullRequest, persistence)) === headCommit) {
        const gate = await this.#gate(project, pullRequest, persistence);
        // The gate does not name its commit, so make sure no other analysis replaced it in between.
        if ((await this.#analysedCommit(project, pullRequest, persistence)) === headCommit) return gate;
      }
      await sleep(pollMs, undefined, { signal: limit });
    }
  }

  async #gate(project: string, pullRequest: number, persistence: Persistence): Promise<Gate> {
    const path = '/api/qualitygates/project_status';
    const body = (await this.#get(path, { projectKey: project, pullRequest }, persistence)) as ProjectStatus;
    const status = body.projectStatus?.status;
    if (status === undefined) throw unexpectedAnswer(path);
    const conditions = (body.projectStatus?.conditions ?? []).map((condition) => ({
      metric: condition.metricKey,
      threshold: condition.errorThreshold ?? null,
      actual: condition.actualValue ?? null,
      passed: condition.status === 'OK',
    }));
    return { status: toGateStatus(status), conditions };
  }

  async #analysedCommit(
    project: string,
    pullRequest: number,
    persistence: Persistence,
  ): Promise<string | undefined> {
    const path = '/api/project_pull_requests/list';
    const body = (await this.#get(path, { project }, persistence)) as PullRequests;
    if (!Array.isArray(body.pullRequests)) throw unexpectedAnswer(path);
    return body.pullRequests.find(({ key }) => key === String(pullRequest))?.commit?.sha;
  }

  async #get(path: string, query: Query, persistence: Persistence = DEFAULT_PERSISTENCE): Promise<object> {
    for (let attempt = 1; ; attempt += 1) {
      const { status, body } = await this.#request(path, query, persistence.limit);
      if (status === 200) {
        if (typeof body === 'object' && body !== null) return body;
        throw unexpectedAnswer(path);
      }
      const temporary = status === 429 || status >= 500;
      if (!temporary || attempt >= persistence.attempts) throw new SonarError(`answered ${status}`, path, status);
      const delay = Math.min(this.#retryDelayMs * 2 ** (attempt - 1), LONGEST_RETRY_DELAY_MS);
      await sleep(delay, undefined, { signal: persistence.limit });
    }
  }

  async #request(path: string, query: Query, limit: AbortSignal | undefined): Promise<Answer> {
    const url = new URL(this.#hostUrl + path);
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        headers: this.#token === undefined ? {} : { authorization: `Bearer ${this.#token}` },
        redirect: 'manual',
        signal: limit === undefined ? timeout : AbortSignal.any([timeout, limit]),
      });
      const text = await response.text();
      return { status: response.status, body: response.status === 200 ? parseJson(text) : undefined };
    } catch (error) {
      limit?.throwIfAborted();
      // The original error is left out on purpose: fetch quotes a header it refuses, token included.
      throw new SonarError(`could not be reached (${errorCode(error)})`, path);
    }
  }
}

function toIssue(issue: NonNullable<IssuesPage['issues']>[number], project: string): Issue {
  const prefix = `${project}:`;
  return {
    key: issue.key,
    rule: issue.rule,
    severity: issue.severity,
    message: issue.message,
    file: issue.component.startsWith(prefix) ? issue.component.slice(prefix.length) : null,
    line: issue.line ?? null,
    effort: issue.effort ?? null,
  };
}

/** Anything SonarQube does not clearly call a pass or a failure counts as no gate. */
function toGateStatus(status: string): GateStatus {
  if (status === 'OK') return 'passed';
  return status === 'ERROR' ? 'failed' : 'none';
}

function unexpectedAnswer(path: string): SonarError {
  return new SonarError('sent an answer this client does not understand', path, 200);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorCode(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const { cause } = error;
  if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string') return cause.code;
  return error.name;
}
