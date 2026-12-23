import type { PullRequest } from './facts.ts';

const MINUTE = 60_000;

export function figure(value: number): string {
  return value.toLocaleString('en-US');
}

/** `1 bug`, `1,998 bugs`. */
export function count(value: number, one: string, many = `${one}s`): string {
  return `${figure(value)} ${value === 1 ? one : many}`;
}

/** `once`, `3 times`. */
export function times(value: number): string {
  return value === 1 ? 'once' : `${figure(value)} times`;
}

export function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

/** `7 h 42 min`, `12 min`, `under a minute`. */
export function duration(ms: number): string {
  if (ms < MINUTE) return 'under a minute';
  const minutes = Math.floor(ms / MINUTE);
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** `a`, `a and b`, `a, b and c`. */
export function list(parts: readonly string[]): string {
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

/** What is on the branch of a night, one for each job: `14 alarms and 2 repairs`. */
export function alarmsAndRepairs({ alarms, repairs }: Readonly<{ alarms: number; repairs: number }>): string {
  return list([...(alarms === 0 ? [] : [count(alarms, 'alarm')]), ...(repairs === 0 ? [] : [count(repairs, 'repair')])]);
}

/** The first few parts, and how many were left out. */
export function listSome(parts: readonly string[], most: number): string {
  const left = parts.length - most;
  return left <= 0 ? list(parts) : list([...parts.slice(0, most), `${figure(left)} more`]);
}

/** Ends the text with a full stop, unless it has an end of its own or was cut. */
export function sentence(text: string): string {
  return /[.!?\u2026]$/.test(text) ? text : `${text}.`;
}

export function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Cuts text that would take over the page. A planted bug can be a whole condition, and a reason a whole error. */
export function clip(text: string, longest: number): string {
  const characters = [...text.replaceAll(/\s+/g, ' ').trim()];
  return characters.length <= longest ? characters.join('') : `${characters.slice(0, longest - 1).join('').trimEnd()}\u2026`;
}

export function pullRequestName({ number }: PullRequest): string {
  return number === null ? 'the pull request' : `pull request #${number}`;
}

/** Only an https address becomes a link, whatever the ledger holds. */
export function webAddress(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || !URL.canParse(url)) return null;
  const { protocol, href } = new URL(url);
  return protocol === 'https:' ? href : null;
}

export type Clock = Readonly<{
  /** `01:12` */
  time(when: string | number): string;
  /** `Wednesday 23 December 2026` */
  date(when: string | number): string;
  /** Minutes since local midnight. */
  minuteOfDay(when: string | number): number;
}>;

/** Reads times in one time zone, the computer's own unless another is given. */
export function createClock(timeZone?: string): Clock {
  const zone = timeZone === undefined ? {} : { timeZone };
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...zone });
  const calendar = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...zone,
  });
  const partsOf = (format: Intl.DateTimeFormat, when: string | number): Record<string, string> =>
    Object.fromEntries(format.formatToParts(new Date(when)).map(({ type, value }) => [type, value]));

  const time = (when: string | number): string => {
    const { hour, minute } = partsOf(clock, when);
    return `${hour}:${minute}`;
  };
  return {
    time,
    // Joined here, because the commas between the parts differ from one ICU version to the next.
    date(when) {
      const { weekday, day, month, year } = partsOf(calendar, when);
      return `${weekday} ${day} ${month} ${year}`;
    },
    minuteOfDay(when) {
      const [hour = 0, minute = 0] = time(when).split(':').map(Number);
      return hour * 60 + minute;
    },
  };
}
