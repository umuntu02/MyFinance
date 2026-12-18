// ─────────────────────────────────────────────────────────────────────────────
// Keyword categorisation — used at import and when learning from corrections.
//
// A rule is a keyword (one or more words) and a category. It matches a label
// when the keyword's words appear, in order and side by side, among the
// label's words ("carrefour" matches "CB CARREFOUR CITY 12/03" but not
// "CARREFOURS"). Among matching rules the USER's rules win; within a group the
// longest keyword wins ("uber eats" beats "uber").
//
// Built-in rules live here, in code (not in the database); the user's own
// rules are CategoryRule rows, editable on /rules. Category values are the
// stored identifiers (English default names), translated only on display.
// ─────────────────────────────────────────────────────────────────────────────

export type TxType = "income" | "expense";

export type KeywordRule = {
  keyword: string; // normalised: see normalizeLabel
  category: string;
  type: TxType;
};

// Words that say how a payment was made, not who was paid.
const NOISE = new Set([
  "cb", "carte", "paiement", "paiemt", "achat", "prlv", "prelevement", "prelvt", "sepa",
  "vir", "virement", "vrt", "inst", "instantane", "recu", "emis", "de", "du", "des", "la",
  "le", "les", "et", "a", "au", "aux", "en", "par", "pour", "sur", "fr", "france", "sa", "sas",
  "sarl", "eur", "euro", "euros", "ref", "facture", "fact", "date", "op", "operation", "www",
  "com", "http", "https", "retrait", "dab", "gab", "card", "payment", "debit", "credit",
]);

/** Payment-method and connector words (read only). */
export const NOISE_WORDS: ReadonlySet<string> = NOISE;

/** Lower case, accents removed, punctuation to spaces, single spaces. */
export function normalizeLabel(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function words(label: string): string[] {
  const n = normalizeLabel(label);
  return n ? n.split(" ") : [];
}

function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

// Grammar words (French and English) that never name a payee: "VIR DE VOTRE
// COMPTE" must not teach the rule "votre". Used by keywordFor only, so the
// signatures and short names of the scheduled payments are unchanged.
const STOP_WORDS = new Set([
  // French
  "votre", "vos", "notre", "nos", "mon", "ma", "mes", "ton", "ta", "tes", "son", "ses", "leur",
  "leurs", "pour", "avec", "chez", "des", "une", "un", "dans", "sans", "sous", "vers", "entre",
  "depuis", "apres", "avant", "selon", "que", "qui", "quoi", "dont", "cette", "ces", "cet", "ce",
  "est", "pas", "plus", "tout", "tous", "toute", "toutes", "autre", "autres", "mme", "mlle", "mr",
  "monsieur", "madame", "m", "vous", "nous", "moi", "toi", "lui", "elle", "eux", "ici",
  // English
  "the", "and", "for", "with", "from", "your", "yours", "our", "ours", "you", "my", "his", "her",
  "their", "its", "this", "that", "these", "those", "into", "onto", "via", "per", "not", "all",
  "any", "mrs", "miss", "of", "to", "in", "on", "at", "by", "an",
]);

/**
 * Whether a categorisation rule's keyword is in a label: the same whole-word
 * phrase match as the categoriser (read only; used to count what a rule
 * touches).
 */
export function ruleMatchesLabel(label: string, keyword: string): boolean {
  return containsPhrase(words(label), words(keyword));
}

/**
 * Whether a keyword holds only grammar or payment-method words ("votre",
 * "vir", "de la"): such a rule names no payee and matches unrelated labels.
 */
export function isGrammarKeyword(keyword: string): boolean {
  const w = words(keyword);
  return w.length > 0 && w.every((x) => STOP_WORDS.has(x) || NOISE.has(x));
}

/**
 * The keyword to learn from a label the user re-categorised: its first
 * meaningful word (no payment-method noise, no grammar word, no numbers /
 * dates / references). "CB CARREFOUR CITY 12/03 PARIS" → "carrefour";
 * "VIR DE VOTRE COMPTE LIVRET" → "compte". Null when nothing usable.
 */
export function keywordFor(label: string): string | null {
  for (const w of words(label)) {
    if (w.length < 3 || NOISE.has(w) || STOP_WORDS.has(w) || /\d/.test(w)) continue;
    return w;
  }
  return null;
}

// Words that date or number a payment, not who is paid: month names, and the
// markers bank labels put before references (phase 5). Left out of signatures
// only, so the categorisation keywords are unchanged.
const REFERENCE_NOISE = new Set([
  "janvier", "janv", "jan", "fevrier", "fevr", "fev", "feb", "february", "january", "mars", "mar", "march",
  "avril", "avr", "apr", "april", "mai", "may", "juin", "jun", "june", "juillet", "juil", "jul", "july",
  "aout", "aug", "august", "septembre", "sept", "sep", "september", "octobre", "oct", "october",
  "novembre", "nov", "november", "decembre", "dec", "december",
  "echeance", "ech", "mandat", "rum", "ics", "num", "numero", "no", "nr", "id", "reference",
  "transaction", "trans", "mois", "periode", "client", "contrat", "dossier", "motif", "libelle",
]);

/** Month names and reference markers (read only). */
export const REFERENCE_WORDS: ReadonlySet<string> = REFERENCE_NOISE;

/**
 * What identifies the occurrences of one recurring payment: up to three
 * meaningful words of its label, without numbers, dates or references (they
 * change every month). "PRLV SEPA FREE MOBILE 123456 ECH 05/12" → "free
 * mobile". Null when nothing usable remains.
 */
export function signatureFor(label: string): string | null {
  const kept = words(label).filter(
    (w) => w.length >= 2 && !NOISE.has(w) && !REFERENCE_NOISE.has(w) && !/\d/.test(w),
  );
  return kept.length ? kept.slice(0, 3).join(" ") : null;
}

/**
 * Whether the label holds every word of the keyword, in any order, each
 * counted once: "hostinger larnak hostinger" is in "hostinger.com Larnak
 * 06/12 - Hostinger", "crcam ille vilaine" in "CRCAM D ILLE ET VILAINE".
 * Whole words only ("apple" is not in "APPLEBEES"). Used for the scheduled
 * payments; the categorisation rules still look for a phrase.
 */
export function labelHasKeyword(label: string, keyword: string): boolean {
  const wanted = new Set(words(keyword));
  if (wanted.size === 0) return false;
  const have = new Set(words(label));
  for (const w of wanted) if (!have.has(w)) return false;
  return true;
}

// Words before or between which no payee name is found ("VIR INST VERS ELSA").
const NAME_STOP = new Set(["vers", "from", "to", "chez", "payl", "paypal"]);
// Payment-method words: a label holding one was written by the bank.
const BANK_WORDS = new Set([
  "cb", "carte", "prlv", "prelevement", "prelvt", "sepa", "vir", "virement", "vrt", "inst", "paiement", "paiemt",
  "achat", "www", "com", "http", "https", "payl",
]);

const title = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/**
 * Short name of a bank label: the payee, title-cased. The first meaningful
 * word and the ones right after it, until a payment-method word, a
 * connector, a number or a reference. "hostinger.com Larnak 06/12 -
 * Hostinger" → "Hostinger"; "PRLV SEPA FREE MOBILE 123" → "Free Mobile".
 */
export function shortName(label: string): string {
  const all = words(label);
  const skip = (w: string) => w.length < 2 || NOISE.has(w) || REFERENCE_NOISE.has(w) || NAME_STOP.has(w) || /\d/.test(w);
  const start = all.findIndex((w) => !skip(w));
  if (start < 0) return label.trim();
  const kept: string[] = [];
  for (let i = start; i < all.length && kept.length < 3 && !skip(all[i]); i++) kept.push(all[i]);
  return kept.map(title).join(" ");
}

/** Whether the label looks written by the bank (numbers, payment words, all capitals) rather than typed. */
export function isBankLabel(label: string): boolean {
  const all = words(label);
  if (all.some((w) => /\d/.test(w) || BANK_WORDS.has(w))) return true;
  const letters = label.replace(/[^A-Za-zÀ-ÿ]/g, "");
  return all.length >= 2 && letters.length > 4 && letters === letters.toUpperCase();
}

// Built-in rules. Keep keywords specific: a wrong automatic category is worse
// than "Other" (ambiguous words such as "casino", "action" or "april" are
// deliberately left out). Categories must be default category names (lib/user-seed.ts).
const DEFAULTS: Record<string, { type: TxType; keywords: string[] }> = {
  "Food & Dining": {
    type: "expense",
    keywords: [
      "carrefour", "leclerc", "auchan", "lidl", "aldi", "intermarche", "monoprix", "franprix",
      "picard", "super u", "hyper u", "systeme u", "biocoop", "grand frais", "netto",
      "mcdonald", "mcdonalds", "burger king", "kfc", "uber eats", "deliveroo",
      "just eat", "starbucks", "boulangerie", "restaurant", "brasserie", "pizzeria",
    ],
  },
  Transport: {
    type: "expense",
    keywords: [
      "sncf", "ouigo", "ratp", "navigo", "transilien", "tcl", "uber", "bolt", "heetch",
      "blablacar", "totalenergies", "esso", "shell", "avia", "autoroute", "vinci autoroutes",
      "sanef", "aprr", "parking", "indigo", "air france", "easyjet", "ryanair", "transavia",
    ],
  },
  Subscriptions: {
    type: "expense",
    keywords: [
      "free mobile", "free telecom", "freebox", "orange", "sosh", "sfr", "red by sfr",
      "bouygues", "b and you", "netflix", "spotify", "deezer", "disney plus", "canal",
      "amazon prime", "prime video", "youtube premium", "apple com bill", "icloud",
      "google storage", "basic fit", "fitness park",
    ],
  },
  Utilities: {
    type: "expense",
    keywords: ["edf", "engie", "ekwateur", "veolia", "suez", "eau de paris", "grdf"],
  },
  Housing: {
    type: "expense",
    keywords: ["loyer", "foncia", "nexity", "syndic", "pret immobilier", "credit immobilier"],
  },
  Healthcare: {
    type: "expense",
    keywords: ["pharmacie", "doctolib", "medecin", "dentiste", "kine", "hopital", "laboratoire", "opticien"],
  },
  Insurance: {
    type: "expense",
    keywords: [
      "assurance", "axa", "maif", "macif", "matmut", "allianz", "groupama", "gmf", "maaf",
      "mma", "mutuelle", "harmonie mutuelle", "alan",
    ],
  },
  "Bank Fees": {
    type: "expense",
    keywords: ["frais bancaires", "frais tenue", "cotisation carte", "commission", "agios", "frais carte", "cotis"],
  },
  Shopping: {
    type: "expense",
    keywords: [
      "amazon", "fnac", "darty", "boulanger", "decathlon", "ikea", "zara", "h m", "primark",
      "cdiscount", "leroy merlin", "castorama", "sephora", "kiabi", "vinted",
    ],
  },
  Entertainment: {
    type: "expense",
    keywords: ["cinema", "ugc", "pathe", "gaumont", "mk2", "steam", "playstation", "nintendo", "ticketmaster"],
  },
  Donations: {
    type: "expense",
    keywords: ["unicef", "croix rouge", "restos du coeur", "medecins sans frontieres", "secours populaire", "secours catholique", "don"],
  },
  Savings: {
    type: "expense",
    keywords: ["livret a", "ldds", "livret", "epargne", "pel", "assurance vie"],
  },
  Salary: { type: "income", keywords: ["salaire", "paie", "remuneration"] },
  Investment: { type: "income", keywords: ["dividende", "dividendes", "interets"] },
};

export const DEFAULT_RULES: KeywordRule[] = Object.entries(DEFAULTS).flatMap(([category, d]) =>
  d.keywords.map((keyword) => ({ keyword: normalizeLabel(keyword), category, type: d.type })),
);

type Compiled = { rule: KeywordRule; words: string[]; user: boolean };

/**
 * Build a categoriser from the user's rules (priority) and the built-in ones.
 * `available` limits results to categories the user still has (a deleted
 * category is never suggested). Returns null when nothing matches.
 */
export function createCategorizer(
  userRules: KeywordRule[],
  available?: { income: Iterable<string>; expense: Iterable<string> },
) {
  const allowed = available
    ? { income: new Set(available.income), expense: new Set(available.expense) }
    : null;
  const compile = (rules: KeywordRule[], user: boolean): Compiled[] =>
    rules
      .map((rule) => ({ rule, words: words(rule.keyword), user }))
      .filter((c) => c.words.length > 0);
  // User rules first, then longest keyword first, so the first match wins.
  const rules = [...compile(userRules, true), ...compile(DEFAULT_RULES, false)].sort(
    (a, b) => Number(b.user) - Number(a.user) || b.words.length - a.words.length ||
      b.rule.keyword.length - a.rule.keyword.length,
  );

  return function categorize(label: string, type: TxType): string | null {
    const labelWords = words(label);
    for (const c of rules) {
      if (c.rule.type !== type) continue;
      if (allowed && !allowed[type].has(c.rule.category)) continue;
      if (containsPhrase(labelWords, c.words)) return c.rule.category;
    }
    return null;
  };
}
