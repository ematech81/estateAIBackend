import { Schema, model, Types } from 'mongoose';

// All that is kept of a listing its owner deleted: enough to keep it counted
// against that month's quota, so delete-and-repost can't bypass the plan limit.
export interface IDeletedListing {
  userId: Types.ObjectId;
  listingCreatedAt: Date;
}

const deletedListingSchema = new Schema<IDeletedListing>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  listingCreatedAt: { type: Date, required: true },
});
deletedListingSchema.index({ userId: 1, listingCreatedAt: 1 });

export const DeletedListing = model<IDeletedListing>('DeletedListing', deletedListingSchema);
