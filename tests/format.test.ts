import { describe, expect, it } from "vitest";

import { createFormatter } from "@/lib/format";

// Intl uses (narrow) no-break spaces in French; normalise them for readability.
const plain = (s: string) => s.replace(/[  ]/g, " ");

describe("createFormatter", () => {
  const fr = createFormatter("fr", "EUR");
  const en = createFormatter("en", "USD");

  it("formats money with the user's language and currency, cents included", () => {
    expect(plain(fr.money(41691))).toBe("41 691,00 €");
    expect(plain(fr.money(12.5))).toBe("12,50 €");
    expect(en.money(41691)).toBe("$41,691.00");
    expect(plain(createFormatter("en", "EUR").money(3.1))).toBe("€3.10");
  });

  it("keeps the currency's own minor units", () => {
    expect(createFormatter("en", "JPY").money(1234)).toBe("¥1,234");
  });

  it("never shows a dollar sign on a euro chart axis", () => {
    const axis = plain(fr.moneyCompact(42000));
    expect(axis).toContain("€");
    expect(axis).not.toContain("$");
  });

  it("adds an explicit sign", () => {
    expect(plain(fr.signedMoney(-9.99, "-"))).toBe("−9,99 €");
    expect(plain(fr.signedMoney(9.99, "+"))).toBe("+9,99 €");
  });

  it("formats percentages with the locale", () => {
    expect(plain(fr.percent(98.4))).toBe("98,4 %");
    expect(en.percent(98.4)).toBe("98.4%");
  });

  it("formats calendar dates in the user's language without timezone shift", () => {
    expect(fr.date("2026-12-16")).toBe("16 déc. 2026");
    expect(en.date("2026-12-16")).toBe("Dec 16, 2026");
    expect(fr.month("2026-12")).toBe("déc. 2026");
    expect(fr.date("2026-01-01")).toBe("1 janv. 2026");
  });

  it("does not crash on an unknown currency code", () => {
    expect(plain(createFormatter("fr", "XXZ").money(5))).toContain("5,00");
  });
});
