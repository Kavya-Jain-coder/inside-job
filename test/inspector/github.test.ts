import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inspect } from 'node:util';
import { GitHub, GitHubError } from '../../src/inspector/github.ts';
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
  'pr view': () => JSON.stringify(pull()),
  'pr merge': () => {
    if (flag('match-head-commit') !== pull().headRefOid) fail('the head has changed');
    Object.assign(pull(), { state: 'MERGED', mergeCommit: { oid: '${MERGE_COMMIT}' } });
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
  isCrossRepository: boolean;
};

type State = {
  repository: typeof REPOSITORY;
  /** Where new pull requests end up, when it is not the configured repository. */
  createsIn?: string;
  head: string;
  pulls: Pull[];
  calls: Array<{ step: string; sawSonarToken: boolean }>;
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
    ...changes,
  };
}

function standInGitHub(t: TestContext, changes: Partial<State> = {}) {
  const directory = temporaryDirectory(t);
  const gh = join(directory, 'stand-in-gh');
  const stateFile = join(directory, 'stand-in-state.json');
  writeFileSync(gh, STAND_IN_GH, { mode: 0o755 });
  const start: State = { repository: REPOSITORY, head: HEAD_COMMIT, pulls: [], calls: [], ...changes };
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
  const request = { pullRequest: 1, headCommit: HEAD_COMMIT, gate: gateFor(HEAD_COMMIT) };
  assert.equal(await github.mergeWhenPassed(request), MERGE_COMMIT);
  assert.equal(await github.mergeWhenPassed(request), MERGE_COMMIT);
  assert.equal(count('pr merge'), 1);
});

test('only a passed gate for the same commit and pull request merges', async (t) => {
  const { github, state } = standInGitHub(t, { pulls: [openPull()] });
  const gates = [
    gateFor(HEAD_COMMIT, 'none'),
    gateFor(HEAD_COMMIT, 'failed'),
    gateFor(OTHER_COMMIT),
    gateFor(HEAD_COMMIT, 'passed', 2),
  ];
  for (const gate of gates) {
    const merging = github.mergeWhenPassed({ pullRequest: 1, headCommit: HEAD_COMMIT, gate });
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
    const merging = github.mergeWhenPassed({ pullRequest: 1, headCommit: HEAD_COMMIT, gate: gateFor(HEAD_COMMIT) });
    await assert.rejects(merging, { name: 'GitHubError', message });
    assert.equal(count('pr merge'), 0);
  }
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
    const merge = { pullRequest: 1, headCommit: HEAD_COMMIT, gate: gateFor(HEAD_COMMIT) };
    await assert.rejects(github.mergeWhenPassed(merge), problem);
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
