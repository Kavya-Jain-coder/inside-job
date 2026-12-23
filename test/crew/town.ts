import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { STAND_IN_GH, emptyGitHub, gitSettings, standInSonar, startSonar } from '../../src/plug/stand-ins.ts';
import { temporaryDirectory } from '../helpers.ts';

/**
 * A made-up town for the crew to work in: a small target with a local bare
 * repository as its GitHub, and stand-ins for Tirion, `gh` and SonarQube. The
 * stand-ins are programs of their own, so a crew that is killed finds them again,
 * and a test that waits for a crew does not keep them from answering.
 */

export const RULES = 'lib/rules.js';
export const MORE = 'lib/more.js';
export const PROJECT = 'stand-in_town';
export const TOWN_TESTS = [process.execPath, 'test/run.js'];

export const RULES_SOURCE = `'use strict';

exports.isSmall = function isSmall(n) {
  return n < 10;
};

exports.clamp = function clamp(value, low, high) {
  if (value < low) return low;
  if (value > high) return high;
  return value;
};
`;

/** The second file, for towns that have one. Nobody tests the numbers 100 and 101. */
export const MORE_SOURCE = `'use strict';

exports.isBig = function isBig(n) {
  return n > 100;
};
`;

const MORE_TEST = `'use strict';
const assert = require('node:assert');
assert.deepStrictEqual([5, 500].map(require('../lib/more.js').isBig), [false, true]);
`;

/** Nobody tests the number 10, and the two borders of `clamp` cannot make a difference. */
const RULES_TEST = `'use strict';
const assert = require('node:assert');
const { isSmall, clamp } = require('../lib/rules.js');
assert.deepStrictEqual([NUMBERS].map(isSmall), [ANSWERS]);
assert.deepStrictEqual([-5, 5, 15].map((value) => clamp(value, 0, 10)), [0, 5, 10]);
`;

const RUN_TESTS = `'use strict';
const fs = require('node:fs');
for (const file of fs.readdirSync(__dirname)) if (file !== 'run.js') require('./' + file);
`;

/** What the stand-in for Tirion does on one launch. */
export type Play =
  /**
   * The Locksmith writes tests that catch the bugs in `isSmall` and `isBig`, and calls the others harmless.
   * The Renovator gives the parameter of `isSmall` a better name.
   */
  | 'good'
  /** The Locksmith writes a test that catches nothing, and gives no reason. */
  | 'lazy'
  /** The Locksmith writes a test that is red on the real code. */
  | 'red'
  /** The Locksmith writes no test and calls every bug harmless. */
  | 'shy'
  /** As `good`, but it changes the source too. */
  | 'stray'
  /** As `good`, but it rewrites the first alarm that was in the file. */
  | 'weakens'
  /** The Renovator changes the behaviour. */
  | 'breaks'
  /** As `good`, but the Renovator adds a line that nobody tests, which moves the code below it. */
  | 'grows'
  /** The Renovator puts braces around what the line above returns. */
  | 'braces'
  /** The Renovator changes nothing and says why the issue cannot be fixed here. */
  | 'refuses'
  /** As `refuses`, but it takes back first what it changed in `isSmall` on an earlier try. */
  | 'takes-back'
  /** As `good`, but the Renovator says next to its change that the issue cannot be fixed. */
  | 'doubts'
  | 'nothing'
  | 'quota'
  | 'offline';

export type Verdict = Readonly<{ gate?: 'OK' | 'ERROR'; issues?: number; check?: 'SUCCESS' | 'FAILURE' }>;

export type OpenIssue = Readonly<{
  key: string;
  rule: string;
  message: string;
  line: number;
  file?: string;
  /** The issue is there once its file has this text on the default branch. */
  since?: string;
  /** The issue is solved once its file has this text on the default branch. */
  until?: string;
}>;

/** What the stand-ins do. Of each list, every launch or commit takes the next entry, and the last one stays. */
export type Script = Readonly<{
  locksmith?: readonly Play[];
  renovator?: readonly Play[];
  /** What SonarQube and GitHub say about each new head commit. */
  verdicts?: readonly Verdict[];
  openIssues?: readonly OpenIssue[];
  /** The Scout turns the order around and adds a job that does not exist. Without it, the model gives no answer at all. */
  scout?: 'backwards';
  /** What Tirion says that each session cost. Without it, Tirion gives no price. */
  costUsd?: number;
  /** The merge of this pull request also loses this file, as a careless resolution of a conflict would. */
  loses?: Readonly<{ pull: number; file: string }>;
  /** SonarQube has not analysed any pull request yet. */
  holdsGate?: true;
  /** SonarQube has not analysed the newest commit of the default branch yet. */
  holdsBranch?: true;
  /** How many approvals the default branch wants, by classic protection and by a ruleset. */
  approvals?: Readonly<{ classic?: number; ruleset?: number }>;
  /** What SonarQube and GitHub say about the pull request of the night. `holdsGate`: SonarQube has not analysed it yet. */
  night?: Verdict & Readonly<{ holdsGate?: true }>;
  /** Until this time, in milliseconds since 1970, GitHub is slow to open a pull request. */
  createsAfter?: number;
}>;

const STAND_IN_TIRION = `#!${process.execPath}
// A stand-in for Tirion. It calls no model.
const fs = require('node:fs');
const path = require('node:path');
const home = path.join(__dirname, '..');
const script = JSON.parse(fs.readFileSync(path.join(home, 'script.json'), 'utf8'));
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const task = fs.readFileSync(0, 'utf8');

if (args.includes('ask')) {
  if (script.scout === undefined || !task.includes('The jobs:')) {
    process.stderr.write('stand-in tirion: no answer');
    process.exit(1);
  }
  const jobs = JSON.parse(/The jobs:\\n<[^>]+>\\n([\\s\\S]+)\\n<[/]/.exec(task)[1]);
  const order = [{ id: 'job-from-nowhere' }, ...jobs.reverse()].map(({ id }) => ({ id, reason: 'A stand-in said so.' }));
  process.stdout.write(JSON.stringify({ order }));
  process.exit(0);
}

const session = flag('--session-id');
const role = session.split('-').at(-1);
const launchesFile = path.join(home, 'launches.jsonl');
const launches = fs.existsSync(launchesFile) ? fs.readFileSync(launchesFile, 'utf8').trim().split('\\n').map((line) => JSON.parse(line)) : [];
const plays = script[role] ?? ['good'];
const play = plays[Math.min(launches.filter((launch) => launch.role === role).length, plays.length - 1)];
const model = args.includes('--build-base-model') ? flag('--build-base-model') : null;
fs.appendFileSync(launchesFile, JSON.stringify({ role, session, play, model, task }) + '\\n');
if (play === 'quota') {
  process.stderr.write('stand-in tirion: usage limit reached');
  process.exit(1);
}
if (play === 'offline') process.exit(75);

const price = script.costUsd === undefined ? {} : { usage: { session: { estimated_usd_micros: Math.round(script.costUsd * 1e6) } } };
const answerWith = (text) => fs.writeFileSync(flag('--result-file'), JSON.stringify({ exit_classification: 'success', final_text: text, ...price }));
const source = 'lib/rules.js';
const edit = (from, to) => fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace(from, to));
if (role === 'renovator') {
  if (play === 'good' || play === 'doubts') edit(/isSmall\\((\\w+)\\) {\\n  return \\1 </, 'isSmall(number) {\\n  return number <');
  if (play === 'grows') edit(/isSmall\\(n\\) {\\n  return n </, 'isSmall(number) {\\n  if (number > 1000) return false;\\n  return number <');
  if (play === 'braces') edit('return false;', '{ return false; }');
  if (play === 'breaks') edit('< 10', '<= 10');
  if (play === 'takes-back') edit(/isSmall\\((\\w+)\\) {\\n  return \\1 <=? 10/, 'isSmall(n) {\\n  return n < 10');
  const cannot = 'It needs <at()>,\\nwhich Node 12 does not have. A human would have to drop Node 12.';
  const refusal = '\\n\\n\`\`\`json\\n' + JSON.stringify({ cannot }) + '\\n\`\`\`\\n';
  answerWith('stand-in tirion: renovated' + (['refuses', 'takes-back', 'doubts'].includes(play) ? refusal : ''));
  process.exit(0);
}

const alarm = /The only file you may write:\\n<[^>]+>\\n(.+)\\n/.exec(task)[1];
const bugs = [...task.matchAll(/^Bug (\\d+) of \\d+:\\n[\\s\\S]*?^Function: (\\w+)\\n[\\s\\S]*?with the bug:\\n(.*)/gm)]
  .map(([, bug, name, after]) => ({ bug: Number(bug), name, after }));
// Beyond 1000 a grown function answers the same with its new line and without it.
const isTested = ({ name, after }) => (name === 'isSmall' && !/>= 1000|1001|1000[)] (?:[{] )?;/.test(after)) || name === 'isBig';
const known = [...new Set(bugs.filter(isTested).map(({ name }) => name))];
const checks = { isSmall: ['rules', '[9, 10, 5000]', '[true, false, false]'], isBig: ['more', '[100, 101]', '[false, true]'] };
// The new line of a grown function was not there when its first alarm was written.
if (!task.includes('1000')) checks.isSmall = ['rules', '[9, 10]', '[true, false]'];
if (play === 'red') checks.isSmall = ['rules', '[10]', '[true]'];
const lines = known.map((name) => {
  const [module, numbers, answers] = checks[name];
  return 'assert.deepStrictEqual(' + numbers + ".map(require('../lib/" + module + ".js')." + name + '), ' + answers + ');';
});
if (play !== 'nothing' && play !== 'shy') {
  // It replaces its own lines from an earlier try, and adds the new ones at the end.
  const blocks = fs.readFileSync(alarm, 'utf8').split(/^(?=[/][/] Written on launch)/m).filter((block) => !block.includes('for ' + session + '.'));
  if (!blocks[0].includes('const assert')) blocks[0] += "'use strict';\\nconst assert = require('node:assert');\\n";
  if (play === 'weakens') blocks[0] = blocks[0].replace(/^assert.*$/m, 'assert.ok(true);');
  const own = [
    '// Written on launch ' + (launches.length + 1) + ' by a stand-in for ' + session + '.',
    ...(play === 'lazy' ? ['assert.ok(true);'] : lines),
    '',
  ];
  fs.writeFileSync(alarm, blocks.join('') + own.join('\\n'));
}
if (play === 'stray') edit('return value;', 'return value; // stray');
const excuse = play === 'shy' ? 'nobody would ask about ten' : 'both sides give the same <value>';
const verdicts = bugs.map((bug) => {
  const hasTest = play !== 'shy' && isTested(bug);
  return { bug: bug.bug, test: hasTest ? 'ten is not | small' : null, harmless: hasTest ? null : excuse };
});
const answer = play === 'lazy' || play === 'nothing' ? 'stand-in tirion: no idea' : JSON.stringify(verdicts);
answerWith('stand-in tirion: done\\n\\n\`\`\`json\\n' + answer + '\\n\`\`\`\\n');
`;

export type Pull = {
  number: number;
  url: string;
  branch: string;
  baseRefName: string;
  title: string;
  body: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  mergeCommit: { oid: string } | null;
  comments: Array<{ body: string }>;
  reviews?: Array<{ state: string }>;
};

export type GitHubState = {
  repo: string;
  pulls: Pull[];
  /** Every head commit that was looked at, oldest first. */
  heads: string[];
  statuses: Array<{ commit: string; context: string; description: string; state: string }>;
  calls: string[];
  /** How many of the next calls find no connection. */
  outages: number;
};

export type Launch = { role: string; session: string; play: Play; model: string | null; task: string };

export type Town = Readonly<{
  directory: string;
  target: string;
  remote: string;
  repo: string;
  nightDir: string;
  runDir: string;
  /** Holds the stand-ins `tirion` and `gh`. */
  bin: string;
  sonarUrl: string;
  github(): GitHubState;
  setGitHub(changes: Partial<GitHubState>): void;
  setScript(script: Script): void;
  launches(): Launch[];
  /** What a human does with a pull request into the default branch, in GitHub's own window. */
  decide(number: number, state: 'MERGED' | 'CLOSED'): void;
  /** The text of a file on the default branch of the town's GitHub. */
  merged(file: string): string;
}>;

let towns = 0;

export type TownPlan = Readonly<{
  /** Adds the number 10 to the target's own tests, so that `isSmall` has no holes. */
  tested?: boolean;
  /** Adds the second file. */
  more?: boolean;
}>;

export async function buildTown(t: TestContext, script: Script = {}, plan: TownPlan = {}): Promise<Town> {
  const directory = temporaryDirectory(t);
  const paths = { target: join(directory, 'target'), remote: join(directory, 'remote.git'), bin: join(directory, 'bin') };
  towns += 1;
  const repo = `stand-in/town-${process.pid}-${towns}`;
  useGitSettings(t, directory, repo, paths.remote);
  mkdirSync(paths.bin);
  writeFileSync(join(paths.bin, 'package.json'), '{"type":"commonjs"}');
  writeFileSync(join(paths.bin, 'tirion'), STAND_IN_TIRION, { mode: 0o755 });
  writeFileSync(join(paths.bin, 'gh'), STAND_IN_GH, { mode: 0o755 });
  writeFileSync(join(paths.bin, 'sonar'), standInSonar(PROJECT, RULES), { mode: 0o755 });
  buildTarget(paths.target, paths.remote, plan);

  const stateFile = join(directory, 'github.json');
  const launchesFile = join(directory, 'launches.jsonl');
  const readState = (): GitHubState => JSON.parse(readFileSync(stateFile, 'utf8')) as GitHubState;
  const setScript = (next: Script): void => replaceFile(join(directory, 'script.json'), JSON.stringify(next));
  setScript(script);
  writeFileSync(stateFile, emptyGitHub(repo));
  const sonar = await startSonar(paths.bin);
  t.after(sonar.stop);
  return {
    directory,
    ...paths,
    repo,
    nightDir: join(directory, 'night'),
    runDir: join(directory, 'runs', '2026-12-22-7'),
    sonarUrl: sonar.url,
    github: readState,
    setGitHub: (changes) => replaceFile(stateFile, JSON.stringify({ ...readState(), ...changes })),
    setScript,
    launches: () => (existsSync(launchesFile) ? readLines(launchesFile) : []),
    decide: (number, state) => {
      const { pulls } = readState();
      const pull = pulls.find((candidate) => candidate.number === number);
      if (pull === undefined) throw new Error(`The town has no pull request ${number}.`);
      Object.assign(pull, { state, mergeCommit: state === 'MERGED' ? { oid: mergeIntoMain(paths.remote, pull.branch) } : null });
      replaceFile(stateFile, JSON.stringify({ ...readState(), pulls }));
    },
    merged: (file) => git(paths.remote, 'show', `main:${file}`),
  };
}

/**
 * Replaces a file in one step. The stand-ins read these files at any moment, and one that is overwritten in place
 * is empty for an instant: a stand-in that reads it then dies. The name is not the `.new` that the stand-in `gh` uses.
 */
function replaceFile(file: string, text: string): void {
  const next = `${file}.next`;
  writeFileSync(next, text);
  renameSync(next, file);
}

function readLines(file: string): Launch[] {
  return readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Launch);
}

/** Sends pushes for the made-up repository to the bare one. The tests of one file run in one process, one after another. */
function useGitSettings(t: TestContext, directory: string, repo: string, remote: string): void {
  const file = join(directory, 'gitconfig');
  writeFileSync(file, gitSettings(repo, remote));
  const before = process.env['GIT_CONFIG_GLOBAL'];
  process.env['GIT_CONFIG_GLOBAL'] = file;
  t.after(() => {
    if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
    else process.env['GIT_CONFIG_GLOBAL'] = before;
  });
}

function buildTarget(target: string, remote: string, { tested = false, more = false }: TownPlan): void {
  for (const folder of ['lib', 'test']) mkdirSync(join(target, folder), { recursive: true });
  const [numbers, answers] = tested ? ['9, 10, 50', 'true, false, false'] : ['5, 50', 'true, false'];
  writeFileSync(join(target, RULES), RULES_SOURCE);
  writeFileSync(join(target, 'test/rules.js'), RULES_TEST.replace('NUMBERS', numbers).replace('ANSWERS', answers));
  writeFileSync(join(target, 'test/run.js'), RUN_TESTS);
  if (more) {
    writeFileSync(join(target, MORE), MORE_SOURCE);
    writeFileSync(join(target, 'test/more.js'), MORE_TEST);
  }
  writeFileSync(join(target, 'package.json'), '{ "name": "stand-in-town", "private": true, "engines": { "node": ">=12" } }\n');
  git(target, 'init', '--quiet', '--initial-branch=main');
  git(target, 'add', '--all');
  git(target, 'commit', '--quiet', '--message=Start');
  git(target, 'clone', '--quiet', '--bare', target, remote);
  git(target, 'remote', 'add', 'origin', remote);
}

function mergeIntoMain(remote: string, branch: string): string {
  const tree = git(remote, 'merge-tree', '--write-tree', 'main', branch);
  const commit = git(remote, 'commit-tree', tree, '-p', 'main', '-p', branch, '-m', `Merge ${branch} by hand`);
  git(remote, 'update-ref', 'refs/heads/main', commit);
  return commit;
}

export function git(directory: string, ...args: string[]): string {
  return execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}
