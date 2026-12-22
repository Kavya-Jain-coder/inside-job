import { LEFT_OUT } from './breakin.ts';
import type { WayIn } from './breakin.ts';

/** The sentence around the code of a planted bug: `before`, the code, `after`, and `newCode` when it is worth reading. */
export type ChangeInWords = Readonly<{
  kind: 'left-out' | 'turned-round' | 'replaced';
  before: string;
  after: string;
  newCode: string | null;
}>;

type Change = Pick<WayIn, 'original' | 'replacement'>;

/** The one place that decides how a planted bug is told. Nobody should have to compare two long lines to find a `!`. */
export function changeInWords({ original, replacement }: Change): ChangeInWords {
  if (replacement === LEFT_OUT) return { kind: 'left-out', before: '', after: ' was left out', newCode: null };
  if (replacement === `!(${original})`) {
    return { kind: 'turned-round', before: 'the condition ', after: ' was turned round', newCode: null };
  }
  return { kind: 'replaced', before: '', after: ' became ', newCode: replacement };
}

/** Such as `< became <=`, with each piece of code as `quote` shows it. */
export function sayChange(change: Change, quote: (code: string) => string): string {
  const { before, after, newCode } = changeInWords(change);
  return `${before}${quote(change.original)}${after}${newCode === null ? '' : quote(newCode)}`;
}
