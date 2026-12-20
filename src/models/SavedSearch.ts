import { Schema, model, Document, Types } from 'mongoose';
import type { PropertyType } from './Property';

export interface ISavedSearchFilters {
  q?: string;
  state?: string;
  city?: string;
  propertyType?: PropertyType;
  minPrice?: number;
  maxPrice?: number;
}

export interface ISavedSearch extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  filters: ISavedSearchFilters;
  // Email the owner when a new listing matches. Off unless they ask.
  alerts: boolean;
  createdAt: Date;
}

const filtersSchema = new Schema<ISavedSearchFilters>(
  {
    q: String,
    state: String,
    city: String,
    propertyType: String,
    minPrice: Number,
    maxPrice: Number,
  },
  { _id: false },
);

const savedSearchSchema = new Schema<ISavedSearch>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    filters: { type: filtersSchema, required: true },
    alerts: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);

export const SavedSearch = model<ISavedSearch>('SavedSearch', savedSearchSchema);
