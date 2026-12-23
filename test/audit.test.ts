import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditNight } from '../src/audit.ts';
import { Ledger } from '../src/ledger.ts';
import { EVENTS_FILE, openLog } from '../src/log.ts';
import type { LogData } from '../src/log.ts';
import { temporaryDirectory } from './helpers.ts';

const AUDIT = fileURLToPath(new URL('../src/audit.ts', import.meta.url));
const REPO = 'someone/picomatch';
const TOKEN = 'not-a-real-token';
const FIRST_HEAD = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const MERGE_COMMIT = 'd'.repeat(40);
const URL_7 = `https://github.com/${REPO}/pull/7`;

/** Each test that runs many programs ends by then, also on a slow machine. */
const TEST_LIMIT_MS = 120_000;
/** The file in which the stand-in for gh notes when it was asked for which pull request. */
const CALLS_FILE = 'calls.log';

/**
 * A stand-in for gh that knows the pull requests in the file next to it. With `fails` it does not answer the first
 * `times` questions about a pull request, and says `message` instead. With `together` it answers nobody before that
 * many pull requests were asked about.
 */
const STAND_IN_GH = `#!${process.execPath}
const fs = require('node:fs');
const pulls = JSON.parse(fs.readFileSync(__dirname + '/pulls.json', 'utf8'));
const calls = __dirname + '/${CALLS_FILE}';
const [group, action, number, repo] = process.argv.slice(2);
const fail = (message) => { console.error(message); process.exit(1); };
if (group + action === 'repoview' && number === 'github.com/${REPO}') {
  console.log('{"defaultBranchRef":{"name":"main"}}');
  process.exit(0);
}
if (group + action !== 'prview' || repo !== '--repo=github.com/${REPO}') fail('stand-in gh: wrong call');
if ('SONAR_TOKEN' in process.env) fail('stand-in gh: saw the SonarQube token');
fs.appendFileSync(calls, 'start ' + number + ' ' + Date.now() + '\\n');
const asked = fs.readFileSync(calls, 'utf8').split('\\n').filter((line) => line.startsWith('start ' + number + ' ')).length;
if (pulls.fails && asked <= pulls.fails.times) fail(pulls.fails.message);
if (!pulls[number]) fail('GraphQL: Could not resolve to a PullRequest with the number of ' + number + '.');
const answer = () => {
  if (fs.readFileSync(calls, 'utf8').split('start ').length <= (pulls.together ?? 0)) {
    setTimeout(answer, 10);
    return;
  }
  console.log(JSON.stringify(pulls[number]));
  fs.appendFileSync(calls, 'end ' + number + ' ' + Date.now() + '\\n');
};
// One that was started too many gets the time to show itself.
setTimeout(answer, pulls.together ? 100 : 0);
`;

const PULL = {
  url: URL_7,
  createdAt: '2026-12-23T01:00:00Z',
  mergedAt: '2026-12-23T01:20:00Z' as string | null,
  mergeCommit: { oid: MERGE_COMMIT } as { oid: string } | null,
  headRefOid: HEAD,
  baseRefName: 'main',
  commits: [{ oid: FIRST_HEAD }, { oid: HEAD }],
};

const ANALYSIS = {
  key: '7',
  analysisDate: '2026-12-23T03:15:00+0200',
  status: { qualityGateStatus: 'OK' },
  commit: { sha: HEAD },
};

type Entry = readonly [time: string, kind: string, data?: LogData];

const OPENED: Entry = ['01:00:02', 'pull-request', { number: 7, url: URL_7, branch: 'inside-job/one', head: HEAD }];
const GATE: Entry = ['01:16:00', 'gate', { number: 7, head: HEAD, status: 'passed' }];
const MERGED: Entry = ['01:20:03', 'merged', { number: 7, head: HEAD, commit: MERGE_COMMIT }];

const FIXED: Entry = ['01:21:00', 'last-word', { number: 7, issue: 'issue-1', gone: true }];

type Outside = Readonly<{
  pulls?: object;
  analyses?: object[];
  sonarStatus?: number;
  /** What SonarQube does with its first questions, before it answers as usual. */
  sonarFirst?: ReadonlyArray<number | 'hang up' | 'hang up half way'>;
  openIssues?: object;
}>;

/** Writes a log, and answers for GitHub and SonarQube with stand-ins. */
async function night(t: TestContext, entries: readonly Entry[], outside: Outside = {}) {
  const directory = temporaryDirectory(t);
  const ledger = new Ledger(join(directory, 'ledger.db'));
  t.after(() => ledger.close());
  let time = '';
  const log = openLog(ledger, directory, () => new Date(`2026-12-23T${time}Z`));
  for (const [at, kind, data] of [['00:59:00', 'clock-in', { repo: REPO }] as const, ...entries]) {
    time = at;
    log('crew', kind, { kind, ...data });
  }
  writeFileSync(join(directory, 'gh'), STAND_IN_GH, { mode: 0o755 });
  writeFileSync(join(directory, 'pulls.json'), JSON.stringify(outside.pulls ?? { 7: PULL }));

  const asked: Array<string | undefined> = [];
  const first = [...(outside.sonarFirst ?? [])];
  const server = createServer((request, response) => {
    asked.push(request.url, request.headers.authorization);
    const trouble = first.shift();
    if (trouble === 'hang up') {
      response.destroy();
      return;
    }
    if (trouble === 'hang up half way') {
      response.writeHead(200, { 'content-length': 1000 });
      response.write('{', () => response.destroy());
      return;
    }
    response.writeHead(trouble ?? outside.sonarStatus ?? 200, { 'x-stand-in': 'sonar' });
    const isAboutIssues = request.url?.startsWith('/api/issues/search?') === true;
    const issues = outside.openIssues ?? { paging: { total: 0 }, issues: [] };
    response.end(JSON.stringify(isAboutIssues ? issues : { pullRequests: outside.analyses ?? [ANALYSIS] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = {
    PATH: [directory, dirname(process.execPath), process.env['PATH']].join(delimiter),
    SONAR_HOST_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    SONAR_PROJECT: 'someone_picomatch',
    SONAR_TOKEN: TOKEN,
  };
  return { directory, env, asked, events: join(directory, EVENTS_FILE) };
}

/** Audits without the program around it, so that a test does not have to sit through the real pauses. */
function auditHere({ directory, env }: Awaited<ReturnType<typeof night>>, retryDelayMs = 1) {
  const sonar = { hostUrl: env.SONAR_HOST_URL, project: env.SONAR_PROJECT, token: env.SONAR_TOKEN };
  return auditNight(directory, { repo: REPO, sonar }, { gh: join(directory, 'gh'), retryDelayMs });
}

/** What the stand-in for gh noted, oldest first. */
function callsIn(directory: string): Array<{ what: string; number: number; at: number }> {
  return readFileSync(join(directory, CALLS_FILE), 'utf8').trimEnd().split('\n').map((line) => {
    const [what = '', number, at] = line.split(' ');
    return { what, number: Number(number), at: Number(at) };
  });
}

type Printed = Readonly<{ code: number; asks: string | undefined; lines: string[]; stderr: string }>;

/**
 * Runs the audit as a program, because its exit code and its lines are what people use. `asks` is the first line, and
 * `lines` are the others.
 */
function audit(directory: string, env: NodeJS.ProcessEnv): Promise<Printed> {
  return new Promise((resolve) => {
    execFile(process.execPath, [AUDIT, directory], { env }, (error, stdout, stderr) => {
      const [asks, ...lines] = stdout.trimEnd().split('\n');
      resolve({ code: Number(error?.code ?? 0), asks, lines, stderr });
    });
  });
}

test('a true log is confirmed', async (t) => {
  const { directory, env, asked } = await night(t, [OPENED, GATE, MERGED]);
  const { code, asks, lines, stderr } = await audit(directory, env);
  assert.equal(code, 0, stderr);
  assert.equal(asks, `Asks GitHub about ${REPO} and SonarQube about someone_picomatch.`);
  assert.deepEqual(lines, [
    `confirmed     2026-12-23T01:00:02Z pull request 7 opened with commit ${HEAD}`,
    `confirmed     2026-12-23T01:16:00Z gate of pull request 7 was "passed" for commit ${HEAD}`,
    `confirmed     2026-12-23T01:20:03Z pull request 7 merged as commit ${MERGE_COMMIT}`,
    '3 entries are confirmed, none differs, and none is left unchecked.',
    'Longest gap between log lines: 15 min 58 s, from 2026-12-23T01:00:02Z.',
  ]);
  assert.deepEqual(asked, ['/api/project_pull_requests/list?project=someone_picomatch', `Bearer ${TOKEN}`]);
});

test('a merge time that was edited in the log is found', async (t) => {
  for (const edited of ['01:05:03', '04:20:03']) {
    const { directory, env, events } = await night(t, [OPENED, GATE, MERGED]);
    writeFileSync(events, readFileSync(events, 'utf8').replace('01:20:03', edited));
    const { code, lines } = await audit(directory, env);
    assert.equal(code, 1);
    assert.match(lines[2] ?? '', /^differs .*: GitHub says it was merged at 2026-12-23T01:20:00Z$/);
  }
});

test('a claim that GitHub or SonarQube contradicts differs, with the reason', async (t) => {
  const change = ([time, kind, data]: Entry, changes: LogData): Entry => [time, kind, { ...data, ...changes }];
  const cases: ReadonlyArray<readonly [Entry, RegExp, Outside?]> = [
    [change(MERGED, { commit: HEAD }), /GitHub names merge commit d{40}$/],
    [change(MERGED, { head: FIRST_HEAD }), /its head was a{40}, and GitHub says b{40}$/],
    [MERGED, /GitHub says it is not merged$/, { pulls: { 7: { ...PULL, mergedAt: null, mergeCommit: null } } }],
    [MERGED, /GitHub has no such pull request$/, { pulls: {} }],
    [change(OPENED, { head: MERGE_COMMIT }), /GitHub does not list that commit in it$/],
    [change(OPENED, { url: 'https://github.com/other/one/pull/7' }), /its address is https:.*, not https:/],
    [['00:59:30', 'gate', GATE[2]], /SonarQube analysed it later, at 2026-12-23T01:15:00Z$/],
    [GATE, /SonarQube says it failed$/, { analyses: [{ ...ANALYSIS, status: { qualityGateStatus: 'ERROR' } }] }],
  ];
  for (const [entry, reason, outside] of cases) {
    const { directory, env } = await night(t, [entry], outside);
    const { code, lines } = await audit(directory, env);
    assert.match(lines[0] ?? '', /^differs /);
    assert.match(lines[0] ?? '', reason);
    assert.equal(code, 1);
  }
});

test('what the outside world no longer says cannot be checked, and is no error', async (t) => {
  const cases: ReadonlyArray<readonly [Entry, RegExp, Outside?]> = [
    [GATE, /SonarQube no longer has this pull request$/, { analyses: [] }],
    [GATE, /only has its gate for commit a{40}$/, { analyses: [{ ...ANALYSIS, commit: { sha: FIRST_HEAD } }] }],
    [GATE, /SonarQube answered 401$/, { sonarStatus: 401 }],
    [['01:16:00', 'gate', { ...GATE[2], status: 'none' }], /no gate was seen in time$/],
    [MERGED, /gh pr view failed: error connecting to api\.github\.com$/, { pulls: { fails: { message: 'error connecting to api.github.com', times: 3 } } }],
    [['01:20:03', 'merged', {}], /the entry names no pull request$/],
  ];
  for (const [entry, reason, outside] of cases) {
    const { directory, env } = await night(t, [entry], outside);
    const { code, lines } = await audit(directory, env);
    assert.match(lines[0] ?? '', /^cannot check /);
    assert.match(lines[0] ?? '', reason);
    assert.equal(code, 0);
  }
});

const HICCUPS = [
  'Post "https://api.github.com/graphql": net/http: TLS handshake timeout',
  'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com',
  'HTTP 502: 502 Bad Gateway (https://api.github.com/graphql)',
  'GraphQL: API rate limit exceeded for user ID 1.',
];

test('GitHub is asked three times when there is a hiccup, with a pause that grows', { timeout: TEST_LIMIT_MS }, async (t) => {
  const pauseMs = 50;
  for (const message of HICCUPS) {
    const made = await night(t, [MERGED], { pulls: { 7: PULL, fails: { message, times: 2 } } });
    const { findings } = await auditHere(made, pauseMs);
    assert.deepEqual(findings.map(({ result }) => result), ['confirmed'], message);
    const starts = callsIn(made.directory).filter(({ what }) => what === 'start');
    const [first, second, third, ...more] = starts.map(({ at }) => at);
    assert.ok(first !== undefined && second !== undefined && third !== undefined);
    assert.equal(more.length, 0);
    assert.ok(second - first >= pauseMs, `The first pause took ${second - first} ms.`);
    assert.ok(third - second >= pauseMs * 2, `The second pause took ${third - second} ms.`);
  }
});

test('after three tries the entry cannot be checked, for the last reason', { timeout: TEST_LIMIT_MS }, async (t) => {
  for (const message of HICCUPS) {
    const made = await night(t, [MERGED], { pulls: { 7: PULL, fails: { message, times: 3 } } });
    const { findings } = await auditHere(made);
    assert.equal(findings[0]?.result, 'cannot check');
    assert.equal(findings[0]?.reason, `gh pr view failed: ${message.split('\n')[0]}`);
    assert.equal(callsIn(made.directory).length, 3);
  }
});

test('GitHub is not asked again when it says no', { timeout: TEST_LIMIT_MS }, async (t) => {
  const cases = [
    ['GraphQL: Could not resolve to a PullRequest with the number of 7. (repository.pullRequest)', 'differs'],
    ['GraphQL: Resource not accessible by personal access token (repository.pullRequest)', 'cannot check'],
    ['HTTP 401: Bad credentials (https://api.github.com/graphql)', 'cannot check'],
    ['To get started with GitHub CLI, please run:  gh auth login', 'cannot check'],
  ] as const;
  for (const [message, result] of cases) {
    const made = await night(t, [MERGED], { pulls: { 7: PULL, fails: { message, times: 1 } } });
    const { findings } = await auditHere(made);
    assert.deepEqual(findings.map((finding) => finding.result), [result], message);
    assert.equal(callsIn(made.directory).length, 1, message);
  }
});

test('GitHub is asked about eight pull requests at once, once about each, and the log keeps its order', { timeout: TEST_LIMIT_MS }, async (t) => {
  const numbers = Array.from({ length: 20 }, (_, index) => 20 - index);
  const urlOf = (number: number) => `https://github.com/${REPO}/pull/${number}`;
  const pulls = Object.fromEntries(numbers.map((number) => [number, { ...PULL, url: urlOf(number) }]));
  const entries = [OPENED, MERGED].flatMap(([time, kind, data]) =>
    numbers.map((number): Entry => [time, kind, { ...data, number, url: urlOf(number) }]),
  );
  const made = await night(t, entries, { pulls: { ...pulls, together: 8 } });
  const { findings } = await auditHere(made);

  assert.deepEqual(findings.map(({ result, claim }) => `${result} ${claim.split(' ').slice(1, 5).join(' ')}`), [
    ...numbers.map((number) => `confirmed pull request ${number} opened`),
    ...numbers.map((number) => `confirmed pull request ${number} merged`),
  ]);
  const calls = callsIn(made.directory);
  const started = calls.filter(({ what }) => what === 'start').map(({ number }) => number);
  assert.deepEqual(started.toSorted((one, other) => other - one), numbers);
  let running = 0;
  let most = 0;
  for (const { what } of calls) {
    running += what === 'start' ? 1 : -1;
    most = Math.max(most, running);
  }
  assert.equal(most, 8);
});

test('SonarQube is asked again after a hiccup, and not when it says no', async (t) => {
  const cases: ReadonlyArray<readonly [Outside, reason: string | undefined, questions: number]> = [
    [{ sonarFirst: ['hang up', 'hang up half way'] }, undefined, 3],
    [{ sonarFirst: [429, 503] }, undefined, 3],
    [{ sonarFirst: [500, 'hang up', 503] }, 'SonarQube answered 503', 3],
    [{ sonarFirst: [503, 503, 'hang up'] }, 'SonarQube could not be reached', 3],
    [{ sonarFirst: [401] }, 'SonarQube answered 401', 1],
    [{ sonarFirst: [403] }, 'SonarQube answered 403', 1],
    [{ sonarFirst: [404] }, 'SonarQube answered 404', 1],
  ];
  for (const entry of [GATE, FIXED]) {
    for (const [outside, reason, questions] of cases) {
      const made = await night(t, [entry], outside);
      const { findings } = await auditHere(made);
      assert.equal(findings[0]?.result, reason === undefined ? 'confirmed' : 'cannot check');
      assert.equal(findings[0]?.reason, reason);
      assert.equal(made.asked.length / 2, questions);
    }
  }
});

test('a token that cannot be sent is no hiccup, and is not in the reason', { timeout: TEST_LIMIT_MS }, async (t) => {
  const made = await night(t, [GATE]);
  // A pause this long would run into the time limit.
  const { findings } = await auditHere({ ...made, env: { ...made.env, SONAR_TOKEN: 'not\u0001real' } }, TEST_LIMIT_MS);
  assert.equal(findings[0]?.reason, 'SonarQube could not be reached');
  assert.equal(made.asked.length, 0);
});

test('a late entry is fine after a crash, and so is a second try on the same pull request', async (t) => {
  const { directory, env } = await night(t, [
    ['01:05:00', 'restart', { cause: 'crash' }],
    ['01:05:05', 'pull-request', { ...OPENED[2], head: FIRST_HEAD }],
    ['01:12:00', 'pull-request', OPENED[2]],
  ]);
  const { code, lines } = await audit(directory, env);
  assert.equal(code, 0, lines.join('\n'));
  assert.equal(lines.filter((line) => line.startsWith('confirmed')).length, 2);
});

test('the merge of a pull request that an earlier night opened is confirmed', async (t) => {
  const pull = { ...PULL, createdAt: '2026-12-22T01:00:00Z' };
  const { directory, env } = await night(t, [GATE, MERGED], { pulls: { 7: pull }, analyses: [{ ...ANALYSIS, analysisDate: '2026-12-22T03:15:00+0200' }] });
  const { code, lines } = await audit(directory, env);
  assert.equal(code, 0, lines.join('\n'));
  assert.deepEqual(lines.slice(0, 2).map((line) => line.split(' ')[0]), ['confirmed', 'confirmed']);
  assert.match(lines[1] ?? '', /pull request 7 merged as commit/);
});

const NIGHT: Entry = ['01:00:02', 'night-pull-request', { number: 7, url: URL_7, into: 'main', opened: true }];
const LAST: Entry = ['01:30:00', 'night-verdict', { number: 7, head: HEAD, status: 'passed', checksStatus: 'passed' }];

test('the pull request of a night goes into the default branch, and its head and its gate are as logged', async (t) => {
  const again: Entry = ['01:10:00', 'night-pull-request', { ...NIGHT[2], opened: false }];
  const open = { ...PULL, mergedAt: null, mergeCommit: null };
  const { directory, env } = await night(t, [NIGHT, again, LAST], { pulls: { 7: open } });
  const { code, lines } = await audit(directory, env);
  assert.equal(code, 0, lines.join('\n'));
  assert.deepEqual(lines.slice(0, -2), [
    'confirmed     2026-12-23T01:00:02Z pull request 7 of the night opened into main',
    `confirmed     2026-12-23T01:30:00Z pull request 7 of the night ended at commit ${HEAD} with the gate "passed"`,
  ]);

  const cases: ReadonlyArray<readonly [Entry, Outside, RegExp]> = [
    [NIGHT, { pulls: { 7: { ...open, baseRefName: 'next' } } }, /^differs .*it goes into next, and the default branch is main/],
    [[NIGHT[0], NIGHT[1], { ...NIGHT[2], into: 'next' }], {}, /^differs .*the log says it goes into next, and GitHub says main/],
    [[LAST[0], LAST[1], { ...LAST[2], head: MERGE_COMMIT }], {}, /^differs .*its head was d{40}, and GitHub says b{40}$/],
    [LAST, { analyses: [{ ...ANALYSIS, status: { qualityGateStatus: 'ERROR' } }] }, /^differs .*SonarQube says it failed$/],
    [LAST, { pulls: {} }, /^differs .*no such pull request$/],
    [[LAST[0], LAST[1], { ...LAST[2], head: FIRST_HEAD }], {}, /^cannot check .*somebody has added to it since/],
    [[LAST[0], LAST[1], { ...LAST[2], status: 'none' }], {}, /^cannot check .*no gate was seen in time$/],
  ];
  for (const [entry, outside, line] of cases) {
    const made = await night(t, [entry], outside);
    assert.match((await audit(made.directory, made.env)).lines[0] ?? '', line);
  }
});

test('without SonarQube settings the gates cannot be checked, and the rest is', async (t) => {
  const { directory, env } = await night(t, [GATE, MERGED]);
  const { code, lines } = await audit(directory, { ...env, SONAR_PROJECT: '' });
  assert.equal(code, 0);
  assert.match(lines[0] ?? '', /^cannot check .*: the log does not name SonarQube's project, and SONAR_PROJECT is not set$/);
  assert.match(lines[1] ?? '', /^confirmed /);
});

/** Adds GitHub's checks to the log, as the crew notes them, with one link for each. */
function addChecks(events: string, links: readonly string[]): void {
  const checks = links.map((link) => ({ name: 'SonarCloud Code Analysis', result: 'passed', link }));
  const event = { time: '2026-12-23T01:16:30Z', kind: 'checks', data: { number: 7, head: HEAD, status: 'passed', checks } };
  appendFileSync(events, `${JSON.stringify(event)}\n`);
}

const clockInFor = (project: string): Entry => ['00:59:30', 'clock-in', { project }];

test('the project comes from the log before the settings, and from clock-in before the links', async (t) => {
  const cases: ReadonlyArray<readonly [entries: readonly Entry[], linked: readonly string[], setting: string, asked: string]> = [
    [[clockInFor('from:clock-in')], [], '', 'from:clock-in'],
    [[clockInFor('from:clock-in')], ['from_link'], 'from_settings', 'from:clock-in'],
    [[], ['from_link', 'from_link'], '', 'from_link'],
    [[], ['from_link'], 'from_settings', 'from_link'],
    [[], [], 'from_settings', 'from_settings'],
  ];
  for (const [entries, linked, setting, project] of cases) {
    const { directory, env, asked, events } = await night(t, [...entries, GATE]);
    addChecks(events, linked.map((id) => `${env.SONAR_HOST_URL}/dashboard?id=${id}&pullRequest=7`));
    const { asks, lines } = await audit(directory, { ...env, SONAR_PROJECT: setting });
    assert.equal(asks, `Asks GitHub about ${REPO} and SonarQube about ${project}.`);
    assert.match(lines[0] ?? '', /^confirmed /);
    const query = new URLSearchParams({ project });
    assert.deepEqual(asked, [`/api/project_pull_requests/list?${query}`, `Bearer ${TOKEN}`]);
  }
});

test('a project that the log does not name for certain is not guessed', async (t) => {
  const several = 'the log names more than one SonarQube project';
  const impossible = 'what the log names cannot be the key of a project';
  const nothing = "the log does not name SonarQube's project";
  const cases: ReadonlyArray<readonly [entries: readonly Entry[], linksTo: (host: string) => readonly string[], problem: string]> = [
    [[], (host) => [`${host}/dashboard?id=one`, `${host}/dashboard?id=two`], several],
    [[], (host) => [`${host}/dashboard?id=one&id=two`], several],
    [[], (host) => [`${host}/dashboard?id=123`], impossible],
    [[], (host) => [`${host}/dashboard?id=a%20b`], impossible],
    [[], (host) => [`${host}/dashboard?id=`], impossible],
    [[clockInFor('a/b')], (host) => [`${host}/dashboard?id=one`], impossible],
    [[], () => ['https://sonarcloud.example/dashboard?id=one'], nothing],
    [[], (host) => [`${host}@sonarcloud.example/dashboard?id=one`, `https://sonarcloud.example/?at=${host}/dashboard?id=one`], nothing],
    [[], (host) => [`${host}/dashboard`, `${host}/elsewhere?id=one`, 'no link', ''], nothing],
  ];
  for (const [entries, linksTo, problem] of cases) {
    const { directory, env, asked, events } = await night(t, [...entries, GATE]);
    addChecks(events, linksTo(env.SONAR_HOST_URL));
    const without = await audit(directory, { ...env, SONAR_PROJECT: '' });
    assert.equal(without.asks, `Asks GitHub about ${REPO} and SonarQube about no project.`);
    assert.ok(without.lines[0]?.endsWith(`: ${problem}, and SONAR_PROJECT is not set`), without.lines[0]);
    assert.equal(asked.length, 0);
    const { asks, lines } = await audit(directory, env);
    assert.equal(asks, `Asks GitHub about ${REPO} and SonarQube about someone_picomatch.`);
    assert.match(lines[0] ?? '', /^confirmed /);
  }
});

test('without any settings, links to sonarcloud.io name the project', async (t) => {
  // The log claims nothing about a gate, so nobody asks the real SonarQube.
  const { directory, env, events } = await night(t, [MERGED]);
  addChecks(events, ['https://sonarcloud.io/dashboard?id=someone_else&pullRequest=7', 'https://github.com/someone/picomatch/actions/runs/1']);
  const { asks } = await audit(directory, { PATH: env.PATH });
  assert.equal(asks, `Asks GitHub about ${REPO} and SonarQube about someone_else.`);
});

test('every confirmed fix is asked about again, and an answer that was no confirmation claims nothing', async (t) => {
  const others = [false, null].map((gone): Entry => ['01:22:00', 'last-word', { ...FIXED[2], gone }]);
  const listed = (total: number, ...keys: string[]) => ({ paging: { total }, issues: keys.map((key) => ({ key, message: 'Refactor this.' })) });
  const cases: ReadonlyArray<readonly [Outside, RegExp, number]> = [
    [{}, /^confirmed {5}\S+ SonarQube no longer reported issue issue-1 after pull request 7$/, 0],
    [{ openIssues: listed(2, 'issue-0', 'issue-1') }, /^differs .*: SonarQube says it is open: Refactor this\.$/, 1],
    [{ openIssues: listed(1, 'issue-0') }, /^confirmed /, 0],
    [{ openIssues: listed(900, 'issue-0') }, /^cannot check .*did not list every open issue$/, 0],
    [{ openIssues: {} }, /^cannot check .*does not understand$/, 0],
    [{ sonarStatus: 403 }, /^cannot check .*SonarQube answered 403$/, 0],
  ];
  for (const [outside, line, expected] of cases) {
    const { directory, env, asked } = await night(t, [FIXED, ...others], outside);
    const { code, lines } = await audit(directory, env);
    assert.match(lines[0] ?? '', line);
    assert.deepEqual([code, lines.length], [expected, 3]);
    assert.deepEqual(asked, ['/api/issues/search?componentKeys=someone_picomatch&issues=issue-1&resolved=false&ps=500', `Bearer ${TOKEN}`]);
  }
});

test('a line cut short by a crash is reported, and the others are still checked', async (t) => {
  const { directory, env, events } = await night(t, [MERGED]);
  appendFileSync(events, '{"id":3,"time":"2026-');
  const { code, lines } = await audit(directory, env);
  assert.equal(code, 0);
  assert.match(lines[0] ?? '', /^cannot check {2}line 3 of events\.jsonl: it is not a complete event$/);
  assert.match(lines[1] ?? '', /^confirmed /);
});

test('one line sums the entries up, and is right for none, one and many', async (t) => {
  const differing: Entry = [MERGED[0], MERGED[1], { ...MERGED[2], commit: HEAD }];
  const unchecked: Entry = [GATE[0], GATE[1], { ...GATE[2], status: 'none' }];
  const cases: ReadonlyArray<readonly [readonly Entry[], sum: string, code: number]> = [
    [[], 'The log claims no pull request, merge, gate or fix.', 0],
    [[MERGED], '1 entry is confirmed, none differs, and none is left unchecked.', 0],
    [[differing], 'No entry is confirmed, 1 differs, and none is left unchecked.', 1],
    [[unchecked], 'No entry is confirmed, none differs, and 1 is left unchecked.', 0],
    [[MERGED, MERGED, differing, differing, unchecked, unchecked], '2 entries are confirmed, 2 differ, and 2 are left unchecked.', 1],
  ];
  for (const [entries, sum, expected] of cases) {
    const { directory, env } = await night(t, entries);
    const { code, lines } = await audit(directory, env);
    assert.equal(lines.at(-2), sum);
    assert.match(lines.at(-1) ?? '', /^Longest gap between log lines: /);
    assert.equal(code, expected);
  }
});

test('a night without a log is refused', async (t) => {
  const { code, stderr } = await audit(temporaryDirectory(t), { PATH: process.env['PATH'] });
  assert.equal(code, 2);
  assert.match(stderr, /^There is no log at /);
});
