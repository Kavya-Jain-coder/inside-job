import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { inspect } from 'node:util';
import { loadConfig } from '../../src/config.ts';
import { SonarClient, SonarError } from '../../src/inspector/sonar.ts';
import { Ledger } from '../../src/ledger.ts';
import { EVENTS_FILE, READABLE_FILE, openLog } from '../../src/log.ts';
import { temporaryDirectory } from '../helpers.ts';

const PROJECT = 'someone_picomatch';
const TOKEN = 'not-a-real-token';
const OLD_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const ISSUES = '/api/issues/search';
const GATE = '/api/qualitygates/project_status';
const PULL_REQUESTS = '/api/project_pull_requests/list';
const BRANCHES = '/api/project_branches/list';

/** `hangUp` closes the connection without an answer. */
type Reply = { status?: number; body?: unknown; hangUp?: boolean };
type Route = (query: URLSearchParams, call: number) => Reply;
type Request = { path: string; query: URLSearchParams; authorization: string | undefined };

/** A local server that stands in for SonarQube. `call` counts the calls to that path from 1. */
async function standInSonar(t: TestContext, routes: Readonly<Record<string, Route>>, token = TOKEN) {
  const requests: Request[] = [];
  const server = createServer((request, response) => {
    const { pathname: path, searchParams: query } = new URL(request.url ?? '/', 'http://localhost');
    requests.push({ path, query, authorization: request.headers.authorization });
    const call = requests.filter((earlier) => earlier.path === path).length;
    const { status = 200, body = {}, hangUp = false } = routes[path]?.(query, call) ?? { status: 404 };
    if (hangUp) {
      request.socket.destroy();
      return;
    }
    response.writeHead(status, { 'content-type': 'application/json', 'x-stand-in': 'sonar' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = server.address() as AddressInfo;
  const { sonar } = loadConfig([], { SONAR_HOST_URL: `http://127.0.0.1:${port}`, SONAR_TOKEN: token });
  return { client: new SonarClient(sonar, { retryDelayMs: 1 }), requests };
}

const analysed = (sha: string): Reply => ({ body: { pullRequests: [{ key: '7', commit: { sha } }] } });

const issuesAre = (...keys: string[]): Reply => ({
  body: {
    paging: { total: keys.length },
    issues: keys.map((key) => ({ key, rule: 'r', severity: 'MINOR', message: 'm', component: `${PROJECT}:lib/a.js` })),
  },
});

const gateIs = (status: string): Reply => ({
  body: {
    projectStatus: {
      status,
      conditions: [{ status, metricKey: 'new_violations', comparator: 'GT', errorThreshold: '0', actualValue: '2' }],
    },
  },
});

test('open issues are read from every page', async (t) => {
  const all = Array.from({ length: 1001 }, (_, index) => ({
    key: `issue-${index}`,
    rule: 'javascript:S3776',
    severity: 'CRITICAL',
    message: 'Refactor this function.',
    component: `${PROJECT}:lib/parse.js`,
    line: index + 1,
    effort: '15min',
  }));
  const { client, requests } = await standInSonar(t, {
    [ISSUES]: (query) => {
      const size = Number(query.get('ps'));
      const start = (Number(query.get('p')) - 1) * size;
      return { body: { paging: { total: all.length }, issues: all.slice(start, start + size) } };
    },
  });

  const issues = await client.openIssues(PROJECT, { pullRequest: 7 });
  assert.deepEqual(issues.map((issue) => issue.key), all.map((issue) => issue.key));
  assert.deepEqual(issues[0], {
    key: 'issue-0',
    rule: 'javascript:S3776',
    severity: 'CRITICAL',
    message: 'Refactor this function.',
    file: 'lib/parse.js',
    line: 1,
    effort: '15min',
  });
  assert.equal(requests.length, 3);
  for (const { query, authorization } of requests) {
    assert.equal(query.get('componentKeys'), PROJECT);
    assert.equal(query.get('resolved'), 'false');
    assert.equal(query.get('pullRequest'), '7');
    assert.equal(authorization, `Bearer ${TOKEN}`);
  }
});

test('a public project is read without a token, and missing details become null', async (t) => {
  const issue = { key: 'one', rule: 'r', severity: 'MINOR', message: 'm', component: PROJECT };
  const page = { body: { paging: { total: 1 }, issues: [issue] } };
  const { client, requests } = await standInSonar(t, { [ISSUES]: () => page }, '');
  const [found] = await client.openIssues(PROJECT);
  assert.deepEqual(found, { key: 'one', rule: 'r', severity: 'MINOR', message: 'm', file: null, line: null, effort: null });
  assert.equal(requests[0]?.authorization, undefined);
  assert.equal(requests[0]?.query.has('pullRequest'), false);
});

test('a gate is passed, failed or none, with its conditions', async (t) => {
  const { client } = await standInSonar(t, {
    [GATE]: (_query, call) => gateIs(['OK', 'ERROR', 'NONE', 'SOMETHING_NEW'][call - 1] ?? 'NONE'),
  });
  const read = () => client.gate(PROJECT, { pullRequest: 7 });
  const condition = { metric: 'new_violations', threshold: '0', actual: '2' };
  assert.deepEqual(await read(), { status: 'passed', conditions: [{ ...condition, passed: true }] });
  assert.deepEqual(await read(), { status: 'failed', conditions: [{ ...condition, passed: false }] });
  assert.equal((await read()).status, 'none');
  assert.equal((await read()).status, 'none');
});

test('the gate is returned once the head commit itself has been analysed', async (t) => {
  const { client, requests } = await standInSonar(t, {
    [PULL_REQUESTS]: (_query, call) => {
      if (call === 1) return { body: { pullRequests: [] } };
      return analysed(call === 2 ? OLD_COMMIT : HEAD_COMMIT);
    },
    [GATE]: () => gateIs('OK'),
    [ISSUES]: () => issuesAre(),
  });
  const gate = await client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
  assert.equal(gate.status, 'passed');
  assert.equal(gate.commit, HEAD_COMMIT);
  assert.equal(gate.pullRequest, 7);
  assert.deepEqual(gate.issues, []);
  const paths = requests.map((request) => request.path);
  assert.deepEqual(paths, [PULL_REQUESTS, PULL_REQUESTS, PULL_REQUESTS, GATE, ISSUES, PULL_REQUESTS]);
});

test('a passed gate still names the issues the pull request adds', async (t) => {
  const { client, requests } = await standInSonar(t, {
    [PULL_REQUESTS]: () => analysed(HEAD_COMMIT),
    [GATE]: () => gateIs('OK'),
    [ISSUES]: () => issuesAre('new-one', 'new-two'),
  });
  const gate = await client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
  assert.equal(gate.status, 'passed');
  assert.deepEqual(gate.issues.map((issue) => issue.key), ['new-one', 'new-two']);
  assert.equal(requests.find((request) => request.path === ISSUES)?.query.get('pullRequest'), '7');
});

test('an analysis of an older commit is never accepted', { timeout: 240_000 }, async (t) => {
  // The limit passes on the third question, however long the first two took.
  const limit = new AbortController();
  const startLimit = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', (ms: number) => (ms === 60 * 60_000 ? limit.signal : startLimit(ms)));
  const { client, requests } = await standInSonar(t, {
    [PULL_REQUESTS]: (_query, call) => {
      if (call === 3) limit.abort();
      return analysed(OLD_COMMIT);
    },
    [GATE]: () => gateIs('OK'),
  });
  const gate = await client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 60, pollMs: 1 });
  assert.deepEqual(gate, { status: 'none', conditions: [], issues: [], pullRequest: 7, commit: HEAD_COMMIT });
  assert.deepEqual(requests.map(({ path }) => path), [PULL_REQUESTS, PULL_REQUESTS, PULL_REQUESTS]);
});

test('a gate and issues that another analysis may have replaced are not accepted', async (t) => {
  const { client } = await standInSonar(t, {
    [PULL_REQUESTS]: (_query, call) => analysed(call === 2 ? OLD_COMMIT : HEAD_COMMIT),
    [GATE]: (_query, call) => gateIs(call === 1 ? 'OK' : 'ERROR'),
    [ISSUES]: (_query, call) => issuesAre(call === 1 ? 'old' : 'current'),
  });
  const gate = await client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
  assert.equal(gate.status, 'failed');
  assert.deepEqual(gate.issues.map((issue) => issue.key), ['current']);
});

test('a long outage is waited out, but a refusal is reported at once', async (t) => {
  const { client } = await standInSonar(t, {
    [PULL_REQUESTS]: (query, call) => {
      if (query.get('project') !== PROJECT) return { status: 403 };
      return call <= 7 ? { status: 503 } : analysed(HEAD_COMMIT);
    },
    [GATE]: () => gateIs('OK'),
    [ISSUES]: () => issuesAre(),
  });
  const options = { limitMinutes: 1, pollMs: 1 };
  assert.equal((await client.waitForGate(PROJECT, 7, HEAD_COMMIT, options)).status, 'passed');
  const refused = client.waitForGate('private', 7, HEAD_COMMIT, options);
  await assert.rejects(refused, { name: 'SonarError', status: 403 });
});

test('a connection that drops while waiting is an outage, for every request', async (t) => {
  const dropsTwice = (reply: Reply): Route => (_query, call) => (call <= 2 ? { hangUp: true } : reply);
  const { client } = await standInSonar(t, {
    [PULL_REQUESTS]: dropsTwice(analysed(HEAD_COMMIT)),
    [GATE]: dropsTwice(gateIs('OK')),
    [ISSUES]: dropsTwice(issuesAre('new-one')),
  });
  const gate = await client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1, pollMs: 1 });
  assert.equal(gate.status, 'passed');
  assert.equal(gate.issues.length, 1);
});

test('a SonarQube that stays unreachable gives none at the limit, but a request that cannot be sent is an error', async () => {
  // A port that was just closed. fetch refuses low ports such as 1 without trying them.
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  const unreachable = (token: string) => {
    const { sonar } = loadConfig([], { SONAR_HOST_URL: `http://127.0.0.1:${port}`, SONAR_TOKEN: token });
    return new SonarClient(sonar, { retryDelayMs: 1 });
  };
  const gate = await unreachable(TOKEN).waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 0.003, pollMs: 1 });
  assert.equal(gate.status, 'none');
  const unsendable = unreachable(`${TOKEN}\u0001`).waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1 });
  await assert.rejects(unsendable, { name: 'SonarError', unreachable: false });
});

const mainAt = (sha: string | undefined, analysisDate = '2026-12-23T03:15:00+0200'): Reply => ({
  body: {
    branches: [
      { name: 'side', isMain: false, commit: { sha: HEAD_COMMIT }, analysisDate },
      { name: 'main', isMain: true, ...(sha === undefined ? {} : { commit: { sha } }), analysisDate },
    ],
  },
});

const isHead = (commit: string): Promise<boolean> => Promise.resolve(commit === HEAD_COMMIT);

test('the issues of the main branch are read once a commit that is new enough was analysed', async (t) => {
  const { client, requests } = await standInSonar(t, {
    [BRANCHES]: (_query, call) => [mainAt(undefined), { status: 503 }, mainAt(OLD_COMMIT), mainAt(OLD_COMMIT)][call - 1] ?? mainAt(HEAD_COMMIT),
    [ISSUES]: () => issuesAre('one'),
  });
  const asked: string[] = [];
  const isEnough = (commit: string): Promise<boolean> => {
    asked.push(commit);
    return isHead(commit);
  };
  const { signal } = new AbortController();
  const found = await client.waitForBranch(PROJECT, isEnough, { limitMinutes: 1, pollMs: 1, signal });
  assert.deepEqual([found?.commit, found?.analysedAt], [HEAD_COMMIT, '2026-12-23T03:15:00+0200']);
  assert.deepEqual(found?.issues.map(({ key }) => key), ['one']);
  assert.deepEqual(asked, [OLD_COMMIT, HEAD_COMMIT], 'nobody is asked twice about the same commit');
  assert.equal(requests.find(({ path }) => path === ISSUES)?.query.has('pullRequest'), false);
});

test('issues that another analysis of the main branch may have replaced are not accepted', async (t) => {
  const { client } = await standInSonar(t, {
    [BRANCHES]: (_query, call) => mainAt(HEAD_COMMIT, call === 1 ? 'first' : 'second'),
    [ISSUES]: (_query, call) => issuesAre(call === 1 ? 'old' : 'current'),
  });
  const { signal } = new AbortController();
  const found = await client.waitForBranch(PROJECT, isHead, { limitMinutes: 1, pollMs: 1, signal });
  assert.deepEqual([found?.analysedAt, found?.issues.map(({ key }) => key)], ['second', ['current']]);
});

test('the wait for the main branch ends with its limit and with the signal, and a refusal is reported', async (t) => {
  const { client } = await standInSonar(t, {
    [BRANCHES]: (query) => (query.get('project') === PROJECT ? mainAt(OLD_COMMIT) : { status: 403 }),
  });
  const { signal } = new AbortController();
  assert.equal(await client.waitForBranch(PROJECT, isHead, { limitMinutes: 0.003, pollMs: 1, signal }), undefined);
  const stopped = AbortSignal.abort(new Error('The shift is over.'));
  assert.equal(await client.waitForBranch(PROJECT, isHead, { limitMinutes: 1, pollMs: 1, signal: stopped }), undefined);
  const refused = client.waitForBranch('private', isHead, { limitMinutes: 1, pollMs: 1, signal });
  await assert.rejects(refused, { name: 'SonarError', status: 403 });
});

test('429 and 5xx are tried again, a limited number of times', async (t) => {
  const { client, requests } = await standInSonar(t, {
    [GATE]: (_query, call) => (call < 3 ? { status: [429, 502][call - 1] ?? 500 } : gateIs('OK')),
    [ISSUES]: () => ({ status: 500 }),
  });
  assert.equal((await client.gate(PROJECT, { pullRequest: 7 })).status, 'passed');
  await assert.rejects(client.openIssues(PROJECT), { name: 'SonarError', status: 500, path: ISSUES });
  assert.equal(requests.filter((request) => request.path === ISSUES).length, 5);
});

test('any other status is reported at once with its path', async (t) => {
  for (const status of [302, 401, 404]) {
    const { client, requests } = await standInSonar(t, { [ISSUES]: () => ({ status }) });
    await assert.rejects(client.openIssues(PROJECT), {
      message: `SonarQube answered ${status} for ${ISSUES}.`,
      status,
    });
    assert.equal(requests.length, 1);
  }
});

test('an answer in the wrong shape is an error, not an empty result', async (t) => {
  for (const body of ['<html>', 'null', {}]) {
    const reply = (): Reply => ({ body });
    const { client } = await standInSonar(t, { [ISSUES]: reply, [GATE]: reply, [PULL_REQUESTS]: reply });
    const problem = { name: 'SonarError', message: /does not understand/ };
    await assert.rejects(client.openIssues(PROJECT), problem);
    await assert.rejects(client.gate(PROJECT, { pullRequest: 7 }), problem);
    await assert.rejects(client.waitForGate(PROJECT, 7, HEAD_COMMIT, { limitMinutes: 1 }), problem);
  }
});

test('the token appears in no error and no log', async (t) => {
  const directory = temporaryDirectory(t);
  const ledger = new Ledger(join(directory, 'ledger.db'));
  t.after(() => ledger.close());
  const log = openLog(ledger, directory);

  const echo = { status: 401, body: { errors: [{ msg: `bad token ${TOKEN}` }] } };
  const { client: refused } = await standInSonar(t, { [ISSUES]: () => echo });
  // fetch quotes a header it cannot send, so this token would show up in its error.
  const { client: unsendable, requests } = await standInSonar(t, {}, `${TOKEN}\u0001`);
  const { sonar } = loadConfig([], { SONAR_HOST_URL: 'http://127.0.0.1:1', SONAR_TOKEN: TOKEN });
  const unreachable = new SonarClient(sonar);

  for (const client of [refused, unsendable, unreachable]) {
    await assert.rejects(client.openIssues(PROJECT), (error: unknown) => {
      assert.ok(error instanceof SonarError);
      assert.ok(error.message.includes(ISSUES));
      log('inspector', error.message, { error: { ...error }, stack: error.stack });
      const everything = inspect([error, client], { depth: null, showHidden: true });
      assert.ok(!everything.includes(TOKEN), everything);
      return true;
    });
  }
  assert.equal(requests.length, 0);
  for (const file of [EVENTS_FILE, READABLE_FILE]) {
    assert.ok(!readFileSync(join(directory, file), 'utf8').includes(TOKEN), file);
  }
});
