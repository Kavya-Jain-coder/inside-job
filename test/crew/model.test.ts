import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { agent, createOmega } from '@future-agi/omega-core';
import { createModel } from '../../src/crew/model.ts';
import { fakeTirion } from './fake-tirion.ts';
import type { Reply } from './fake-tirion.ts';

/** Asks the stand-in one question through Omega, as the crew's agents do. */
function setUp(t: TestContext, reply: Reply) {
  const fake = fakeTirion(t, reply);
  const model = createModel({ model: 'tirion/ask', nightDir: fake.nightDir, command: fake.command });
  const asker = agent({ id: 'asker', name: 'Asker', instructions: 'Answer in one word.', model: model.id, tools: [] });
  const app = createOmega({ providers: [model], agents: [asker] });
  return { fake, ask: () => app.run('asker', 'Is this a stand-in?') };
}

test('tirion/ask passes the question on and returns the last answer', async (t) => {
  const { fake, ask } = setUp(t, { answer: 'fake-tirion says yes\n' });
  const { messages } = await ask();
  assert.equal(messages.at(-1)?.content, 'fake-tirion says yes');
  const { args, stdin, cwd } = fake.seen();
  assert.equal(stdin, 'Is this a stand-in?');
  assert.match(args[args.indexOf('--extra-instructions') + 1] ?? '', /Answer in one word/);
  assert.equal(cwd, realpathSync(join(fake.nightDir, 'thinkers')));
});

test('Tirion runs in Ask mode, without tools and without leaving a session behind', async (t) => {
  const { fake, ask } = setUp(t, { answer: 'fake-tirion' });
  await ask();
  const { args } = fake.seen();
  for (const [flag, value] of [['--prompt', '-'], ['--mode', 'ask'], ['--deny-tool', '*'], ['--timeout', '115']] as const) {
    assert.equal(args[args.indexOf(flag) + 1], value, flag);
  }
  assert.ok(args.includes('--ephemeral'));
});

test('a run that fails or says nothing is an error with the reason', async (t) => {
  await assert.rejects(setUp(t, { exitCode: 1, stderr: 'fake-tirion: out of quota' }).ask(), /exit code 1.*out of quota/);
  await assert.rejects(setUp(t, { answer: ' \n' }).ask(), /no answer/);
});

test('no secret from the environment reaches the model process', async (t) => {
  const secrets = ['SONAR_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'INSIDE_JOB_ANYTHING'];
  for (const name of secrets) {
    const before = process.env[name];
    process.env[name] = 'not-a-real-secret';
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
  const { fake, ask } = setUp(t, { answer: 'fake-tirion' });
  await ask();
  const seen = fake.seen();
  assert.deepEqual(secrets.filter((name) => name in seen.env), []);
  assert.doesNotMatch(JSON.stringify(seen), /not-a-real-secret/);
  assert.equal(seen.env.HOME, process.env.HOME);
});

test('any vendor:model string can take the place of Tirion', () => {
  const model = createModel({ model: 'openai:some-model', nightDir: '/unused' });
  assert.equal(model.id, 'openai:some-model');
});
