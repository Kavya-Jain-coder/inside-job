/** Markup that is safe to print. Only the `html` tag makes it. */
export class Html {
  readonly markup: string;

  constructor(markup: string) {
    this.markup = markup;
  }
}

export type Printable = Html | string | number | null | readonly Printable[];

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Control characters, and the marks that make text read in another order than it is written. */
const INVISIBLE = /[\p{Cc}\u200E\u200F\u2028-\u202E\u2066-\u2069]+/gu;

/** Text on one line, without characters that could disguise it. */
export function plain(text: string): string {
  return text.replaceAll(INVISIBLE, ' ').trim();
}

/** Builds markup. Everything put into it is escaped, unless `html` made it. */
export function html(strings: TemplateStringsArray, ...values: readonly Printable[]): Html {
  return new Html(String.raw({ raw: strings }, ...values.map(print)));
}

function print(value: Printable): string {
  if (value === null) return '';
  if (value instanceof Html) return value.markup;
  if (typeof value === 'object') return value.map(print).join('');
  return String(value)
    .replaceAll(INVISIBLE, ' ')
    .replaceAll(/[&<>"']/g, (character) => ENTITIES[character] ?? character);
}
