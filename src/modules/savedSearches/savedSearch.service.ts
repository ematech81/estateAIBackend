import { isValidObjectId } from 'mongoose';
import { SavedSearch, ISavedSearchFilters } from '../../models/SavedSearch';
import { ApiError } from '../../utils/ApiError';
import { SaveSearchInput } from './savedSearch.validation';

export const MAX_SAVED_SEARCHES = 20;

const FILTER_KEYS = ['q', 'state', 'city', 'propertyType', 'minPrice', 'maxPrice'] as const;

function sameFilters(a: ISavedSearchFilters, b: ISavedSearchFilters): boolean {
  return FILTER_KEYS.every((k) => String(a[k] ?? '').toLowerCase() === String(b[k] ?? '').toLowerCase());
}

export async function listSavedSearches(userId: string) {
  return SavedSearch.find({ userId }).sort({ createdAt: -1 });
}

// Saving the same search again updates it rather than duplicating it. Saving
// can switch alerts on, but never silently switches them off.
export async function saveSearch(userId: string, { filters, alerts }: SaveSearchInput) {
  const existing = await listSavedSearches(userId);
  const match = existing.find((s) => sameFilters(s.filters, filters));
  if (match) {
    if (alerts) match.alerts = true;
    await match.save();
    return match;
  }
  if (existing.length >= MAX_SAVED_SEARCHES) {
    throw ApiError.badRequest(`You can keep up to ${MAX_SAVED_SEARCHES} saved searches. Delete one first.`);
  }
  return SavedSearch.create({ userId, filters, alerts });
}

export async function setSavedSearchAlerts(userId: string, id: string, alerts: boolean) {
  const search = isValidObjectId(id)
    ? await SavedSearch.findOneAndUpdate({ _id: id, userId }, { alerts }, { new: true })
    : null;
  if (!search) throw ApiError.notFound('Saved search not found');
  return search;
}

export async function deleteSavedSearch(userId: string, id: string) {
  const search = isValidObjectId(id) ? await SavedSearch.findOneAndDelete({ _id: id, userId }) : null;
  if (!search) throw ApiError.notFound('Saved search not found');
}
