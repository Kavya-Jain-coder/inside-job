import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import {
  ALARM_COMMENT,
  House,
  alarmFile,
  alarmThatFailed,
  changes,
  commit,
  enforce,
  onlyAddsLines,
  startAlarmFile,
  supportedNode,
} from '../src/house.ts';
import type { Change, Workbench } from '../src/house.ts';
import { temporaryDirectory } from './helpers.ts';

// The machine that runs the tests may have no git identity.
for (const who of ['AUTHOR', 'COMMITTER']) {
  process.env[`GIT_${who}_NAME`] = 'Test Crew';
  process.env[`GIT_${who}_EMAIL`] = 'crew@example.invalid';
}

function git(directory: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
}

function write(directory: string, path: string, text: string): void {
  const file = join(directory, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function save(directory: string, message: string): string {
  git(directory, 'add', '--all');
  git(directory, 'commit', '--quiet', '-m', message);
  return git(directory, 'rev-parse', 'HEAD');
}

const ADD = 'export function add(a, b) {\n  return a + b;\n}\n';

/** A target with one local dependency, so that installing it needs no network. */
function makeTarget(t: TestContext, defaultBranch = 'main') {
  const directory = temporaryDirectory(t);
  const target = join(directory, 'target');
  write(target, 'package.json', '{"name":"tiny","version":"1.0.0","dependencies":{"local-dep":"file:./dep"}}\n');
  write(target, 'dep/package.json', '{"name":"local-dep","version":"1.0.0"}\n');
  write(target, '.gitignore', 'node_modules/\ncoverage/\n');
  write(target, 'lib/add.js', ADD);
  write(target, 'lib/old.js', 'export const old = "a file long enough to be recognised after a rename";\n');
  write(target, 'test/add.test.js', '// tests\n');
  git(target, 'init', '--quiet', `--initial-branch=${defaultBranch}`);
  const first = save(target, 'Start');
  return { directory, target, first, house: new House(join(directory, 'night')) };
}

async function openJob(t: TestContext): Promise<ReturnType<typeof makeTarget> & { workbench: Workbench }> {
  const made = makeTarget(t);
  await made.house.prepare(made.target);
  return { ...made, workbench: await made.house.openWorkbench('job-1') };
}

const paths = (found: readonly Change[]): string[] => found.map((change) => change.path).sort();

test('preparing twice follows the default branch and leaves the target alone', async (t) => {
  const { target, first, house } = makeTarget(t);
  assert.deepEqual(await house.prepare(target), { name: 'main', commit: first });
  assert.ok(existsSync(join(house.path, 'node_modules', 'local-dep', 'package.json')));

  write(target, 'lib/add.js', `${ADD}// newer\n`);
  const second = save(target, 'Change');
  assert.deepEqual(await house.prepare(target), { name: 'main', commit: second });
  assert.equal(readFileSync(join(house.path, 'lib/add.js'), 'utf8'), `${ADD}// newer\n`);
  assert.equal(git(target, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(target, 'node_modules')), false);
});

test('the default branch comes from the remote of the target, not from its checkout', async (t) => {
  const { directory, target, first, house } = makeTarget(t, 'master');
  const remote = join(directory, 'remote.git');
  git(directory, 'clone', '--quiet', '--bare', target, remote);
  git(target, 'remote', 'add', 'origin', remote);
  // A branch called main that is not the default must not be picked for its name.
  git(target, 'checkout', '--quiet', '-b', 'main');
  write(target, 'lib/add.js', '// not the default\n');
  save(target, 'Not the default');
  git(target, 'push', '--quiet', 'origin', 'main');

  assert.deepEqual(await house.prepare(target), { name: 'master', commit: first });
  assert.equal(git(house.path, 'branch', '--show-current'), 'master');
  assert.equal((await house.openWorkbench('job-1')).base, first);
});

test('a default branch that gets another name is followed', async (t) => {
  const { target, first, house } = makeTarget(t, 'master');
  await house.prepare(target);
  git(target, 'branch', '--move', 'master', 'release/next');
  assert.deepEqual(await house.prepare(target), { name: 'release/next', commit: first });
});

test('a target without a default branch is refused with the reason', async (t) => {
  const { target, house } = makeTarget(t);
  git(target, 'checkout', '--quiet', '--detach');
  await assert.rejects(house.prepare(target), /names no default branch/);
});

test('a house that belongs to another target is refused', async (t) => {
  const { target, house } = makeTarget(t);
  await house.prepare(target);
  await assert.rejects(house.prepare(makeTarget(t).target), /another target/);
});

test('locks that a cut-off git command left are removed, and nothing outside the crew\'s own clone is touched', async (t) => {
  const { target, house } = makeTarget(t);
  assert.deepEqual(await house.removeStaleLocks(0), [], 'there is no clone yet');
  await house.prepare(target);
  const workbench = await house.openWorkbench('job-1');
  const own = ['index.lock', 'packed-refs.lock', 'refs/heads/main.lock'].map((name) => join(house.path, '.git', name));
  own.push(join(workbench.gitDir, 'index.lock'));
  const others = [join(target, '.git/index.lock'), join(workbench.path, 'lib/door.lock'), join(house.path, 'yarn.lock')];
  for (const file of [...own, ...others]) writeFileSync(file, '');
  symlinkSync(join(target, '.git'), join(house.path, '.git', 'elsewhere'));
  await assert.rejects(commit(workbench, 'Blocked'), /index\.lock/);

  assert.equal((await house.removeStaleLocks(10)).length, own.length);
  assert.deepEqual(own.filter((file) => existsSync(file)), []);
  assert.deepEqual(others.filter((file) => !existsSync(file)), []);
  assert.ok(await commit(workbench, 'Add a lock to the door'));
});

test('a lock that a git command still holds or renews is left alone', async (t) => {
  const { target, house } = makeTarget(t);
  await house.prepare(target);
  const [finished, renewed] = ['index.lock', 'config.lock'].map((name) => join(house.path, '.git', name)) as [string, string];
  for (const file of [finished, renewed]) writeFileSync(file, '');
  const removing = house.removeStaleLocks(200);
  rmSync(finished);
  writeFileSync(renewed, 'a newer command');
  assert.deepEqual(await removing, []);
  assert.ok(existsSync(renewed));
});

test('opening a workbench twice keeps the work', async (t) => {
  const { target, first, house, workbench } = await openJob(t);
  assert.equal(workbench.base, first);
  assert.equal(git(workbench.path, 'branch', '--show-current'), 'inside-job/job-1');
  assert.deepEqual(await changes(workbench), []);

  write(workbench.path, 'test/committed.test.js', '// one\n');
  const saved = await commit(workbench, 'Wire an alarm');
  write(workbench.path, 'test/uncommitted.test.js', '// two\n');
  write(target, 'lib/new.js', '// main moved on\n');
  save(target, 'Move on');

  const again = await house.openWorkbench('job-1');
  assert.deepEqual(again, workbench);
  assert.equal(git(again.path, 'rev-parse', 'HEAD'), saved);
  assert.deepEqual(paths(await changes(again)), ['test/committed.test.js', 'test/uncommitted.test.js']);
});

test('a new workbench starts from the latest default branch', async (t) => {
  const { target, house } = await openJob(t);
  write(target, 'lib/new.js', '// main moved on\n');
  const latest = save(target, 'Move on');
  assert.equal((await house.openWorkbench('job-2')).base, latest);
});

test('a later commit of the default branch holds an earlier one, and shows what a file was like', async (t) => {
  const { target, house, first } = await openJob(t);
  write(target, 'lib/new.js', 'export const one = 1;\n');
  const second = save(target, 'Second');
  git(target, 'checkout', '--quiet', '-b', 'side', first);
  write(target, 'lib/side.js', '');
  const side = save(target, 'Side');
  git(target, 'checkout', '--quiet', 'main');
  git(target, 'merge', '--quiet', '--no-ff', '-m', 'Merge', 'side');
  const merge = git(target, 'rev-parse', 'HEAD');
  // The side is on the default branch by now, but it was made without the second commit.
  const pairs = [[second, second], [merge, second], [merge, side], [first, second], [side, second], ['0'.repeat(40), second]] as const;
  const answers: boolean[] = [];
  for (const [later, commit] of pairs) answers.push(await house.holds(later, commit));
  assert.deepEqual(answers, [true, true, true, false, false, false]);
  assert.equal(await house.textAt(second, 'lib/new.js'), 'export const one = 1;\n');
  assert.equal(await house.textAt(first, 'lib/new.js'), '');
});

test('a workbench whose creation was interrupted is made again', async (t) => {
  const { directory, house, workbench } = await openJob(t);
  // The state a killed process leaves: a worktree with files missing, and no record of it being ready.
  rmSync(join(directory, 'night', 'workbench-records'), { recursive: true });
  rmSync(join(workbench.path, 'lib'), { recursive: true });
  assert.deepEqual(await changes(await house.openWorkbench('job-1')), []);
});

test('closing removes the worktree, and opening it again brings the commits back', async (t) => {
  const { house, workbench } = await openJob(t);
  write(workbench.path, 'test/new.test.js', '// new\n');
  await commit(workbench, 'Wire an alarm');
  await house.closeWorkbench('job-1');
  await house.closeWorkbench('job-1');
  assert.equal(existsSync(workbench.path), false);
  assert.ok(existsSync(join(house.path, 'node_modules', 'local-dep')));
  assert.deepEqual(paths(await changes(await house.openWorkbench('job-1'))), ['test/new.test.js']);
});

test('a job id that is not a plain name is refused', async (t) => {
  const { house } = makeTarget(t);
  for (const id of ['', '../up', 'a/b', '-flag', 'a..b', 'a.', 'x.lock', 'sess_1', 'a b']) {
    await assert.rejects(house.openWorkbench(id), /job id/);
    await assert.rejects(house.closeWorkbench(id), /job id/);
  }
});

test('committed and uncommitted changes of every kind are listed', async (t) => {
  const { workbench } = await openJob(t);
  write(workbench.path, 'test/with space é.js', '// added\n');
  await commit(workbench, 'Add');
  write(workbench.path, 'lib/add.js', '// modified\n');
  rmSync(join(workbench.path, 'test/add.test.js'));
  renameSync(join(workbench.path, 'lib/old.js'), join(workbench.path, 'lib/renamed.js'));

  const found = (await changes(workbench)).sort((a, b) => a.path.localeCompare(b.path));
  assert.deepEqual(found, [
    { kind: 'modified', path: 'lib/add.js', type: 'file' },
    { kind: 'renamed', path: 'lib/renamed.js', from: 'lib/old.js', type: 'file' },
    { kind: 'deleted', path: 'test/add.test.js', type: 'file' },
    { kind: 'added', path: 'test/with space é.js', type: 'file' },
  ]);
  assert.deepEqual(enforce(found, ['test/']).sort(), ['lib/add.js', 'lib/old.js', 'lib/renamed.js']);
});

test('a change hidden with an index flag is still listed', async (t) => {
  const { workbench } = await openJob(t);
  git(workbench.path, 'update-index', '--skip-worktree', 'lib/add.js');
  write(workbench.path, 'lib/add.js', '// hidden\n');
  assert.deepEqual(paths(await changes(workbench)), ['lib/add.js']);
});

test('a symlink that leaves the checkout is refused', async (t) => {
  const { directory, workbench } = await openJob(t);
  symlinkSync(directory, join(workbench.path, 'test/outside'));
  const found = await changes(workbench);
  assert.deepEqual(found, [{ kind: 'added', path: 'test/outside', type: 'symlink' }]);
  assert.deepEqual(enforce(found, ['test/']), ['test/outside']);
});

test('a repository hidden inside an allowed directory is refused', async (t) => {
  const { workbench } = await openJob(t);
  mkdirSync(join(workbench.path, 'test/inner'));
  git(join(workbench.path, 'test/inner'), 'init', '--quiet');
  assert.deepEqual(enforce(await changes(workbench), ['test/']), ['test/inner/.git']);
});

test('a rewritten .git file or node_modules link is refused', async (t) => {
  const { workbench } = await openJob(t);
  assert.ok(lstatSync(join(workbench.path, 'node_modules')).isSymbolicLink());
  rmSync(join(workbench.path, 'node_modules'));
  write(workbench.path, 'node_modules/local-dep/index.js', '// replaced\n');
  write(workbench.path, '.git', 'gitdir: /somewhere/else\n');
  assert.deepEqual(enforce(await changes(workbench), ['test/']), ['.git', 'node_modules']);
});

test('a path outside the allowed patterns is reported', () => {
  const file = (path: string): Change => ({ kind: 'modified', path, type: 'file' });
  const allowed = ['test/', 'fixtures/**', 'lib/parse.js'];
  const fine = ['test/a.js', 'test/deep/a.js', 'fixtures/a.txt', 'lib/parse.js'].map(file);
  assert.deepEqual(enforce(fine, allowed), []);

  const refused = [
    'lib/scan.js',
    'lib/parse.js.bak',
    'testing/a.js',
    'test/../lib/scan.js',
    '../outside.js',
    '/etc/hosts',
    '.git/config',
    'test/.git/config',
    'test/package.json',
    'test/Package.json',
    'test/yarn.lock',
    'test/.mocharc.json',
    'test/jest.config.js',
    'test/tsconfig.json',
  ];
  assert.deepEqual(enforce(refused.map(file), allowed), refused);
  assert.deepEqual(enforce(['package.json', '.npmrc'].map(file), ['package.json', '.npmrc']), ['package.json', '.npmrc']);
});

test('with new files only, an existing test may not be changed, deleted or renamed', async (t) => {
  const { workbench } = await openJob(t);
  write(workbench.path, 'test/alarm.js', '// new\n');
  const onlyNew = { newFilesOnly: true };
  assert.deepEqual(enforce(await changes(workbench), ['test/alarm.js'], onlyNew), []);
  // Still a new file on the next try, after the first one was committed.
  await commit(workbench, 'Wire an alarm');
  write(workbench.path, 'test/alarm.js', '// better\n');
  assert.deepEqual(enforce(await changes(workbench), ['test/alarm.js'], onlyNew), []);

  write(workbench.path, 'test/add.test.js', '// weaker\n');
  assert.deepEqual(enforce(await changes(workbench), ['test/']), []);
  assert.deepEqual(enforce(await changes(workbench), ['test/'], onlyNew), ['test/add.test.js']);

  const file = { type: 'file', path: 'test/a.js' } as const;
  assert.deepEqual(enforce([{ ...file, kind: 'deleted' }], ['test/'], onlyNew), ['test/a.js']);
  const renamed = enforce([{ ...file, kind: 'renamed', from: 'test/b.js' }], ['test/'], onlyNew);
  assert.deepEqual(renamed, ['test/b.js', 'test/a.js']);
});

/** A workbench whose branch point holds exactly these files. */
function workbenchWith(t: TestContext, files: Readonly<Record<string, string>>): Workbench {
  const path = temporaryDirectory(t);
  git(path, 'init', '--quiet', '--initial-branch=trunk');
  for (const [file, text] of Object.entries(files)) write(path, file, text);
  const base = save(path, 'Start');
  return { jobId: 'job-1', path, branch: 'trunk', base, gitDir: join(path, '.git'), modules: undefined };
}

const LAYOUTS: ReadonlyArray<readonly [name: string, files: readonly string[], expected: string]> = [
  [
    'plain names in a test folder',
    ['test/api.scan.js', 'test/dots.js', 'test/support/a.js', 'test/support/b.js', 'test/support/c.js', 'lib/scan.js'],
    'test/alarm.parse-1208.js',
  ],
  [
    'marked names next to helpers',
    ['tests/a.test.ts', 'tests/b.test.ts', 'tests/c.js', 'tests/d.js', 'tests/e.js'],
    'tests/alarm.parse-1208.test.ts',
  ],
  ['tests next to the source', ['src/a.spec.mjs', 'src/a.mjs', 'src/b.mjs'], 'src/alarm.parse-1208.spec.mjs'],
  ['tests in deeper folders only', ['test/unit/a.js', 'test/unit/b.js'], 'test/unit/alarm.parse-1208.js'],
  [
    'fixtures and benchmarks',
    ['test/a.cjs', 'test/fixtures/x.test.js', 'bench/y.test.js', '.hidden/z.test.js', 'test/a.d.ts'],
    'test/alarm.parse-1208.cjs',
  ],
];

for (const [name, files, expected] of LAYOUTS) {
  test(`the alarm goes where the target keeps its tests: ${name}`, async (t) => {
    const workbench = workbenchWith(t, Object.fromEntries(files.map((file) => [file, '\n'])));
    const path = await alarmFile(workbench, 'alarm.parse-1208');
    assert.equal(path, expected);
    write(workbench.path, path, '// new\n');
    assert.equal(await alarmFile(workbench, 'alarm.parse-1208'), expected);
    assert.deepEqual(enforce([{ kind: 'added', path, type: 'file' }], [path], { newFilesOnly: true }), []);
  });
}

test('an alarm goes into the file that the crew started, and never into one of somebody else', async (t) => {
  const theirs = { 'test/Alarm.a.js': '\n', 'test/alarm.a-2.js': `'use strict';\n${ALARM_COMMENT}\n` };
  assert.equal(await alarmFile(workbenchWith(t, theirs), 'alarm.a'), 'test/alarm.a-3.js');
  const ours = { ...theirs, 'test/alarm.a-3.js': `${ALARM_COMMENT}\r\n`, 'test/alarm.b.js': ALARM_COMMENT };
  const workbench = workbenchWith(t, ours);
  assert.equal(await alarmFile(workbench, 'alarm.a'), 'test/alarm.a-3.js');
  assert.equal(await alarmFile(workbench, 'alarm.b'), 'test/alarm.b.js');
  // Nobody may change a file with the name of a config file.
  assert.equal(await alarmFile(workbench, 'alarm.config'), 'test/alarm.config-2.js');
});

test('an alarm file begins with the comment of the crew, whatever Tirion made of it', (t) => {
  const workbench = workbenchWith(t, { 'test/a.js': '// theirs\n' });
  const file = 'test/alarm.a.js';
  const read = (): string => readFileSync(join(workbench.path, file), 'utf8');
  startAlarmFile(workbench, file);
  assert.equal(read(), `${ALARM_COMMENT}\n`);
  for (const text of ['test();\n', `test();\n${ALARM_COMMENT}\n`, `${ALARM_COMMENT}\ntest();\n`]) {
    write(workbench.path, file, text);
    startAlarmFile(workbench, file);
    assert.equal(read(), `${ALARM_COMMENT}\ntest();\n`);
  }
  symlinkSync('a.js', join(workbench.path, 'test/alarm.b.js'));
  startAlarmFile(workbench, 'test/alarm.b.js');
  assert.equal(readFileSync(join(workbench.path, 'test/a.js'), 'utf8'), '// theirs\n');
});

test('an alarm file from the branch point may get more lines, and lose or change none', async (t) => {
  const file = 'test/alarm.a.js';
  const base = [ALARM_COMMENT, 'one();', '', 'two();', ''].join('\n');
  const workbench = workbenchWith(t, { [file]: base, 'test/b.js': 'b();\n' });
  const refused = async (): Promise<string[]> => {
    const grown = (await onlyAddsLines(workbench, file)) ? [file] : [];
    // This repository is no worktree, so its `.git` counts as changed.
    const found = (await changes(workbench)).filter(({ path }) => path !== '.git');
    return enforce(found, [file], { newFilesOnly: true, grown });
  };
  const added = [`${base}three();\n`, `${base}three();`, base.replace('one();', 'zero();\none();'), base.replaceAll('\n', '\r\n')];
  for (const text of added) {
    write(workbench.path, file, text);
    assert.deepEqual(await refused(), [], text);
  }
  const weaker = [
    base.replace('one();\n', ''),
    base.replace('one();', '// one();'),
    [ALARM_COMMENT, 'two();', '', 'one();', ''].join('\n'),
    `'use strict';\n${base}`,
    '',
  ];
  for (const text of weaker) {
    write(workbench.path, file, text);
    assert.deepEqual(await refused(), [file], text);
  }
  rmSync(join(workbench.path, file));
  assert.deepEqual(await refused(), [file]);
  symlinkSync('b.js', join(workbench.path, file));
  assert.deepEqual(await refused(), [file]);
});

test('an alarm without a usable name or place is refused', async (t) => {
  const workbench = workbenchWith(t, { 'test/a.js': '\n' });
  for (const name of ['', '../up', 'a/b', '.hidden', 'a b']) {
    await assert.rejects(alarmFile(workbench, name), /cannot be the name/);
  }
  await assert.rejects(alarmFile(workbenchWith(t, { 'lib/a.js': '\n' }), 'alarm'), /no test files/);
});

test('the alarm file that failed is known by a place in it, and only when the crew wrote it', async (t) => {
  const files = { 'test/alarm.add.js': `${ALARM_COMMENT}\n`, 'test/alarm.old.js': '// Not from the crew.\n' };
  const workbench = workbenchWith(t, files);
  const failed = (output: string): Promise<string | undefined> => alarmThatFailed(workbench, output);
  assert.equal(await failed('at Context.<anonymous> (/night/copy-1/test/alarm.add.js:12:3)'), 'test/alarm.add.js');
  assert.equal(await failed('PASS test/alarm.add.js\nat test/add.test.js:3:1'), undefined);
  assert.equal(await failed('at test/alarm.old.js:1:1'), undefined);
});

test('the supported versions of Node come from the branch point', async (t) => {
  const workbench = workbenchWith(t, { 'package.json': '{"engines":{"node":">=12"}}' });
  write(workbench.path, 'package.json', '{"engines":{"node":">=99"}}');
  assert.equal(await supportedNode(workbench), '>=12');
  for (const manifest of ['{}', '{"engines":{"npm":">=6"}}', '{"engines":["node >= 0.6"]}']) {
    assert.equal(await supportedNode(workbenchWith(t, { 'package.json': manifest })), undefined);
  }
  assert.equal(await supportedNode(workbenchWith(t, { 'lib/a.js': '\n' })), undefined);
});

test('committing twice makes one commit', async (t) => {
  const { workbench } = await openJob(t);
  assert.equal(await commit(workbench, 'Nothing yet'), undefined);
  write(workbench.path, 'test/new.test.js', '// new\n');
  const saved = await commit(workbench, '--amend is not a flag here');
  assert.equal(saved, git(workbench.path, 'rev-parse', 'HEAD'));
  assert.equal(git(workbench.path, 'log', '-1', '--format=%s'), '--amend is not a flag here');
  assert.equal(await commit(workbench, 'Again'), undefined);
  assert.equal(git(workbench.path, 'rev-list', '--count', `${workbench.base}..HEAD`), '1');
});

test('a commit is refused when the worker left the branch', async (t) => {
  const { workbench } = await openJob(t);
  git(workbench.path, 'checkout', '--quiet', '--detach');
  write(workbench.path, 'test/new.test.js', '// new\n');
  await assert.rejects(commit(workbench, 'Lost'), /no longer on the branch/);
});

test('the hooks of the target do not run', async (t) => {
  const { house, workbench } = await openJob(t);
  const hook = join(house.path, '.git', 'hooks', 'pre-commit');
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  write(workbench.path, 'test/new.test.js', '// new\n');
  assert.notEqual(await commit(workbench, 'Wire an alarm'), undefined);
});
