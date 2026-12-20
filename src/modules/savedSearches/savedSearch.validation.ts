import { z } from 'zod';
import { searchListingsSchema } from '../listings/listing.validation';

const filtersSchema = z
  .object({
    q: z.string().trim().min(1).max(500).optional(),
    state: searchListingsSchema.shape.state,
    city: z.string().trim().min(1).max(100).optional(),
    propertyType: searchListingsSchema.shape.propertyType,
    minPrice: z.number().min(0).optional(),
    maxPrice: z.number().min(0).optional(),
  })
  // An empty search would alert on every new listing.
  .refine((f) => Object.values(f).some((v) => v !== undefined), 'Add a search word or a filter first');

export const saveSearchSchema = z.object({ filters: filtersSchema, alerts: z.boolean().default(false) });
export const updateSavedSearchSchema = z.object({ alerts: z.boolean() });
export type SaveSearchInput = z.infer<typeof saveSearchSchema>;
