import { isDeepStrictEqual } from 'util';
import { Types, isValidObjectId } from 'mongoose';
import { Property } from '../../models/Property';
import { User } from '../../models/User';
import { DeletedListing } from '../../models/DeletedListing';
import { Lead } from '../../models/Lead';
import { PropertyEvent } from '../../models/PropertyEvent';
import { ApiError } from '../../utils/ApiError';
import { assertOwnPhotos } from '../../utils/photoUrls';
import { deleteUnusedPhotos } from '../../services/media/photoCleanup';
import { PLANS, PAYABLE_PLANS, PlanTier } from '../../config/plans';
import { getEffectivePlanTier } from '../../services/plans/plan.service';
import { buildSearchFilter } from './listing.filter';
import {
  AvailabilityInput,
  CreateListingInput,
  MAX_PHOTOS,
  SearchListingsInput,
  UpdateListingInput,
} from './listing.validation';

type PopulatedCreator = { verificationStatus?: string; planTier?: PlanTier; planExpiresAt?: Date; suspended?: boolean };

// Shared by searchListings and getListingById — strips createdBy down to
// the derived fields the UI/SEO logic actually needs (Section 13.5: never
// expose sensitive agent/user info unnecessarily — no email/phone/raw
// plan-tier string ever leaves this function).
type WithPopulatedCreator = { createdBy: unknown; toObject: () => Record<string, unknown> };
function toPublicListing(listing: WithPopulatedCreator) {
  const { createdBy, ...rest } = listing.toObject();
  const creator = createdBy as PopulatedCreator | undefined;
  const agentVerified = creator?.verificationStatus === 'verified';
  const effectiveTier: PlanTier = creator
    ? getEffectivePlanTier({ planTier: creator.planTier ?? 'free', planExpiresAt: creator.planExpiresAt })
    : 'free';
  return {
    ...rest,
    agentVerified,
    // "Featured Lister" badge on Basic/Premium listings — makes the
    // "priority on search results" feature actually visible, not just an
    // invisible sort order.
    featured: effectiveTier !== 'free',
    googleIndexable: PLANS[effectiveTier].googleIndexable,
  };
}

const CREATOR_PLAN_FIELDS = 'verificationStatus planTier planExpiresAt suspended';

export async function createListing(userId: string, input: CreateListingInput) {
  const user = await User.findById(userId);
  if (!user) {
    throw ApiError.unauthorized();
  }

  const effectiveTier = getEffectivePlanTier(user);
  const quota = PLANS[effectiveTier].listingQuotaPerMonth;
  if (quota !== Infinity) {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);
    const [existing, deleted] = await Promise.all([
      Property.countDocuments({ createdBy: userId, createdAt: { $gte: startOfMonth } }),
      DeletedListing.countDocuments({ userId, listingCreatedAt: { $gte: startOfMonth } }),
    ]);
    const countThisMonth = existing + deleted;
    if (countThisMonth >= quota) {
      throw ApiError.forbidden(
        `You've reached your ${PLANS[effectiveTier].name} plan's limit of ${quota} listing${quota === 1 ? '' : 's'} this month. Upgrade to list more.`,
      );
    }
  }

  assertOwnPhotos(input.media);

  const listing = await Property.create({
    ...input,
    source: 'internal',
    createdBy: new Types.ObjectId(userId),
    // Nothing is public until an admin approves it (admin.service reviewListing,
    // which also sends the new-listing emails).
    status: 'pending_review',
    needsReview: true,
    submittedAt: new Date(),
  });

  return listing;
}

// Closing the "your listing was approved" message. updatedAt is left alone:
// it tells an admin whether the listing changed while being reviewed.
export async function dismissApprovalNotice(userId: string, listingId: string) {
  if (!isValidObjectId(listingId)) {
    throw ApiError.notFound('Listing not found');
  }
  const result = await Property.updateOne(
    { _id: listingId, createdBy: userId },
    { approvalNoticePending: false },
    { timestamps: false },
  );
  if (!result.matchedCount) {
    throw ApiError.notFound('Listing not found');
  }
}

export async function getMyListings(userId: string) {
  return Property.find({ createdBy: userId }).sort({ createdAt: -1 });
}

// Public search. Intentionally basic — plain text/city matching, not the AI
// relevance-ranking "matching engine" from Section 9 (not built yet). Only
// approved (`active`) listings are public.
export async function searchListings({
  q,
  city,
  state,
  limit,
  page,
  international,
  propertyType,
  minPrice,
  maxPrice,
  agentId,
  featured,
}: SearchListingsInput) {
  const filter = buildSearchFilter({ q, city, state, international, propertyType, minPrice, maxPrice, agentId });

  const skip = (page - 1) * limit;
  const now = new Date();

  // Aggregation (not a plain .find().sort()) because "priority on search
  // results" sorts by the LISTING OWNER's plan, a joined field — Mongoose
  // can't sort by a populated field's value without one. Paid (effective,
  // non-expired) listings sort first, then most-recent within each tier.
  // Listings of a suspended agent are hidden along with their account.
  const visibleListings = [
    { $match: filter },
    {
      $lookup: {
        from: 'users',
        localField: 'createdBy',
        foreignField: '_id',
        as: 'creator',
      },
    },
    { $unwind: '$creator' },
    { $match: { 'creator.suspended': { $ne: true } } },
    ...(featured
      ? [{ $match: { 'creator.planTier': { $in: [...PAYABLE_PLANS] }, 'creator.planExpiresAt': { $gt: now } } }]
      : []),
  ];

  const [listings, total] = await Promise.all([
    Property.aggregate([
      ...visibleListings,
      {
        $addFields: {
          agentVerified: { $eq: ['$creator.verificationStatus', 'verified'] },
          _planActive: { $and: [{ $ne: ['$creator.planTier', 'free'] }, { $gt: ['$creator.planExpiresAt', now] }] },
          _searchPriority: {
            $switch: {
              branches: [
                {
                  case: {
                    $and: [{ $eq: ['$creator.planTier', 'premium'] }, { $gt: ['$creator.planExpiresAt', now] }],
                  },
                  then: PLANS.premium.searchPriority,
                },
                {
                  case: {
                    $and: [{ $eq: ['$creator.planTier', 'basic'] }, { $gt: ['$creator.planExpiresAt', now] }],
                  },
                  then: PLANS.basic.searchPriority,
                },
              ],
              default: PLANS.free.searchPriority,
            },
          },
        },
      },
      { $addFields: { featured: '$_planActive' } },
      { $sort: { _searchPriority: -1, createdAt: -1 } },
      { $skip: skip },
      { $limit: limit },
      { $project: { creator: 0, _planActive: 0, _searchPriority: 0 } },
    ]),
    Property.aggregate<{ n: number }>([...visibleListings, { $count: 'n' }]).then((rows) => rows[0]?.n ?? 0),
  ]);

  return {
    listings,
    total,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(total / limit)),
  };
}

// Public single-listing fetch — same visibility rule as search (only active),
// so an unapproved listing can't be viewed just by guessing its id.
export async function getListingById(id: string) {
  // A public route gets hit with arbitrary garbage in the URL far more than
  // the auth-gated ones — a malformed id should 404, not fall through to a
  // Mongoose CastError and a generic 500.
  if (!isValidObjectId(id)) {
    throw ApiError.notFound('Listing not found');
  }

  const listing = await Property.findOne({ _id: id, status: 'active' }).populate<{
    createdBy: PopulatedCreator;
  }>('createdBy', CREATOR_PLAN_FIELDS);

  if (!listing || listing.createdBy?.suspended) {
    throw ApiError.notFound('Listing not found');
  }

  return toPublicListing(listing);
}

// Agent contact details for a listing. Deliberately a separate call from
// getListingById — email/phone never ride along on the public listing/search
// payloads, so they only leave the API when a seeker explicitly asks for them
// (after accepting the "EstateAI is only a platform" notice in the web UI).
export async function getListingContact(id: string) {
  if (!isValidObjectId(id)) {
    throw ApiError.notFound('Listing not found');
  }

  const listing = await Property.findOne({ _id: id, status: 'active' }).populate<{
    createdBy: { name: string; email: string; phone?: string; businessName?: string; suspended?: boolean } | null;
  }>('createdBy', 'name email phone businessName suspended');

  if (!listing || !listing.createdBy || listing.createdBy.suspended) {
    throw ApiError.notFound('Listing not found');
  }

  const { name, email, phone, businessName } = listing.createdBy;
  return { name, email, phone, businessName };
}

export async function updateListing(userId: string, listingId: string, input: UpdateListingInput) {
  if (!isValidObjectId(listingId)) {
    throw ApiError.notFound('Listing not found');
  }
  const listing = await Property.findById(listingId);
  if (!listing) {
    throw ApiError.notFound('Listing not found');
  }
  if (listing.createdBy.toString() !== userId) {
    throw ApiError.forbidden('You do not have access to this listing');
  }

  if (input.media && input.media.length > Math.max(MAX_PHOTOS, listing.media.length)) {
    throw ApiError.badRequest(`A listing can have at most ${MAX_PHOTOS} photos`);
  }

  if (input.media) assertOwnPhotos(input.media, listing.media);

  const before = reviewedContent(listing);
  const wasLive = listing.status === 'active';
  Object.assign(listing, input);
  await listing.validate();

  // Any real change goes back to an admin; saving without changes doesn't.
  if (!isDeepStrictEqual(before, reviewedContent(listing)) && listing.status !== 'draft') {
    listing.needsReview = true;
    // Listings that were live before approvals existed count as already announced.
    if (wasLive && !listing.approvedAt) listing.approvedAt = listing.createdAt;
    if (listing.status === 'active' || listing.status === 'rejected') {
      listing.status = 'pending_review';
      listing.submittedAt = new Date();
      listing.rejectionReason = undefined;
    }
  }

  await listing.save();
  return listing;
}

// The parts of a listing an admin approves, as plain comparable data.
function reviewedContent(listing: { toObject: () => unknown }): unknown {
  const { title, description, listingType, propertyType, price, fees, location, specifications, media } =
    listing.toObject() as Record<string, unknown>;
  return JSON.parse(
    JSON.stringify({ title, description, listingType, propertyType, price, fees, location, specifications, media }),
  );
}

// Marks a listing sold/rented/withdrawn (hiding it from every public query,
// which only ever return active) or restores it. The record,
// its photos and its visitor stats all stay in the owner's dashboard.
export async function setListingAvailability(userId: string, listingId: string, { available, reason }: AvailabilityInput) {
  if (!isValidObjectId(listingId)) {
    throw ApiError.notFound('Listing not found');
  }
  const listing = await Property.findById(listingId);
  if (!listing) {
    throw ApiError.notFound('Listing not found');
  }
  if (listing.createdBy.toString() !== userId) {
    throw ApiError.forbidden('You do not have access to this listing');
  }
  if (listing.status === 'draft') {
    throw ApiError.badRequest('Drafts are not published, so they cannot be marked available or unavailable');
  }
  // Taken down by an admin for moderation — only an admin can put it back.
  if (listing.unavailableReason === 'removed') {
    throw ApiError.forbidden('This listing was removed by EstateAI. Contact support if you think this is a mistake.');
  }

  if (listing.status === 'rejected') {
    throw ApiError.badRequest('This listing was not approved. Edit it to send it for review again.');
  }

  if (available) {
    if (listing.needsReview && listing.status !== 'pending_review') listing.submittedAt = new Date();
    listing.status = listing.needsReview ? 'pending_review' : 'active';
    listing.unavailableReason = undefined;
    listing.unavailableAt = undefined;
  } else {
    // "Sold" only makes sense for a sale; "rented" only for rent/shortlet.
    if (reason === 'sold' && listing.listingType !== 'sale') {
      throw ApiError.badRequest('Only a property listed for sale can be marked as sold');
    }
    if (reason === 'rented' && listing.listingType === 'sale') {
      throw ApiError.badRequest('A property listed for sale cannot be marked as rented');
    }
    listing.status = 'inactive';
    listing.unavailableReason = reason;
    listing.unavailableAt = new Date();
  }

  await listing.save();
  return listing;
}

// Permanent: the listing, its leads, its visitor stats and its photos all go. (Marking a
// listing sold or withdrawn is the reversible option.)
export async function deleteListing(userId: string, listingId: string): Promise<void> {
  if (!isValidObjectId(listingId)) {
    throw ApiError.notFound('Listing not found');
  }
  const listing = await Property.findById(listingId);
  if (!listing) {
    throw ApiError.notFound('Listing not found');
  }
  if (listing.createdBy.toString() !== userId) {
    throw ApiError.forbidden('You do not have access to this listing');
  }
  // A moderation takedown stays on record.
  if (listing.unavailableReason === 'removed') {
    throw ApiError.forbidden('This listing was removed by EstateAI. Contact support if you think this is a mistake.');
  }

  await DeletedListing.create({ userId: listing.createdBy, listingCreatedAt: listing.createdAt });
  await Promise.all([
    Lead.deleteMany({ property: listing._id }),
    PropertyEvent.deleteMany({ property: listing._id }),
  ]);
  await listing.deleteOne();
  await deleteUnusedPhotos(listing.media);
}
