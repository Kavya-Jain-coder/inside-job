import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';

/**
 * Stand-ins for GitHub and SonarQube, for the tests and for the plug test. They are programs of their own, so a
 * crew that is killed finds them again. All of them live in one directory:
 * `bin/` holds the programs, `remote.git` is GitHub's repository, `github.json` is the rest of GitHub, and
 * `script.json` says what they answer.
 */

export const STAND_IN_GH = `#!${process.execPath}
// A stand-in for GitHub's gh. Its GitHub is a bare repository on this computer.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const home = path.join(__dirname, '..');
const file = path.join(home, 'github.json');
const state = JSON.parse(fs.readFileSync(file, 'utf8'));
const script = JSON.parse(fs.readFileSync(path.join(home, 'script.json'), 'utf8'));
const args = process.argv.slice(2);
const flag = (name) => args.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3);
const save = () => {
  fs.writeFileSync(file + '.new', JSON.stringify(state));
  fs.renameSync(file + '.new', file);
};
const fail = (message) => {
  save();
  console.error('stand-in gh: ' + message);
  process.exit(1);
};
const git = (...words) => execFileSync('git', ['-C', path.join(home, 'remote.git'), ...words], { encoding: 'utf8' }).trim();
const without = (lost, tree) => {
  process.env.GIT_INDEX_FILE = path.join(home, 'stand-in-index');
  git('read-tree', tree);
  git('--work-tree=.', 'update-index', '--force-remove', lost);
  return git('write-tree');
};
const pull = () => state.pulls.find((candidate) => String(candidate.number) === args[2]) ?? fail('no such pull request');
const headOf = (branch) => git('rev-parse', 'refs/heads/' + branch);
// Of the approvals that main wants, some can come from classic protection and some from a ruleset.
const { classic = 0, ruleset = 0 } = script.approvals ?? {};
const isProtected = (found) => found.baseRefName === 'main' && Math.max(classic, ruleset) > 0;
const isNight = (found) => found.branch.startsWith('inside-job/night-');
const checksOf = (head) => {
  if (!state.heads.includes(head)) state.heads.push(head);
  const verdicts = script.verdicts ?? [{}];
  const { check = 'SUCCESS' } = verdicts[Math.min(state.heads.indexOf(head), verdicts.length - 1)];
  const own = state.statuses.filter((status) => status.commit === head).map(({ context }) => ({ context, state: 'SUCCESS' }));
  return [...own, { name: 'test (stand-in)', status: 'COMPLETED', conclusion: check }];
};
const steps = {
  'repo view': () => JSON.stringify({ nameWithOwner: state.repo, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } }),
  // The newest one comes first, as on GitHub.
  'pr list': () => JSON.stringify(state.pulls.filter((candidate) => ['all', candidate.state.toLowerCase()].includes(flag('state'))
    && candidate.baseRefName === flag('base') && [undefined, candidate.branch].includes(flag('head')))
    .map((candidate) => ({ ...candidate, headRefName: candidate.branch })).reverse()),
  'pr create': () => {
    // GitHub is slow until that time.
    const slowMs = (script.createsAfter ?? 0) - Date.now();
    if (slowMs > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slowMs);
    const number = state.pulls.length + 1;
    const url = 'https://github.com/' + state.repo + '/pull/' + number;
    state.pulls.push({ number, url, branch: flag('head'), baseRefName: flag('base'), title: flag('title'), body: flag('body'),
      state: 'OPEN', mergeCommit: null, comments: [], isCrossRepository: false });
    return url;
  },
  'pr view': () => {
    const found = pull();
    const headRefOid = found.head ?? headOf(found.branch);
    const statusCheckRollup = isNight(found)
      ? [{ name: 'test (stand-in)', status: 'COMPLETED', conclusion: script.night?.check ?? 'SUCCESS' }]
      : checksOf(headRefOid);
    return JSON.stringify({ ...found, headRefOid, statusCheckRollup, mergeStateStatus: isProtected(found) ? 'BLOCKED' : 'CLEAN' });
  },
  'pr merge': () => {
    const found = pull();
    const head = headOf(found.branch);
    if (flag('match-head-commit') !== head) fail('the head has changed');
    if (isProtected(found)) fail('the base branch policy prohibits the merge');
    const base = headOf(found.baseRefName);
    const merged = git('merge-tree', '--write-tree', base, head);
    const tree = script.loses?.pull === found.number ? without(script.loses.file, merged) : merged;
    const oid = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'Merge ' + found.branch);
    git('update-ref', 'refs/heads/' + found.baseRefName, oid);
    Object.assign(found, { state: 'MERGED', head, mergeCommit: { oid } });
    return '';
  },
  'pr comment': () => {
    pull().comments.push({ body: flag('body') });
    return '';
  },
  'pr close': () => {
    const found = pull();
    if (flag('comment') !== undefined) found.comments.push({ body: flag('comment') });
    Object.assign(found, { state: 'CLOSED', head: headOf(found.branch) });
    return '';
  },
};
// What only asks about the protection of a branch.
const answers = {
  graphql: () => ({ data: { repository: { defaultBranchRef: { refUpdateRule: classic === 0 ? null : { requiredApprovingReviewCount: classic } } } } }),
  rules: () => (ruleset === 0 ? [] : [{ type: 'pull_request', parameters: { required_approving_review_count: ruleset } }]),
};
const answer = args[0] === 'api' ? answers[args[1].includes('/rules/branches/') ? 'rules' : args[1]] : undefined;
const step = args.slice(0, 2).join(' ');
if (answer !== undefined) state.calls.push('protection');
else state.calls.push(args[0] === 'api' ? 'api' : step);
if (state.outages > 0) {
  state.outages -= 1;
  fail('error connecting to api.github.com');
}
if (answer !== undefined) {
  console.log(JSON.stringify(answer()));
} else if (args[0] === 'api') {
  const fields = args.filter((arg) => arg.startsWith('--raw-field=')).map((arg) => arg.slice(12).split(/=(.*)/s));
  if (fields.length === 0) fail('Not Found (HTTP 404)');
  const [, group, name] = /^repos[/][^/]+[/][^/]+[/](pulls|statuses)[/](.+)$/.exec(args[1]) ?? fail('Not Found (HTTP 404)');
  if (group === 'pulls') Object.assign(state.pulls[Number(name) - 1], Object.fromEntries(fields));
  else state.statuses.push({ commit: name, ...Object.fromEntries(fields) });
} else {
  console.log(steps[step]());
}
save();
`;

/** `file` is the one that an issue is in when the script does not say. */
export function standInSonar(project: string, file: string): string {
  return `#!${process.execPath}
// A stand-in for SonarQube. It has always analysed the newest commit already.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const home = path.join(__dirname, '..');
const read = (name) => JSON.parse(fs.readFileSync(path.join(home, name), 'utf8'));
const git = (...words) => execFileSync('git', ['-C', path.join(home, 'remote.git'), ...words], { encoding: 'utf8' }).trim();
const headOf = (pull) => git('rev-parse', 'refs/heads/' + pull.branch);
const heads = [];
const isNight = (pull) => pull.branch.startsWith('inside-job/night-');
const verdictOn = (number) => {
  const asked = read('github.json').pulls.find((pull) => String(pull.number) === number);
  if (isNight(asked)) return read('script.json').night ?? {};
  const head = headOf(asked);
  if (!heads.includes(head)) heads.push(head);
  const verdicts = read('script.json').verdicts ?? [{}];
  return verdicts[Math.min(heads.indexOf(head), verdicts.length - 1)];
};
const newIssues = (count) => Array.from({ length: count }, (_, index) => ({
  key: 'new-' + index, rule: 'javascript:S1116', message: 'Remove this from the stand-in.', line: 1, file: 'test/alarm.rules.isSmall.js',
}));
const openIssues = () => (read('script.json').openIssues ?? []).filter(({ file = '${file}', since, until }) => {
  const text = git('show', 'main:' + file);
  return (since === undefined || text.includes(since)) && (until === undefined || !text.includes(until));
});
const routes = {
  '/api/issues/search': (pull) => {
    const issues = pull === null ? openIssues() : newIssues(verdictOn(pull).issues ?? 0);
    const listed = issues.map(({ file = '${file}', ...issue }) => ({ ...issue, severity: 'MINOR', component: '${project}:' + file }));
    return { paging: { total: listed.length }, issues: listed };
  },
  '/api/project_branches/list': () => ({
    branches: [
      { name: 'old', isMain: false, commit: { sha: '0'.repeat(40) }, analysisDate: '2026-12-22T01:00:00+0000' },
      { name: 'main', isMain: true, analysisDate: '2026-12-22T02:00:00+0000',
        commit: { sha: git('rev-parse', read('script.json').holdsBranch ? 'main~1' : 'main') } },
    ],
  }),
  '/api/project_pull_requests/list': () => ({
    pullRequests: read('github.json').pulls
      .filter((pull) => !read('script.json').holdsGate && !(isNight(pull) && read('script.json').night?.holdsGate))
      .map((pull) => ({ key: String(pull.number), commit: { sha: headOf(pull) } })),
  }),
  '/api/qualitygates/project_status': (pull) => {
    const status = verdictOn(pull).gate ?? 'OK';
    const conditions = [{ status, metricKey: 'new_violations', errorThreshold: '0', actualValue: status === 'OK' ? '0' : '1' }];
    return { projectStatus: { status, conditions } };
  },
};
const server = http.createServer((request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  const answer = routes[pathname]?.(searchParams.get('pullRequest'));
  response.writeHead(answer === undefined ? 404 : 200, { 'content-type': 'application/json', 'x-stand-in': 'sonar' });
  response.end(JSON.stringify(answer ?? {}));
});
server.listen(0, '127.0.0.1', () => console.log(server.address().port));
// The input ends when the process that started it does.
process.stdin.resume().on('end', () => process.exit(0));
`;
}

/** What `github.json` holds before anyone has worked there. */
export function emptyGitHub(repo: string): string {
  return JSON.stringify({ repo, pulls: [], heads: [], statuses: [], calls: [], outages: 0 });
}

/** Settings for git that send pushes for the made-up repository on GitHub to the bare one on this computer. */
export function gitSettings(repo: string, remote: string): string {
  return [
    '[user]\n\tname = Stand-in\n\temail = stand-in@localhost',
    '[commit]\n\tgpgsign = false',
    `[url "${remote}"]\n\tinsteadOf = https://github.com/${repo}.git`,
    '',
  ].join('\n');
}

/** Starts the stand-in for SonarQube in `bin`. It ends with `stop`, or with the process that started it. */
export async function startSonar(bin: string): Promise<Readonly<{ url: string; stop(): void }>> {
  const sonar = spawn(join(bin, 'sonar'), { stdio: ['pipe', 'pipe', 'inherit'] });
  const [port] = (await once(sonar.stdout, 'data')) as [Buffer];
  return {
    url: `http://127.0.0.1:${port.toString().trim()}`,
    stop() {
      sonar.kill('SIGKILL');
    },
  };
}
