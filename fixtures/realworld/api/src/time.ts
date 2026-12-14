/** Time as the rest of the code sees it: an injectable clock and the date formats of the contracts. */

/** Returns the current time in epoch milliseconds. Injected everywhere so tests can fix "now". */
export type Clock = () => number;

export const systemClock: Clock = () => Date.now();

const DAY_MS = 86_400_000;

/** `YYYY-MM-DD` of the UTC day containing `ms` (the `date` field of quote and shipping requests). */
export function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** RFC 3339 timestamp in UTC with second precision, e.g. `2026-12-14T09:30:00Z` (as in the export). */
export function isoDateTime(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

/** The date `days` business days (Monday to Friday) after `date` (`YYYY-MM-DD`). */
export function addBusinessDays(date: string, days: number): string {
  let ms = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(ms)) throw new RangeError(`not a date: ${date}`);
  for (let left = days; left > 0; ) {
    ms += DAY_MS;
    const weekday = new Date(ms).getUTCDay();
    if (weekday !== 0 && weekday !== 6) left--;
  }
  return isoDate(ms);
}
