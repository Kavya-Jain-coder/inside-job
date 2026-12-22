import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { findPs } from '../programs.ts';

const LOOK_MS = 25;
const LONGEST_END_MS = 10_000;

/**
 * Kills the process and everything below it, and returns once they are gone. Each one is stopped before its
 * children are listed, so that none of them can start another in the meantime.
 */
export async function killTree(root: number): Promise<void> {
  const found = new Set<number>();
  let fresh = [root];
  while (fresh.length > 0) {
    for (const pid of fresh) {
      send(pid, 'SIGSTOP');
      found.add(pid);
    }
    fresh = processTable().flatMap(({ pid, parent }) => (found.has(parent) && !found.has(pid) ? [pid] : []));
  }
  for (const pid of found) send(pid, 'SIGKILL');
  await gone([...found]);
}

/** Waits until none of them is left. A negative number stands for a whole process group. */
export async function gone(pids: readonly number[]): Promise<void> {
  const giveUpAt = performance.now() + LONGEST_END_MS;
  while (pids.some((pid) => send(pid, 0))) {
    if (performance.now() > giveUpAt) throw new Error(`These processes do not end: ${pids.join(', ')}.`);
    await sleep(LOOK_MS);
  }
}

/** Returns false when there is no such process. */
export function send(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    // On macOS, EPERM also stands for a process that has ended and waits to be cleared away.
    if (code === 'ESRCH' || code === 'EPERM') return false;
    throw error;
  }
}

export function processTable(): Array<{ pid: number; parent: number }> {
  const table = execFileSync(findPs(), ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  return table.trim().split('\n').map((line) => {
    const [pid = 0, parent = 0] = line.trim().split(/\s+/).map(Number);
    return { pid, parent };
  });
}
