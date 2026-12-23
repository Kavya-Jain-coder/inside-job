import { withoutEnding } from '../text.ts';
import { plain } from './html.ts';

export type EditorFacts = Readonly<Record<string, string | number>>;

/** The Night Editor. `createThinkers(...).writeEdition` from `src/crew/agents.ts` fits. */
export type Editor = (
  facts: EditorFacts,
) => Promise<Readonly<{ headline: string; paragraphs: readonly string[]; source?: string }>>;

export type Copy = Readonly<{
  headline: string;
  sentences: readonly string[];
  /** Sentences thrown away because they held a number that is not in the facts. */
  cut: number;
  /** True when an editor was asked and gave no usable answer. */
  editorFailed: boolean;
}>;

export type Template = Readonly<{ headline: string; sentence: string }>;

const LONGEST_HEADLINE = 120;
const MOST_SENTENCES = 4;

/**
 * Asks the editor for the lead story and checks every sentence of it. The
 * template takes the place of the first sentence that fails, and of the whole
 * story when there is no editor.
 */
export async function leadStory(facts: EditorFacts, template: Template, editor?: Editor): Promise<Copy> {
  const fallback = { headline: template.headline, sentences: [template.sentence], cut: 0 };
  if (editor === undefined) return { ...fallback, editorFailed: false };
  // The paper comes out even when the editor does not answer. The corrections say so.
  const draft = await ask(editor, facts).catch(() => undefined);
  if (draft === undefined || draft.source === 'fallback') return { ...fallback, editorFailed: true };

  const headline = tidy(draft.headline);
  const headlineHolds = onlyKnownNumbers(headline, facts);
  const usable = headlineHolds && headline !== '' && headline.length <= LONGEST_HEADLINE;
  const story = checkSentences(draft.paragraphs.flatMap(sentencesOf), template.sentence, facts);
  return {
    headline: usable ? headline : template.headline,
    sentences: story.sentences.slice(0, MOST_SENTENCES),
    cut: story.cut + (headlineHolds ? 0 : 1),
    editorFailed: false,
  };
}

/** Being async, this turns an editor that throws at once into a rejection too. */
async function ask(editor: Editor, facts: EditorFacts): ReturnType<Editor> {
  return editor(facts);
}

function checkSentences(drafted: readonly string[], replacement: string, facts: EditorFacts): Pick<Copy, 'sentences' | 'cut'> {
  const checked = drafted.map((sentence) => (onlyKnownNumbers(sentence, facts) ? sentence : replacement));
  const sentences = [...new Set(checked)];
  return {
    sentences: sentences.length === 0 ? [replacement] : sentences,
    cut: drafted.filter((sentence) => !onlyKnownNumbers(sentence, facts)).length,
  };
}

function sentencesOf(paragraph: string): string[] {
  return tidy(paragraph).split(/(?<=[.!?])\s+/).filter((sentence) => sentence !== '');
}

/** The paper prints no emoji. */
function tidy(text: string): string {
  return plain(text.replaceAll(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')).replaceAll(/\s+/g, ' ');
}

/** True when every number in the sentence, in digits or in words, is one of the facts. */
export function onlyKnownNumbers(sentence: string, facts: EditorFacts): boolean {
  const values = Object.values(facts);
  const numbers = new Set(values.filter((value) => typeof value === 'number'));
  // A text fact such as "7 h 42 min" counts only as a whole, so that its 42 cannot become 42 bugs.
  const phrases = values.filter((value) => typeof value === 'string' && /\p{N}/u.test(value)).map(String);
  const rest = phrases
    .toSorted((a, b) => b.length - a.length)
    .reduce((text, phrase) => text.replace(wholePhrase(phrase), ' '), sentence.normalize('NFKC'));
  return [...numbersInDigits(rest), ...numbersInWords(rest)].every((number) => numbers.has(number));
}

function wholePhrase(phrase: string): RegExp {
  const literal = phrase.normalize('NFKC').replaceAll(/[\\^$.*+?()[\]{}|/-]/g, String.raw`\$&`);
  return new RegExp(String.raw`(?<![\p{L}\p{N}.,:])${literal}(?![\p{L}\p{N}]|[.,:]\p{N})`, 'gu');
}

/** NaN stands for anything that is not a plain count, such as a price, a share, a time or `5k`. */
function numbersInDigits(text: string): number[] {
  const found = text.match(/[$€£]?\p{N}[\p{N}\p{L}.,:/\u2044]*(?:\s?(?:%|per\s?cent))?/gu) ?? [];
  return found.map((token) => {
    const number = withoutEnding(token, /[.,:/]/).replaceAll(/(?<=\d),(?=\d{3}(?!\d))/g, '');
    return /^\d+(?:\.\d+)?$/.test(number) ? Number(number) : Number.NaN;
  });
}

const SMALL = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const WORDS: ReadonlyMap<string, number> = new Map([
  ...SMALL.map((word, value) => [word, value] as const),
  ...TENS.map((word, index) => [word, (index + 2) * 10] as const),
  ['once', 1],
  ['twice', 2],
  ['thrice', 3],
]);
const SCALES: ReadonlyMap<string, number> = new Map([
  ['hundred', 100],
  ['thousand', 1000],
]);

/** Shares and round figures. The facts hold none, so no sentence may claim one. */
const VAGUE = [
  /\b(?:half|halves|thirds?|quarters?|fifths?|tenths?|percentage)\b/i,
  /\b(?:dozens?|scores of|hundreds|thousands|millions?|billions?)\b/i,
  /\b(?:double|triple|couple|pair)\b/i,
];

function numbersInWords(text: string): number[] {
  if (VAGUE.some((words) => words.test(text))) return [Number.NaN];
  const words = text
    .toLowerCase()
    .replaceAll(/\bno one\b/g, 'nobody')
    .replaceAll(/\b(hundred|thousand) and\b/g, '$1')
    .match(/\p{L}+|[.,:;]/gu);
  const found: number[] = [];
  let current: number | undefined;
  for (const word of words ?? []) {
    const next = current === undefined ? undefined : extend(current, word);
    if (next === undefined && current !== undefined) found.push(current);
    current = next ?? WORDS.get(word) ?? SCALES.get(word);
  }
  return current === undefined ? found : [...found, current];
}

/** Reads `one hundred five` word by word. Undefined when the word does not go on with the number. */
function extend(current: number, word: string): number | undefined {
  const scale = SCALES.get(word);
  if (scale !== undefined) return current * scale;
  const value = WORDS.get(word);
  if (value === undefined || value === 0 || current === 0) return undefined;
  const fits = current % 100 === 0 ? value < 100 : current >= 20 && current % 10 === 0 && value < 10;
  return fits ? current + value : undefined;
}
