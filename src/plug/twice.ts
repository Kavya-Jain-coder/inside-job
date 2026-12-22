import type { Job, Ledger } from '../ledger.ts';

export const KINDS = ['steps', 'break-ins', 'Tirion sessions', 'commits', 'pull requests', 'merges'] as const;
export type Kind = (typeof KINDS)[number];

/** A finished piece of work. `what` says which work it was, and `id` tells one time from another. */
export type Deed = Readonly<{ what: string; id: string }>;
export type Deeds = Readonly<Record<Kind, readonly Deed[]>>;

/** Results of a Tirion session after which the crew has to ask again. */
const NOTHING_DONE: ReadonlySet<unknown> = new Set(['out-of-quota', 'connection-lost']);

/** What was finished before and has been done again since. */
export function doneTwice(before: Deeds, after: Deeds): Record<Kind, number> {
  const again = (kind: Kind): number => {
    const ids = new Set(before[kind].map(({ id }) => id));
    const finished = new Set(before[kind].map(({ what }) => what));
    return after[kind].filter(({ what, id }) => !ids.has(id) && finished.has(what)).length;
  };
  return Object.fromEntries(KINDS.map((kind) => [kind, again(kind)])) as Record<Kind, number>;
}

/** The part of the work that the ledger records. */
export function deedsInLedger(ledger: Ledger): Pick<Deeds, 'steps' | 'break-ins' | 'Tirion sessions'> {
  const events = ledger.events().map(({ id, job, kind, data }) => ({ id, job, kind, data: data as Record<string, unknown> }));
  // The crew looks again on purpose, after a renovation and at the end of the night. Each of these looks is work of its own.
  const looks = events.flatMap(({ kind, data }) => {
    const { breakInsBefore: start, waysIn, alreadyKnown, renovation = 'last' } = data;
    if (!kind.endsWith('-started') || typeof start !== 'number') return [];
    return [{ name: String(renovation), start, end: start + Number(waysIn) - Number(alreadyKnown) }];
  });
  const lookAt = (index: number): string => looks.find(({ start, end }) => start <= index && index < end)?.name ?? 'first';
  const deeds = (kind: string, detail: string): Deed[] =>
    events
      .filter((event) => event.kind === kind && !NOTHING_DONE.has(event.data['result']))
      .map(({ id, job, data }) => ({ what: `${job} ${String(data[detail])}`, id: String(id) }));
  return {
    steps: deeds('step-finished', 'step'),
    // The key also stands for the tests, so the same bug planted by a second survey has another one.
    'break-ins': ledger.breakIns().map(({ key, boot, file, line, original, replacement }, index) => ({
      what: JSON.stringify([lookAt(index), file, line, original, replacement]),
      id: `${key} ${boot}`,
    })),
    'Tirion sessions': deeds('tirion', 'attempt'),
  };
}

/** Such as `1 job, 10 steps, 24 break-ins`. */
export function finishedSoFar(jobs: readonly Job[], deeds: Deeds): string {
  const finished = jobs.filter(({ outcome }) => outcome !== null).length;
  return [count(finished, 'jobs'), ...(['steps', 'break-ins'] as const).map((kind) => count(deeds[kind].length, kind))].join(', ');
}

/** Such as `0 steps, 1 break-in`. */
export function inWords(numbers: Readonly<Record<Kind, number>>): string {
  return KINDS.map((kind) => count(numbers[kind], kind)).join(', ');
}

function count(number: number, things: string): string {
  return `${number} ${number === 1 ? things.replace(/s$/, '') : things}`;
}
