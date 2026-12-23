import type { JobFacts, JobOutcome, NightFacts } from './facts.ts';
import { html, plain } from './html.ts';
import type { Html } from './html.ts';
import { capital, count, duration, figure, list, listSome } from './phrases.ts';
import type { Clock } from './phrases.ts';

export const OUTCOME_NAMES: Readonly<Record<JobOutcome, string>> = {
  merged: 'merged',
  'needs-human': 'left to you',
  harmless: 'called harmless',
  caught: 'already caught',
  moot: 'no longer needed',
  unfinished: 'not finished',
};

const MINUTE = 60_000;
const TICK_MINUTES = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360];
const MOST_TICKS = 9;

const ROW_HEIGHT = 16;
const MOST_ROWS = 3;
/** Widest a mark's label gets on a phone, as a share of the strip. */
const LABEL_SHARE = 24;
const BAR_HEIGHT = 44;
/** Narrow jobs stay visible. */
const SMALLEST_SHARE = 0.5;
/** With more jobs than this, the gaps between the bars get thinner, or a phone would show little else. */
const CROWD = 30;
/** The most clock times that the text alternative reads out in one go. */
const MOST_TIMES = 8;

type Span = Readonly<{ start: number; end: number }>;
type Mark = Readonly<{ at: string; name: string }>;
type PlacedMark = Mark & Readonly<{ x: number; row: number }>;

/**
 * The night as one strip. Positions are shares of the width and the text keeps
 * its size, so the strip can be read on a phone. Undefined when the ledger
 * does not say when the shift began.
 */
export function nightStrip(facts: NightFacts, clock: Clock): Html | undefined {
  const { startedAt, endedAt } = facts.shift;
  if (startedAt === null || endedAt === null) return undefined;
  const start = Date.parse(startedAt);
  const span = { start, end: Math.max(Date.parse(endedAt), start + MINUTE) };
  const marks = placeMarks(marksOf(facts), span);
  const top = ROW_HEIGHT * (1 + Math.max(0, ...marks.map((mark) => mark.row)));
  const bottom = top + BAR_HEIGHT;

  return html`<svg class="strip${facts.jobs.length > CROWD ? ' crowded' : ''}" width="100%" height="${bottom + 24}" role="img" aria-labelledby="strip-title strip-words">
<title id="strip-title">The night from ${clock.time(startedAt)} to ${clock.time(endedAt)}</title>
<desc id="strip-words">${stripWords(facts, clock)}</desc>
${facts.jobs.map((job) => bar(job, span, top, clock))}${[...facts.waits, ...facts.rests].map((wait) => {
  // On top of the bars, because a job that waits is not at work.
  const place = placeOn(span, wait.at, wait.endedAt);
  return html`<rect class="wait" x="${place.x}" y="${top}" width="${place.width}" height="${BAR_HEIGHT}"/>
`;
})}<line class="axis" x1="0" x2="100%" y1="${bottom}" y2="${bottom}"/>
${ticks(span, clock).map(
  (at) => html`<line class="axis" x1="${share(span, at)}" x2="${share(span, at)}" y1="${bottom}" y2="${bottom + 5}"/>
<text class="hour" x="${share(span, at)}" y="${bottom + 19}">${clock.time(at)}</text>
`,
)}${marks.map((mark) => markLine(mark, bottom, clock))}</svg>`;
}

export type OutcomeCount = Readonly<{ outcome: JobOutcome; jobs: number }>;

/** The outcomes of the night, without those that no job had. */
export function outcomeCounts({ jobs }: NightFacts): OutcomeCount[] {
  return (Object.keys(OUTCOME_NAMES) as JobOutcome[])
    .map((outcome) => ({ outcome, jobs: jobs.filter((job) => job.outcome === outcome).length }))
    .filter((entry) => entry.jobs > 0);
}

/** What the strip shows, summed up in words. */
export function stripWords(facts: NightFacts, clock: Clock): string {
  const times = (entries: ReadonlyArray<Readonly<{ at: string }>>): string =>
    listSome(entries.map(({ at }) => clock.time(at)), MOST_TIMES);
  const outcomes = outcomeCounts(facts).map(({ outcome, jobs }) => `${figure(jobs)} ${OUTCOME_NAMES[outcome]}`);
  const left = facts.jobs.filter((job) => job.outcome === 'needs-human').map((job) => ({ at: job.startedAt }));
  const marks = [...Map.groupBy(marksOf(facts), (mark) => mark.name)].map(
    ([name, same]) => `${capital(name)} at ${times(same)}.`,
  );
  const waits = [...Map.groupBy(facts.waits, (wait) => wait.why)].map(([why, same]) => {
    const ms = same.reduce((sum, wait) => sum + wait.ms, 0);
    return `${count(same.length, 'wait')} (${plain(why)}), ${duration(ms)} in all, at ${times(same)}.`;
  });
  return [
    outcomes.length === 0 ? 'No job ran.' : `${count(facts.jobs.length, 'job')} ran: ${list(outcomes)}.`,
    ...(left.length === 0 ? [] : [`Those left to you began at ${times(left)}.`]),
    ...marks,
    ...waits,
    ...(facts.rests.length === 0 ? [] : [`${count(facts.rests.length, 'rest')} after failed jobs, at ${times(facts.rests)}.`]),
  ].join(' ');
}

/** A drill is marked when the crew was killed. Nobody saw a crash happen, so it is marked when the crew was back. */
function marksOf(facts: NightFacts): Mark[] {
  const crashes = facts.restarts.filter((restart) => restart.cause !== 'drill');
  return [
    ...facts.drills.map((at) => ({ at, name: 'drill' })),
    ...crashes.map(({ at, cause }) => ({ at, name: cause === 'crash' ? 'crash' : 'restart' })),
  ].toSorted((a, b) => a.at.localeCompare(b.at));
}

/** Puts labels that would touch on different rows. When the rows are full, the mark keeps its line and loses its label. */
function placeMarks(marks: readonly Mark[], span: Span): PlacedMark[] {
  const rowEnds: number[] = Array.from({ length: MOST_ROWS }, () => -Infinity);
  return marks.map((mark) => {
    const x = percent(span, Date.parse(mark.at));
    const labelStart = isLate(x) ? x - LABEL_SHARE : x;
    const row = rowEnds.findIndex((end) => end <= labelStart);
    if (row >= 0) rowEnds[row] = labelStart + LABEL_SHARE;
    return { ...mark, x, row };
  });
}

/** The label of a mark near the right edge goes to its left. */
function isLate(x: number): boolean {
  return x > 100 - LABEL_SHARE;
}

function markLine({ at, name, x, row }: PlacedMark, bottom: number, clock: Clock): Html {
  const y = ROW_HEIGHT * Math.max(0, row);
  const side = isLate(x) ? html` class="late" dx="-4"` : html` dx="4"`;
  const label = html`<text x="${inPercent(x)}" y="${y + 11}"${side}>${clock.time(at)} ${name}</text>
`;
  return html`<line class="mark" x1="${inPercent(x)}" x2="${inPercent(x)}" y1="${y}" y2="${bottom}"/>
${row < 0 ? null : label}`;
}

/** A job left to a human also gets a lower bar, so the strip can be read without its colours. */
function bar(job: JobFacts, span: Span, top: number, clock: Clock): Html {
  const { x, width } = placeOn(span, job.startedAt, job.endedAt);
  const height = job.outcome === 'needs-human' ? BAR_HEIGHT / 2 : BAR_HEIGHT - 8;
  return html`<rect class="${job.outcome}" x="${x}" y="${top + BAR_HEIGHT - height}" width="${width}" height="${height}"><title>${clock.time(job.startedAt)} ${job.title}: ${OUTCOME_NAMES[job.outcome]}</title></rect>
`;
}

function placeOn(span: Span, from: string, to: string): Readonly<{ x: string; width: string }> {
  const x = percent(span, Date.parse(from));
  const width = Math.max(SMALLEST_SHARE, percent(span, Date.parse(to)) - x);
  return { x: inPercent(Math.min(x, 100 - width)), width: inPercent(width) };
}

function percent({ start, end }: Span, at: number): number {
  return Math.min(100, Math.max(0, ((at - start) / (end - start)) * 100));
}

function share(span: Span, at: number): string {
  return inPercent(percent(span, at));
}

function inPercent(value: number): string {
  return `${Number(value.toFixed(2))}%`;
}

/** Round clock times, at most nine of them. */
function ticks(span: Span, clock: Clock): number[] {
  const minutes = (span.end - span.start) / MINUTE;
  const step = TICK_MINUTES.find((size) => minutes / size < MOST_TICKS) ?? 360;
  const firstMinute = Math.ceil(span.start / MINUTE) * MINUTE;
  const first = firstMinute + ((step - (clock.minuteOfDay(firstMinute) % step)) % step) * MINUTE;
  const length = Math.max(0, Math.floor((span.end - first) / (step * MINUTE)) + 1);
  return Array.from({ length }, (_, index) => first + index * step * MINUTE);
}
