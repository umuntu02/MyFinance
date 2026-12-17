import { describe, expect, it } from "vitest";

import { buildPreview, extractTable, detectHeaderRow, parseAmount, parseDate, summarize } from "@/lib/import";
import type { Cell } from "@/lib/import";
import type { ImportMapping } from "@/types";
import { createCategorizer } from "@/lib/categorize";

// All rows below are invented; no real bank data.

const mapping: ImportMapping = {
  amountMode: "single",
  dateColumn: "Date",
  amountColumn: "Montant",
  expenseSign: "negative",
  debitColumn: null,
  creditColumn: null,
  descriptionColumns: ["Libellé"],
  categoryColumn: null,
  labelCleanup: "",
  dateFormat: "DMY",
  decimalSeparator: ",",
  thousandsSeparator: " ",
};

function preview(rows: Cell[][], existing: { date: string; amount: number; label: string }[] = []) {
  const grid: Cell[][] = [["Date", "Libellé", "Montant"], ...rows];
  return buildPreview(extractTable(grid, 0), mapping, existing).rows;
}

describe("import — duplicates", () => {
  it("unchecks an operation already saved, with its reason, but keeps it re-checkable", () => {
    const [row] = preview([["03/12/2026", "Fictive Shop", "-12,50"]], [
      { date: "2026-12-03", amount: 12.5, label: "Fictive Shop" },
    ]);
    expect(row.valid).toBe(true); // can still be imported if the user re-checks it
    expect(row.duplicate).toBe(true);
    expect(row.issues).toContain("duplicateExisting");
    expect(row.included).toBe(false);
  });

  it("keeps the first of two identical lines checked and unchecks the second", () => {
    const rows = preview([
      ["03/12/2026", "Fictive Bakery", "-2,40"],
      ["03/12/2026", "Fictive Bakery", "-2,40"],
    ]);
    expect(rows[0].included).toBe(true);
    expect(rows[1].issues).toEqual(["duplicateInFile"]);
    expect(rows[1].included).toBe(false);
    expect(rows[1].valid).toBe(true);
  });

  it("counts duplicates in the summary", () => {
    const rows = preview([
      ["03/12/2026", "A", "-1,00"],
      ["03/12/2026", "A", "-1,00"],
    ]);
    expect(summarize(rows)).toMatchObject({ duplicates: 1, importable: 1, ignored: 1 });
  });
});

describe("import — invalid and suspicious lines", () => {
  it("rejects a repeated header line (never imported as an expense named \"Date\")", () => {
    const rows = preview([
      ["03/12/2026", "Fictive Shop", "-12,50"],
      ["Date", "Libellé", "Montant"],
      ["04/12/2026", "Fictive Shop 2", "-3,00"],
    ]);
    expect(rows[1].issues).toContain("headerRow");
    expect(rows[1].valid).toBe(false);
    expect(rows[1].included).toBe(false);
    expect(rows.filter((r) => r.included)).toHaveLength(2);
  });

  it("explains rows without a usable date or amount", () => {
    const rows = preview([
      ["", "No date", "-1,00"],
      ["31/02/2026", "Impossible date", "-1,00"],
      ["03/12/2026", "No amount", ""],
      ["03/12/2026", "Zero", "0,00"],
    ]);
    expect(rows[0].issues).toContain("noDate");
    expect(rows[1].issues).toContain("noDate");
    expect(rows[2].issues).toContain("noAmount");
    expect(rows[3].issues).toContain("noAmount");
    expect(rows.every((r) => !r.valid && !r.included)).toBe(true);
  });

  it("unchecks balance / total lines but not merchants that merely start with TOTAL", () => {
    const rows = preview([
      ["30/11/2026", "SOLDE CREDITEUR AU 30/11/2026", "1 234,56"],
      ["30/11/2026", "Total des opérations", "-500,00"],
      ["01/12/2026", "TOTALENERGIES STATION", "-60,00"],
    ]);
    expect(rows[0].issues).toContain("summaryRow");
    expect(rows[0].included).toBe(false);
    expect(rows[1].issues).toContain("summaryRow");
    expect(rows[2].issues).toEqual([]);
    expect(rows[2].included).toBe(true);
  });

  it("unchecks a line whose label is only a column name", () => {
    const [row] = preview([["03/12/2026", "Date", "-9,99"]]);
    expect(row.issues).toContain("headerLabel");
    expect(row.included).toBe(false);
    expect(row.valid).toBe(true);
  });

  it("detects the header below a preamble", () => {
    const grid: Cell[][] = [
      ["Relevé de compte fictif"],
      ["Titulaire", "M. Exemple"],
      [],
      ["Date", "Libellé", "Débit", "Crédit"],
      ["01/12/2026", "Fictive A", "10,00", ""],
      ["02/12/2026", "Fictive B", "", "20,00"],
    ];
    expect(detectHeaderRow(grid)).toBe(3);
  });
});

describe("import — date formats", () => {
  it("parses day-first, month-first, ISO, textual and Excel dates", () => {
    expect(parseDate("03/12/2026", "DMY")).toBe("2026-12-03");
    expect(parseDate("12/03/2026", "MDY")).toBe("2026-12-03");
    expect(parseDate("2026-12-03", "YMD")).toBe("2026-12-03");
    expect(parseDate("03.12.26", "DMY")).toBe("2026-12-03");
    expect(parseDate("3 déc. 2026", "auto")).toBe("2026-12-03");
    expect(parseDate("Dec 3, 2026", "auto")).toBe("2026-12-03");
    expect(parseDate(46359, "auto")).toBe("2026-12-03"); // Excel serial
    expect(parseDate(new Date(2026, 11, 3), "auto")).toBe("2026-12-03");
  });

  it("guesses day-first when unambiguous in auto mode", () => {
    expect(parseDate("25/12/2026", "auto")).toBe("2026-12-25");
    expect(parseDate("12/25/2026", "auto")).toBe("2026-12-25");
  });

  it("rejects impossible or empty dates", () => {
    expect(parseDate("31/02/2026", "DMY")).toBeNull();
    expect(parseDate("Date", "auto")).toBeNull();
    expect(parseDate("", "auto")).toBeNull();
  });
});

describe("import — amount formats", () => {
  it("handles French and English separators", () => {
    expect(parseAmount("1 234,56", ",", " ")).toBe(1234.56);
    expect(parseAmount("1 234,56 €", ",", " ")).toBe(1234.56);
    expect(parseAmount("1.234,56", ",", ".")).toBe(1234.56);
    expect(parseAmount("$1,234.56", ".", ",")).toBe(1234.56);
    expect(parseAmount("1'234.50", ".", "'")).toBe(1234.5);
  });

  it("handles negative notations", () => {
    expect(parseAmount("-12,50", ",", "none")).toBe(-12.5);
    expect(parseAmount("12,50-", ",", "none")).toBe(-12.5);
    expect(parseAmount("(45.00)", ".", "none")).toBe(-45);
  });

  it("returns null for text", () => {
    expect(parseAmount("Montant", ",", " ")).toBeNull();
    expect(parseAmount("", ",", " ")).toBeNull();
  });

  it("splits debit / credit columns into expense / income", () => {
    const grid: Cell[][] = [
      ["Date", "Libellé", "Débit", "Crédit"],
      ["01/12/2026", "Fictive A", "10,00", ""],
      ["02/12/2026", "Fictive B", "", "20,00"],
    ];
    const rows = buildPreview(extractTable(grid, 0), {
      ...mapping,
      amountMode: "split",
      amountColumn: null,
      debitColumn: "Débit",
      creditColumn: "Crédit",
    }).rows;
    expect(rows.map((r) => [r.type, r.amount])).toEqual([
      ["expense", 10],
      ["income", 20],
    ]);
  });
});

describe("import — automatic categories", () => {
  it("uses the user's rules first, then built-in keywords, and remembers the suggestion", () => {
    const grid: Cell[][] = [
      ["Date", "Libellé", "Montant"],
      ["01/12/2026", "CB CARREFOUR FICTIF", "-10,00"],
      ["01/12/2026", "CB CRECHE FICTIVE", "-300,00"],
      ["01/12/2026", "CB INCONNU FICTIF", "-5,00"],
    ];
    const categorize = createCategorizer([{ keyword: "creche", category: "Family", type: "expense" }]);
    const rows = buildPreview(extractTable(grid, 0), mapping, [], categorize).rows;
    expect(rows.map((r) => r.category)).toEqual(["Food & Dining", "Family", "Other"]);
    expect(rows.map((r) => r.suggestedCategory)).toEqual(["Food & Dining", "Family", "Other"]);
  });
});
