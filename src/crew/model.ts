import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CommandSubagentRunner,
  LocalSandbox,
  createProviderFromModel,
  createShellSubagentProfile,
} from '@future-agi/omega-core';
import type { ModelProvider, ModelRequest, ModelResponse } from '@future-agi/omega-core';

/** The model that needs no login besides Tirion's own. */
export const TIRION_MODEL = 'tirion/ask';

/** An answer that takes longer than this is not waited for. */
export const TIME_LIMIT_MS = 120_000;

export type ModelOptions = Readonly<{
  /** `tirion/ask`, or a `vendor:model` string. */
  model: string;
  nightDir: string;
  /** The program behind `tirion/ask`. Tests put a stand-in here. */
  command?: string;
}>;

/**
 * Not secrets. Tirion cannot find its sign-in without USER, and the others say where its settings are
 * and which language to use. PATH, HOME and a temporary folder are always passed, and nothing else is.
 */
const PASSED_VARIABLES = ['USER', 'LOGNAME', 'LANG', 'TIRION_HOME'];

/** Tirion stops by itself a little before the limit, so that it can still clean up. */
const TIRION_TIMEOUT_SECONDS = TIME_LIMIT_MS / 1000 - 5;

/** The crew's model. It makes one attempt for each call: whoever asks has a fallback and does not wait. */
export function createModel(options: ModelOptions): ModelProvider {
  if (options.model !== TIRION_MODEL) {
    return createProviderFromModel(options.model, {
      retry: false,
      totalTimeoutMs: TIME_LIMIT_MS,
      // The crew's questions quote text it does not trust, so the model gets no web access.
      providerDefaults: { serverTools: false },
    });
  }
  return {
    id: TIRION_MODEL,
    supports: ['text'],
    generate: (request) => askTirion(request, options.nightDir, options.command ?? 'tirion'),
  };
}

async function askTirion(request: ModelRequest, nightDir: string, command: string): Promise<ModelResponse> {
  const directory = resolve(nightDir, 'thinkers');
  mkdirSync(directory, { recursive: true });
  const sandbox = new LocalSandbox({ mode: 'local', root: directory, inheritEnv: false });
  try {
    const run = await new CommandSubagentRunner().run({
      task: textOf(request, (role) => role !== 'system'),
      profile: createShellSubagentProfile({
        id: 'tirion-ask',
        name: 'Tirion in Ask mode',
        command,
        args: tirionArguments(textOf(request, (role) => role === 'system')),
        env: passedEnvironment(),
        timeoutMs: TIME_LIMIT_MS,
      }),
      sandbox,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    const answer = run.stdout.trim();
    if (run.status !== 'succeeded' || answer === '') {
      throw new Error(`Tirion gave no answer (${run.status}, exit code ${run.exitCode}). ${run.stderr.trim().slice(-500)}`);
    }
    return { content: answer };
  } finally {
    await sandbox.dispose();
  }
}

/**
 * The instructions are the crew's own text, so they may show up in a process list. The rest of the
 * conversation goes through standard input. No tool is allowed: the question holds all there is to
 * know, and text in it that poses as an instruction must find nothing to use.
 */
function tirionArguments(instructions: string): string[] {
  return [
    '--prompt',
    '-',
    '--mode',
    'ask',
    '--ephemeral',
    '--quiet',
    '--access',
    'manual',
    '--prompt-permission-mode',
    'fail-on-ask',
    '--deny-tool',
    '*',
    '--no-subagents',
    '--no-memory-auto-save',
    '--max-model-requests',
    '3',
    '--timeout',
    String(TIRION_TIMEOUT_SECONDS),
    '--extra-instructions',
    instructions,
  ];
}

function passedEnvironment(): Record<string, string> {
  return Object.fromEntries(
    PASSED_VARIABLES.flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

function textOf(request: ModelRequest, wanted: (role: string) => boolean): string {
  return request.messages
    .filter((message) => wanted(message.role))
    .map(({ content }) => (typeof content === 'string' ? content : JSON.stringify(content)))
    .join('\n\n');
}
