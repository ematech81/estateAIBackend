import { z } from 'zod';
import { normalizeCurrency } from '../../utils/currency';

export const MAX_PHOTOS = 5;
// Customers must be able to see the property, so a listing needs at least this many.
export const MIN_PHOTOS = 2;
const MIN_PHOTOS_MESSAGE = `Add at least ${MIN_PHOTOS} photos so customers can see the property.`;

// Each draft is a paid AI call, so the input is capped. The web and mobile
// text boxes use the same number.
export const MAX_DRAFT_TEXT = 4000;

export const draftRequestSchema = z.object({
  text: z
    .string()
    .min(10, 'Description is too short to extract anything useful from')
    .max(MAX_DRAFT_TEXT, `Keep the description under ${MAX_DRAFT_TEXT} characters`),
});
export type DraftRequestInput = z.infer<typeof draftRequestSchema>;

// Strict schema for actually persisting a listing. Every hard constraint the
// master build prompt calls out (price, bedrooms, location) is enforced here
// deterministically — this is the gate the AI's draft output must pass
// through before it can become a real Property document, regardless of what
// the model produced or what the agent edited it to.
export const createListingSchema = z.object({
  title: z.string().min(5).max(150),
  description: z.string().min(10).max(5000),
  listingType: z.enum(['rent', 'sale', 'shortlet']),
  propertyType: z.enum([
    'apartment',
    'duplex',
    'bungalow',
    'terrace',
    'detached_house',
    'semi_detached_house',
    'land',
    'commercial',
    'other',
  ]),
  price: z.object({
    amount: z.number().positive('Price must be greater than 0').max(1e12),
    currency: z.string().trim().min(1).default('NGN').transform(normalizeCurrency),
    period: z.enum(['yearly', 'monthly', 'one_time', 'nightly']),
  }),
  // Sending `fees` replaces the whole set; leaving it out keeps what's there.
  fees: z
    .object({
      agency: z.number().min(0).max(1e12).optional(),
      legal: z.number().min(0).max(1e12).optional(),
      caution: z.number().min(0).max(1e12).optional(),
      other: z.number().min(0).max(1e12).optional(),
    })
    .optional(),
  location: z.object({
    country: z.string().min(1).max(100).default('Nigeria'),
    state: z.string().max(100).optional(),
    city: z.string().min(1, 'City is required').max(100),
    district: z.string().max(100).optional(),
    address: z.string().max(300).optional(),
    coordinates: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
  }),
  specifications: z.object({
    bedrooms: z.number().int().min(0).max(100).optional(),
    bathrooms: z.number().int().min(0).max(100).optional(),
    sizeSqm: z.number().positive().max(100_000_000).optional(),
    amenities: z.array(z.string().max(100)).max(60, 'A listing can have at most 60 amenities').default([]),
  }),
  media: z
    .array(z.string().max(1000))
    .min(MIN_PHOTOS, MIN_PHOTOS_MESSAGE)
    .max(MAX_PHOTOS, `A listing can have at most ${MAX_PHOTOS} photos`)
    .default([]),
});
export type CreateListingInput = z.infer<typeof createListingSchema>;

// The photo limit for edits is checked in the service, so that an older listing
// with more photos can still have its other details changed.
// A photo list that is sent must still have at least MIN_PHOTOS in it. Leaving media out keeps the saved photos.
export const updateListingSchema = createListingSchema
  .partial()
  .extend({ media: z.array(z.string().max(1000)).min(MIN_PHOTOS, MIN_PHOTOS_MESSAGE).optional() });
export type UpdateListingInput = z.infer<typeof updateListingSchema>;

// Public search — deliberately loose (plain text/city match, not the AI
// relevance-ranking "matching engine" described in Section 9 of the master
// build prompt, which isn't built yet). Query params only, so everything
// coerces from strings.
export const searchListingsSchema = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  city: z.string().trim().min(1).max(100).optional(),
  // Only listings whose owner has an active paid plan.
  featured: z.enum(['true']).optional(),
  // A state name, or a major city such as Port Harcourt.
  state: z.string().trim().min(1).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(24).default(12),
  page: z.coerce.number().int().min(1).default(1),
  // International filter — no separate data source anymore (RentCast was
  // removed); "international" is just location.country !== 'Nigeria' on
  // our own agent-submitted listings.
  //
  // z.coerce.boolean() is NOT used here deliberately — it coerces via JS's
  // Boolean(), so the literal string "false" (any non-empty string, really)
  // becomes `true`. An explicit 'true'/'false' enum + transform avoids that.
  international: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  propertyType: z.enum([
    'apartment',
    'duplex',
    'bungalow',
    'terrace',
    'detached_house',
    'semi_detached_house',
    'land',
    'commercial',
    'other',
  ]).optional(),
  // Filtered on the raw price.amount regardless of currency — deliberately
  // not currency-aware/converted. Local listings are mostly NGN and
  // International mostly USD (very different scales), so a shared numeric
  // range only makes sense in the context of whichever tab is active. Known
  // simplification, not hidden.
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  // Powers the agent-detail page's "their listings" grid.
  agentId: z
    .string()
    .regex(/^[0-9a-fA-F]{24}$/, 'Invalid agent id')
    .optional(),
});
export type SearchListingsInput = z.infer<typeof searchListingsSchema>;

// Take a listing off the market (hidden from the public, kept in the agent's
// dashboard) or put it back. `reason` only applies when available is false.
export const availabilitySchema = z.object({
  available: z.boolean(),
  reason: z.enum(['sold', 'rented', 'withdrawn']).default('withdrawn'),
});
export type AvailabilityInput = z.infer<typeof availabilitySchema>;
