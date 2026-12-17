"use client";

import { memo, useMemo } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangle, ArrowLeft, Download, Info, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";
import { summarize, DEFAULT_CATEGORY, BLOCKING_ISSUES, MAX_IMPORT_ROWS } from "@/lib/import";
import type { ImportIssue, PreviewRow } from "@/lib/import";
import type { Formatter } from "@/lib/format";

type PreviewStepProps = {
  rows: PreviewRow[];
  incomeCategories: string[];
  expenseCategories: string[];
  /** Must be stable (useCallback): rows are memoised. */
  onToggleRow: (id: string) => void;
  /** Must be stable (useCallback): rows are memoised. */
  onChangeCategory: (id: string, category: string) => void;
  onBack: () => void;
  onImport: () => void;
  importing: boolean;
  error: string | null;
};

// The category select must always show the full label ("Alimentation &
// restaurants"): a native select sized `w-auto` is as wide as its longest
// option, and the table scrolls horizontally on narrow screens instead of
// squeezing it.
const CAT_SELECT_CLASS =
  "w-auto min-w-40 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer";

// i18n key of the short badge and of the longer explanation for each reason.
const ISSUE_TEXT: Record<ImportIssue, { badge: string; hint: string }> = {
  noDate:            { badge: "issueNoDate",            hint: "hintNoDate" },
  noAmount:          { badge: "issueNoAmount",          hint: "hintNoAmount" },
  headerRow:         { badge: "issueHeaderRow",         hint: "hintHeaderRow" },
  duplicateExisting: { badge: "issueDuplicateExisting", hint: "hintDuplicateExisting" },
  duplicateInFile:   { badge: "issueDuplicateInFile",   hint: "hintDuplicateInFile" },
  summaryRow:        { badge: "issueSummaryRow",        hint: "hintSummaryRow" },
  headerLabel:       { badge: "issueHeaderLabel",       hint: "hintHeaderLabel" },
};

function Chip({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className={cn("text-lg font-bold leading-none", tone)}>{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

type RowViewProps = {
  row: PreviewRow;
  options: string[];
  onToggleRow: (id: string) => void;
  onChangeCategory: (id: string, category: string) => void;
  fmt: Formatter;
  catLabel: (name: string) => string;
  t: ReturnType<typeof useTranslations<"import">>;
};

// Memoised: toggling one checkbox re-renders that line only.
const PreviewRowView = memo(function PreviewRowView({
  row,
  options,
  onToggleRow,
  onChangeCategory,
  fmt,
  catLabel,
  t,
}: RowViewProps) {
  const disabled = !row.valid;
  return (
    <TableRow
      className={cn(
        disabled && "opacity-50",
        !disabled && !row.included && "opacity-70",
      )}
    >
      <TableCell>
        <input
          type="checkbox"
          className="h-4 w-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
          checked={row.included}
          disabled={disabled}
          onChange={() => onToggleRow(row.id)}
          aria-label={t("includeRow")}
        />
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {row.date ? fmt.date(row.date) : <span className="text-muted-foreground">—</span>}
      </TableCell>
      <TableCell>
        <span className="block max-w-37.5 truncate sm:max-w-56" title={row.description}>
          {row.description}
        </span>
        {/* Why the line is unchecked / rejected, right under its label. */}
        {row.issues.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {row.issues.map((issue) => {
              const blocking = BLOCKING_ISSUES.includes(issue);
              return (
                <Badge
                  key={issue}
                  title={t(ISSUE_TEXT[issue].hint)}
                  className={cn(
                    "border-0 text-[10px] whitespace-nowrap",
                    blocking ? "bg-destructive/10 text-destructive" : "bg-brand-gold/15 text-brand-gold",
                  )}
                >
                  {t(ISSUE_TEXT[issue].badge)}
                </Badge>
              );
            })}
          </div>
        )}
      </TableCell>
      <TableCell>
        {row.type ? (
          <Badge
            className={cn(
              "border-0 text-xs",
              row.type === "income" ? "bg-income/10 text-income" : "bg-expense/10 text-expense",
            )}
          >
            {row.type === "income" ? t("typeIncome") : t("typeExpense")}
          </Badge>
        ) : (
          <span className="text-muted-foreground text-xs">—</span>
        )}
      </TableCell>
      <TableCell className="text-right whitespace-nowrap tabular-nums font-medium">
        {row.amount !== null ? (
          <span className={row.type === "income" ? "text-income" : "text-expense"}>
            {fmt.signedMoney(row.amount, row.type === "income" ? "+" : "-")}
          </span>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell>
        {row.type ? (
          <select
            className={CAT_SELECT_CLASS}
            value={row.category}
            onChange={(e) => onChangeCategory(row.id, e.target.value)}
            aria-label={t("hCategory")}
          >
            {options.map((c) => (
              <option key={c} value={c}>
                {catLabel(c)}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground text-xs">—</span>
        )}
      </TableCell>
    </TableRow>
  );
});

export function PreviewStep({
  rows,
  incomeCategories,
  expenseCategories,
  onToggleRow,
  onChangeCategory,
  onBack,
  onImport,
  importing,
  error,
}: PreviewStepProps) {
  const t = useTranslations("import");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();
  const summary = useMemo(() => summarize(rows), [rows]);
  const tooMany = summary.importable > MAX_IMPORT_ROWS;

  // Which reasons appear in this file, to explain each of them once.
  const presentIssues = useMemo(() => {
    const set = new Set<ImportIssue>();
    for (const r of rows) for (const i of r.issues) set.add(i);
    return (Object.keys(ISSUE_TEXT) as ImportIssue[]).filter((i) => set.has(i));
  }, [rows]);

  // Shared option lists (one per type) so memoised rows keep equal props.
  const optionLists = useMemo(() => {
    const build = (base: string[]) => [...new Set([...base, DEFAULT_CATEGORY])];
    return { income: build(incomeCategories), expense: build(expenseCategories) };
  }, [incomeCategories, expenseCategories]);

  function optionsFor(row: PreviewRow): string[] {
    const list = row.type === "income" ? optionLists.income : optionLists.expense;
    // A category read from the file but unknown here stays selectable.
    return row.category && !list.includes(row.category) ? [...list, row.category] : list;
  }

  return (
    <div className="space-y-4">
      {/* Recap */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Chip label={t("recapExpenses")} value={summary.expenses} tone="text-expense" />
        <Chip label={t("recapIncomes")} value={summary.incomes} tone="text-income" />
        <Chip label={t("recapIgnored")} value={summary.ignored} tone="text-muted-foreground" />
        <Chip label={t("recapDuplicates")} value={summary.duplicates} tone="text-brand-gold" />
      </div>

      {/* Why some lines are unchecked or rejected */}
      {presentIssues.length > 0 && (
        <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1.5">
          <p className="flex items-center gap-1.5 font-medium text-foreground">
            <Info className="h-3.5 w-3.5" />
            {t("issuesTitle")}
          </p>
          <ul className="space-y-1">
            {presentIssues.map((issue) => (
              <li key={issue}>
                <span className="font-medium text-foreground">{t(ISSUE_TEXT[issue].badge)}</span>
                {" — "}
                {t(ISSUE_TEXT[issue].hint)}
              </li>
            ))}
          </ul>
          {summary.duplicates > 0 && <p>{t("duplicatesNote")}</p>}
        </div>
      )}

      {tooMany && (
        <p className="flex items-center gap-1.5 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4" />
          {t("errorTooManyRows", { max: MAX_IMPORT_ROWS })}
        </p>
      )}

      {/* Editable table */}
      <div className="rounded-2xl border border-border bg-card overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10" />
              <TableHead>{t("hDate")}</TableHead>
              <TableHead>{t("hDescription")}</TableHead>
              <TableHead>{t("hType")}</TableHead>
              <TableHead className="text-right">{t("hAmount")}</TableHead>
              <TableHead>{t("hCategory")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <PreviewRowView
                key={row.id}
                row={row}
                options={optionsFor(row)}
                onToggleRow={onToggleRow}
                onChangeCategory={onChangeCategory}
                fmt={fmt}
                catLabel={catLabel}
                t={t}
              />
            ))}
          </TableBody>
        </Table>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Nav */}
      <div className="flex items-center justify-between">
        <Button variant="outline" className="gap-1.5 cursor-pointer" onClick={onBack} disabled={importing}>
          <ArrowLeft className="h-4 w-4" />
          {t("back")}
        </Button>
        <Button
          className="gap-1.5 cursor-pointer"
          disabled={importing || summary.importable === 0 || tooMany}
          onClick={onImport}
        >
          {importing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          {t("importCount", { count: summary.importable })}
        </Button>
      </div>
    </div>
  );
}
