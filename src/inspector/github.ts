import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { CHECKS_FIELDS, checksOf, isSettled, lastLines, noChecks } from './checks.ts';
import type { Check, ChecksView, CommitChecks } from './checks.ts';
import type { CommitGate, WaitOptions } from './sonar.ts';

export type PullRequest = {
  number: number;
  url: string;
  headCommit: string;
};

/** Whether a pull request is still as the crew left it. */
export type PullRequestState = Readonly<{
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  headCommit: string;
  /** The crew writes none, so every review is from somebody else. */
  reviews: number;
}>;

/** The default branch, and how many approvals GitHub wants before anything is merged into it. */
export type ApprovalsWanted = Readonly<{ branch: string; approvals: number }>;

/** A pull request from the branch of a night into the default branch. */
export type NightPullRequest = Readonly<{ number: number; url: string; state: 'OPEN' | 'CLOSED' | 'MERGED' }>;

export type NewPullRequest = Readonly<{ branch: string; title: string; body: string }>;

export type MergeRequest = Readonly<{
  pullRequest: number;
  headCommit: string;
  gate: CommitGate;
  checks: CommitChecks;
}>;

export type GitHubOptions = Readonly<{
  /** The `gh` program to run. */
  gh?: string;
  env?: NodeJS.ProcessEnv;
}>;

export class GitHubError extends Error {
  override readonly name = 'GitHubError';
  /** True when GitHub was unreachable or busy, so the same call may work later. */
  readonly outage: boolean;

  constructor(message: string, outage = false) {
    super(message);
    this.outage = outage;
  }
}

type PullRequestView = {
  number: number;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  headRefOid: string;
  baseRefName: string;
  mergeCommit: { oid: string } | null;
  comments: Array<{ body: string }>;
};

type RepositoryView = {
  nameWithOwner: string;
  viewerPermission: string;
  defaultBranchRef: { name: string } | null;
};

type ListedPullRequest = NightPullRequest & Readonly<{ isCrossRepository: boolean; headRefName: string }>;

type ProtectionAnswer = {
  data?: { repository?: { defaultBranchRef?: { refUpdateRule?: { requiredApprovingReviewCount?: number | null } | null } | null } | null };
};

type BranchRule = { type: string; parameters?: { required_approving_review_count?: number } };

/** Every branch of a night begins with it, whatever the night is called. */
export const NIGHT_BRANCH = 'inside-job/night-';
/** Classic protection, as anyone who can read the repository may see it. */
const PROTECTION_QUERY =
  'query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) ' +
  '{ defaultBranchRef { refUpdateRule { requiredApprovingReviewCount } } } }';
/** What GitHub answers where the plan of a private repository has no rulesets. */
const NO_RULESETS = /Upgrade to GitHub/i;
const MOST_OPEN = 1000;

/** How `gh` words a lost connection, a busy GitHub and a rate limit. */
const OUTAGE = /\bHTTP (?:429|5\d\d)\b|error connecting to |\b(?:Get|Post) "https:|rate limit/i;
const NOT_FOUND = /\bHTTP (?:404|410)\b/;
const CAN_WRITE = new Set(['WRITE', 'MAINTAIN', 'ADMIN']);
/** The crew's own word on a commit, shown on its pull request next to SonarQube's. */
export const PROOF_STATUS = 'inside-job/proof';
/** GitHub refuses a longer one. */
const LONGEST_DESCRIPTION = 140;
const MERGE_LOOKS = 5;
const MERGE_LOOK_MS = 2000;
const COMMAND_TIMEOUT_MS = 120_000;
const LARGEST_OUTPUT = 32 * 1024 * 1024;
const VIEW_FIELDS = 'number,url,state,headRefOid,baseRefName,mergeCommit,comments';

/** Lets git use the login `gh` already has, for GitHub only. */
const GIT_LOGIN = [
  '-c',
  'credential.https://github.com.helper=',
  '-c',
  'credential.https://github.com.helper=!gh auth git-credential',
];

/** The one repository the crew may touch, through `gh`. Every method is safe to run twice. */
export class GitHub {
  readonly #repo: string;
  readonly #gh: string;
  readonly #env: NodeJS.ProcessEnv;
  /** Read from GitHub once, because it is not always `main`. */
  #defaultBranch: string | undefined;
  /** Where pull requests go when only a human merges into the default branch. */
  #nightBranch: string | undefined;

  /** Pass `repo` from the config. */
  constructor(repo: string | undefined, options: GitHubOptions = {}) {
    if (repo === undefined) throw new GitHubError('INSIDE_JOB_REPO is not set, so there is no repository to work on.');
    this.#repo = repo;
    this.#gh = options.gh ?? 'gh';
    // Neither program needs SonarQube's token, and neither may stop to ask a question.
    this.#env = {
      ...(options.env ?? process.env),
      SONAR_TOKEN: undefined,
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GIT_TERMINAL_PROMPT: '0',
    };
  }

  /** Throws when the repository cannot be reached, is not the configured one, or cannot be written to. */
  async checkAccess(): Promise<void> {
    await this.#checkRepository();
  }

  /** From now on every pull request goes into this branch, and nothing is merged into the default one. */
  workInto(nightBranch: string): void {
    this.#nightBranch = nightBranch;
  }

  /** Reads classic protection and rulesets. Neither needs admin rights. */
  async approvalsWanted(): Promise<ApprovalsWanted> {
    const branch = await this.#checkRepository();
    const [owner = '', name = ''] = this.#repo.split('/');
    const fields = [`query=${PROTECTION_QUERY}`, `owner=${owner}`, `name=${name}`].map((field) => `--raw-field=${field}`);
    const { data } = JSON.parse(await this.#execute(this.#gh, ['api', 'graphql', '--hostname=github.com', ...fields])) as ProtectionAnswer;
    const classic = data?.repository?.defaultBranchRef?.refUpdateRule?.requiredApprovingReviewCount ?? 0;
    const counts = (await this.#rulesOf(branch))
      .filter(({ type }) => type === 'pull_request')
      .map(({ parameters }) => parameters?.required_approving_review_count ?? 0);
    return { branch, approvals: Math.max(classic, ...counts) };
  }

  /**
   * Makes the branch on GitHub at `commit`, which the clone at `copy` has. One that is there already stays as it is.
   * Returns the commit it is at.
   */
  async createNightBranch(copy: string, branch: string, commit: string): Promise<string> {
    if (branch === (await this.#checkRepository())) {
      throw new GitHubError(`Refused to work on "${branch}": it is the default branch.`);
    }
    const ref = `refs/heads/${branch}`;
    const listed = await this.#git(copy, [...GIT_LOGIN, 'ls-remote', this.#address, ref]);
    const existing = /^([\da-f]{40,64})\t/.exec(listed)?.[1];
    if (existing !== undefined) return existing;
    await this.#git(copy, [...GIT_LOGIN, 'push', this.#address, `${commit}:${ref}`]);
    return commit;
  }

  /** The latest pull request from the branch into the default one, whatever became of it. A merged one goes first. */
  async nightPullRequest(branch: string): Promise<NightPullRequest | undefined> {
    const found = await this.#list(await this.#checkRepository(), ['--state=all', `--head=${branch}`]);
    return found.find(({ state }) => state === 'MERGED') ?? found.find(({ state }) => state === 'OPEN') ?? found[0];
  }

  /** An open pull request of any night into the default branch. */
  async openNight(): Promise<NightPullRequest | undefined> {
    const open = await this.#list(await this.#checkRepository(), ['--state=open', `--limit=${MOST_OPEN}`]);
    return open.find(({ headRefName }) => headRefName.startsWith(NIGHT_BRANCH));
  }

  /** Opens the pull request of the night into the default branch. Look first whether there is one. */
  async openNightPullRequest({ branch, title, body }: NewPullRequest): Promise<PullRequest> {
    return this.#create(await this.#checkRepository(), { branch, title, body });
  }

  /** Not with `gh pr edit`, which can fail on a repository that has classic projects. */
  async describe(pullRequest: number, { title, body }: Pick<NewPullRequest, 'title' | 'body'>): Promise<void> {
    await this.#checkRepository();
    await this.#execute(this.#gh, [
      'api',
      `repos/${this.#repo}/pulls/${pullRequest}`,
      '--hostname=github.com',
      '--method=PATCH',
      `--raw-field=title=${title}`,
      `--raw-field=body=${body}`,
    ]);
  }

  /** Why this crew may not merge the pull request, whatever its gate says, or undefined when it may. */
  async whyNotInto(pullRequest: number): Promise<string | undefined> {
    const defaultBranch = await this.#checkRepository();
    return this.#wrongBase((await this.#view(pullRequest)).baseRefName, defaultBranch);
  }

  /** Pushes the branch from the checkout at `copy`, without force, and returns the commit it pushed. */
  async pushBranch(copy: string, branch: string): Promise<string> {
    if (!/^(?!refs\/)[A-Za-z\d][\w./-]*$/.test(branch)) {
      throw new GitHubError(`Refused to push "${branch}": it is not a plain branch name.`);
    }
    if (branch === (await this.#checkRepository())) {
      throw new GitHubError(`Refused to push "${branch}": it is the default branch.`);
    }
    if (branch === this.#nightBranch) throw new GitHubError(`Refused to push "${branch}": it is the branch of the night.`);
    const commit = (await this.#git(copy, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim();
    await this.#git(copy, [...GIT_LOGIN, 'push', this.#address, `${commit}:refs/heads/${branch}`]);
    return commit;
  }

  /**
   * Returns the open pull request from `branch` into the default branch, or into the branch of the night, and creates
   * it only when there is none.
   */
  async ensurePullRequest(request: NewPullRequest): Promise<PullRequest> {
    const defaultBranch = await this.#checkRepository();
    const base = this.#nightBranch ?? defaultBranch;
    const existing = await this.#openPullRequest(request.branch, base);
    return existing === undefined ? this.#create(base, request) : this.#pullRequest(existing);
  }

  async #create(base: string, { branch, title, body }: NewPullRequest): Promise<PullRequest> {
    const created = await this.#run([
      'pr',
      'create',
      `--base=${base}`,
      `--head=${branch}`,
      `--title=${title}`,
      `--body=${body}`,
    ]);
    const number = /^\/pull\/(\d+)$/.exec(this.#pathInRepository(created.trim()) ?? '')?.[1];
    if (number === undefined) throw new GitHubError(`gh pr create did not name a pull request in ${this.#repo}.`);
    return this.#pullRequest(Number(number));
  }

  /** Only looks, and changes nothing. */
  async stateOf(pullRequest: number): Promise<PullRequestState> {
    const output = await this.#run(['pr', 'view', String(pullRequest), '--json=state,headRefOid,reviews']);
    const { state, headRefOid, reviews } = JSON.parse(output) as Pick<PullRequestView, 'state' | 'headRefOid'> & { reviews: unknown[] | null };
    return { state, headCommit: headRefOid, reviews: reviews?.length ?? 0 };
  }

  /** Marks a pushed commit as proven. GitHub shows only the latest status of a name, so a repeat changes nothing. */
  async postProof(commit: string, description: string): Promise<void> {
    await this.#checkRepository();
    await this.#execute(this.#gh, [
      'api',
      `repos/${this.#repo}/statuses/${commit}`,
      '--hostname=github.com',
      '--method=POST',
      '--raw-field=state=success',
      `--raw-field=context=${PROOF_STATUS}`,
      `--raw-field=description=${description.slice(0, LONGEST_DESCRIPTION)}`,
    ]);
  }

  /**
   * Waits, through any outage, until GitHub's checks of exactly `headCommit` are done.
   * `passed` means that none is pending or failed, that there is at least one, and that
   * GitHub would merge the pull request, or with `forHuman` that it only lacks an approval.
   * `none` must be treated as not passed. The crew's own status does not count, because it
   * is there before any test has run.
   */
  async waitForChecks(
    pullRequest: number,
    headCommit: string,
    options: WaitOptions & Readonly<{ forHuman?: boolean }>,
  ): Promise<CommitChecks> {
    const { limitMinutes, pollMs = 10_000, forHuman = false } = options;
    const deadline = performance.now() + limitMinutes * 60_000;
    let latest = noChecks(pullRequest, headCommit);
    for (;;) {
      const view = await this.#checksView(pullRequest);
      if (view !== undefined) {
        latest = checksOf(view, pullRequest, headCommit, forHuman);
        if (isSettled(latest, view)) return latest;
      }
      if (performance.now() + pollMs >= deadline) return latest;
      await sleep(pollMs);
    }
  }

  /** The last 60 lines of a failed GitHub Actions job, or null when it is not one or has no log. */
  async failedLog(check: Check): Promise<string | null> {
    if (check.result !== 'failed') return null;
    const path = this.#pathInRepository(check.link ?? '') ?? '';
    const job = /^\/actions\/runs\/\d+\/job\/(\d+)/.exec(path)?.[1];
    if (job === undefined) return null;
    try {
      const log = `repos/${this.#repo}/actions/jobs/${job}/logs`;
      return lastLines(await this.#execute(this.#gh, ['api', log, '--hostname=github.com']));
    } catch (error) {
      if (error instanceof GitHubError && NOT_FOUND.test(error.message)) return null;
      throw error;
    }
  }

  /**
   * The one merge rule: the gate passed and lists no issue, and GitHub's checks passed, all for
   * `headCommit`. Returns the merge commit. GitHub checks the head again, so a commit pushed in
   * between is not merged. When only a human merges into the default branch, a pull request into it is refused.
   */
  async mergeWhenPassed({ pullRequest, headCommit, gate, checks }: MergeRequest): Promise<string> {
    const refusal =
      whyNotPassed('the gate is', gate, pullRequest, headCommit) ??
      (gate.issues.length > 0 ? `the pull request adds ${gate.issues.length} SonarQube issues` : undefined) ??
      whyNotPassed('the result of the checks is', checks, pullRequest, headCommit);
    if (refusal !== undefined) {
      throw new GitHubError(`Refused to merge ${headCommit} in pull request ${pullRequest}: ${refusal}.`);
    }
    const defaultBranch = await this.#checkRepository();
    const before = await this.#view(pullRequest);
    if (before.state === 'MERGED') return mergeCommitOf(before);
    const problem = this.#wrongBase(before.baseRefName, defaultBranch) ?? whyNotMergeable(before, headCommit);
    if (problem !== undefined) throw new GitHubError(`Refused to merge pull request ${pullRequest}: ${problem}.`);

    await this.#run(['pr', 'merge', String(pullRequest), '--merge', `--match-head-commit=${headCommit}`]);
    // GitHub can need a moment before the pull request shows its merge.
    let after = await this.#view(pullRequest);
    for (let looks = 1; after.mergeCommit === null && looks < MERGE_LOOKS; looks += 1) {
      await sleep(MERGE_LOOK_MS);
      after = await this.#view(pullRequest);
    }
    return mergeCommitOf(after);
  }

  /** Closes the pull request with the reason as a comment. One that is already closed is left as it is. */
  async closeWithReason(pullRequest: number, reason: string): Promise<void> {
    const defaultBranch = await this.#checkRepository();
    const { state, comments, baseRefName } = await this.#view(pullRequest);
    if (this.#nightBranch !== undefined && baseRefName === defaultBranch) {
      throw new GitHubError(`Refused to close pull request ${pullRequest}: it goes into ${defaultBranch}, where only a human decides.`);
    }
    if (state === 'MERGED') throw new GitHubError(`Refused to close pull request ${pullRequest}: it is merged.`);
    if (state === 'CLOSED') return;
    // gh comments first and closes second, so an interrupted close may have left the comment behind.
    const said = comments.some((comment) => normalised(comment.body) === normalised(reason));
    await this.#run(['pr', 'close', String(pullRequest), ...(said ? [] : [`--comment=${reason}`])]);
  }

  /** Adds a comment, unless the pull request already has the same one. */
  async comment(pullRequest: number, text: string): Promise<void> {
    await this.#checkRepository();
    const { comments } = await this.#view(pullRequest);
    if (comments.some((comment) => normalised(comment.body) === normalised(text))) return;
    await this.#run(['pr', 'comment', String(pullRequest), `--body=${text}`]);
  }

  /**
   * Runs before every change, so a repository that was renamed, replaced or
   * closed to this account is noticed. Returns the default branch.
   */
  async #checkRepository(): Promise<string> {
    const output = await this.#execute(this.#gh, [
      'repo',
      'view',
      `github.com/${this.#repo}`,
      '--json=nameWithOwner,viewerPermission,defaultBranchRef',
    ]);
    const { nameWithOwner, viewerPermission, defaultBranchRef } = JSON.parse(output) as RepositoryView;
    if (nameWithOwner.toLowerCase() !== this.#repo.toLowerCase()) {
      throw new GitHubError(`Refused ${nameWithOwner}: the crew may only touch ${this.#repo}.`);
    }
    if (!CAN_WRITE.has(viewerPermission)) {
      throw new GitHubError(`Refused ${this.#repo}: the signed-in account cannot write to it.`);
    }
    this.#defaultBranch ??= defaultBranchRef?.name;
    if (!this.#defaultBranch) throw new GitHubError(`Refused ${this.#repo}: it has no default branch.`);
    return this.#defaultBranch;
  }

  async #openPullRequest(branch: string, base: string): Promise<number | undefined> {
    return (await this.#list(base, ['--state=open', `--head=${branch}`]))[0]?.number;
  }

  async #list(base: string, filters: readonly string[]): Promise<ListedPullRequest[]> {
    const fields = '--json=number,url,state,headRefName,isCrossRepository';
    const found = JSON.parse(await this.#run(['pr', 'list', `--base=${base}`, ...filters, fields])) as ListedPullRequest[];
    // A stranger's fork can have a branch with the same name.
    return found.filter(({ isCrossRepository }) => !isCrossRepository);
  }

  async #rulesOf(branch: string): Promise<BranchRule[]> {
    const path = `repos/${this.#repo}/rules/branches/${encodeURIComponent(branch)}?per_page=100`;
    try {
      return JSON.parse(await this.#execute(this.#gh, ['api', path, '--hostname=github.com'])) as BranchRule[];
    } catch (error) {
      if (error instanceof GitHubError && NO_RULESETS.test(error.message)) return [];
      throw error;
    }
  }

  #wrongBase(base: string, defaultBranch: string): string | undefined {
    if (base === (this.#nightBranch ?? defaultBranch)) return undefined;
    if (base === defaultBranch) return `it goes into ${base}, where only a human merges`;
    return `it goes into ${base}, not ${this.#nightBranch ?? defaultBranch}`;
  }

  /** It comes from the config, because a clone's own remotes may point upstream. */
  get #address(): string {
    return `https://github.com/${this.#repo}.git`;
  }

  async #pullRequest(number: number): Promise<PullRequest> {
    const { url, headRefOid } = await this.#view(number);
    return { number, url, headCommit: headRefOid };
  }

  async #view(number: number): Promise<PullRequestView> {
    return JSON.parse(await this.#run(['pr', 'view', String(number), `--json=${VIEW_FIELDS}`])) as PullRequestView;
  }

  /** Undefined during an outage. */
  async #checksView(number: number): Promise<ChecksView | undefined> {
    try {
      const output = await this.#run(['pr', 'view', String(number), `--json=${CHECKS_FIELDS}`]);
      const view = JSON.parse(output) as ChecksView;
      const others = (view.statusCheckRollup ?? []).filter((entry) => entry.context !== PROOF_STATUS);
      return { ...view, statusCheckRollup: others };
    } catch (error) {
      if (error instanceof GitHubError && error.outage) return undefined;
      throw error;
    }
  }

  /** The part of a GitHub address after the configured repository, or undefined for any other address. */
  #pathInRepository(address: string): string | undefined {
    const start = `https://github.com/${this.#repo}/`;
    return address.toLowerCase().startsWith(start.toLowerCase()) ? address.slice(start.length - 1) : undefined;
  }

  /** Names the configured repository in every call, so `gh` never falls back to a fork's parent. */
  #run(args: readonly string[]): Promise<string> {
    return this.#execute(this.#gh, [...args, `--repo=github.com/${this.#repo}`]);
  }

  #git(copy: string, args: readonly string[]): Promise<string> {
    return this.#execute('git', ['-C', copy, ...args]);
  }

  #execute(program: string, args: readonly string[]): Promise<string> {
    const options = { env: this.#env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: LARGEST_OUTPUT };
    return new Promise((resolve, reject) => {
      execFile(program, args, options, (error, stdout, stderr) => {
        if (error === null) {
          resolve(stdout);
          return;
        }
        // Node's own error repeats the whole command line, so only the program's words are kept.
        const details = this.#withoutSecrets(stderr.trim()) || `no message, ${error.code ?? error.signal}`;
        const step = program === 'git' ? 'git' : `gh ${args.slice(0, 2).join(' ')}`;
        // A program that was killed ran into the time limit.
        const outage = error.killed === true || OUTAGE.test(stderr);
        reject(new GitHubError(`${step} failed: ${details}`, outage));
      });
    });
  }

  #withoutSecrets(text: string): string {
    let cleaned = text.replaceAll(/\/\/[^/@\s]+@/g, '//***@');
    for (const secret of [this.#env['GH_TOKEN'], this.#env['GITHUB_TOKEN']]) {
      if (secret) cleaned = cleaned.replaceAll(secret, '***');
    }
    return cleaned;
  }
}

function whyNotPassed(
  what: string,
  { status, commit, pullRequest }: CommitGate | CommitChecks,
  wantedPullRequest: number,
  wantedCommit: string,
): string | undefined {
  if (status === 'passed' && pullRequest === wantedPullRequest && commit === wantedCommit) return undefined;
  return `${what} ${status} for ${commit} in pull request ${pullRequest}`;
}

function whyNotMergeable(view: PullRequestView, headCommit: string): string | undefined {
  if (view.state !== 'OPEN') return 'it is closed';
  if (view.headRefOid !== headCommit) return `its head is now ${view.headRefOid}, not ${headCommit}`;
  return undefined;
}

function mergeCommitOf(view: PullRequestView): string {
  if (view.state !== 'MERGED' || view.mergeCommit === null) {
    throw new GitHubError(`GitHub has not reported a merge commit for pull request ${view.number} yet.`);
  }
  return view.mergeCommit.oid;
}

function normalised(text: string): string {
  return text.replaceAll('\r\n', '\n').trim();
}
