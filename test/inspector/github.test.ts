import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inspect } from 'node:util';
import type { Check, CommitChecks } from '../../src/inspector/checks.ts';
import { GitHub, GitHubError, PROOF_STATUS } from '../../src/inspector/github.ts';
import type { CommitGate, GateStatus } from '../../src/inspector/sonar.ts';
import { temporaryDirectory } from '../helpers.ts';

const REPO = 'someone/picomatch';
const HEAD_COMMIT = 'b'.repeat(40);
const OTHER_COMMIT = 'c'.repeat(40);
const MERGE_COMMIT = 'd'.repeat(40);
const TOKEN = 'not-a-real-token';

/** Keeps its state in a JSON file, and fails where the real gh would. */
const STAND_IN_GH = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const file = __dirname + '/stand-in-state.json';
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const step = args.slice(0, 2).join(' ');
const flag = (name) => args.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const save = () => writeFileSync(file, JSON.stringify(state));
const fail = (message) => {
  save();
  console.error('stand-in gh: ' + message);
  process.exit(1);
};
const pull = () => state.pulls.find((candidate) => String(candidate.number) === args[2]) ?? fail('no such pull request');
const steps = {
  'repo view': () => JSON.stringify(state.repository),
  'pr list': () => JSON.stringify(state.pulls.filter((candidate) =>
    candidate.state === 'OPEN' && candidate.branch === flag('head') && candidate.baseRefName === flag('base'))),
  'pr create': () => {
    const number = state.pulls.length + 1;
    const url = 'https://github.com/' + (state.createsIn ?? '${REPO}') + '/pull/' + number;
    state.pulls.push({ number, url, branch: flag('head'), baseRefName: flag('base'), title: flag('title'),
      body: flag('body'), state: 'OPEN', headRefOid: state.head, mergeCommit: null, comments: [], isCrossRepository: false });
    return url;
  },
  'pr view': () => {
    // Each view shows the next change, and the last one stays.
    if (state.views.length > 0) Object.assign(pull(), state.views.length > 1 ? state.views.shift() : state.views[0]);
    return JSON.stringify(Object.fromEntries(flag('json').split(',').map((field) => [field, pull()[field]])));
  },
  'pr merge': () => {
    if (flag('match-head-commit') !== pull().headRefOid) fail('the head has changed');
    Object.assign(pull(), { state: 'MERGED', mergeCommit: { oid: '${MERGE_COMMIT}' } });
    return '';
  },
  'pr comment': () => {
    pull().comments.push({ body: flag('body') });
    return '';
  },
  'pr close': () => {
    if (flag('comment') !== undefined) pull().comments.push({ body: flag('comment') });
    pull().state = 'CLOSED';
    return '';
  },
};
state.calls.push({ step, sawSonarToken: 'SONAR_TOKEN' in process.env });
if (state.failWith) fail(state.failWith);
if (state.outages.length > 0) fail(state.outages.shift());
if (args[0] === 'api') {
  if (flag('hostname') !== 'github.com') fail('wrong host');
  if (['POST', 'PATCH'].includes(flag('method'))) {
    state.posts.push(args.filter((arg) => arg.startsWith('--raw-field=')).map((arg) => arg.slice(12)).concat(args[1]));
    save();
    process.exit(0);
  }
  process.stdout.write(state.logs[args[1]] ?? fail('Not Found (HTTP 404)'));
  process.exit(0);
}
if (step !== 'repo view' && flag('repo') !== 'github.com/${REPO}') fail('wrong repository');
console.log(steps[step]());
save();
`;

const REPOSITORY = { nameWithOwner: REPO, viewerPermission: 'WRITE', defaultBranchRef: { name: 'master' } };

type Pull = {
  number: number;
  url: string;
  branch: string;
  baseRefName: string;
  title: string;
  body: string;
  state: string;
  headRefOid: string;
  mergeCommit: { oid: string } | null;
  comments: Array<{ body: string }>;
  reviews?: object[];
  isCrossRepository: boolean;
  mergeStateStatus: string;
  statusCheckRollup: object[];
};

type State = {
  repository: typeof REPOSITORY;
  /** Where new pull requests end up, when it is not the configured repository. */
  createsIn?: string;
  head: string;
  pulls: Pull[];
  calls: Array<{ step: string; sawSonarToken: boolean }>;
  /** What changes on the pull request before each view of it. */
  views: Array<Partial<Pull>>;
  /** Messages for the first calls to fail with. */
  outages: string[];
  /** The fields of every status that was posted, and then its path. */
  posts: string[][];
  /** Job logs by their path in GitHub's API. */
  logs: Record<string, string>;
  failWith?: string;
};

function openPull(changes: Partial<Pull> = {}): Pull {
  return {
    number: 1,
    url: `https://github.com/${REPO}/pull/1`,
    branch: 'inside-job/one',
    baseRefName: 'master',
    title: 'Wire an alarm',
    body: 'Proof.',
    state: 'OPEN',
    headRefOid: HEAD_COMMIT,
    mergeCommit: null,
    comments: [],
    isCrossRepository: false,
    mergeStateStatus: 'UNKNOWN',
    statusCheckRollup: [],
    ...changes,
  };
}

function standInGitHub(t: TestContext, changes: Partial<State> = {}) {
  const directory = temporaryDirectory(t);
  const gh = join(directory, 'stand-in-gh');
  const stateFile = join(directory, 'stand-in-state.json');
  writeFileSync(gh, STAND_IN_GH, { mode: 0o755 });
  const nothing = { pulls: [], calls: [], views: [], outages: [], posts: [], logs: {} };
  const start: State = { repository: REPOSITORY, head: HEAD_COMMIT, ...nothing, ...changes };
  writeFileSync(stateFile, JSON.stringify(start));
  const state = (): State => JSON.parse(readFileSync(stateFile, 'utf8')) as State;
  const env = { ...process.env, SONAR_TOKEN: TOKEN, GH_TOKEN: TOKEN };
  return {
    directory,
    github: new GitHub(REPO, { gh, env }),
    state,
    count: (step: string) => state().calls.filter((call) => call.step === step).length,
  };
}

function gateFor(commit: string, status: GateStatus = 'passed', pullRequest = 1): CommitGate {
  return { status, conditions: [], issues: [], pullRequest, commit };
}

function checksFor(commit: string, status: GateStatus = 'passed', pullRequest = 1): CommitChecks {
  return { status, checks: [], mergeState: 'CLEAN', pullRequest, commit };
}

const PASSED = {
  pullRequest: 1,
  headCommit: HEAD_COMMIT,
  gate: gateFor(HEAD_COMMIT),
  checks: checksFor(HEAD_COMMIT),
};

function git(directory: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false'];
  return execFileSync('git', ['-C', directory, ...identity, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

/** A checkout whose pushes to the configured repository land in a local bare one instead. */
function checkout(directory: string) {
  const remote = join(directory, 'remote.git');
  const copy = join(directory, 'copy');
  git(directory, 'init', '--quiet', '--bare', remote);
  git(directory, 'init', '--quiet', '--initial-branch=inside-job/one', copy);
  git(copy, 'config', `url.${remote}.insteadOf`, `https://github.com/${REPO}.git`);
  git(copy, 'commit', '--quiet', '--allow-empty', '--message=First');
  return { copy, remote };
}

test('creating twice gives one pull request', async (t) => {
  const { github, state, count } = standInGitHub(t);
  const request = { branch: 'inside-job/one', title: '--web', body: 'Proof.\n\n"quoted" $(text)' };
  const first = await github.ensurePullRequest(request);
  assert.deepEqual(first, { number: 1, url: `https://github.com/${REPO}/pull/1`, headCommit: HEAD_COMMIT });
  assert.deepEqual(await github.ensurePullRequest(request), first);
  assert.equal(count('pr create'), 1);
  const [pull] = state().pulls;
  assert.equal(pull?.title, request.title);
  assert.equal(pull?.body, request.body);
  assert.equal(pull?.baseRefName, 'master');
});

test('a new pull request that lands in another repository is an error', async (t) => {
  const { github } = standInGitHub(t, { createsIn: 'micromatch/picomatch' });
  const creating = github.ensurePullRequest({ branch: 'inside-job/one', title: 'T', body: 'B' });
  await assert.rejects(creating, { name: 'GitHubError', message: /did not name a pull request in someone\/picomatch/ });
});

test("a stranger's pull request from a branch with the same name is not taken for ours", async (t) => {
  const { github } = standInGitHub(t, { pulls: [openPull({ isCrossRepository: true })] });
  const { number } = await github.ensurePullRequest({ branch: 'inside-job/one', title: 'Ours', body: '' });
  assert.equal(number, 2);
});

test('merging twice gives one merge', async (t) => {
  const { github, count } = standInGitHub(t, { pulls: [openPull()] });
  assert.equal(await github.mergeWhenPassed(PASSED), MERGE_COMMIT);
  assert.equal(await github.mergeWhenPassed(PASSED), MERGE_COMMIT);
  assert.equal(count('pr merge'), 1);
});

test('only a passed gate without issues and passed checks, all for the same commit and pull request, merge', async (t) => {
  const { github, state } = standInGitHub(t, { pulls: [openPull()] });
  const issue = { key: 'I', rule: 'r', severity: 'MINOR', message: 'm', file: null, line: null, effort: null };
  const reasons = [
    { gate: gateFor(HEAD_COMMIT, 'none') },
    { gate: gateFor(HEAD_COMMIT, 'failed') },
    { gate: gateFor(OTHER_COMMIT) },
    { gate: gateFor(HEAD_COMMIT, 'passed', 2) },
    { gate: { ...gateFor(HEAD_COMMIT), issues: [issue] } },
    { checks: checksFor(HEAD_COMMIT, 'none') },
    { checks: checksFor(HEAD_COMMIT, 'failed') },
    { checks: checksFor(OTHER_COMMIT) },
    { checks: checksFor(HEAD_COMMIT, 'passed', 2) },
  ];
  for (const reason of reasons) {
    const merging = github.mergeWhenPassed({ ...PASSED, ...reason });
    await assert.rejects(merging, { name: 'GitHubError', message: /^Refused to merge/ });
  }
  assert.deepEqual(state().calls, []);
});

test('a pull request that is closed, has moved on or goes into another branch is not merged', async (t) => {
  const cases: ReadonlyArray<readonly [Partial<Pull>, RegExp]> = [
    [{ state: 'CLOSED' }, /it is closed/],
    [{ headRefOid: OTHER_COMMIT }, /its head is now c+/],
    [{ baseRefName: 'next' }, /it goes into next/],
  ];
  for (const [changes, message] of cases) {
    const { github, count } = standInGitHub(t, { pulls: [openPull(changes)] });
    const merging = github.mergeWhenPassed(PASSED);
    await assert.rejects(merging, { name: 'GitHubError', message });
    assert.equal(count('pr merge'), 0);
  }
});

test('for a human, only the branch of the night takes merges, and the default branch is out of reach', async (t) => {
  const pulls = [openPull(), openPull({ number: 2, baseRefName: 'inside-job/night-1' })];
  const { github, directory, count } = standInGitHub(t, { pulls });
  const { copy } = checkout(directory);
  github.workInto('inside-job/night-1');
  const refused = { name: 'GitHubError', message: /it goes into master, where only a human merges/ };
  await assert.rejects(github.mergeWhenPassed(PASSED), refused);
  await assert.rejects(github.closeWithReason(1, 'No.'), { message: /where only a human decides/ });
  assert.deepEqual([count('pr merge'), count('pr close')], [0, 0]);
  const second = { pullRequest: 2, headCommit: HEAD_COMMIT, gate: gateFor(HEAD_COMMIT, 'passed', 2), checks: checksFor(HEAD_COMMIT, 'passed', 2) };
  assert.equal(await github.mergeWhenPassed(second), MERGE_COMMIT);
  assert.equal((await github.ensurePullRequest({ branch: 'inside-job/two', title: 'T', body: 'B' })).number, 3);
  git(copy, 'branch', 'inside-job/night-1');
  await assert.rejects(github.pushBranch(copy, 'inside-job/night-1'), { message: /it is the branch of the night/ });
});

test('the branch of the night is made once, and never moved', async (t) => {
  const { github, directory } = standInGitHub(t);
  const { copy, remote } = checkout(directory);
  const first = git(copy, 'rev-parse', 'HEAD');
  assert.equal(await github.createNightBranch(copy, 'inside-job/night-1', first), first);
  git(copy, 'commit', '--quiet', '--allow-empty', '--message=Second');
  assert.equal(await github.createNightBranch(copy, 'inside-job/night-1', git(copy, 'rev-parse', 'HEAD')), first);
  assert.equal(git(remote, 'rev-parse', 'inside-job/night-1'), first);
  await assert.rejects(github.createNightBranch(copy, 'master', first), { message: /it is the default branch/ });
});

test('approvals are read from classic protection and from rulesets, and the higher number counts', async (t) => {
  const rules = `repos/${REPO}/rules/branches/master?per_page=100`;
  const classic = (count: number | null) => JSON.stringify({ data: { repository: { defaultBranchRef: { refUpdateRule: count === null ? null : { requiredApprovingReviewCount: count } } } } });
  const review = (count: number) => ({ type: 'pull_request', parameters: { required_approving_review_count: count } });
  const cases = [
    [classic(null), [], 0],
    [classic(1), [], 1],
    [classic(null), [{ type: 'deletion' }, review(0)], 0],
    [classic(1), [review(2), review(1)], 2],
  ] as const;
  for (const [graphql, found, approvals] of cases) {
    const { github } = standInGitHub(t, { logs: { graphql, [rules]: JSON.stringify(found) } });
    assert.deepEqual(await github.approvalsWanted(), { branch: 'master', approvals });
  }
  const { github } = standInGitHub(t, { logs: { graphql: classic(0) } });
  await assert.rejects(github.approvalsWanted(), { name: 'GitHubError' }, 'no answer is not a no');
});

test('a pull request for a human has passed when only the approval is missing', async (t) => {
  const options = { limitMinutes: 0.0001, pollMs: 1 };
  for (const [mergeStateStatus, expected] of [['BLOCKED', 'passed'], ['CLEAN', 'passed'], ['DIRTY', 'none'], ['UNKNOWN', 'none']]) {
    const { github } = standInGitHub(t, { pulls: [openPull({ mergeStateStatus, statusCheckRollup: [checkRun('test', 'SUCCESS')] })] });
    assert.equal((await github.waitForChecks(1, HEAD_COMMIT, { ...options, forHuman: true })).status, expected, mergeStateStatus);
  }
});

test('a new title and text go through the REST API', async (t) => {
  const { github, state } = standInGitHub(t, { pulls: [openPull()] });
  await github.describe(1, { title: 'One"', body: 'a\nb=c' });
  assert.deepEqual(state().posts, [['title=One"', 'body=a\nb=c', `repos/${REPO}/pulls/1`]]);
});

const JOB = `https://github.com/${REPO}/actions/runs/40/job`;
const JOB_LOG = `repos/${REPO}/actions/jobs/24/logs`;
const FAILED_JOB: Check = { name: 'test (24)', result: 'failed', link: `${JOB}/24` };

/** A check run as gh reports it. An empty conclusion means that it is still running. */
function checkRun(name: string, conclusion: string, job = 12) {
  const status = conclusion === '' ? 'IN_PROGRESS' : 'COMPLETED';
  return { __typename: 'CheckRun', name, status, conclusion, detailsUrl: `${JOB}/${job}`, workflowName: 'Tests' };
}

const GREEN = [
  checkRun('test (12)', 'SUCCESS'),
  checkRun('test (24)', 'SUCCESS', 24),
  { __typename: 'StatusContext', context: 'coverage', state: 'SUCCESS', targetUrl: '' },
];

test('checks pass once the head commit has them, all are done and GitHub would merge', async (t) => {
  const { github, count } = standInGitHub(t, {
    pulls: [openPull()],
    views: [
      { headRefOid: OTHER_COMMIT, statusCheckRollup: GREEN, mergeStateStatus: 'CLEAN' },
      { headRefOid: HEAD_COMMIT, statusCheckRollup: [] },
      { statusCheckRollup: [checkRun('test (12)', 'SUCCESS'), checkRun('test (24)', '', 24)] },
      { statusCheckRollup: GREEN, mergeStateStatus: 'BLOCKED' },
      { mergeStateStatus: 'UNKNOWN' },
      { mergeStateStatus: 'CLEAN' },
    ],
  });
  assert.deepEqual(await github.waitForChecks(1, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 }), {
    status: 'passed',
    checks: [
      { name: 'test (12)', result: 'passed', link: `${JOB}/12` },
      { name: 'test (24)', result: 'passed', link: `${JOB}/24` },
      { name: 'coverage', result: 'passed', link: null },
    ],
    mergeState: 'CLEAN',
    pullRequest: 1,
    commit: HEAD_COMMIT,
  });
  assert.equal(count('pr view'), 6);
});

test('to look at a pull request tells its state, its head and how many reviews it has', async (t) => {
  const { github, count } = standInGitHub(t, { pulls: [openPull()], views: [{}, { reviews: [{ state: 'COMMENTED' }] }] });
  assert.deepEqual(await github.stateOf(1), { state: 'OPEN', headCommit: HEAD_COMMIT, reviews: 0 });
  assert.deepEqual(await github.stateOf(1), { state: 'OPEN', headCommit: HEAD_COMMIT, reviews: 1 });
  assert.deepEqual([count('pr view'), count('repo view')], [2, 0]);
});

test('checks that do not pass before the limit give none', async (t) => {
  const cases: ReadonlyArray<readonly [Partial<Pull>, number]> = [
    [{ headRefOid: OTHER_COMMIT, statusCheckRollup: GREEN, mergeStateStatus: 'CLEAN' }, 0],
    [{ statusCheckRollup: [], mergeStateStatus: 'CLEAN' }, 0],
    [{ statusCheckRollup: GREEN, mergeStateStatus: 'BLOCKED' }, 3],
    [{ statusCheckRollup: [checkRun('test (12)', '')], mergeStateStatus: 'CLEAN' }, 1],
    [{ statusCheckRollup: [checkRun('test (12)', 'SOMETHING_NEW')], mergeStateStatus: 'CLEAN' }, 1],
  ];
  for (const [changes, found] of cases) {
    const { github } = standInGitHub(t, { pulls: [openPull(changes)] });
    const { status, checks } = await github.waitForChecks(1, HEAD_COMMIT, { limitMinutes: 0.0001, pollMs: 1 });
    assert.equal(status, 'none', inspect(changes));
    assert.equal(checks.length, found);
  }
});

test("the crew's own status is posted on the commit and never counts as a check", async (t) => {
  const own = { __typename: 'StatusContext', context: PROOF_STATUS, state: 'SUCCESS', targetUrl: '' };
  const { github, state } = standInGitHub(t, {
    pulls: [openPull({ statusCheckRollup: [own], mergeStateStatus: 'CLEAN' })],
  });
  await github.postProof(HEAD_COMMIT, `4 of 4 planted bugs caught${'.'.repeat(200)}`);
  assert.deepEqual(state().posts, [
    [
      'state=success',
      'context=inside-job/proof',
      `description=4 of 4 planted bugs caught${'.'.repeat(114)}`,
      `repos/${REPO}/statuses/${HEAD_COMMIT}`,
    ],
  ]);
  const { status, checks } = await github.waitForChecks(1, HEAD_COMMIT, { limitMinutes: 0.0001, pollMs: 1 });
  assert.equal(status, 'none');
  assert.deepEqual(checks, []);
});

test('a failed check fails the commit once the others are done', async (t) => {
  for (const conclusion of ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED']) {
    const failed = checkRun('test (24)', conclusion, 24);
    const { github } = standInGitHub(t, {
      pulls: [openPull({ mergeStateStatus: 'BLOCKED' })],
      views: [
        { statusCheckRollup: [checkRun('test (12)', ''), failed] },
        { statusCheckRollup: [checkRun('test (12)', 'SKIPPED'), failed] },
      ],
    });
    const { status, checks } = await github.waitForChecks(1, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
    assert.equal(status, 'failed');
    assert.deepEqual(checks, [{ name: 'test (12)', result: 'skipped', link: `${JOB}/12` }, FAILED_JOB]);
  }
});

test('waiting stops at once when it cannot help', async (t) => {
  for (const changes of [{ mergeStateStatus: 'DIRTY' }, { mergeStateStatus: 'BEHIND' }, { state: 'CLOSED' }]) {
    const { github, count } = standInGitHub(t, { pulls: [openPull({ statusCheckRollup: GREEN, ...changes })] });
    const { status } = await github.waitForChecks(1, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
    assert.equal(status, 'none');
    assert.equal(count('pr view'), 1);
  }
});

test('an outage while waiting for checks is waited out, but a refusal is reported at once', async (t) => {
  const pulls = [openPull({ statusCheckRollup: GREEN, mergeStateStatus: 'CLEAN' })];
  const outages = [
    'error connecting to api.github.com',
    'HTTP 502: Bad Gateway (https://api.github.com/graphql)',
    'Post "https://api.github.com/graphql": dial tcp: connect: network is unreachable',
    'GraphQL: API rate limit exceeded',
  ];
  const { github } = standInGitHub(t, { pulls, outages });
  const options = { limitMinutes: 1, pollMs: 1 };
  assert.equal((await github.waitForChecks(1, HEAD_COMMIT, options)).status, 'passed');
  const { github: refused } = standInGitHub(t, { pulls, outages: ['HTTP 401: Bad credentials'] });
  await assert.rejects(refused.waitForChecks(1, HEAD_COMMIT, options), { name: 'GitHubError', message: /HTTP 401/ });
});

test('the last 60 lines of a failed job are returned as plain text', async (t) => {
  const lines = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`);
  const log = lines.map((line) => `2026-12-22T14:00:00.1234567Z \u001b[31m${line}\u001b[0m\r\n`).join('');
  const { github } = standInGitHub(t, { logs: { [JOB_LOG]: log } });
  assert.equal(await github.failedLog(FAILED_JOB), lines.slice(40).join('\n'));
});

test('a check without a failed GitHub Actions log gives null', async (t) => {
  const { github, state } = standInGitHub(t, { logs: { [JOB_LOG]: '' } });
  const elsewhere = [
    { ...FAILED_JOB, result: 'passed' as const },
    { ...FAILED_JOB, link: null },
    { ...FAILED_JOB, link: 'https://sonarcloud.io/dashboard?id=x&pullRequest=1' },
    { ...FAILED_JOB, link: 'https://github.com/micromatch/picomatch/actions/runs/40/job/24' },
  ];
  for (const check of elsewhere) assert.equal(await github.failedLog(check), null);
  assert.deepEqual(state().calls, []);
  assert.equal(await github.failedLog(FAILED_JOB), null, 'an empty log');
  assert.equal(await github.failedLog({ ...FAILED_JOB, link: `${JOB}/99` }), null, 'a log that is gone');
});

test('a log that cannot be read during an outage is an error, not a missing log', async (t) => {
  const { github } = standInGitHub(t, { outages: ['HTTP 502: Bad Gateway'] });
  await assert.rejects(github.failedLog(FAILED_JOB), { name: 'GitHubError', outage: true });
});

test('closing twice gives the reason once', async (t) => {
  const { github, state, count } = standInGitHub(t, { pulls: [openPull()] });
  await github.closeWithReason(1, 'The gate never passed.');
  await github.closeWithReason(1, 'The gate never passed.');
  assert.equal(count('pr close'), 1);
  assert.equal(state().pulls[0]?.state, 'CLOSED');
  assert.deepEqual(state().pulls[0]?.comments, [{ body: 'The gate never passed.' }]);
});

test('a close that was interrupted after its comment does not comment again', async (t) => {
  const comments = [{ body: 'Line one.\r\nLine two.' }];
  const { github, state } = standInGitHub(t, { pulls: [openPull({ comments })] });
  await github.closeWithReason(1, 'Line one.\nLine two.\n');
  assert.equal(state().pulls[0]?.state, 'CLOSED');
  assert.deepEqual(state().pulls[0]?.comments, comments);
});

test('the same comment is made once, also on a merged pull request', async (t) => {
  const { github, state, count } = standInGitHub(t, { pulls: [openPull({ state: 'MERGED' })] });
  await github.comment(1, 'It is gone.\n');
  await github.comment(1, 'It is gone.');
  assert.equal(count('pr comment'), 1);
  assert.deepEqual(state().pulls[0]?.comments, [{ body: 'It is gone.\n' }]);
});

test('a merged pull request is not closed', async (t) => {
  const { github } = standInGitHub(t, { pulls: [openPull({ state: 'MERGED' })] });
  await assert.rejects(github.closeWithReason(1, 'Too late.'), { message: /it is merged/ });
});

test('any other repository, and one this account cannot write to, are refused before anything changes', async (t) => {
  const cases = [
    [{ nameWithOwner: 'micromatch/picomatch' }, /may only touch someone\/picomatch/],
    [{ viewerPermission: 'READ' }, /cannot write/],
    [{ viewerPermission: 'TRIAGE' }, /cannot write/],
    [{ viewerPermission: '' }, /cannot write/],
    [{ defaultBranchRef: { name: '' } }, /no default branch/],
  ] as const;
  for (const [changes, message] of cases) {
    const repository = { ...REPOSITORY, ...changes };
    const { github, directory, state } = standInGitHub(t, { repository, pulls: [openPull()] });
    const { copy, remote } = checkout(directory);
    const problem = { name: 'GitHubError', message };
    await assert.rejects(github.pushBranch(copy, 'inside-job/one'), problem);
    await assert.rejects(github.ensurePullRequest({ branch: 'inside-job/two', title: 'T', body: 'B' }), problem);
    await assert.rejects(github.checkAccess(), problem);
    await assert.rejects(github.postProof(HEAD_COMMIT, 'Proof.'), problem);
    await assert.rejects(github.mergeWhenPassed(PASSED), problem);
    await assert.rejects(github.closeWithReason(1, 'No.'), problem);
    assert.deepEqual(new Set(state().calls.map((call) => call.step)), new Set(['repo view']));
    assert.equal(git(remote, 'branch', '--list'), '');
  }
  assert.throws(() => new GitHub(undefined), { name: 'GitHubError', message: /INSIDE_JOB_REPO/ });
});

test('pushing twice is harmless and returns the pushed commit', async (t) => {
  const { github, directory } = standInGitHub(t);
  const { copy, remote } = checkout(directory);
  const head = git(copy, 'rev-parse', 'HEAD');
  assert.equal(await github.pushBranch(copy, 'inside-job/one'), head);
  assert.equal(await github.pushBranch(copy, 'inside-job/one'), head);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/inside-job/one'), head);
});

test('a push never forces', async (t) => {
  const { github, directory } = standInGitHub(t);
  const { copy, remote } = checkout(directory);
  const pushed = await github.pushBranch(copy, 'inside-job/one');
  git(copy, 'commit', '--quiet', '--allow-empty', '--amend', '--message=Rewritten');
  await assert.rejects(github.pushBranch(copy, 'inside-job/one'), { name: 'GitHubError', message: /rejected/ });
  assert.equal(git(remote, 'rev-parse', 'refs/heads/inside-job/one'), pushed);
});

test('anything that is not a plain branch name is never pushed', async (t) => {
  const { github, directory, state } = standInGitHub(t);
  const { copy, remote } = checkout(directory);
  git(copy, 'branch', 'master');
  for (const branch of ['refs/heads/master', '+master', 'one:master', '--force', '']) {
    await assert.rejects(github.pushBranch(copy, branch), { message: /not a plain branch name/ }, branch);
  }
  assert.deepEqual(state().calls, []);
  assert.equal(git(remote, 'branch', '--list'), '');
});

test('the default branch is never pushed, whatever it is called', async (t) => {
  for (const name of ['master', 'trunk']) {
    const { github, directory } = standInGitHub(t, { repository: { ...REPOSITORY, defaultBranchRef: { name } } });
    const { copy, remote } = checkout(directory);
    git(copy, 'branch', name);
    await assert.rejects(github.pushBranch(copy, name), { name: 'GitHubError', message: /it is the default branch/ });
    assert.equal(git(remote, 'branch', '--list'), '');
  }
});

test('maintainers and admins may work on the repository too', async (t) => {
  for (const viewerPermission of ['MAINTAIN', 'ADMIN']) {
    const { github } = standInGitHub(t, { repository: { ...REPOSITORY, viewerPermission } });
    const { number } = await github.ensurePullRequest({ branch: 'inside-job/one', title: 'T', body: 'B' });
    assert.equal(number, 1);
  }
});

test('no token reaches an error, and gh never sees the one for SonarQube', async (t) => {
  const failWith = `cannot use ${TOKEN} at https://me:secret-word@github.com/`;
  const { github, state } = standInGitHub(t, { failWith });
  await assert.rejects(github.closeWithReason(1, 'No.'), (error: unknown) => {
    assert.ok(error instanceof GitHubError);
    assert.equal(error.message, 'gh repo view failed: stand-in gh: cannot use *** at https://***@github.com/');
    const everything = inspect([error, github], { depth: null, showHidden: true });
    assert.ok(!everything.includes(TOKEN) && !everything.includes('secret-word'), everything);
    return true;
  });
  assert.deepEqual(state().calls, [{ step: 'repo view', sawSonarToken: false }]);
});
