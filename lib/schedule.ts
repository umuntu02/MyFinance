import { isBankLabel, labelHasKeyword, NOISE_WORDS, normalizeLabel, REFERENCE_WORDS, shortName, signatureFor } from "@/lib/categorize";
import { addDays, daysBetween, endOfMonth } from "@/lib/dates";
import { isMyRound, positionOf, roundDate } from "@/lib/tontine";
import type { Expense, Income, Occurrence, Recurring, Tontine } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Scheduled payments (phase 5). Pure functions, no I/O.
//
// A confirmed recurring series (rent, subscription, salary) has one
// OCCURRENCE per period: "YYYY-MM" for a monthly series, the due date for a
// weekly one. The database keeps (series, period) unique, so creating them is
// idempotent. Occurrences are created for the current month and the next one
// (the forecast's period), from the series' anchor (lastDate) on: never
// retroactively, never further ahead. A due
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

/** Last day shown by the forecast: the end of the month after today's. */
export function horizonOf(today: string): string {
  return endOfMonth(`${nextMonth(today.slice(0, 7))}-01`);
}

/**
 * Occurrences the series should have in today's month and the next one (the
 * forecast's period): from its anchor on, while active. Monthly: at most one
 * per month. Creating them is idempotent (unique period), so this can run on
 * every load.
 */
export function plannedOccurrences(r: Recurring, today: string): PlannedOccurrence[] {
  if (r.status !== "confirmed" || r.paused) return [];
  const month = today.slice(0, 7);
  const out: PlannedOccurrence[] = [];
  if (r.frequency === "monthly") {
    for (const ym of [month, nextMonth(month)]) {
      const due = dateInMonth(ym, usualDay(r));
      if (due >= r.lastDate && isActiveOn(r, due)) out.push({ period: ym, dueDate: due, amount: r.amount });
    }
  } else {
    const first = `${month}-01`;
    const last = horizonOf(today);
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

/** Name to show: a short one for a label written by the bank, the user's own name as typed. */
export function displayName(label: string): string {
  return isBankLabel(label) ? shortName(label) : label;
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
  // How many occurrences each operation fits well (keywords, date AND amount).
  const strongPerTx = new Map<string, number>();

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
      const strong = r.variableAmount || amountClose(expected, tx.amount);
      list.push({ txId: tx.id, type: tx.type, date: tx.date, label: tx.label, amount: tx.amount, strong });
      if (strong) strongPerTx.set(tx.id, (strongPerTx.get(tx.id) ?? 0) + 1);
    }
    if (list.length) perOcc.set(o.id, list);
  }

  // Linked automatically: the only operation that fits the occurrence well,
  // and that fits no other one (three Apple charges the same day are told
  // apart by their amounts). Anything else is asked.
  const auto: Link[] = [];
  const taken = new Set<string>();
  for (const [occurrenceId, list] of perOcc) {
    const strong = list.filter((c) => c.strong);
    const only = strong.length === 1 ? strong[0] : null;
    if (only && strongPerTx.get(only.txId) === 1) {
      auto.push({ occurrenceId, txId: only.txId, type: only.type, date: only.date, amount: only.amount });
      taken.add(only.txId);
      perOcc.delete(occurrenceId);
    }
  }
  const ask: Suggestion[] = [];
  for (const [occurrenceId, all] of perOcc) {
    const list = all.filter((c) => !taken.has(c.txId));
    if (list.length === 0) continue;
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
    | { kind: "attach"; recurringId: string; label: string; keywords: string[] }
    | { kind: "tontine"; tontineId: string; tontineName: string; round?: number; beneficiary?: string }
    | { kind: "skip"; reason: "noTontine" };
};

const cents = (n: number) => Math.round(n * 100);
const nameWords = (s: string) => normalizeLabel(s).split(" ").filter(Boolean);

/** Days between two days of the month, across the month end (30 and 2 are 3 days apart). */
function dayGap(a: string, b: string): number {
  const d = Math.abs(Number(a.slice(8, 10)) - Number(b.slice(8, 10)));
  return Math.min(d, 31 - d);
}

/**
 * The tontine round a line stands for: an unpaid round of someone else, of
 * the same amount, within MATCH_DAYS, whose beneficiary or tontine is named
 * in the line ("Tontine Yannick" → round of Yannick in « Tontine »). A line
 * that only says "tontine" takes the round when it is the only one that fits.
 */
export function tontineRoundFor(
  name: string, date: string, amount: number, tontines: Tontine[],
): { tontine: Tontine; round?: number; beneficiary?: string } | null {
  const said = new Set(nameWords(name));
  const names = (s: string) => {
    const w = nameWords(s).filter((x) => x !== "tontine");
    return w.length > 0 && w.every((x) => said.has(x));
  };
  const fits: { tontine: Tontine; round: number; beneficiary: string; named: boolean }[] = [];
  for (const t of tontines) {
    const n = t.participants.length;
    if (n < 2 || cents(t.contribution) !== cents(amount)) continue;
    const paid = new Set(t.paidRounds);
    for (let round = 1; round <= (t.repeat ? 5000 : n); round++) {
      const d = roundDate(t, round);
      if (daysBetween(date, d) > MATCH_DAYS) break;
      if (Math.abs(daysBetween(date, d)) > MATCH_DAYS || isMyRound(t, round) || paid.has(round)) continue;
      const beneficiary = t.participants[positionOf(t, round) - 1];
      fits.push({ tontine: t, round, beneficiary, named: names(beneficiary) || names(t.name) });
    }
  }
  const named = fits.filter((f) => f.named);
  const pick = named.length === 1 ? named[0] : named.length === 0 && fits.length === 1 && said.has("tontine") ? fits[0] : null;
  if (pick) return { tontine: pick.tontine, round: pick.round, beneficiary: pick.beneficiary };
  // No round fits: the tontine named after the line, if any.
  const t = said.has("tontine") ? tontines.find((x) => names(x.name)) : undefined;
  return t ? { tontine: t } : null;
}

// Words left out of the keywords proposed from bank labels: how the payment
// was made, dates, references. "inst" (instant transfer) is kept: it tells a
// rent transfer from a Wero one.
const KEEP = new Set(["inst"]);
const MAX_PROPOSALS = 3;

/** The words of a bank label worth looking for: "AMZ DIGITAL FR 04/10" → "amz digital". */
export function labelKeyword(label: string): string | null {
  const seen = new Set<string>();
  for (const w of nameWords(label)) {
    if (w.length < 2 || /\d/.test(w) || REFERENCE_WORDS.has(w) || (NOISE_WORDS.has(w) && !KEEP.has(w))) continue;
    seen.add(w);
  }
  return seen.size ? [...seen].slice(0, 4).join(" ") : null;
}

/**
 * Keywords proposed for a line, from the real past payments that look like
 * it: a word of its name in the label, a close amount and the same day of the
 * month (±MATCH_DAYS), never a Wero transfer. One keyword per way the bank
 * wrote it, most recent first. None found: the line's own name.
 */
export function proposeKeywords(name: string, date: string, amount: number, history: Expense[]): string[] {
  const wanted = nameWords(name).filter((w) => w.length >= 2 && !GENERIC.has(w) && !NOISE_WORDS.has(w));
  const found: string[] = [];
  const past = history
    .filter((e) => e.status === "Paid" && !e.transferId && e.date < date)
    .sort((a, b) => b.date.localeCompare(a.date));
  for (const e of past) {
    const label = nameWords(e.description);
    if (label.includes("wero") || !wanted.some((w) => label.includes(w))) continue;
    if (!amountClose(amount, e.amount) || dayGap(e.date, date) > MATCH_DAYS) continue;
    const k = labelKeyword(e.description);
    if (k && !found.includes(k)) found.push(k);
    if (found.length === MAX_PROPOSALS) break;
  }
  return found.length ? found : defaultKeywords(name);
}

/** What the conversion would do, line by line. Pending expenses not named "À payer - …" are left alone. */
export function planConversion(input: {
  expenses: Expense[];
  recurrings: Recurring[];
  occurrences: Occurrence[];
  tontines: Tontine[];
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
    const t = tontineRoundFor(name, e.date, e.amount, input.tontines);
    if (t) {
      lines.push({
        ...base,
        action: {
          kind: "tontine", tontineId: t.tontine.id, tontineName: t.tontine.name,
          ...(t.round ? { round: t.round, beneficiary: t.beneficiary } : {}),
        },
      });
      continue;
    }
    if (nameWords(name).includes("tontine")) {
      lines.push({ ...base, action: { kind: "skip", reason: "noTontine" } });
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
        action: { kind: "attach", recurringId: pick.id, label: pick.label, keywords: keywordsOf(pick) },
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
      action: { kind: "new", signature, keywords: proposeKeywords(name, e.date, e.amount, input.expenses), day: Number(e.date.slice(8, 10)) },
    });
  }

  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name));
}
