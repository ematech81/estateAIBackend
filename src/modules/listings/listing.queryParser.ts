// Turns a typed search such as "3 bedroom flat in lekki under 5m" into
// separate pieces (area, bedrooms, type, price). Plain code on purpose: no
// AI call, so search keeps working when an outside service is slow or down.

export type ParsedPropertyType =
  | 'apartment'
  | 'duplex'
  | 'bungalow'
  | 'terrace'
  | 'detached_house'
  | 'semi_detached_house'
  | 'land'
  | 'commercial';

export interface ParsedQuery {
  /** An area or place found in the vocabulary, lowercase (for example "lekki"). */
  location?: string;
  bedrooms?: number;
  propertyType?: ParsedPropertyType;
  /** "Self-contained" is not a property type, so it is matched as a keyword. */
  selfContained: boolean;
  minPrice?: number;
  maxPrice?: number;
  /** Meaningful words left over once everything above is taken out. */
  keywords: string[];
}

export interface VocabularyTerm {
  /** Lowercase, single spaces, no punctuation. */
  term: string;
  /** Higher wins when two places are named: an area beats a state. */
  rank: number;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
const NUMBER_WORD_PATTERN = Object.keys(NUMBER_WORDS).join('|');

const STOP_WORDS = new Set([
  'in', 'at', 'for', 'a', 'an', 'the', 'with', 'near', 'around', 'of', 'and', 'or', 'to', 'me', 'my', 'i', 'im',
  'am', 'is', 'are', 'find', 'show', 'looking', 'look', 'want', 'need', 'please', 'available', 'sale', 'rent',
  'buy', 'lease', 'let', 'house', 'houses', 'home', 'homes', 'property', 'properties', 'listing', 'listings',
  'place', 'under', 'below', 'above', 'over', 'from', 'max', 'min', 'budget', 'naira', 'bedroom', 'bedrooms',
  'bed', 'beds', 'bath', 'baths', 'bathroom', 'bathrooms', 'some', 'any', 'that', 'has', 'have', 'get', 'can',
  'you', 'price', 'per', 'year', 'month', 'yearly', 'monthly', 'annum', 'within', 'than', 'less', 'more',
]);

// First match wins, so "semi detached" is tried before "detached".
const TYPE_PATTERNS: Array<[RegExp, ParsedPropertyType]> = [
  [/\bsemi\s*detached(?:\s+houses?)?\b/, 'semi_detached_house'],
  [/\bdetached(?:\s+houses?)?\b/, 'detached_house'],
  [/\bterrac(?:e|es|ed)(?:\s+houses?)?\b/, 'terrace'],
  [/\bduplex(?:es)?\b/, 'duplex'],
  [/\bbungalows?\b/, 'bungalow'],
  [/\b(?:apartments?|flats?|apts?)\b/, 'apartment'],
  [/\b(?:lands?|plots?)\b/, 'land'],
  [/\b(?:commercial|shops?|offices?|warehouses?)\b/, 'commercial'],
];

const MONEY = '(?:₦|ngn|n)?\\s*(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k|mil|million|m|bn|billion|b)?(?![a-z0-9])';
const MULTIPLIER: Record<string, number> = { k: 1e3, m: 1e6, mil: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };

function amount(digits: string, unit?: string): number {
  const base = parseFloat(digits.replace(/,/g, ''));
  return Number.isFinite(base) ? base * (unit ? MULTIPLIER[unit] : 1) : 0;
}

// Small numbers are bedrooms or years, not prices.
const MIN_PRICE = 10_000;

/** Lowercase, punctuation to spaces, single spaces — the form vocabulary terms use. */
export function normalizePlace(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "lekki phase 1" -> "lekki". Returns the same text when there is nothing to strip. */
export function baseArea(term: string): string {
  const base = term.replace(/\s+(?:phase|ph|extension|ext)\s*\d*$/, '').trim();
  return base || term;
}

export function parseSearchText(text: string, vocabulary: VocabularyTerm[]): ParsedQuery {
  let s = ` ${text.toLowerCase().replace(/[‐‑–—]/g, '-')} `;
  const parsed: ParsedQuery = { selfContained: false, keywords: [] };

  // --- Price (first, so "5 - 8m" is not read as something else) ---
  s = s.replace(new RegExp(`${MONEY}\\s*(?:-|to|and)\\s*${MONEY}`, 'g'), (match, d1, u1, d2, u2) => {
    const low = amount(d1, u1 ?? u2);
    const high = amount(d2, u2);
    if (low < MIN_PRICE || high < MIN_PRICE) return match;
    parsed.minPrice = Math.min(low, high);
    parsed.maxPrice = Math.max(low, high);
    return ' ';
  });
  const upTo = '(?:under|below|less than|max(?:imum)?|up to|within|not more than|at most|budget(?: of)?)';
  const atLeast = '(?:above|over|more than|from|min(?:imum)?|starting(?: from)?|at least)';
  s = s.replace(new RegExp(`${upTo}\\s*${MONEY}`, 'g'), (match, d, u) => {
    const value = amount(d, u);
    if (value < MIN_PRICE) return match;
    parsed.maxPrice = value;
    return ' ';
  });
  s = s.replace(new RegExp(`${atLeast}\\s*${MONEY}`, 'g'), (match, d, u) => {
    const value = amount(d, u);
    if (value < MIN_PRICE) return match;
    parsed.minPrice = value;
    return ' ';
  });
  // A lone amount ("flat in lekki 5m") is taken as a budget. Without k/m/b it must be large.
  s = s.replace(new RegExp(MONEY, 'g'), (match, d, u) => {
    const value = amount(d, u);
    if (value < (u ? MIN_PRICE : 100_000) || parsed.maxPrice != null) return match;
    parsed.maxPrice = value;
    return ' ';
  });

  // --- Self-contained ---
  if (/\bself\s*-?\s*contain(?:ed)?\b|\bselfcon\b/.test(s)) {
    parsed.selfContained = true;
    s = s.replace(/\bself\s*-?\s*contain(?:ed)?\b|\bselfcon\b/g, ' ');
  }

  s = s.replace(/-/g, ' ');

  // --- Bedrooms (digits or words; "3 bed", "3br", "3-bedroom", "three bedroom") ---
  const bedroom = new RegExp(`\\b(\\d{1,2}|${NUMBER_WORD_PATTERN})\\s*(?:bed(?:room)?s?|br|bdrm|bdr|bhk)\\b`);
  const bedMatch = s.match(bedroom);
  if (bedMatch) {
    const raw = bedMatch[1];
    parsed.bedrooms = NUMBER_WORDS[raw] ?? Number(raw);
    s = s.replace(bedroom, ' ');
  }
  s = s.replace(new RegExp(`\\b(?:\\d{1,2}|${NUMBER_WORD_PATTERN})\\s*(?:bath(?:room)?s?|toilets?)\\b`, 'g'), ' ');

  // --- Property type ---
  for (const [pattern, type] of TYPE_PATTERNS) {
    if (pattern.test(s)) {
      parsed.propertyType = type;
      s = s.replace(pattern, ' ');
      break;
    }
  }

  // --- Place: the best vocabulary term made of whole words ---
  const words = normalizePlace(s);
  const padded = ` ${words} `;
  const found = vocabulary
    .filter((entry) => entry.term && padded.includes(` ${entry.term} `))
    .sort((a, b) => b.rank - a.rank || b.term.split(' ').length - a.term.split(' ').length);
  let rest = padded;
  if (found.length > 0) {
    parsed.location = found[0].term;
    // Every place named is removed, so a state beside an area is not left as a keyword.
    for (const entry of found) rest = rest.split(` ${entry.term} `).join('  ');
  }

  parsed.keywords = [...new Set(rest.split(' ').filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w)))];
  return parsed;
}
