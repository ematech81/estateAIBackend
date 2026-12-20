import { Types } from 'mongoose';
import type { SearchListingsInput } from './listing.validation';

// The one definition of "which listings match a search", shared by public
// search and saved-search alerts.
function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Spellings that mean the same place. Anything else matches only itself.
const PLACE_ALIASES: Record<string, string[]> = {
  abuja: ['Abuja', 'FCT', 'Federal Capital Territory'],
  'port harcourt': ['Port Harcourt', 'Portharcourt'],
  rivers: ['Rivers', 'Port Harcourt', 'Portharcourt'],
};

// Whole-value match ("Niger" must not match "Nigeria"), ignoring case and an
// optional trailing "State".
function placePattern(place: string): RegExp {
  const names = PLACE_ALIASES[place.toLowerCase()] ?? [place];
  return new RegExp(`^\\s*(${names.map(escapeRegex).join('|')})(\\s+state)?\\s*$`, 'i');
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
