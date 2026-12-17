import { labelHasKeyword, normalizeLabel, signatureFor } from "@/lib/categorize";
import { addDays, daysBetween, endOfMonth } from "@/lib/dates";
import type { Expense, Income, Occurrence, Recurring } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Scheduled payments (phase 5). Pure functions, no I/O.
//
// A confirmed recurring series (rent, subscription, salary) has one
// OCCURRENCE per period: "YYYY-MM" for a monthly series, the due date for a
// weekly one. The database keeps (series, period) unique, so creating them is
// idempotent. Occurrences are created for the current month only, from the
// series' anchor (lastDate) on: never retroactively, never ahead. A due
// occurrence whose date is past is LATE; it stays until paid or cancelled and
// does not block the next one.
//
// Matching: an imported operation settles an occurrence when its label holds
// one of the series' keywords, its date is within MATCH_DAYS of the due date
// and its amount is close (any amount for a variable series). Only a pair
// that is unique on both sides is linked automatically; anything else (an
// amount far off, several Apple payments the same day) is proposed to the
// user.
// ─────────────────────────────────────────────────────────────────────────────

export const MATCH_DAYS = 5;
const AMOUNT_TOLERANCE = 0.1;

const pad = (n: number) => String(n).padStart(2, "0");
const lastDayOf = (ym: string) => Number(endOfMonth(`${ym}-01`).slice(8, 10));

/** The series' usual day of the month. */
export function usualDay(r: Pick<Recurring, "dayOfMonth" | "lastDate">): number {
  return r.dayOfMonth ?? Number(r.lastDate.slice(8, 10));
}

/** Date in month `ym` for that day, clamped to the month's length (31 → 28 Feb). */
export function dateInMonth(ym: string, day: number): string {
  return `${ym}-${pad(Math.min(Math.max(1, day), lastDayOf(ym)))}`;
}

export function nextMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
}

export function periodOf(r: Pick<Recurring, "frequency">, dueDate: string): string {
  return r.frequency === "weekly" ? dueDate : dueDate.slice(0, 7);
}

/** Expected on that date: confirmed, not paused, not ended. */
export function isActiveOn(r: Recurring, date: string): boolean {
  return r.status === "confirmed" && !r.paused && (!r.endDate || date <= r.endDate);
}

export type PlannedOccurrence = { period: string; dueDate: string; amount: number };

/**
 * Occurrences the series should have in today's month: from its anchor on,
 * while active. Monthly: at most one. Creating them is idempotent (unique
 * period), so this can run on every load.
 */
export function plannedOccurrences(r: Recurring, today: string): PlannedOccurrence[] {
  if (r.status !== "confirmed" || r.paused) return [];
  const month = today.slice(0, 7);
  const out: PlannedOccurrence[] = [];
  if (r.frequency === "monthly") {
    const due = dateInMonth(month, usualDay(r));
    if (due >= r.lastDate && isActiveOn(r, due)) out.push({ period: month, dueDate: due, amount: r.amount });
  } else {
    const first = `${month}-01`;
    const last = endOfMonth(today);
    let d = r.lastDate;
    if (d < first) d = addDays(d, Math.ceil(daysBetween(d, first) / 7) * 7);
    for (; d <= last; d = addDays(d, 7)) {
      if (isActiveOn(r, d)) out.push({ period: d, dueDate: d, amount: r.amount });
    }
  }
  return out;
}

/**
 * Next expected date strictly after `today` (for display), or null when
 * stopped. `handled`: the last occurrence already paid or cancelled, whose
 * month is not expected again.
 */
export function nextDueDate(r: Recurring, today: string, handled?: string): string | null {
  if (r.status !== "confirmed") return null;
  let d: string;
  if (r.frequency === "monthly") {
    let ym = today.slice(0, 7);
    d = dateInMonth(ym, usualDay(r));
    while (d <= today || d < r.lastDate || (handled && d.slice(0, 7) <= handled.slice(0, 7))) {
      ym = nextMonth(ym);
      d = dateInMonth(ym, usualDay(r));
    }
  } else {
    d = r.lastDate;
    if (d <= today) d = addDays(d, (Math.floor(daysBetween(d, today) / 7) + 1) * 7);
  }
  return r.endDate && d > r.endDate ? null : d;
}

export function isLate(o: Pick<Occurrence, "status" | "dueDate">, today: string): boolean {
  return o.status === "due" && o.dueDate < today;
}

// ── Matching ──────────────────────────────────────────────────────────────────

/** "apple #2" → "apple": series created from the same name get a numbered signature. */
export function baseSignature(signature: string): string {
  return signature.replace(/\s+#\d+$/, "");
}

export function keywordsOf(r: Pick<Recurring, "keywords" | "signature">): string[] {
  return r.keywords.length ? r.keywords : [baseSignature(r.signature)];
}

export function amountClose(expected: number, actual: number): boolean {
  return Math.abs(actual - expected) <= Math.max(expected * AMOUNT_TOLERANCE, 0.5) + 1e-9;
}

export type Tx = { id: string; type: "income" | "expense"; date: string; label: string; amount: number };

export type Candidate = { txId: string; type: "income" | "expense"; date: string; label: string; amount: number; strong: boolean };
export type Suggestion = { occurrenceId: string; candidates: Candidate[] };
export type Link = { occurrenceId: string; txId: string; type: "income" | "expense"; date: string; amount: number };

/** Operations that may settle an occurrence: real ones, not internal transfers, not linked yet. */
export function matchableTxs(
  incomes: Income[],
  expenses: Expense[],
  occurrences: { expenseId?: string; incomeId?: string }[],
): Tx[] {
  const linked = new Set<string>();
  for (const o of occurrences) {
    if (o.expenseId) linked.add(o.expenseId);
    if (o.incomeId) linked.add(o.incomeId);
  }
  const out: Tx[] = [];
  for (const i of incomes) {
    if (!i.transferId && !linked.has(i.id)) out.push({ id: i.id, type: "income", date: i.date, label: i.source, amount: i.amount });
  }
  for (const e of expenses) {
    if (!e.transferId && e.status === "Paid" && !linked.has(e.id)) {
      out.push({ id: e.id, type: "expense", date: e.date, label: e.description, amount: e.amount });
    }
  }
  return out;
}

/** Waiting for an operation: due, or paid by bank by hand and not linked yet. */
export function awaitsOperation(o: Occurrence): boolean {
  if (o.expenseId || o.incomeId) return false;
  return o.status === "due" || (o.status === "paid" && o.method === "bank");
}

export function findMatches(input: {
  occurrences: Occurrence[];
  recurrings: Recurring[];
  txs: Tx[];
}): { auto: Link[]; ask: Suggestion[] } {
  const byId = new Map(input.recurrings.map((r) => [r.id, r]));
  const perOcc = new Map<string, Candidate[]>();
  const perTx = new Map<string, number>();

  for (const o of input.occurrences) {
    if (!awaitsOperation(o)) continue;
    const r = byId.get(o.recurringId);
    if (!r) continue;
    const keywords = keywordsOf(r);
    const expected = o.status === "paid" && o.paidAmount !== undefined ? o.paidAmount : o.amount;
    const list: Candidate[] = [];
    for (const tx of input.txs) {
      if (tx.type !== r.type || o.rejected.includes(tx.id)) continue;
      if (Math.abs(daysBetween(o.dueDate, tx.date)) > MATCH_DAYS) continue;
      if (!keywords.some((k) => labelHasKeyword(tx.label, k))) continue;
      list.push({ txId: tx.id, type: tx.type, date: tx.date, label: tx.label, amount: tx.amount, strong: r.variableAmount || amountClose(expected, tx.amount) });
      perTx.set(tx.id, (perTx.get(tx.id) ?? 0) + 1);
    }
    if (list.length) perOcc.set(o.id, list);
  }

  const auto: Link[] = [];
  const ask: Suggestion[] = [];
  for (const [occurrenceId, list] of perOcc) {
    const only = list.length === 1 ? list[0] : null;
    if (only && only.strong && perTx.get(only.txId) === 1) {
      auto.push({ occurrenceId, txId: only.txId, type: only.type, date: only.date, amount: only.amount });
    } else {
      const o = input.occurrences.find((x) => x.id === occurrenceId)!;
      ask.push({
        occurrenceId,
        candidates: [...list].sort(
          (a, b) => Number(b.strong) - Number(a.strong)
            || Math.abs(a.amount - o.amount) - Math.abs(b.amount - o.amount)
            || Math.abs(daysBetween(o.dueDate, a.date)) - Math.abs(daysBetween(o.dueDate, b.date)),
        ),
      });
    }
  }
  return { auto, ask };
}

// ── Conversion of the old "À payer - …" pending expenses ──────────────────────

// « À payer - », any case, composed or not, any dash.
const PREFIX = /^\s*(?:à|a\u0300?)\s+payer\s*[-–—:]\s*/i;
// Words that say what kind of charge it is, not who is paid: left out of the
// keywords looked for in bank labels ("Loyer Elsa" → "elsa").
const GENERIC = new Set(["loyer", "abonnement", "facture", "mensualite", "rent", "subscription", "paiement"]);

export function legacyName(description: string): string | null {
  if (!PREFIX.test(description)) return null;
  const name = description.replace(PREFIX, "").trim();
  return name || null;
}

export function defaultKeywords(name: string): string[] {
  const sig = signatureFor(name);
  if (!sig) return [normalizeLabel(name)].filter(Boolean);
  const kept = sig.split(" ").filter((w) => !GENERIC.has(w));
  return [kept.length ? kept.join(" ") : sig];
}

export type ConversionLine = {
  expenseId: string;
  name: string;
  date: string;
  amount: number;
  category: string;
  accountId?: string;
  /** An occurrence for this series and month already exists: nothing new is created. */
  existing?: boolean;
  action:
    | { kind: "new"; signature: string; keywords: string[]; day: number }
    | { kind: "attach"; recurringId: string; label: string }
    | { kind: "tontine"; tontineId: string; tontineName: string }
    | { kind: "skip"; reason: "noTontine" };
};

/** What the conversion would do, line by line. Pending expenses not named "À payer - …" are left alone. */
export function planConversion(input: {
  expenses: Expense[];
  recurrings: Recurring[];
  occurrences: Occurrence[];
  tontines: { id: string; name: string }[];
}): ConversionLine[] {
  const legacy = input.expenses
    .filter((e) => e.status === "Pending" && !e.transferId && legacyName(e.description))
    .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);

  const confirmed = input.recurrings.filter((r) => r.status === "confirmed" && r.type === "expense");
  const used = new Set<string>();
  const signatures = new Set(input.recurrings.filter((r) => r.type === "expense").map((r) => r.signature));
  const lines: ConversionLine[] = [];

  // Pass 1: tontines, and lines that match an existing series (closest amount first).
  const rest: { e: Expense; name: string }[] = [];
  for (const e of legacy) {
    const name = legacyName(e.description)!;
    const base = { expenseId: e.id, name, date: e.date, amount: e.amount, category: e.category, ...(e.accountId ? { accountId: e.accountId } : {}) };
    const norm = normalizeLabel(name).split(" ");
    if (norm.includes("tontine")) {
      const who = norm.filter((w) => w !== "tontine");
      const t = input.tontines.find((x) => {
        const tn = normalizeLabel(x.name).split(" ").filter((w) => w !== "tontine");
        return who.length > 0 && tn.length > 0 && (who.every((w) => tn.includes(w)) || tn.every((w) => who.includes(w)));
      });
      lines.push({ ...base, action: t ? { kind: "tontine", tontineId: t.id, tontineName: t.name } : { kind: "skip", reason: "noTontine" } });
      continue;
    }
    rest.push({ e, name });
  }

  const pending: typeof rest = [];
  for (const item of rest) {
    const matches = confirmed.filter((r) => !used.has(r.id) && keywordsOf(r).some((k) => labelHasKeyword(item.name, k)));
    const sameKeyword = rest.filter((x) => matches.some((r) => keywordsOf(r).some((k) => labelHasKeyword(x.name, k))));
    const close = matches.filter((r) => amountClose(r.amount, item.e.amount));
    // One series and one line for it: attach whatever the amount (Free 19,99 → 29,99).
    const pick = close.length
      ? close.sort((a, b) => Math.abs(a.amount - item.e.amount) - Math.abs(b.amount - item.e.amount))[0]
      : matches.length === 1 && sameKeyword.length === 1 ? matches[0] : null;
    if (pick) {
      used.add(pick.id);
      lines.push({
        expenseId: item.e.id, name: item.name, date: item.e.date, amount: item.e.amount, category: item.e.category,
        ...(item.e.accountId ? { accountId: item.e.accountId } : {}),
        ...(input.occurrences.some((o) => o.recurringId === pick.id && o.period === periodOf(pick, item.e.date)) ? { existing: true } : {}),
        action: { kind: "attach", recurringId: pick.id, label: pick.label },
      });
    } else {
      pending.push(item);
    }
  }

  // Pass 2: new series. Several lines of the same name (three Apple payments)
  // become separate series with numbered signatures.
  for (const { e, name } of pending) {
    const base = signatureFor(name) ?? (normalizeLabel(name) || "charge");
    let signature = base;
    for (let n = 2; signatures.has(signature); n++) signature = `${base} #${n}`;
    signatures.add(signature);
    lines.push({
      expenseId: e.id, name, date: e.date, amount: e.amount, category: e.category,
      ...(e.accountId ? { accountId: e.accountId } : {}),
      action: { kind: "new", signature, keywords: defaultKeywords(name), day: Number(e.date.slice(8, 10)) },
    });
  }

  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}
