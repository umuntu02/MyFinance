import type { ImportMapping } from "@/types";
import {
  BLOCKING_ISSUES,
  type ExistingEntry,
  type ImportIssue,
  type PreviewRow,
  type PreviewSummary,
  type SheetTable,
} from "./types";
import { cellToString, normalize } from "./text";
import { parseDate } from "./date";
import { parseAmount } from "./number";

// ─────────────────────────────────────────────────────────────────────────────
// Transform — applies a (generic, user-defined) ImportMapping to every data row
// and produces editable preview rows. Common to ALL file shapes: date → ISO,
// amount → number with debit/credit (or signed) resolved to income/expense,
// multi-column label flattened, corrupt/empty/amount-less rows excluded & listed,
// duplicates flagged (non-blocking). No per-bank branching anywhere.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_CATEGORY = "Other";

function colIndex(headers: string[], name: string | null): number {
  return name ? headers.indexOf(name) : -1;
}

function dedupeKey(date: string, amount: number, label: string): string {
  return `${date}|${amount.toFixed(2)}|${normalize(label)}`;
}

// Strip the user-defined noise text from a label (case-insensitive, literal —
// never a user-supplied regex, so it can't throw). Empty result → keep original.
function cleanupLabel(label: string, pattern: string): string {
  const p = pattern.trim();
  if (!p) return label;
  const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cleaned = label.replace(new RegExp(escaped, "gi"), " ").replace(/\s+/g, " ").trim();
  return cleaned || label;
}

// Column names commonly found in statement headers (normalised). A label that
// is exactly one of these is a header fragment, not a merchant.
const HEADER_WORDS = new Set([
  "date", "date operation", "date valeur", "date de valeur", "libelle", "label",
  "description", "montant", "amount", "debit", "credit", "operation", "valeur",
  "solde", "balance", "categorie", "category", "reference", "type", "devise",
  "currency", "fecha", "importe", "concepto", "data", "importo", "causale",
]);

// Balance / total lines printed inside some exports. Strict patterns only:
// "TOTALENERGIES" or "TOTAL ACCESS" are real merchants and must not match.
const SUMMARY_PATTERNS = [
  /^solde$/,
  /^(ancien|nouveau) solde\b/,
  /^solde (crediteur|debiteur|au|initial|final|precedent|de cloture|d'ouverture)\b/,
  /^total$/,
  /^total (des|general|operations|mouvements|debit|credit)\b/,
  /^sous[- ]total\b/,
  /^report a nouveau\b/,
  /^(opening|closing|previous|new) balance\b/,
  /^balance (brought|carried) forward\b/,
];

// A line that repeats the header (multi-page exports reprint it): at least two
// cells equal to their column name, or the date cell equal to its column name.
function isHeaderRepeat(cells: string[], headers: string[], dateIdx: number): boolean {
  let matches = 0;
  for (let i = 0; i < headers.length; i++) {
    const c = normalize(cells[i] ?? "");
    if (c && c === normalize(headers[i])) matches++;
  }
  if (matches >= 2) return true;
  return dateIdx >= 0 && normalize(cells[dateIdx] ?? "") !== "" &&
    normalize(cells[dateIdx] ?? "") === normalize(headers[dateIdx]);
}

export function buildPreview(
  table: SheetTable,
  mapping: ImportMapping,
  existing: ExistingEntry[] = [],
  /** Keyword categoriser (lib/categorize) used when the file has no category. */
  categorize?: (label: string, type: "income" | "expense") => string | null,
): { rows: PreviewRow[]; summary: PreviewSummary } {
  const { headers, dataRows } = table;

  const dateIdx = colIndex(headers, mapping.dateColumn);
  const amountIdx = colIndex(headers, mapping.amountColumn);
  const debitIdx = colIndex(headers, mapping.debitColumn);
  const creditIdx = colIndex(headers, mapping.creditColumn);
  const categoryIdx = colIndex(headers, mapping.categoryColumn);
  const descIdx = mapping.descriptionColumns
    .map((c) => headers.indexOf(c))
    .filter((i) => i >= 0);

  const existingKeys = new Set(
    existing.map((e) => dedupeKey(e.date, Math.abs(e.amount), e.label)),
  );
  const batchKeys = new Set<string>();

  const headerWords = new Set([...HEADER_WORDS, ...headers.map((h) => normalize(h))]);

  const rows: PreviewRow[] = dataRows.map((row, sourceIndex) => {
    const issues: ImportIssue[] = [];
    const cells = row.map(cellToString);

    if (isHeaderRepeat(cells, headers, dateIdx)) issues.push("headerRow");

    const date = dateIdx >= 0 ? parseDate(row[dateIdx], mapping.dateFormat) : null;
    if (!date) issues.push("noDate");

    // Resolve amount + type.
    let amount: number | null = null;
    let type: "income" | "expense" | null = null;

    if (mapping.amountMode === "split") {
      const debit = debitIdx >= 0 ? parseAmount(row[debitIdx], mapping.decimalSeparator, mapping.thousandsSeparator) : null;
      const credit = creditIdx >= 0 ? parseAmount(row[creditIdx], mapping.decimalSeparator, mapping.thousandsSeparator) : null;
      const debitAbs = debit !== null ? Math.abs(debit) : 0;
      const creditAbs = credit !== null ? Math.abs(credit) : 0;
      if (debitAbs > 0 && debitAbs >= creditAbs) {
        amount = debitAbs;
        type = "expense";
      } else if (creditAbs > 0) {
        amount = creditAbs;
        type = "income";
      }
    } else {
      const signed = amountIdx >= 0 ? parseAmount(row[amountIdx], mapping.decimalSeparator, mapping.thousandsSeparator) : null;
      if (signed !== null && signed !== 0) {
        const expenseWhenNegative = mapping.expenseSign === "negative";
        const isExpense = expenseWhenNegative ? signed < 0 : signed > 0;
        amount = Math.abs(signed);
        type = isExpense ? "expense" : "income";
      }
    }
    if (amount === null || type === null) issues.push("noAmount");

    const joined = descIdx.map((i) => cellToString(row[i])).filter(Boolean).join(" ").trim();
    const description = cleanupLabel(joined, mapping.labelCleanup ?? "") || "—";

    const rawCategory = categoryIdx >= 0 ? cellToString(row[categoryIdx]) : "";
    const category =
      rawCategory || (type && categorize?.(description, type)) || DEFAULT_CATEGORY;

    // A repeated header line only needs that one explanation.
    if (issues.includes("headerRow")) issues.splice(0, issues.length, "headerRow");

    const valid =
      Boolean(date) && amount !== null && type !== null &&
      !issues.some((i) => BLOCKING_ISSUES.includes(i));

    let duplicate = false;
    if (valid && date && amount !== null) {
      const key = dedupeKey(date, amount, description);
      if (existingKeys.has(key)) {
        duplicate = true;
        issues.push("duplicateExisting");
      } else if (batchKeys.has(key)) {
        duplicate = true;
        issues.push("duplicateInFile");
      }
      batchKeys.add(key);

      const label = normalize(description);
      if (SUMMARY_PATTERNS.some((re) => re.test(label))) issues.push("summaryRow");
      else if (headerWords.has(label)) issues.push("headerLabel");
    }

    return {
      id: `row-${sourceIndex}`,
      sourceIndex,
      cells,
      date,
      amount,
      type,
      description,
      category,
      suggestedCategory: category,
      duplicate,
      issues,
      valid,
      // Invalid rows can't be imported; probable duplicates and suspicious
      // lines start UNCHECKED (the user can re-check them — two identical
      // purchases on the same day may be real).
      included: valid && issues.length === 0,
    };
  });

  return { rows, summary: summarize(rows) };
}

export function summarize(rows: PreviewRow[]): PreviewSummary {
  let incomes = 0;
  let expenses = 0;
  let ignored = 0;
  let invalid = 0;
  let duplicates = 0;
  for (const r of rows) {
    if (r.duplicate) duplicates++;
    if (!r.valid) invalid++;
    if (!r.included) {
      ignored++;
      continue;
    }
    if (r.type === "income") incomes++;
    else if (r.type === "expense") expenses++;
  }
  return { incomes, expenses, ignored, invalid, duplicates, importable: incomes + expenses };
}
