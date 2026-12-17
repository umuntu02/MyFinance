import { addDays, addMonth } from "@/lib/dates";
import type { ForecastItem } from "@/lib/forecast";
import type { Tontine } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Rotating tontine (phase 4). Round k (1-based) happens k−1 periods after the
// start date; every participant pays the contribution, and participant k (in
// turn order) receives the pot = contribution × number of participants.
// Pure functions: schedule, amounts paid / left to pay, and the movements the
// forecast must count.
// ─────────────────────────────────────────────────────────────────────────────

export type TontineRound = {
  round: number;
  date: string;
  recipient: string;
  isMine: boolean;
  paid: boolean;
};

export function roundDate(t: Pick<Tontine, "startDate" | "frequency">, round: number): string {
  if (t.frequency === "weekly") return addDays(t.startDate, 7 * (round - 1));
  const anchor = Number(t.startDate.slice(8, 10));
  let d = t.startDate;
  for (let i = 1; i < round; i++) d = addMonth(d, anchor);
  return d;
}

export function schedule(t: Tontine): TontineRound[] {
  const paid = new Set(t.paidRounds);
  return t.participants.map((recipient, i) => ({
    round: i + 1,
    date: roundDate(t, i + 1),
    recipient,
    isMine: i + 1 === t.myTurn,
    paid: paid.has(i + 1),
  }));
}

const cents = (n: number) => Math.round(n * 100);

export function summary(t: Tontine) {
  const rounds = t.participants.length;
  const paidCount = t.paidRounds.filter((r) => r >= 1 && r <= rounds).length;
  const pot = (cents(t.contribution) * rounds) / 100;
  return {
    rounds,
    pot,
    totalToPay: (cents(t.contribution) * rounds) / 100,
    paid: (cents(t.contribution) * paidCount) / 100,
    leftToPay: (cents(t.contribution) * (rounds - paidCount)) / 100,
    toReceive: t.received ? 0 : pot,
    myDate: roundDate(t, t.myTurn),
  };
}

/** Unpaid contributions and the pot still to receive, dated before `until`. */
export function tontineForecastItems(tontines: Tontine[], today: string, until: string): ForecastItem[] {
  const items: ForecastItem[] = [];
  for (const t of tontines) {
    const s = summary(t);
    for (const r of schedule(t)) {
      if (r.paid || r.date >= until) continue;
      items.push({ date: r.date, label: t.name, amount: -t.contribution, source: "tontine", ...(r.date < today ? { late: true } : {}) });
    }
    // A pot not received on time is not counted (prudent estimate).
    if (!t.received && s.myDate >= today && s.myDate < until) {
      items.push({ date: s.myDate, label: t.name, amount: s.pot, source: "tontine" });
    }
  }
  return items;
}
