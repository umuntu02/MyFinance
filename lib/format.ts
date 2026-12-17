import type { Language } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Single formatting module for money, numbers, percentages and dates.
//
// Everything is driven by the user's language + currency (UserPrefs): one
// format per (locale, currency) — e.g. 41 691,00 € in French, €41,691.00 in
// English. Amounts always keep their minor units (cents) as defined by the
// currency itself (2 for EUR/USD, 0 for JPY/RWF/BIF…). Intl formatters are
// expensive to build, so each one is created once and cached.
//
// Components use the `useFormat()` hook (hooks/use-format.ts); non-React code
// (PDF export) calls `createFormatter(language, currency)` directly.
// ─────────────────────────────────────────────────────────────────────────────

// BCP-47 locales per app language. Arrays fall back in order when the runtime
// lacks data for the first one (Kirundi → French as used in Burundi).
const LOCALES: Record<Language, string[]> = {
  en: ["en-US"],
  fr: ["fr-FR"],
  es: ["es-ES"],
  it: ["it-IT"],
  zh: ["zh-CN"],
  ja: ["ja-JP"],
  hi: ["hi-IN"],
  sw: ["sw-KE", "sw"],
  ki: ["rn-BI", "fr-BI", "fr"],
};

export function localesFor(language: string): string[] {
  return LOCALES[language as Language] ?? LOCALES.en;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function numberFormat(language: string, key: string, options: Intl.NumberFormatOptions) {
  const cacheKey = `${language}|${key}`;
  let f = numberFormats.get(cacheKey);
  if (!f) {
    f = new Intl.NumberFormat(localesFor(language), options);
    numberFormats.set(cacheKey, f);
  }
  return f;
}

function dateFormat(language: string, key: string, options: Intl.DateTimeFormatOptions) {
  const cacheKey = `${language}|${key}`;
  let f = dateFormats.get(cacheKey);
  if (!f) {
    // timeZone UTC: our dates are calendar days ("YYYY-MM-DD"), built as UTC
    // midnight below, so no timezone can shift them to the previous day.
    f = new Intl.DateTimeFormat(localesFor(language), { ...options, timeZone: "UTC" });
    dateFormats.set(cacheKey, f);
  }
  return f;
}

// Unknown/invalid currency codes would make Intl throw: fall back to plain
// number formatting followed by the code, so a bad stored value never crashes.
function safeCurrency(language: string, currency: string, key: string, options: Intl.NumberFormatOptions) {
  try {
    return numberFormat(language, `${key}|${currency}`, { ...options, style: "currency", currency });
  } catch {
    return null;
  }
}

// "YYYY-MM-DD" | "YYYY-MM" | "YYYY" → UTC Date (day/month default to 1).
function parseCalendarDate(value: string): Date | null {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), m[2] ? Number(m[2]) - 1 : 0, m[3] ? Number(m[3]) : 1));
  return Number.isNaN(d.getTime()) ? null : d;
}

export type Formatter = {
  language: string;
  currency: string;
  /** 41 691,00 € — full amount, cents included. */
  money: (amount: number) => string;
  /** −41 691,00 € / +41 691,00 € — explicit sign. */
  signedMoney: (amount: number, sign: "+" | "-") => string;
  /** 42 k€ — compact, for chart axes. */
  moneyCompact: (amount: number) => string;
  /** 1 234,5 — plain number. */
  number: (value: number, maximumFractionDigits?: number) => string;
  /** 98,4 % — input in percent units (98.4, not 0.984). */
  percent: (value: number, fractionDigits?: number) => string;
  /** 16 déc. 2026 */
  date: (isoDate: string) => string;
  /** 16 déc. */
  dateShort: (isoDate: string) => string;
  /** déc. 2026 — from "YYYY-MM" (or a full date). */
  month: (yearMonth: string) => string;
  /** déc. — short month only. */
  monthShort: (yearMonth: string) => string;
  /** 2026 — from "YYYY" (keeps non-date labels untouched). */
  period: (key: string) => string;
};

export function createFormatter(language: string, currency: string): Formatter {
  const full = safeCurrency(language, currency, "full", {});
  const compact = safeCurrency(language, currency, "compact", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const fallbackNumber = numberFormat(language, "n2", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const money = (amount: number) =>
    full ? full.format(amount) : `${fallbackNumber.format(amount)} ${currency}`;

  const date = (iso: string, key: string, options: Intl.DateTimeFormatOptions) => {
    const d = parseCalendarDate(iso);
    return d ? dateFormat(language, key, options).format(d) : iso;
  };

  return {
    language,
    currency,
    money,
    signedMoney: (amount, sign) => `${sign === "-" ? "−" : "+"}${money(Math.abs(amount))}`,
    moneyCompact: (amount) =>
      compact
        ? compact.format(amount)
        : `${numberFormat(language, "compact", { notation: "compact", maximumFractionDigits: 1 }).format(amount)} ${currency}`,
    number: (value, maximumFractionDigits = 2) =>
      numberFormat(language, `n-max${maximumFractionDigits}`, { maximumFractionDigits }).format(value),
    percent: (value, fractionDigits = 1) =>
      numberFormat(language, `pct${fractionDigits}`, {
        style: "percent",
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      }).format(value / 100),
    date: (iso) => date(iso, "date", { day: "numeric", month: "short", year: "numeric" }),
    dateShort: (iso) => date(iso, "dateShort", { day: "numeric", month: "short" }),
    month: (ym) => date(ym, "month", { month: "short", year: "numeric" }),
    monthShort: (ym) => date(ym, "monthShort", { month: "short" }),
    period: (key) => (/^\d{4}-\d{2}/.test(key) ? date(key, "month", { month: "short", year: "numeric" }) : key),
  };
}

// jsPDF's built-in Helvetica only draws the WinAnsi charset (Latin-1 + €).
// Normalise Intl's no-break spaces and minus sign, and fall back to
// "1 234,56 INR" when the currency symbol itself cannot be drawn (₹, ₵, ₦…).
const WIN_ANSI_EXTRA = new Set(["€"]);

export function toPdfText(text: string): string {
  return text.replace(/[  ]/g, " ").replace(/−/g, "-");
}

function pdfDrawable(text: string): boolean {
  return [...text].every((c) => c.charCodeAt(0) <= 0xff || WIN_ANSI_EXTRA.has(c));
}

export function pdfMoney(fmt: Formatter, amount: number): string {
  const text = toPdfText(fmt.money(amount));
  if (pdfDrawable(text)) return text;
  const digits = new Intl.NumberFormat(localesFor(fmt.language), {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${toPdfText(digits)} ${fmt.currency}`;
}
