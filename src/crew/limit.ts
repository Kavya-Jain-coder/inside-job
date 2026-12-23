import type { LedgerEvent } from '../ledger.ts';
import { sessionCosts } from '../report/facts.ts';
import { dollars } from '../report/phrases.ts';

/** Why no new job may begin. It is worked out from the ledger, so a crew that was killed gets no fresh wallet. */
export type LimitReached = Readonly<{
  maxCostUsd: number;
  /** Null when Tirion gave no price for some session, so that nobody can say what the night has cost. */
  costUsd: number | null;
  why: string;
}>;

/** Undefined while a new job may begin, which is always when there is no limit. */
export function limitReached(events: readonly LedgerEvent[], maxCostUsd: number | undefined): LimitReached | undefined {
  if (maxCostUsd === undefined) return undefined;
  const { count, costUsd } = sessionCosts(events);
  if (count === 0) return undefined;
  const limit = dollars(maxCostUsd);
  if (!costUsd.known) {
    return { maxCostUsd, costUsd: null, why: `nobody can keep the limit of ${limit}, because ${costUsd.why.replace(/\.$/, '')}` };
  }
  if (costUsd.value < maxCostUsd) return undefined;
  return { maxCostUsd, costUsd: costUsd.value, why: `the night has cost ${dollars(costUsd.value)}, and its limit is ${limit}` };
}
