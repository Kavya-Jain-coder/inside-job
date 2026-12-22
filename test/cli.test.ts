import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { temporaryDirectory } from './helpers.ts';
import { UTILS, UTILS_SOURCE, tinyTarget } from './tiny-target.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function run(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('survey prints the number planted, caught and missed, and a second run plants nothing', (t) => {
  const parent = temporaryDirectory(t);
  const target = tinyTarget(parent);
  const night = join(parent, 'night');
  const args = ['survey', '--target', target.directory, '--files', `${UTILS},./${UTILS}`, '--night-dir', night];
  args.push('--test-command', 'node test/utils.js');
  const first = run(...args);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^13 bugs to plant, 0 of them already in the ledger\.$/m);
  assert.match(first.stdout, /^missed lib\/utils\.js:8 in clamp: < became <=$/m);
  assert.match(first.stdout, /^missed lib\/utils\.js:8 in clamp: return low; was left out$/m);
  assert.match(first.stdout, /^planted 13, caught 9, missed 4$/m);
  assert.equal(readFileSync(join(target.directory, UTILS), 'utf8'), UTILS_SOURCE);
  assert.ok(!existsSync(join(night, 'scratch')));

  const runs = target.runs().length;
  const second = run(...args);
  assert.match(second.stdout, /^13 bugs to plant, 13 of them already in the ledger\.$/m);
  assert.match(second.stdout, /^planted 13, caught 9, missed 4$/m);
  assert.equal(target.runs().length, runs);
});

test('night starts a new night under runs, and fails when its crew has nothing to break into', (t) => {
  const cwd = temporaryDirectory(t);
  // Without the settings of whoever runs the tests, the crew has no target, so no shift can start.
  const env = { PATH: process.env['PATH'] };
  const { status, stdout } = spawnSync(process.execPath, [CLI, 'night'], { cwd, env, encoding: 'utf8' });
  assert.ok(status === 1 || status === 3, `exit code ${status}`);
  const [night = ''] = readdirSync(join(cwd, 'runs'));
  assert.match(night, /^\d{4}-\d\d-\d\d-1$/);
  assert.match(stdout, new RegExp(`crew {7}Starting night ${night}\\.`));
});

test('a wrong command line is refused with what is missing', (t) => {
  const { directory } = tinyTarget(temporaryDirectory(t));
  assert.match(run('surveil').stderr, /^Usage: .*\n\n {2}survey /);
  assert.match(run('survey').stderr, /INSIDE_JOB_TARGET/);
  assert.match(run('survey', '--target', directory).stderr, /INSIDE_JOB_FILES/);
  const missing = run('survey', '--target', directory, '--files', 'lib/nothing.js');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /lib\/nothing\.js, which is not a file/);
});
