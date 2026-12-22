import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FileAgentMailboxStore } from '@future-agi/omega-core';
import { Coder } from '../../src/coder.ts';
import { loadConfig } from '../../src/config.ts';
import { createThinkers } from '../../src/crew/agents.ts';
import { runJob } from '../../src/crew/job.ts';
import type { JobTools } from '../../src/crew/job.ts';
import { House } from '../../src/house.ts';
import { GitHub } from '../../src/inspector/github.ts';
import { SonarClient } from '../../src/inspector/sonar.ts';
import { Ledger } from '../../src/ledger.ts';
import { openLog } from '../../src/log.ts';
import { PROJECT, TOWN_TESTS } from './town.ts';
import type { Town } from './town.ts';

type Places = Pick<Town, 'bin' | 'nightDir' | 'runDir' | 'repo' | 'sonarUrl'>;

/** Waits last no time here, so a job that waits for something that never comes would spin for good. */
const MOST_WAITS = 20;

/** The real tools of a job, with the town's stand-ins behind them. Waits last no time and are counted. */
export function townTools(places: Places, changes: Partial<JobTools> = {}): JobTools & { waits: string[]; close(): void } {
  const { bin, nightDir, runDir, repo, sonarUrl } = places;
  const ledger = new Ledger(join(runDir, 'ledger.db'));
  const tirion = join(bin, 'tirion');
  const coder = new Coder({ nightDir, command: tirion, busyWaitMs: 1 });
  const waits: string[] = [];
  return {
    project: PROJECT,
    testCommand: TOWN_TESTS,
    checkCommand: TOWN_TESTS,
    nightDir,
    gateWaitMinutes: 0.5,
    pollMs: 10,
    ledger,
    log: openLog(ledger, runDir),
    house: new House(nightDir),
    coder,
    github: new GitHub(repo, { gh: join(bin, 'gh') }),
    sonar: new SonarClient(loadConfig([], { SONAR_HOST_URL: sonarUrl }).sonar, { retryDelayMs: 1 }),
    thinkers: createThinkers({ model: 'tirion/ask', nightDir, command: tirion }),
    mailbox: new FileAgentMailboxStore(join(nightDir, 'mailbox.json')),
    isOver: () => false,
    cutOff: new AbortController().signal,
    wait: async (why, _tries, detail) => {
      waits.push(why);
      if (waits.length > MOST_WAITS) throw new Error(`Waited ${MOST_WAITS} times, the last time for: ${detail}`);
    },
    ...changes,
    waits,
    close() {
      coder.dispose();
      ledger.close();
    },
  };
}

/**
 * Runs the first job of the ledger, and kills itself with SIGKILL the first time each step is under way: all of
 * its work is done by then, and nothing says so yet. The marker file makes sure that each step gets one kill.
 */
async function main(placesFile: string): Promise<void> {
  const places = JSON.parse(readFileSync(placesFile, 'utf8')) as Places;
  const tools = townTools(places);
  const log: JobTools['log'] = (role, message, data = {}) => {
    const marker = `${placesFile}.killed-${String(data['step'])}`;
    if (data.kind === 'step-finished' && !existsSync(marker)) {
      writeFileSync(marker, '');
      process.kill(process.pid, 'SIGKILL');
    }
    tools.log(role, message, data);
  };
  const [job] = tools.ledger.jobs();
  if (job === undefined) throw new Error('The ledger has no job.');
  await runJob(job, { ...tools, log });
  tools.close();
}

if (import.meta.main) await main(process.argv[2] ?? '');
