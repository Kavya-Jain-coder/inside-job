import { sayChange } from '../burglar/words.ts';
import { codeSpan } from '../text.ts';
import { decisions } from './decisions.ts';
import type { Hole, JobFacts } from './facts.ts';
import { plain } from './html.ts';
import type { PageParts } from './page.ts';
import { clip, count, duration, figure, list, pullRequestName } from './phrases.ts';
import {
  areAllHarmless,
  bestBreakIns,
  branchNote,
  corrections,
  harmlessNote,
  laterLookNote,
  noFixes,
  placeOf,
  quietBlotter,
  renovations,
  sentBackLines,
  sentBackSpoken,
  shiftNotes,
  siteOf,
  unconfirmedNote,
  waitingSince,
  weather,
} from './words.ts';

/** Discord refuses a longer message, so each line only gives a taste. */
const LONGEST_NOTICE = 2000;
const MOST_DECISIONS = 3;
const MOST_IN_A_LINE = 2;
const MOST_CORRECTIONS = 3;
const BRIEF_NOTES = new Set(['Restarts', 'Finished steps that ran twice', 'Waits', 'Rests after failures', 'Tirion sessions', 'At list prices', 'Spending limit']);
const LONGEST_CODE = 40;
/** Puts a space without width behind the sign, so that no chat reads a mention or a tag. */
const NO_MENTION = '$&\u200B';

/** How many entries of the longest lines a notice holds. */
type Shown = Readonly<{ decisions: number; corrections: number }>;

/** The paper in under 15 lines, for Slack or Discord. It names fewer decisions and corrections when three would make it too long. */
export function morningMarkdown(parts: PageParts): string {
  let shown: Shown = { decisions: MOST_DECISIONS, corrections: MOST_CORRECTIONS };
  let text = notice(parts, shown);
  while (text.length > LONGEST_NOTICE && shown.decisions + shown.corrections > 2) {
    shown = shorter(shown);
    text = notice(parts, shown);
  }
  return text;
}

function shorter({ decisions: some, corrections: others }: Shown): Shown {
  return some > 1 ? { decisions: some - 1, corrections: others } : { decisions: some, corrections: others - 1 };
}

function notice(parts: PageParts, shown: Shown): string {
  const { facts, copy, clock, auditCommand, sample } = parts;
  const { edition, shift, unattendedMs, bugs } = facts;
  const { outlook, gate, issues } = weather(facts);
  const forecast = `${outlook}. ${gate} ${issues}`;
  const notes = [harmlessNote(facts), laterLookNote(facts, clock), branchNote(facts)].filter((note) => note !== null);
  const afterNumbers = notes.map((note) => ` ${safe(note)}`).join('');
  const number = edition.known ? `, No. ${safe(edition.value)}` : '';
  const title = [
    `The Morning After${number}`,
    shift.endedAt === null ? 'date not recorded' : clock.date(shift.endedAt),
    unattendedMs.known ? `the crew worked alone for ${duration(unattendedMs.value)}` : safe(unattendedMs.why),
  ];
  const lines = [
    `# ${title.join(' | ')}`,
    ...(sample === null ? [] : [`**${sample}**`]),
    `**${safe(copy.headline)}.** ${safe(copy.sentences.join(' '))}`,
    ...decisionLines(parts, shown.decisions),
    `- **Police blotter:** ${blotterLine(parts)}`,
    `- **Renovations:** ${someOf(renovations(facts).map(renovationLine), noFixes(facts))}`,
    `- **Corrections:** ${correctionLine(parts, shown.corrections)}`,
    `- **Weather:** ${safe(forecast)}`,
    `- **Shift notes:** ${notesLine(parts)}.`,
    `- **Big numbers:** ${figure(bugs.planted)} planted, ${known(bugs.missedBefore)} missed before the night, ${known(bugs.missedNow)} missed now.${afterNumbers}`,
    `Check it: \`${auditCommand}\``,
  ];
  return `${lines.join('\n')}\n`;
}

function renovationLine(job: JobFacts): string {
  const rule = job.issue?.rule ?? null;
  const place = rule === null ? siteOf(job) : `${siteOf(job)}, ${rule}`;
  return `${place} (${pullRequestName(job.pullRequest ?? { number: null, url: null })})`;
}

function known(value: PageParts['facts']['bugs']['missedNow']): string {
  return value.known ? figure(value.value) : 'an unknown number';
}

function decisionLines({ facts, clock }: PageParts, shown: number): string[] {
  const waiting = decisions(facts);
  if (waiting.length === 0) return ['- **Needs you:** Nothing. Drink your coffee.'];
  const more = waiting.length - shown;
  const onlyInPaper = more > 0 ? `, ${figure(more)} of them only in the paper` : '';
  return [
    `- **Needs you:** ${count(waiting.length, 'decision')}${onlyInPaper}`,
    ...waiting.slice(0, shown).map(({ title, why, code, url, link, since }) => {
      const where = url ?? `${link}.`;
      const evidence = code === undefined ? '' : `To see it: ${safeCode(code)}. `;
      return `  - **${safe(title)}** ${waitingSince({ since }, clock)}${safe(why)} ${evidence}${where}`;
    }),
  ];
}

function correctionLine({ facts, copy, clock }: PageParts, most: number): string {
  const wrong = corrections(facts, copy, clock);
  const more = wrong.length - most;
  const shown = wrong.slice(0, most).map(safe).join(' ');
  return more > 0 ? `${shown} And ${figure(more)} more in the paper.` : shown;
}

function notesLine({ facts, clock }: PageParts): string {
  return shiftNotes(facts, clock)
    .filter(({ name }) => BRIEF_NOTES.has(name))
    .map(({ name, value }) => safe(`${name}: ${value.replace(/\.$/, '')}`))
    .join('; ');
}

function blotterLine({ facts, clock }: PageParts): string {
  const entries = bestBreakIns(facts).map((hole) => {
    const time = hole.foundAt === null ? '' : `${clock.time(hole.foundAt)} `;
    return `${time}${placeOf(hole)}, ${sayChange(hole, (code) => clip(code, LONGEST_CODE))} (${stateOf(hole)})`;
  });
  return entries.length === 0 ? safe(quietBlotter(facts)) : someOf(entries, '');
}

function stateOf({ alarm, caughtByNow, harmless }: Hole): string {
  if (alarm !== null) return 'alarm fitted';
  if (caughtByNow !== null) return 'caught by now';
  return harmless === null ? 'no alarm yet' : 'called harmless';
}

function someOf(entries: readonly string[], none: string): string {
  if (entries.length === 0) return `${none}.`;
  const more = entries.length - MOST_IN_A_LINE;
  const shown = entries.slice(0, MOST_IN_A_LINE).map(safe).join('; ');
  return more > 0 ? `${shown}; and ${figure(more)} more in the paper.` : `${shown}.`;
}

/** Text from outside cannot format the message, open a tag or call `@everyone`. */
function safe(text: string): string {
  return plain(text)
    .replaceAll(/[\\`*_[\]~|]/g, String.raw`\$&`)
    .replaceAll(/[<@]/g, NO_MENTION);
}

/** The same for code, where a backslash would be printed. */
function safeCode(code: string): string {
  return codeSpan(plain(code).replaceAll(/[<@]/g, NO_MENTION));
}

/** The spoken version, about 30 seconds long. It holds no code and no names from the target. */
export function bulletin({ facts, copy, clock, sample }: PageParts): string {
  const { shift, unattendedMs } = facts;
  const day = shift.endedAt === null ? 'today' : clock.date(shift.endedAt);
  const waiting = decisions(facts).length;
  const branch = branchNote(facts);
  const lines = [
    `Good morning. This is The Morning After for ${day}.`,
    ...(sample === null ? [] : ['This is a sample with made-up events.']),
    ...(unattendedMs.known ? [`The crew worked alone for ${spokenDuration(unattendedMs.value)}.`] : []),
    bugsSpoken(facts),
    mergesSpoken(facts),
    ...(branch === null ? [] : [branch]),
    ...noticedSpoken(facts),
    waiting === 0 ? 'Nothing needs you.' : `${count(waiting, 'decision needs you', 'decisions need you')}.`,
    correctionsSpoken(facts, corrections(facts, copy, clock)),
    `The weather at SonarQube: ${weather(facts).outlook.toLowerCase()}.`,
    `The details are in the paper. ${waiting === 0 ? 'Drink your coffee.' : 'Have a coffee first.'}`,
  ];
  return `${lines.join('\n')}\n`;
}

/** Without any detail, because a bulletin is heard by everybody in the room. */
function noticedSpoken({ noticed }: PageParts['facts']): string[] {
  if (noticed.length === 0) return [];
  const them = noticed.length === 1 ? 'it' : 'them';
  return [`Tirion says it met ${count(noticed.length, 'problem')} in the project's own code; nobody has confirmed ${them}.`];
}

function bugsSpoken(facts: PageParts['facts']): string {
  const { planted, missedBefore, missedNow } = facts.bugs;
  if (!missedBefore.known || !missedNow.known) return 'It planted no bugs, so there is no news about your tests.';
  const reason = areAllHarmless(facts) ? `, ${missedNow.value === 1 ? 'which was' : 'all of them'} called harmless` : '';
  return (
    `It planted ${count(planted, 'small bug')}. ` +
    `Your tests missed ${figure(missedBefore.value)} before the night, and miss ${figure(missedNow.value)} now${reason}.`
  );
}

function mergesSpoken(facts: PageParts['facts']): string {
  const merged = facts.jobs.filter((job) => job.outcome === 'merged').length;
  const fixes = renovations(facts).length;
  if (merged === 0) return 'No pull request was merged.';
  const among = `${count(merged, 'pull request')} merged, with ${count(fixes, 'SonarQube fix', 'SonarQube fixes')} among them.`;
  return `${among} ${unconfirmedNote(facts)}`.trim();
}

function correctionsSpoken(facts: PageParts['facts'], [printed = '', ...others]: readonly string[]): string {
  const first = sentBackLines(facts).includes(printed) ? sentBackSpoken(facts) : printed;
  if (others.length === 0) return `In corrections: ${first}`;
  const more = count(others.length, 'more correction is', 'more corrections are');
  return `In corrections: ${first} ${more} in print.`;
}

function spokenDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes === 0) return 'less than a minute';
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  const parts = [hours === 0 ? '' : count(hours, 'hour'), rest === 0 ? '' : count(rest, 'minute')];
  return list(parts.filter((part) => part !== ''));
}
