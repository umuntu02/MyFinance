// Calendar-day helpers on "YYYY-MM-DD" strings (UTC, no time of day), shared
// by the recurring-payment detection and the forecast.

const DAY = 86_400_000;

const parse = (d: string) => Date.parse(`${d}T00:00:00Z`);
const format = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return format(parse(date) + days * DAY);
}

/** Whole days from `a` to `b` (negative when b is before a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((parse(b) - parse(a)) / DAY);
}

/** Same day of the next month, clamped to its length (31 Jan → 28/29 Feb). */
export function addMonth(date: string, day?: number): string {
  const [y, m] = date.split("-").map(Number);
  const wanted = day ?? Number(date.slice(8, 10));
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(wanted, last)).padStart(2, "0")}`;
}

/** Last day of the month of `date`. */
export function endOfMonth(date: string): string {
  const [y, m] = date.split("-").map(Number);
  return format(Date.UTC(y, m, 0));
}

/**
 * Today in Paris (Europe/Paris, summer time included), as "YYYY-MM-DD",
 * wherever the code runs. Used where a rule is tied to the French calendar:
 * hidden forecast items come back on the 1st of their month in Paris.
 */
export function parisToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Today in the user's local calendar, as "YYYY-MM-DD". */
export function localToday(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
