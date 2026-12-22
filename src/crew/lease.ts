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
  readonly #boot: number;
  readonly #onLost: () => void;
  #timer: NodeJS.Timeout | undefined;
  #leaseId: string | undefined;

  /** `boot` is the number of this crew's start in the night that the queue belongs to. */
  constructor(queue: WorkQueue, job: string, boot: number, onLost: () => void) {
    this.#queue = queue;
    this.#job = job;
    this.#boot = boot;
    this.#onLost = onLost;
  }

  /** Call this only while `lockOut` keeps other crews out. Waits for any holder but an earlier boot of this night. */
  async take(renewEveryMs: number, isOver: () => boolean): Promise<void> {
    this.#takeOver();
    while (!this.#lease()) {
      if (isOver()) throw new ShiftOver();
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

  /** Frees the job from an earlier boot. That crew is dead, because this one could not have the lock otherwise. */
  #takeOver(): void {
    const { leaseId, leaseExpiresAt = 0, leaseFence } = this.#queue.getLiveByIdempotencyKey(this.#job, TENANT) ?? {};
    const holder = leaseFence?.['boot'];
    if (leaseId === undefined || typeof holder !== 'number' || holder >= this.#boot) return;
    // The queue refuses to free a lease that has run out, which can happen between the look and the call.
    const now = Math.min(Date.now(), leaseExpiresAt);
    this.#queue.defer(leaseId, `The crew of boot ${holder} died before the job ended.`, { now });
  }

  #lease(): boolean {
    const boot = this.#boot;
    const scope = { tenantId: TENANT, idempotencyKey: this.#job };
    this.#leaseId = this.#queue.lease(`boot-${boot}`, { ...scope, fenceFor: () => ({ boot }) })?.leaseId;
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
