import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { leadStory } from './desk.ts';
import type { Editor } from './desk.ts';
import { nightFacts } from './facts.ts';
import type { NightFacts, NightRecord } from './facts.ts';
import { bulletin, morningMarkdown } from './notices.ts';
import { frontPage } from './page.ts';
import { createClock } from './phrases.ts';
import { editorFacts, leadTemplate } from './words.ts';

export type { Editor } from './desk.ts';

export type Edition = Readonly<{ html: string; markdown: string; bulletin: string }>;

export type EditionOptions = Readonly<{
  /** The night's directory, as the audit command should name it. */
  runPath?: string;
  /** The computer's own time zone unless one is given. */
  timeZone?: string;
  /** Marks the edition as a sample with made-up events. */
  sample?: boolean;
}>;

export const REPORT_FILES = { html: 'morning.html', markdown: 'morning.md', bulletin: 'bulletin.txt' } as const;

const SAMPLE = 'Sample edition. Every event in it is made up; no crew worked this night.';

/** Lays out the paper. Without an editor, the lead story is the template. */
export async function buildEdition(facts: NightFacts, editor?: Editor, options: EditionOptions = {}): Promise<Edition> {
  const clock = createClock(options.timeZone);
  const parts = {
    facts,
    clock,
    copy: await leadStory(editorFacts(facts, clock), leadTemplate(facts), editor),
    auditCommand: `npm run audit -- ${shellWord(options.runPath ?? 'runs/<night>')}`,
    sample: options.sample === true ? SAMPLE : null,
  };
  return { html: frontPage(parts), markdown: morningMarkdown(parts), bulletin: bulletin(parts) };
}

/** Writes the three files of the report. Running it again replaces them. */
export async function writeReport(ledger: NightRecord, directory: string, editor?: Editor): Promise<Edition> {
  const edition = await buildEdition(nightFacts(ledger), editor, { runPath: fromHere(directory) });
  mkdirSync(directory, { recursive: true });
  replaceFile(join(directory, REPORT_FILES.html), edition.html);
  replaceFile(join(directory, REPORT_FILES.markdown), edition.markdown);
  replaceFile(join(directory, REPORT_FILES.bulletin), edition.bulletin);
  return edition;
}

/** A crew that is killed while writing leaves the old file or the new one, never half of one. */
function replaceFile(path: string, text: string): void {
  const draft = `${path}.draft`;
  writeFileSync(draft, text);
  renameSync(draft, path);
}

function fromHere(directory: string): string {
  const path = relative(process.cwd(), directory);
  return path === '' || path.startsWith('..') || isAbsolute(path) ? directory : path;
}

function shellWord(text: string): string {
  if (/^[\w./<>-]+$/.test(text)) return text;
  const escaped = text.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}
