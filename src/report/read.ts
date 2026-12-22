import type { LedgerEvent } from '../ledger.ts';

/** An event's data comes back from the ledger as `unknown`. These readers return null instead of guessing. */
export type Data = Readonly<Record<string, unknown>>;

export function asData(value: unknown): Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Data) : {};
}

export function dataOf(event: LedgerEvent | undefined): Data {
  return asData(event?.data);
}

export function textIn(data: Data, name: string): string | null {
  const value = data[name];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function numberIn(data: Data, name: string): number | null {
  const value = data[name];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function textsIn(data: Data, name: string): string[] {
  const value = data[name];
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];
}
