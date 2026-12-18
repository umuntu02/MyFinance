import { describe, expect, it } from "vitest";
import { createCategorizer, keywordFor, normalizeLabel } from "@/lib/categorize";

// Labels below are invented, in the style of French bank statements.

describe("built-in keyword rules", () => {
  const categorize = createCategorizer([]);

  it("recognises common merchants", () => {
    expect(categorize("CB CARREFOUR CITY 12/03 PARIS", "expense")).toBe("Food & Dining");
    expect(categorize("PRLV SEPA SNCF VOYAGEURS", "expense")).toBe("Transport");
    expect(categorize("PRLV FREE MOBILE 0612", "expense")).toBe("Subscriptions");
    expect(categorize("PRLV SEPA EDF CLIENTS", "expense")).toBe("Utilities");
    expect(categorize("COTISATION CARTE VISA", "expense")).toBe("Bank Fees");
    expect(categorize("VIR SALAIRE NOVEMBRE", "income")).toBe("Salary");
  });

  it("prefers the longest keyword and matches whole words only", () => {
    expect(categorize("CB UBER EATS 0312", "expense")).toBe("Food & Dining");
    expect(categorize("CB UBER TRIP 0312", "expense")).toBe("Transport");
    expect(categorize("CB CARREFOURS DU MONDE", "expense")).toBeNull();
    expect(categorize("CB BOULANGER 4521", "expense")).toBe("Shopping");
    expect(categorize("CB BOULANGERIE DUPONT", "expense")).toBe("Food & Dining");
  });

  it("only uses rules of the right type", () => {
    expect(categorize("CARREFOUR REMBOURSEMENT", "income")).toBeNull();
  });

  it("never suggests a category the user no longer has", () => {
    const limited = createCategorizer([], { income: ["Other"], expense: ["Transport", "Other"] });
    expect(limited("CB CARREFOUR", "expense")).toBeNull();
    expect(limited("SNCF", "expense")).toBe("Transport");
  });
});

describe("user rules", () => {
  it("take priority over built-in rules", () => {
    const categorize = createCategorizer([{ keyword: "carrefour", category: "Family", type: "expense" }]);
    expect(categorize("CB CARREFOUR CITY", "expense")).toBe("Family");
    expect(categorize("CB LIDL", "expense")).toBe("Food & Dining");
  });

  it("are learnt from the label's first meaningful word", () => {
    expect(keywordFor("CB CARREFOUR CITY 12/03 PARIS")).toBe("carrefour");
    expect(keywordFor("PRLV SEPA Crèche Les Petits")).toBe("creche");
    expect(keywordFor("VIR 12/03 4521")).toBeNull();
  });

  it("never learn a French or English grammar word", () => {
    expect(keywordFor("VIR DE VOTRE COMPTE LIVRET")).toBe("compte");
    expect(keywordFor("PAIEMENT POUR NOTRE CRECHE")).toBe("creche");
    expect(keywordFor("CB CHEZ MON BOUCHER")).toBe("boucher");
    expect(keywordFor("Virement avec ma soeur")).toBe("soeur");
    expect(keywordFor("Payment for your Netflix plan")).toBe("netflix");
    expect(keywordFor("Transfer from the savings")).toBe("transfer");
    expect(keywordFor("VIR DES NOS VOS MES")).toBeNull();
    for (const w of ["votre", "notre", "pour", "avec", "chez", "mon", "des", "the", "your", "with", "from"]) {
      expect(keywordFor(`${w.toUpperCase()} 12/03`)).toBeNull();
    }
  });

  it("normalise accents, case and punctuation", () => {
    expect(normalizeLabel("  Prélèvement  É.D.F.  ")).toBe("prelevement e d f");
  });
});
