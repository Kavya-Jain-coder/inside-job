import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { CONFIG_VARIABLES, ConfigError, loadConfig } from '../src/config.ts';
import { temporaryDirectory } from './helpers.ts';

test('an empty environment gives the defaults', () => {
  const config = loadConfig([], {});
  assert.equal(config.target, undefined);
  assert.deepEqual(config.files, []);
  assert.deepEqual(config.testCommand, ['npm', 'test']);
  assert.equal(config.nightDir, resolve('.night'));
  assert.equal(config.runDir, undefined);
  assert.equal(config.hours, 8);
  assert.equal(config.drillAt, undefined);
  assert.equal(config.model, 'tirion/ask');
  assert.deepEqual(config.coder, { profile: undefined, model: undefined, effort: undefined });
  assert.equal(config.secondModel, undefined);
  assert.equal(config.holesPerJob, 4);
  assert.equal(config.gateWaitMinutes, 15);
  assert.equal(config.sonar.hostUrl, 'https://sonarcloud.io');
  assert.equal(config.sonar.token, undefined);
});

test('a flag wins over its variable, and an empty variable counts as unset', (t) => {
  const target = temporaryDirectory(t);
  const config = loadConfig(['--target', target, '--hours=0.05', '--files', 'lib/a.js, lib/b.js'], {
    INSIDE_JOB_HOURS: '3',
    INSIDE_JOB_REPO: 'someone/picomatch',
    INSIDE_JOB_MODEL: '',
  });
  assert.equal(config.target, realpathSync(target));
  assert.equal(config.hours, 0.05);
  assert.deepEqual(config.files, ['lib/a.js', 'lib/b.js']);
  assert.equal(config.repo, 'someone/picomatch');
  assert.equal(config.model, 'tirion/ask');
});

test('a stop time replaces the default length of the shift', () => {
  const config = loadConfig(['--until', '06:30'], {});
  assert.equal(config.until, '06:30');
  assert.equal(config.hours, undefined);
});

test('the run directory and the drill can be set by variable or flag', () => {
  const env = { INSIDE_JOB_RUN_DIR: 'runs/one', INSIDE_JOB_DRILL_AT: '02:15' };
  const fromVariables = loadConfig([], env);
  assert.equal(fromVariables.runDir, resolve('runs/one'));
  assert.equal(fromVariables.drillAt, '02:15');
  assert.equal(fromVariables.hours, 8);
  const fromFlags = loadConfig(['--run-dir', 'runs/two', '--drill-at', '03:45'], env);
  assert.equal(fromFlags.runDir, resolve('runs/two'));
  assert.equal(fromFlags.drillAt, '03:45');
});

test('the full check is the test command unless it is set', () => {
  const env = { INSIDE_JOB_TEST_COMMAND: 'npx mocha' };
  assert.deepEqual(loadConfig([], {}).checkCommand, ['npm', 'test']);
  assert.deepEqual(loadConfig([], env).checkCommand, ['npx', 'mocha']);
  const config = loadConfig([], { ...env, INSIDE_JOB_CHECK_COMMAND: 'npm run check' });
  assert.deepEqual(config.checkCommand, ['npm', 'run', 'check']);
  assert.deepEqual(config.testCommand, ['npx', 'mocha']);
});

test('a night has no spending limit unless it is set by variable or flag', () => {
  const env = { INSIDE_JOB_MAX_COST: '7.50' };
  assert.equal(loadConfig([], {}).maxCostUsd, undefined);
  assert.equal(loadConfig([], env).maxCostUsd, 7.5);
  assert.equal(loadConfig(['--max-cost', '20'], env).maxCostUsd, 20);
});

test('who does the work can be set by variable or flag', () => {
  const config = loadConfig(['--coder-effort', 'xhigh'], {
    INSIDE_JOB_CODER_PROFILE: 'claude-plan',
    INSIDE_JOB_CODER_MODEL: '@cf/vendor/model-1.5:free',
    INSIDE_JOB_CODER_EFFORT: 'low',
  });
  assert.deepEqual(config.coder, { profile: 'claude-plan', model: '@cf/vendor/model-1.5:free', effort: 'xhigh' });
});

test('the second opinion and the size of a job can be set by variable or flag', () => {
  const env = { INSIDE_JOB_SECOND_MODEL: 'strong-1', INSIDE_JOB_HOLES_PER_JOB: '10' };
  const fromVariables = loadConfig([], env);
  assert.deepEqual([fromVariables.secondModel, fromVariables.holesPerJob], ['strong-1', 10]);
  const fromFlags = loadConfig(['--second-model', 'strong-2', '--holes-per-job', '1'], env);
  assert.deepEqual([fromFlags.secondModel, fromFlags.holesPerJob], ['strong-2', 1]);
});

test('who merges can be set by variable or flag, and is open without either', () => {
  assert.equal(loadConfig([], {}).merge, undefined);
  assert.equal(loadConfig([], { INSIDE_JOB_MERGE: 'human' }).merge, 'human');
  assert.equal(loadConfig(['--merge', 'crew'], { INSIDE_JOB_MERGE: 'human' }).merge, 'crew');
});

const INVALID: ReadonlyArray<readonly [variable: string, values: readonly string[], accepts: RegExp]> = [
  ['INSIDE_JOB_TARGET', ['/no/such/directory'], /existing directory/],
  ['INSIDE_JOB_FILES', ['../secret.js', '/etc/hosts', 'a.js,,b.js'], /inside the target/],
  ['INSIDE_JOB_TEST_COMMAND', ['npm test && true', 'sh -c "x"'], /without quotes/],
  ['INSIDE_JOB_CHECK_COMMAND', ['npm test && true'], /without quotes/],
  ['INSIDE_JOB_CODER_PROFILE', ['two words', '--full'], /provider profile/],
  ['INSIDE_JOB_CODER_MODEL', ['two words', '--full'], /id of a model/],
  ['INSIDE_JOB_CODER_EFFORT', ['very high', '-1'], /reasoning effort/],
  ['INSIDE_JOB_SECOND_MODEL', ['two words', '--full'], /id of a model/],
  ['INSIDE_JOB_HOLES_PER_JOB', ['0', '11', '2.5', 'four'], /from 1 to 10/],
  ['INSIDE_JOB_MAX_COST', ['much', '$5', '0', '0.00', '-1', '1,50', '1,000', '0.001', '1e3', 'Infinity', '1000000'], /US dollars/],
  ['INSIDE_JOB_HOURS', ['soon', '0', '-1', '25', '1e1', 'Infinity'], /up to 24/],
  ['INSIDE_JOB_UNTIL', ['6:30', '24:00', '12:60'], /HH:MM/],
  ['INSIDE_JOB_DRILL_AT', ['2:15', '24:00', '12:60'], /HH:MM/],
  ['INSIDE_JOB_MODEL', ['gpt', ':model'], /vendor:model/],
  ['INSIDE_JOB_REPO', ['picomatch', 'https://github.com/a/b', 'a/..'], /owner\/name/],
  ['INSIDE_JOB_GATE_WAIT_MINUTES', ['0', '121'], /up to 120/],
  ['INSIDE_JOB_MERGE', ['me', 'Crew', 'crew,human'], /crew or human/],
  ['SONAR_HOST_URL', ['sonarcloud.io', 'http://sonar.example', 'https://me:pw@sonar.example'], /https URL/],
  ['SONAR_PROJECT', ['has space', '123'], /project key/],
  ['SONAR_TOKEN', ['two words'], /token/],
];

for (const [variable, values, accepts] of INVALID) {
  test(`an invalid ${variable} is refused by name`, () => {
    for (const value of values) {
      assert.throws(
        () => loadConfig([], { [variable]: value }),
        (error: unknown) => {
          assert.ok(error instanceof ConfigError);
          assert.ok(error.message.startsWith(variable), error.message);
          assert.match(error.message, accepts);
          return true;
        },
        `${variable}=${value} was accepted`,
      );
    }
  });
}

test('a target must be inside the home, the current or the temporary directory once its links are resolved', (t) => {
  const directory = realpathSync(temporaryDirectory(t));
  const target = join(directory, 'target');
  mkdirSync(target);
  symlinkSync(target, join(directory, 'link'));
  symlinkSync('/usr', join(directory, 'way-out'));
  const targetOf = (path: string): string | undefined => loadConfig(['--target', path], {}).target;
  const refused = /\(--target\) is not valid.* inside your home directory, the current directory or the temporary directory/;
  assert.equal(targetOf(join(directory, 'link')), target);
  assert.equal(targetOf('examples/tiny-house'), realpathSync('examples/tiny-house'));
  const outside = ['/', '/usr', '/usr/bin', join(directory, 'way-out'), join(directory, 'way-out', 'bin')];
  for (const path of outside) assert.throws(() => targetOf(path), refused, path);

  const before = process.cwd();
  t.after(() => process.chdir(before));
  process.chdir('/');
  assert.throws(() => targetOf('usr'), refused);
  process.chdir(directory);
  assert.equal(targetOf('target'), target);
});

test('a fresh start is a flag without a value, and no variable can make it last', () => {
  assert.equal(loadConfig([], { INSIDE_JOB_FRESH: 'true' }).fresh, false);
  const config = loadConfig(['--fresh', '--hours', '2'], {});
  assert.deepEqual([config.fresh, config.hours], [true, 2]);
  assert.throws(() => loadConfig(['--fresh=yes'], {}), { name: 'ConfigError', message: /--fresh/ });
});

test('an empty flag, an unknown flag and a stray argument are refused', () => {
  assert.throws(() => loadConfig(['--hours='], {}), /INSIDE_JOB_HOURS \(--hours\)/);
  assert.throws(() => loadConfig(['--hour', '2'], {}), { name: 'ConfigError', message: /--hour'/ });
  assert.throws(() => loadConfig(['extra'], {}), { name: 'ConfigError', message: /extra/ });
});

test('the token is readable but never printed, serialised or named in an error', () => {
  const config = loadConfig([], { SONAR_TOKEN: 'not-a-real-token' });
  assert.equal(config.sonar.token, 'not-a-real-token');
  assert.doesNotMatch(inspect(config, { depth: null }), /not-a-real-token/);
  assert.doesNotMatch(JSON.stringify(config), /not-a-real-token/);
  assert.throws(
    () => loadConfig([], { SONAR_TOKEN: 'not-a-real token' }),
    (error: unknown) => error instanceof ConfigError && !error.message.includes('not-a-real'),
  );
});

test('the config is frozen all the way down', () => {
  const config = loadConfig(['--files', 'a.js'], {});
  for (const part of [config, config.files, config.testCommand, config.checkCommand, config.coder, config.sonar]) assert.ok(Object.isFrozen(part));
});

test('.env.example lists every variable, each after a one-line comment', () => {
  const lines = readFileSync(new URL('../.env.example', import.meta.url), 'utf8').trimEnd().split('\n');
  const variables = lines.filter((line) => !line.startsWith('#')).map((line) => line.split('=')[0]);
  assert.deepEqual(variables.toSorted(), CONFIG_VARIABLES.toSorted());
  assert.ok(lines.every((line, index) => line.startsWith('#') === (index % 2 === 0)));
});
