import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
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
  assert.match(first.stdout, /^9 bugs to plant, 0 of them already in the ledger\.$/m);
  assert.match(first.stdout, /^missed lib\/utils\.js:8 in clamp: < became <=$/m);
  assert.match(first.stdout, /^planted 9, caught 7, missed 2$/m);
  assert.equal(readFileSync(join(target.directory, UTILS), 'utf8'), UTILS_SOURCE);
  assert.ok(!existsSync(join(night, 'scratch')));

  const runs = target.runs().length;
  const second = run(...args);
  assert.match(second.stdout, /^9 bugs to plant, 9 of them already in the ledger\.$/m);
  assert.match(second.stdout, /^planted 9, caught 7, missed 2$/m);
  assert.equal(target.runs().length, runs);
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
