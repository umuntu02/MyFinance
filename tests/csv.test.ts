import { describe, expect, it } from "vitest";
import { escapeCell, toCsv } from "@/lib/csv";

describe("CSV export", () => {
  it("neutralises text that a spreadsheet would run as a formula", () => {
    expect(escapeCell("=HYPERLINK(\"http://example.test\")")).toBe("\"'=HYPERLINK(\"\"http://example.test\"\")\"");
    expect(escapeCell("+33 fictive")).toBe("'+33 fictive");
    expect(escapeCell("-fictive")).toBe("'-fictive");
    expect(escapeCell("@SUM(A1)")).toBe("'@SUM(A1)");
  });

  it("keeps numbers and ordinary text unchanged", () => {
    expect(escapeCell(-45.3)).toBe("-45.3");
    expect(escapeCell("-120.00")).toBe("-120.00");
    expect(escapeCell("-12.5%")).toBe("-12.5%");
    expect(escapeCell("Fictive shop")).toBe("Fictive shop");
    expect(toCsv([["a,b", 1], ["line\nbreak", 2]])).toBe("\"a,b\",1\n\"line\nbreak\",2");
  });
});
