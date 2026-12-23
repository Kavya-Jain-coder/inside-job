import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../../src/config.ts';
import { mayBegin } from '../../src/crew/human.ts';
import { runCrew } from '../../src/crew/shift.ts';
import { dataOf, flagsOf, inShort, isIdle, isPlanned, ofKind, onNight, test, workShift } from './shift-tools.ts';
import { PROJECT, buildTown, git } from './town.ts';
import type { OpenIssue, Town } from './town.ts';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
const HUMAN = ['--merge', 'human'];
const NAMING: OpenIssue = { key: 'issue-1', rule: 'javascript:S117', message: 'Rename this.', line: 3, until: '(number)' };
const DONE = ['wire isSmall in lib/rules.js: merged', 'renovate isSmall in lib/rules.js: merged'];

const pullOfNight = (town: Town) => town.github().pulls.find(({ branch }) => branch.startsWith('inside-job/night-'));

/** Works a whole night for a human, whose pull request stays open. */
async function workForHuman(t: TestContext) {
  const town = await buildTown(t, { openIssues: [NAMING] });
  const first = await workShift(town, isIdle, {}, HUMAN);
  assert.deepEqual(inShort(first.jobs, first.events).slice(0, 2), DONE);
  const number = pullOfNight(town)?.number ?? 0;
  return { town, first, number, runs: () => readdirSync(join(town.directory, 'runs')) };
}

test('while the pull request of a night is open, no new night begins and none leaves a trace', async (t) => {
  const { town, number, runs } = await workForHuman(t);
  const said: string[] = [];
  t.mock.method(console, 'log', (line: string) => said.push(line));
  for (const [name, flags] of [['2026-12-23-1', []], ['2026-12-23-2', HUMAN], ['2026-12-23-3', ['--fresh']]] as const) {
    const config = loadConfig(['--run-dir', onNight(town, name).runDir, ...flagsOf(town), ...flags], { SONAR_HOST_URL: town.sonarUrl, SONAR_PROJECT: PROJECT });
    assert.equal(await runCrew(config, new AbortController().signal, { gh: join(town.bin, 'gh') }), 0);
  }
  assert.equal(said.length, 3);
  for (const line of said) assert.match(line, new RegExp(`^No new night begins before you merge or close pull request ${number}, .+/pull/${number}$`));
  assert.deepEqual(runs(), ['2026-12-22-7']);

  // The command that a human types says the same, and its watchman leaves nothing either.
  const env = { ...process.env, PATH: `${town.bin}:${process.env['PATH']}`, SONAR_HOST_URL: town.sonarUrl, SONAR_PROJECT: PROJECT };
  // Node 22 says on stderr that SQLite is experimental. Anything else there is a mistake of the command.
  const night = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'night', ...flagsOf(town)], { cwd: town.directory, env, encoding: 'utf8', timeout: 60_000 });
  assert.deepEqual([night.status, night.stderr], [0, '']);
  assert.match(night.stdout, /^No new night begins before .+\n$/);
  assert.deepEqual(runs(), ['2026-12-22-7']);
});

test('an outage is waited out before a night begins, and a stop ends the wait', async (t) => {
  const { town, runs } = await workForHuman(t);
  town.setGitHub({ outages: 2 });
  const said: string[] = [];
  const { runDir } = onNight(town, '2026-12-23-1');
  const config = { repo: town.repo, hours: 1, until: undefined };
  const door = { gh: join(town.bin, 'gh'), firstWaitMs: 5, say: (line: string) => void said.push(line) };
  assert.equal(await mayBegin(config, runDir, new AbortController().signal, door), false);
  assert.deepEqual(said.map((line) => line.startsWith('Cannot ask GitHub yet')), [true, true, false]);
  assert.equal(await mayBegin(config, runDir, AbortSignal.abort(), door), false);
  town.setGitHub({ outages: 1 });
  await assert.rejects(mayBegin({ ...config, hours: 1e-9 }, runDir, new AbortController().signal, door), { name: 'ConfigError' });
  assert.equal(await mayBegin(config, town.runDir, new AbortController().signal, door), true, 'its own night has begun already');
  assert.ok(!existsSync(runDir));
  assert.deepEqual(runs(), ['2026-12-22-7']);
});

test('once a human has merged the night, everything goes on as after any other', async (t) => {
  const { town, number } = await workForHuman(t);
  town.decide(number, 'MERGED');
  const launches = town.launches().length;
  const { code, events, jobs, facts } = await workShift(onNight(town, '2026-12-23-1'), isIdle);
  assert.equal(code, 0);
  assert.deepEqual([jobs, town.launches().length], [[], launches], 'nothing is done again');
  assert.equal(dataOf(ofKind(events, 'clock-in')[0])['merge'], 'crew');
  assert.deepEqual(facts.earlier?.totals, { closed: 2, fixes: 0, merged: 2 });
});

test('what a human closed is found and done again, and only the harmless bugs are remembered', async (t) => {
  const { town, number, first } = await workForHuman(t);
  town.decide(number, 'CLOSED');
  const before = git(town.remote, 'rev-parse', 'main');
  const { code, events, jobs, facts } = await workShift(onNight(town, '2026-12-23-1'), isIdle, {}, HUMAN);
  assert.equal(code, 0);
  assert.deepEqual(facts.earlier?.totals, { closed: 0, fixes: 0, merged: 0 });
  assert.deepEqual(dataOf(ofKind(events, 'earlier-nights')[0])['thrownAway'], ['2026-12-22-7']);
  assert.deepEqual(inShort(jobs, events), DONE, 'the harmless bugs in clamp() are not asked about again');
  assert.equal(ofKind(first.events, 'harmless').length > 0 && ofKind(events, 'harmless').length === 0, true);
  assert.equal(git(town.remote, 'rev-parse', 'main'), before);
  assert.deepEqual(town.github().pulls.filter(({ branch }) => branch.startsWith('inside-job/night-')).map(({ state }) => state), ['CLOSED', 'OPEN']);
});

test('a job that a night for the crew left open is not merged by a night for a human', async (t) => {
  const town = await buildTown(t, { holdsGate: true });
  await workShift(town, ({ kind }) => kind === 'pull-request', {}, ['--gate-wait-minutes', '0.1']);
  town.setScript({});
  const before = git(town.remote, 'rev-parse', 'main');
  const { facts } = await workShift(onNight(town, '2026-12-23-1'), isPlanned, {}, HUMAN);
  assert.deepEqual(facts.waiting.map(({ reason, isOpen }) => [reason, isOpen]), [
    ['The crew cannot merge it: it goes into main, where only a human merges.', true],
  ]);
  assert.deepEqual([town.github().pulls[0]?.state, git(town.remote, 'rev-parse', 'main')], ['OPEN', before]);
});
