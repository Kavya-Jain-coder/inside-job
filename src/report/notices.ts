import { sayChange } from '../burglar/words.ts';
import { decisions } from './decisions.ts';
import type { Hole } from './facts.ts';
import { plain } from './html.ts';
import type { PageParts } from './page.ts';
import { clip, count, duration, figure, list } from './phrases.ts';
import {
  bestBreakIns,
  branchNote,
  corrections,
  laterLookNote,
  noFixes,
  placeOf,
  quietBlotter,
  renovations,
  sentBackLines,
  sentBackSpoken,
  shiftNotes,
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

/** The paper in under 15 lines, for Slack or Discord. It names fewer decisions when three would make it too long. */
export function morningMarkdown(parts: PageParts): string {
  let shown = MOST_DECISIONS;
  let text = notice(parts, shown);
  while (text.length > LONGEST_NOTICE && shown > 1) {
    shown -= 1;
    text = notice(parts, shown);
  }
  return text;
}

function notice(parts: PageParts, shown: number): string {
  const { facts, copy, clock, auditCommand, sample } = parts;
  const { edition, shift, unattendedMs, bugs } = facts;
  const { outlook, gate, issues } = weather(facts);
  const forecast = `${outlook}. ${gate} ${issues}`;
  const notes = [laterLookNote(facts, clock), branchNote(facts)].filter((note) => note !== null);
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
    ...decisionLines(parts, shown),
    `- **Police blotter:** ${blotterLine(parts)}`,
    `- **Renovations:** ${someOf(renovations(facts).map((job) => job.title), noFixes(facts))}`,
    `- **Corrections:** ${correctionLine(parts)}`,
    `- **Weather:** ${safe(forecast)}`,
    `- **Shift notes:** ${notesLine(parts)}.`,
    `- **Big numbers:** ${figure(bugs.planted)} planted, ${known(bugs.missedBefore)} missed before the night, ${known(bugs.missedNow)} missed now.${afterNumbers}`,
    `Check it: \`${auditCommand}\``,
  ];
  return `${lines.join('\n')}\n`;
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
    ...waiting.slice(0, shown).map(({ title, why, url, link, since }) => {
      const where = url ?? `${link}.`;
      return `  - **${safe(title)}** ${waitingSince({ since }, clock)}${safe(why)} ${where}`;
    }),
  ];
}

function correctionLine({ facts, copy, clock }: PageParts): string {
  const wrong = corrections(facts, copy, clock);
  const more = wrong.length - MOST_CORRECTIONS;
  const shown = wrong.slice(0, MOST_CORRECTIONS).map(safe).join(' ');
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

function stateOf({ alarm, caughtByNow }: Hole): string {
  if (alarm !== null) return 'alarm fitted';
  return caughtByNow === null ? 'no alarm yet' : 'caught by now';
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
    .replaceAll(/[<@]/g, '$&\u200B');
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
    waiting === 0 ? 'Nothing needs you.' : `${count(waiting, 'decision needs you', 'decisions need you')}.`,
    correctionsSpoken(facts, corrections(facts, copy, clock)),
    `The weather at SonarQube: ${weather(facts).outlook.toLowerCase()}.`,
    `The details are in the paper. ${waiting === 0 ? 'Drink your coffee.' : 'Have a coffee first.'}`,
  ];
  return `${lines.join('\n')}\n`;
}

function bugsSpoken({ bugs }: PageParts['facts']): string {
  const { planted, missedBefore, missedNow } = bugs;
  if (!missedBefore.known || !missedNow.known) return 'It planted no bugs, so there is no news about your tests.';
  return (
    `It planted ${count(planted, 'small bug')}. ` +
    `Your tests missed ${figure(missedBefore.value)} before the night, and miss ${figure(missedNow.value)} now.`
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
