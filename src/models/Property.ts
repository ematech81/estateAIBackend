import { Schema, model, Document, Types } from 'mongoose';

// Canonical property schema — Section 9 of the master build prompt.
// `source` is kept for provenance/future-proofing even though it only has
// one value right now — a licensed-external-data integration (RentCast) was
// built and then deliberately removed; every listing is agent-submitted
// again, "international" now just means location.country !== 'Nigeria'.

export type PropertySource = 'internal';
export type ListingType = 'rent' | 'sale' | 'shortlet';
export type PropertyType =
  | 'apartment'
  | 'duplex'
  | 'bungalow'
  | 'terrace'
  | 'detached_house'
  | 'semi_detached_house'
  | 'land'
  | 'commercial'
  | 'other';
// New listings wait in 'pending_review' until an admin approves or rejects them.
export type PropertyStatus = 'draft' | 'pending_review' | 'active' | 'inactive' | 'rejected';
// Why a listing was taken off the market (status 'inactive'). Kept on the
// record — rather than deleting the listing — so agents retain their history
// and analytics for properties that are sold/rented/withdrawn.
// 'removed' is set only by an admin (moderation) — an agent can't undo it.
export type UnavailableReason = 'sold' | 'rented' | 'withdrawn' | 'removed';
export const UNAVAILABLE_REASONS: UnavailableReason[] = ['sold', 'rented', 'withdrawn', 'removed'];
export type PricePeriod = 'yearly' | 'monthly' | 'one_time' | 'nightly';

export interface IPropertyPrice {
  amount: number;
  currency: string;
  period: PricePeriod;
}

// Extra charges on top of the price. Agency, legal and caution apply to rent
// only; "other" applies to any listing. The total package is price + these,
// worked out when shown rather than stored.
export interface IPropertyFees {
  agency?: number;
  legal?: number;
  caution?: number;
  other?: number;
}

export interface IPropertyLocation {
  country: string;
  state?: string;
  city: string;
  district?: string;
  address?: string;
  coordinates?: { lat: number; lng: number };
}

export interface IPropertySpecifications {
  bedrooms?: number;
  bathrooms?: number;
  sizeSqm?: number;
  amenities: string[];
}

export interface IProperty extends Document {
  _id: Types.ObjectId;
  source: PropertySource;
  sourcePropertyId?: string;
  createdBy: Types.ObjectId;
  title: string;
  description: string;
  listingType: ListingType;
  propertyType: PropertyType;
  status: PropertyStatus;
  unavailableReason?: UnavailableReason;
  unavailableAt?: Date;
  // True while the current content hasn't been approved, so a withdrawn
  // listing can't be republished around the review.
  needsReview: boolean;
  submittedAt?: Date;
  // When it was first approved; new-listing emails go out only that once.
  approvedAt?: Date;
  rejectionReason?: string;
  // Set on approval, cleared when the owner closes the dashboard message.
  approvalNoticePending?: boolean;
  price: IPropertyPrice;
  fees?: IPropertyFees;
  location: IPropertyLocation;
  specifications: IPropertySpecifications;
  media: string[];
  createdAt: Date;
  updatedAt: Date;
}

const priceSchema = new Schema<IPropertyPrice>(
  {
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true, default: 'NGN' },
    period: { type: String, enum: ['yearly', 'monthly', 'one_time', 'nightly'], required: true },
  },
  { _id: false },
);

const feesSchema = new Schema<IPropertyFees>(
  {
    agency: { type: Number, min: 0 },
    legal: { type: Number, min: 0 },
    caution: { type: Number, min: 0 },
    other: { type: Number, min: 0 },
  },
  { _id: false },
);

const locationSchema = new Schema<IPropertyLocation>(
  {
    country: { type: String, required: true, default: 'Nigeria' },
    state: { type: String, trim: true },
    city: { type: String, required: true, trim: true },
    district: { type: String, trim: true },
    address: { type: String, trim: true },
    coordinates: {
      lat: { type: Number },
      lng: { type: Number },
    },
  },
  { _id: false },
);

const specificationsSchema = new Schema<IPropertySpecifications>(
  {
    bedrooms: { type: Number, min: 0 },
    bathrooms: { type: Number, min: 0 },
    sizeSqm: { type: Number, min: 0 },
    amenities: { type: [String], default: [] },
  },
  { _id: false },
);

const propertySchema = new Schema<IProperty>(
  {
    source: { type: String, enum: ['internal'], required: true, default: 'internal' },
    sourcePropertyId: { type: String },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    listingType: { type: String, enum: ['rent', 'sale', 'shortlet'], required: true },
    propertyType: {
      type: String,
      enum: [
        'apartment',
        'duplex',
        'bungalow',
        'terrace',
        'detached_house',
        'semi_detached_house',
        'land',
        'commercial',
        'other',
      ],
      required: true,
    },
    status: {
      type: String,
      enum: ['draft', 'pending_review', 'active', 'inactive', 'rejected'],
      default: 'pending_review',
    },
    unavailableReason: { type: String, enum: UNAVAILABLE_REASONS },
    unavailableAt: { type: Date },
    needsReview: { type: Boolean, default: false },
    submittedAt: { type: Date },
    approvedAt: { type: Date },
    rejectionReason: { type: String, trim: true },
    approvalNoticePending: { type: Boolean },
    price: { type: priceSchema, required: true },
    fees: { type: feesSchema },
    location: { type: locationSchema, required: true },
    specifications: { type: specificationsSchema, required: true, default: () => ({ amenities: [] }) },
    media: { type: [String], default: [] },
  },
  { timestamps: true },
);

propertySchema.pre('validate', function () {
  if (this.listingType !== 'rent' && this.fees) {
    this.fees = this.fees.other ? { other: this.fees.other } : undefined;
  }
});

propertySchema.index({ 'location.city': 1 });
propertySchema.index({ status: 1 });
propertySchema.index({ createdBy: 1 });

export const Property = model<IProperty>('Property', propertySchema);
