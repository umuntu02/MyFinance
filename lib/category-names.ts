// ─────────────────────────────────────────────────────────────────────────────
// Default category names → translation keys.
//
// Categories are stored by NAME on each transaction ("Food & Dining"), and the
// defaults are seeded in English (lib/user-seed.ts). That stored value is an
// identifier and never changes; only its DISPLAY is translated, through the
// `categoryNames` namespace. Names that are not defaults (user-created ones,
// labels coming from a bank file) are shown exactly as stored.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_CATEGORY_KEYS: Record<string, string> = {
  Salary: "salary",
  Freelance: "freelance",
  Investment: "investment",
  Bonus: "bonus",
  Other: "other",
  Housing: "housing",
  "Food & Dining": "foodDining",
  Transport: "transport",
  Utilities: "utilities",
  Entertainment: "entertainment",
  Healthcare: "healthcare",
  Shopping: "shopping",
  Family: "family",
  Donations: "donations",
  Subscriptions: "subscriptions",
  Insurance: "insurance",
  "Bank Fees": "bankFees",
  Savings: "savings",
};

export function categoryKey(name: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(DEFAULT_CATEGORY_KEYS, name)
    ? DEFAULT_CATEGORY_KEYS[name]
    : undefined;
}
