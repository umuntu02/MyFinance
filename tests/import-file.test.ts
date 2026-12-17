import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import {
  buildPreview,
  decodeText,
  detectHeaderRow,
  extractTable,
  parseSpreadsheet,
  suggestMapping,
} from "@/lib/import";

// Fictitious statement (tests/fixtures/releve-fictif.csv): UTF-8, ";" separated,
// French dates and amounts, a preamble, a balance line, a duplicate, a repeated
// header, an impossible date and a line without amount.
const fixture = readFileSync(path.join(import.meta.dirname, "fixtures/releve-fictif.csv"));

function toArrayBuffer(b: Uint8Array): ArrayBuffer {
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

function previewFromBytes(bytes: Uint8Array) {
  const grid = parseSpreadsheet(toArrayBuffer(bytes));
  const table = extractTable(grid, detectHeaderRow(grid));
  return { table, rows: buildPreview(table, suggestMapping(table)).rows };
}

describe("reading a French CSV statement end to end", () => {
  const { table, rows } = previewFromBytes(fixture);
  const byLabel = (label: string) => rows.find((r) => r.description === label);

  it("keeps accents (UTF-8)", () => {
    expect(table.headers).toContain("Libellé");
  });

  it("reads day-first dates and comma decimals exactly", () => {
    const shop = byLabel("FICTIVE SUPERMARCHE PARIS");
    expect(shop).toMatchObject({ date: "2026-12-02", amount: 45.3, type: "expense", included: true });
    const salary = byLabel("VIREMENT FICTIF SALAIRE");
    expect(salary).toMatchObject({ date: "2026-12-05", amount: 2100, type: "income" });
  });

  it("flags every problem line with its reason", () => {
    expect(byLabel("SOLDE CREDITEUR AU 01/12/2026")?.issues).toContain("summaryRow");
    const bakery = rows.filter((r) => r.description === "FICTIVE BOULANGERIE");
    expect(bakery.map((r) => r.included)).toEqual([true, false]);
    expect(rows.find((r) => r.issues.includes("headerRow"))?.valid).toBe(false);
    expect(byLabel("Date")?.issues).toContain("headerLabel");
    expect(byLabel("DATE IMPOSSIBLE")?.issues).toContain("noDate");
    expect(byLabel("SANS MONTANT")?.issues).toContain("noAmount");
    expect(byLabel("TOTALENERGIES FICTIVE")?.included).toBe(true);
  });

  it("checks only the clean operations by default", () => {
    expect(rows.filter((r) => r.included).map((r) => r.description)).toEqual([
      "FICTIVE SUPERMARCHE PARIS",
      "FICTIVE BOULANGERIE",
      "FICTIVE RAIL TICKET",
      "VIREMENT FICTIF SALAIRE",
      "TOTALENERGIES FICTIVE",
    ]);
  });
});

describe("file encodings and formats", () => {
  it("falls back to Windows-1252 and strips the BOM", () => {
    expect(decodeText(new Uint8Array([0x4c, 0x69, 0x62, 0x65, 0x6c, 0x6c, 0xe9]))).toBe("Libellé");
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x41]))).toBe("A");
  });

  it("reads a Windows-1252 CSV the same way", () => {
    const latin1 = new Uint8Array(
      [..."Date;Libellé;Montant\n02/12/2026;Café fictif;-3,20\n"].map((c) => c.charCodeAt(0)),
    );
    const { rows } = previewFromBytes(latin1);
    expect(rows[0]).toMatchObject({ description: "Café fictif", date: "2026-12-02", amount: 3.2 });
  });

  it("still reads native XLSX cells (numbers, dates)", () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["Date", "Libellé", "Montant"],
      [new Date(Date.UTC(2026, 11, 2)), "Fictive XLSX", -12.5],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Relevé");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
    const { rows } = previewFromBytes(bytes);
    expect(rows[0]).toMatchObject({ description: "Fictive XLSX", date: "2026-12-02", amount: 12.5, type: "expense" });
  });
});
