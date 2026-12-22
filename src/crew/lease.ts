import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import type { WorkQueue } from '@future-agi/omega-core';
import type { Job } from '../ledger.ts';
import { ShiftOver } from './job.ts';

const TENANT = 'night';
/** A lease that ran out counts as an attempt. The crew has its own rule for when to give up. */
const NO_LIMIT = Number.MAX_SAFE_INTEGER;
const TRY_AGAIN_MS = 250;

/**
 * Keeps other crews out of `directory` until the returned function is called. Undefined when a crew is in there.
 * The lock is on a file of its own, because the watchman keeps the ledger open all night, and the operating
 * system drops it when the process dies, whatever killed it.
 */
export function lockOut(directory: string): (() => void) | undefined {
  mkdirSync(directory, { recursive: true });
  const lock = new DatabaseSync(join(directory, 'crew.lock'), { timeout: 0 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    return () => lock.close();
  } catch (error) {
    lock.close();
    if (error instanceof Error && /database is locked/.test(error.message)) return undefined;
    throw error;
  }
}

/** Puts a job in the queue. The same job is not queued twice. */
export function enqueue(queue: WorkQueue, { id, kind }: Pick<Job, 'id' | 'kind'>): void {
  queue.enqueue({ tenantId: TENANT, idempotencyKey: id, kind, payload: { job: id }, maxAttempts: NO_LIMIT });
}

/** The crew's hold on one job, renewed while it works. */
export class JobLease {
  readonly #queue: WorkQueue;
  readonly #job: string;
  readonly #worker: string;
  readonly #onLost: () => void;
  #timer: NodeJS.Timeout | undefined;
  #leaseId: string | undefined;

  constructor(queue: WorkQueue, job: string, worker: string, onLost: () => void) {
    this.#queue = queue;
    this.#job = job;
    this.#worker = worker;
    this.#onLost = onLost;
  }

  /** Waits until a lease that a killed crew left behind has run out. */
  async take(renewEveryMs: number, stop: AbortSignal): Promise<void> {
    while (!this.#lease()) {
      if (stop.aborted) throw new ShiftOver();
      await sleep(TRY_AGAIN_MS);
    }
    this.#timer = setInterval(() => this.#renew(), renewEveryMs);
  }

  complete(): void {
    this.#settle((leaseId) => this.#queue.complete(leaseId));
  }

  fail(reason: string): void {
    this.#settle((leaseId) => this.#queue.fail(leaseId, reason, { retryable: false }));
  }

  /** Gives the job back, so that whoever comes next can take it at once. */
  release(): void {
    this.#settle((leaseId) => this.#queue.defer(leaseId, 'The shift ended before the job did.'));
  }

  #lease(): boolean {
    this.#leaseId = this.#queue.lease(this.#worker, { tenantId: TENANT, idempotencyKey: this.#job })?.leaseId;
    return this.#leaseId !== undefined;
  }

  /** While the computer sleeps nothing is renewed, and the lease runs out. The job is still this crew's to finish. */
  #renew(): void {
    if (this.#isHeld()) this.#queue.renewLease(this.#leaseId ?? '');
    else if (this.#lease()) this.#onLost();
  }

  #isHeld(): boolean {
    const item = this.#queue.getLiveByIdempotencyKey(this.#job, TENANT);
    return item?.leaseId === this.#leaseId && (item?.leaseExpiresAt ?? 0) > Date.now();
  }

  #settle(settle: (leaseId: string) => void): void {
    clearInterval(this.#timer);
    if (this.#isHeld() || this.#lease()) settle(this.#leaseId ?? '');
  }
}
