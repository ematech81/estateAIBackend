import { Types } from 'mongoose';
import type { SearchListingsInput } from './listing.validation';

// The one definition of "which listings match a search", shared by public
// search and saved-search alerts.
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// A listing may name only the capital city, so picking a state finds those too.
const STATE_CAPITALS: Record<string, string> = {
  abia: 'Umuahia', adamawa: 'Yola', 'akwa ibom': 'Uyo', anambra: 'Awka', bauchi: 'Bauchi', bayelsa: 'Yenagoa',
  benue: 'Makurdi', borno: 'Maiduguri', 'cross river': 'Calabar', delta: 'Asaba', ebonyi: 'Abakaliki',
  edo: 'Benin City', ekiti: 'Ado-Ekiti', enugu: 'Enugu', gombe: 'Gombe', imo: 'Owerri', jigawa: 'Dutse',
  kaduna: 'Kaduna', kano: 'Kano', katsina: 'Katsina', kebbi: 'Birnin Kebbi', kogi: 'Lokoja', kwara: 'Ilorin',
  lagos: 'Ikeja', nasarawa: 'Lafia', niger: 'Minna', ogun: 'Abeokuta', ondo: 'Akure', osun: 'Osogbo',
  oyo: 'Ibadan', plateau: 'Jos', sokoto: 'Sokoto', taraba: 'Jalingo', yobe: 'Damaturu', zamfara: 'Gusau',
};

// Spellings that mean the same place. Anything else matches only itself.
const PLACE_ALIASES: Record<string, string[]> = {
  abuja: ['Abuja', 'FCT', 'Federal Capital Territory'],
  'port harcourt': ['Port Harcourt', 'Portharcourt'],
  rivers: ['Rivers', 'Port Harcourt', 'Portharcourt'],
};

// Whole-value match ("Niger" must not match "Nigeria"), ignoring case and an
// optional trailing "State".
export function placePattern(place: string): RegExp {
  const key = place.toLowerCase();
  const names = PLACE_ALIASES[key] ?? (STATE_CAPITALS[key] ? [place, STATE_CAPITALS[key]] : [place]);
  return new RegExp(`^\\s*(${names.map(escapeRegex).join('|')})(\\s+state)?\\s*$`, 'i');
}

// Every state, state capital and alias above, lowercase. Lets typed text such as
// "land in kano" be read as a place even when no listing is there yet.
export const KNOWN_PLACES: string[] = [
  ...new Set(
    [
      ...Object.keys(STATE_CAPITALS),
      ...Object.values(STATE_CAPITALS),
      ...Object.keys(PLACE_ALIASES),
      ...Object.values(PLACE_ALIASES).flat(),
    ].map((name) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()),
  ),
];
const KNOWN_PLACE_SET = new Set(KNOWN_PLACES);
export function isKnownPlace(term: string): boolean {
  return KNOWN_PLACE_SET.has(term);
}

export function escapeRegexText(value: string): string {
  return escapeRegex(value);
}

export function buildSearchFilter({
  q,
  city,
  state,
  international,
  propertyType,
  minPrice,
  maxPrice,
  agentId,
}: Partial<SearchListingsInput>): Record<string, unknown> {
  const filter: Record<string, unknown> = { status: 'active' };

  if (city) {
    filter['location.city'] = new RegExp(escapeRegex(city), 'i');
  }
  if (state) {
    // State is optional on a listing, so the city is checked too. Kept in
    // $and so it combines with the text search's $or below.
    const pattern = placePattern(state);
    filter.$and = [{ $or: [{ 'location.state': pattern }, { 'location.city': pattern }] }];
  }
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ title: pattern }, { description: pattern }, { 'location.city': pattern }];
  }
  if (international != null) {
    filter['location.country'] = international ? { $ne: 'Nigeria' } : 'Nigeria';
  }
  if (propertyType) {
    filter.propertyType = propertyType;
  }
  if (minPrice != null || maxPrice != null) {
    filter['price.amount'] = {
      ...(minPrice != null ? { $gte: minPrice } : {}),
      ...(maxPrice != null ? { $lte: maxPrice } : {}),
    };
  }
  if (agentId) {
    filter.createdBy = new Types.ObjectId(agentId);
  }

  return filter;
}
