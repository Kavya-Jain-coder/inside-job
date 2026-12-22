import { plain } from './html.ts';
import type { PageParts } from './page.ts';
import { count, duration, figure, list } from './phrases.ts';
import { bestBreakIns, corrections, decisions, placeOf, renovations, shiftNotes, weather } from './words.ts';

const MOST_DECISIONS = 3;
const MOST_IN_A_LINE = 3;

/** The paper in under 15 lines, for Slack or Discord. */
export function morningMarkdown(parts: PageParts): string {
  const { facts, copy, clock, auditCommand, sample } = parts;
  const { edition, shift, unattendedMs, bugs } = facts;
  const forecast = weather(facts);
  const title = [
    `The Morning After${edition.known ? `, No. ${safe(edition.value)}` : ''}`,
    shift.endedAt === null ? 'date not recorded' : clock.date(shift.endedAt),
    unattendedMs.known ? `the crew worked alone for ${duration(unattendedMs.value)}` : safe(unattendedMs.why),
  ];
  const lines = [
    `# ${title.join(' | ')}`,
    ...(sample === null ? [] : [`**${sample}**`]),
    `**${safe(copy.headline)}.** ${safe(copy.sentences.join(' '))}`,
    ...decisionLines(parts),
    `- **Police blotter:** ${blotterLine(parts)}`,
    `- **Renovations:** ${someOf(renovations(facts).map((job) => job.title), 'None merged')}`,
    `- **Corrections:** ${corrections(facts, copy, clock).map(safe).join(' ')}`,
    `- **Weather:** ${safe(`${forecast.outlook}. ${forecast.gate} ${forecast.issues}`)}`,
    `- **Shift notes:** ${shiftNotes(facts, clock).map(({ name, value }) => safe(`${name}: ${value.replace(/\.$/, '')}`)).join('; ')}.`,
    `- **Big numbers:** ${figure(bugs.planted)} planted, ${known(bugs.missedBefore)} missed before the night, ${known(bugs.missedNow)} missed now.`,
    `Check it: \`${auditCommand}\``,
  ];
  return `${lines.join('\n')}\n`;
}

function known(value: PageParts['facts']['bugs']['missedNow']): string {
  return value.known ? figure(value.value) : 'an unknown number';
}

function decisionLines({ facts }: PageParts): string[] {
  const waiting = decisions(facts);
  if (waiting.length === 0) return ['- **Needs you:** Nothing. Drink your coffee.'];
  const more = waiting.length - MOST_DECISIONS;
  return [
    `- **Needs you:** ${count(waiting.length, 'decision')}${more > 0 ? `, the first ${MOST_DECISIONS} here and the rest in the paper` : ''}`,
    ...waiting.slice(0, MOST_DECISIONS).map(({ title, why, url, link }) => `  - **${safe(title)}** ${safe(why)} ${url ?? `${link}.`}`),
  ];
}

function blotterLine({ facts, clock }: PageParts): string {
  const entries = bestBreakIns(facts).map((hole) => {
    const time = hole.foundAt === null ? '' : `${clock.time(hole.foundAt)} `;
    return `${time}${placeOf(hole)}, ${hole.original} became ${hole.replacement}${hole.alarm === null ? ' (no alarm yet)' : ' (alarm fitted)'}`;
  });
  return someOf(entries, 'No break-ins');
}

function someOf(entries: readonly string[], none: string): string {
  if (entries.length === 0) return `${none}.`;
  const more = entries.length - MOST_IN_A_LINE;
  return `${entries.slice(0, MOST_IN_A_LINE).map(safe).join('; ')}${more > 0 ? `; and ${figure(more)} more in the paper` : ''}.`;
}

/** Text from outside cannot format the message, open a tag or call `@everyone`. */
function safe(text: string): string {
  return plain(text)
    .replace(/[\\`*_[\]~|]/g, String.raw`\$&`)
    .replace(/[<@]/g, '$&\u200B');
}

/** The spoken version, about 30 seconds long. It holds no code and no names from the target. */
export function bulletin({ facts, copy, clock, sample }: PageParts): string {
  const { shift, unattendedMs } = facts;
  const day = shift.endedAt === null ? 'today' : clock.date(shift.endedAt);
  const waiting = decisions(facts).length;
  const lines = [
    `Good morning. This is The Morning After for ${day}.`,
    ...(sample === null ? [] : ['This is a sample with made-up events.']),
    ...(unattendedMs.known ? [`The crew worked alone for ${spokenDuration(unattendedMs.value)}.`] : []),
    bugsSpoken(facts),
    mergesSpoken(facts),
    waiting === 0 ? 'Nothing needs you.' : `${count(waiting, 'decision needs you', 'decisions need you')}.`,
    correctionsSpoken(corrections(facts, copy, clock)),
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
  return `${count(merged, 'pull request')} merged, with ${count(fixes, 'SonarQube fix', 'SonarQube fixes')} among them.`;
}

function correctionsSpoken([first = '', ...others]: readonly string[]): string {
  const more = count(others.length, 'more correction is', 'more corrections are');
  return `In corrections: ${first}${others.length === 0 ? '' : ` ${more} in print.`}`;
}

function spokenDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes === 0) return 'less than a minute';
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  const parts = [hours === 0 ? '' : count(hours, 'hour'), rest === 0 ? '' : count(rest, 'minute')];
  return list(parts.filter((part) => part !== ''));
}
