import { Property } from '../../models/Property';
import { escapeRegexText, isKnownPlace, KNOWN_PLACES, placePattern } from './listing.filter';
import {
  baseArea,
  normalizePlace,
  type ParsedQuery,
  type VocabularyTerm,
} from './listing.queryParser';

// Which step of the search found the results, so the screen can say honestly
// whether they are exact or only close.
//   exact             everything typed was matched
//   location_bedrooms the area and bedrooms, but not every other word
//   location          only the area
//   attributes        no area given or found; bedrooms, type or words matched anywhere
//   text              the whole phrase matched title, description or city
//   none              nothing matched
export type MatchTier = 'exact' | 'location_bedrooms' | 'location' | 'attributes' | 'text' | 'none';

type Filter = Record<string, unknown>;

const VOCABULARY_TTL_MS = 5 * 60 * 1000;
let cached: { at: number; terms: VocabularyTerm[] } | null = null;

// The areas people can type come from the listings that exist (city, state and
// district), plus the Nigerian state names so "land in kano" is read as a place
// even before anything is listed there.
export async function loadVocabulary(): Promise<VocabularyTerm[]> {
  const useCache = process.env.NODE_ENV !== 'test';
  if (useCache && cached && Date.now() - cached.at < VOCABULARY_TTL_MS) return cached.terms;

  const [row] = await Property.aggregate<{ cities: string[]; states: string[]; districts: string[] }>([
    { $match: { status: 'active' } },
    {
      $group: {
        _id: null,
        cities: { $addToSet: '$location.city' },
        states: { $addToSet: '$location.state' },
        districts: { $addToSet: '$location.district' },
      },
    },
  ]);

  const ranks = new Map<string, number>();
  const add = (term: string, rank: number) => {
    if (term && (ranks.get(term) ?? 0) < rank) ranks.set(term, rank);
  };
  const addPlace = (raw: unknown, isState: boolean) => {
    // Free-text districts are sometimes whole street addresses; those are skipped.
    if (typeof raw !== 'string' || raw.length > 40 || raw.includes(',')) return;
    const term = normalizePlace(raw);
    if (!term || term.split(' ').length > 4) return;
    const rank = isState || isKnownPlace(term) ? 1 : 2;
    add(term, rank);
    add(baseArea(term), rank);
  };

  for (const place of KNOWN_PLACES) add(place, 1);
  for (const city of row?.cities ?? []) addPlace(city, false);
  for (const district of row?.districts ?? []) addPlace(district, false);
  for (const state of row?.states ?? []) addPlace(state, true);

  const terms = [...ranks].map(([term, rank]) => ({ term, rank }));
  if (useCache) cached = { at: Date.now(), terms };
  return terms;
}

function wordPattern(term: string): RegExp {
  const body = escapeRegexText(term).replace(/ /g, '[^a-z0-9]+');
  return new RegExp(`(^|[^a-z0-9])${body}($|[^a-z0-9])`, 'i');
}

// Matches an area in the city, state, district or address. A state name also
// finds its capital, as the State filter does.
function locationClause(terms: string[]): Filter {
  const any: Filter[] = [];
  for (const term of terms) {
    if (isKnownPlace(term)) {
      const pattern = placePattern(term);
      any.push({ 'location.state': pattern }, { 'location.city': pattern });
    }
    const pattern = wordPattern(term);
    for (const field of ['location.city', 'location.state', 'location.district', 'location.address']) {
      any.push({ [field]: pattern });
    }
  }
  return { $or: any };
}

function keywordClause(words: string[]): Filter {
  const any: Filter[] = [];
  for (const word of words) {
    const pattern = new RegExp(escapeRegexText(word), 'i');
    any.push({ title: pattern }, { description: pattern }, { 'specifications.amenities': pattern });
  }
  return { $or: any };
}

function withClauses(base: Filter, clauses: Filter[]): Filter {
  const existing = Array.isArray(base.$and) ? (base.$and as Filter[]) : [];
  return { ...base, $and: [...existing, ...clauses] };
}

export interface SearchTier {
  tier: MatchTier;
  filter: Filter;
}

/**
 * The searches to try, most specific first. The caller stops at the first one
 * that finds anything. `base` holds the filters the visitor picked (state, city,
 * type, price...), which always apply; `textFilter` is the same plus the plain
 * phrase match used as the last resort.
 */
export function buildSearchTiers(
  parsed: ParsedQuery,
  base: Filter,
  textFilter: Filter,
  explicitPropertyType: boolean,
): SearchTier[] {
  const steps: Array<{ key: string; hasBedrooms: boolean; clauses: Filter[] }> = [];
  const push = (parts: Record<string, Filter | undefined>) => {
    const key = Object.keys(parts).filter((k) => parts[k]).sort().join('+');
    if (!key || steps.some((s) => s.key === key)) return;
    steps.push({
      key,
      hasBedrooms: !!parts.bedrooms,
      clauses: Object.values(parts).filter((c): c is Filter => !!c),
    });
  };

  const bedrooms = parsed.bedrooms != null ? { 'specifications.bedrooms': parsed.bedrooms } : undefined;
  // A type picked in the filter wins over one typed in the box.
  const type = parsed.propertyType && !explicitPropertyType ? { propertyType: parsed.propertyType } : undefined;
  const selfContained = parsed.selfContained
    ? { $or: [{ title: /self[\s-]*contained/i }, { description: /self[\s-]*contained/i }] }
    : undefined;
  const price =
    parsed.minPrice != null || parsed.maxPrice != null
      ? {
          'price.amount': {
            ...(parsed.minPrice != null ? { $gte: parsed.minPrice } : {}),
            ...(parsed.maxPrice != null ? { $lte: parsed.maxPrice } : {}),
          },
        }
      : undefined;
  const keywords = parsed.keywords.length > 0 ? keywordClause(parsed.keywords) : undefined;

  if (parsed.location) {
    const exactArea = locationClause([parsed.location]);
    const wideArea = locationClause([...new Set([parsed.location, baseArea(parsed.location)])]);
    push({ area: exactArea, bedrooms, type, selfContained, price, keywords });
    push({ area: exactArea, bedrooms, type, selfContained, price });
    if (bedrooms) push({ area: exactArea, bedrooms, price });
    push({ area: wideArea, price });
  } else {
    push({ bedrooms, type, selfContained, price, keywords });
    push({ bedrooms, type, selfContained, price });
    if (!bedrooms && !type && !selfContained && !price) push({ keywords });
  }

  const tiers: SearchTier[] = steps.map((step, index) => ({
    tier: index === 0 ? 'exact' : step.hasBedrooms ? 'location_bedrooms' : parsed.location ? 'location' : 'attributes',
    filter: withClauses(base, step.clauses),
  }));
  tiers.push({ tier: tiers.length === 0 ? 'exact' : 'text', filter: textFilter });
  return tiers;
}
