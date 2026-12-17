import { addDays } from "@/lib/dates";
import type { ForecastItem } from "@/lib/forecast";
import type { Tontine } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Rotating tontine. At each round one participant (in list order) receives the
// contributions of ALL THE OTHERS; nobody pays themselves. So:
//   pot received                = contribution × (participants − 1)
//   my contributions per cycle  = contribution × (participants − 1)
// and my own round is never a contribution (not paid, not left to pay, never
// late), even if it was ticked as paid in older data (kept, ignored).
//
// Rounds are numbered continuously across cycles: with N participants, round
// k belongs to cycle ⌈k/N⌉ at position ((k−1) mod N)+1, and happens k−1
// periods after the start date. A one-off tontine (`repeat` false) has a
// single cycle; a repeating one starts over in the same order after its last
// round. `paidRounds` holds round numbers, `receivedCycles` the cycles in which
// the user received their pot.
//
// Every amount below comes from `potAmount`. Pure functions, no I/O.
// ─────────────────────────────────────────────────────────────────────────────

/** Never generate more rounds than this (safety net for very old weekly tontines). */
const MAX_ROUNDS = 5000;

const cents = (n: number) => Math.round(n * 100);

/** What each beneficiary receives, and what I pay over one cycle: contribution × (participants − 1). */
export function potAmount(t: Pick<Tontine, "contribution" | "participants">): number {
  return (cents(t.contribution) * Math.max(t.participants.length - 1, 0)) / 100;
}

/** `date` moved `months` months later, on day `anchor` (or the last day of a shorter month). */
function addMonthsOn(date: string, months: number, anchor: number): string {
  const [y, m] = date.split("-").map(Number);
  const total = m - 1 + months;
  const ny = y + Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(anchor, last)).padStart(2, "0")}`;
}

export function roundDate(t: Pick<Tontine, "startDate" | "frequency">, round: number): string {
  if (t.frequency === "weekly") return addDays(t.startDate, 7 * (round - 1));
  return addMonthsOn(t.startDate, round - 1, Number(t.startDate.slice(8, 10)));
}

export function cycleOf(t: Pick<Tontine, "participants">, round: number): number {
  return Math.ceil(round / t.participants.length);
}

export function positionOf(t: Pick<Tontine, "participants">, round: number): number {
  return ((round - 1) % t.participants.length) + 1;
}

export function isMyRound(t: Pick<Tontine, "participants" | "myTurn">, round: number): boolean {
  return positionOf(t, round) === t.myTurn;
}

/** Cycle in progress on `today`: the one of the last round already reached (1 before the start). */
export function currentCycle(t: Tontine, today: string): number {
  if (!t.repeat) return 1;
  const n = t.participants.length;
  let c = 1;
  while (c * n < MAX_ROUNDS && roundDate(t, c * n + 1) <= today) c++;
  return c;
}

export type TontineRound = {
  round: number;
  cycle: number;
  position: number;
  date: string;
  recipient: string;
  /** My own round: I receive the pot and pay nothing. */
  isMine: boolean;
  /** Contribution ticked as paid (always false on my own round). */
  paid: boolean;
  /** Contribution not paid and its date is past (always false on my own round). */
  late: boolean;
};

export function cycleRounds(t: Tontine, cycle: number, today: string): TontineRound[] {
  const paid = new Set(t.paidRounds);
  return t.participants.map((recipient, i) => {
    const round = (cycle - 1) * t.participants.length + i + 1;
    const date = roundDate(t, round);
    const isMine = i + 1 === t.myTurn;
    const isPaid = !isMine && paid.has(round);
    return { round, cycle, position: i + 1, date, recipient, isMine, paid: isPaid, late: !isMine && !isPaid && date < today };
  });
}

export function cycleSummary(t: Tontine, cycle: number, today: string) {
  const rounds = cycleRounds(t, cycle, today);
  const unit = cents(t.contribution);
  const pot = potAmount(t);
  const paidCount = rounds.filter((r) => r.paid).length;
  const lateCount = rounds.filter((r) => r.late).length;
  const mine = rounds.find((r) => r.isMine)!;
  const received = t.receivedCycles.includes(cycle);
  return {
    cycle,
    participants: t.participants.length,
    pot,
    totalToPay: pot,
    paid: (unit * paidCount) / 100,
    leftToPay: (cents(pot) - unit * paidCount) / 100,
    late: (unit * lateCount) / 100,
    received,
    toReceive: received ? 0 : pot,
    myRound: mine.round,
    myDate: mine.date,
    from: rounds[0].date,
    to: rounds[rounds.length - 1].date,
  };
}

/** Summary of the cycle in progress on `today`. */
export function summary(t: Tontine, today: string) {
  return cycleSummary(t, currentCycle(t, today), today);
}

/**
 * Forecast movements dated before `until`: every unpaid contribution (late
 * ones flagged) and every pot still to receive from today on, over all cycles
 * when the tontine repeats. My own rounds are never a contribution.
 */
export function tontineForecastItems(tontines: Tontine[], today: string, until: string): ForecastItem[] {
  const items: ForecastItem[] = [];
  for (const t of tontines) {
    const n = t.participants.length;
    if (n < 2) continue;
    const paid = new Set(t.paidRounds);
    const received = new Set(t.receivedCycles);
    const pot = potAmount(t);
    const last = t.repeat ? MAX_ROUNDS : n;
    for (let round = 1; round <= last; round++) {
      const date = roundDate(t, round);
      if (date >= until) break;
      if (isMyRound(t, round)) {
        // A pot not received on time is not counted (prudent estimate).
        if (!received.has(cycleOf(t, round)) && date >= today) {
          items.push({ date, label: t.name, amount: pot, source: "tontine", tontineId: t.id, round });
        }
      } else if (!paid.has(round)) {
        items.push({ date, label: t.name, amount: -t.contribution, source: "tontine", tontineId: t.id, round, beneficiary: t.participants[positionOf(t, round) - 1], ...(date < today ? { late: true } : {}) });
      }
    }
  }
  return items;
}
