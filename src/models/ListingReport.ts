import { Schema, model, Document, Types } from 'mongoose';

export const REPORT_REASONS = ['scam', 'wrong_info', 'unavailable', 'duplicate', 'offensive', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export interface IListingReport extends Document {
  _id: Types.ObjectId;
  property: Types.ObjectId;
  // Kept so the report still reads sensibly if the listing is deleted.
  listingTitle: string;
  reason: ReportReason;
  details?: string;
  // The signed-in user's id, or a hash of the visitor's IP address.
  reporterKey: string;
  reporter?: Types.ObjectId;
  status: 'open' | 'resolved';
  createdAt: Date;
  updatedAt: Date;
}

const listingReportSchema = new Schema<IListingReport>(
  {
    property: { type: Schema.Types.ObjectId, ref: 'Property', required: true },
    listingTitle: { type: String, required: true },
    reason: { type: String, enum: REPORT_REASONS, required: true },
    details: { type: String, trim: true, maxlength: 1000 },
    reporterKey: { type: String, required: true },
    reporter: { type: Schema.Types.ObjectId, ref: 'User' },
    status: { type: String, enum: ['open', 'resolved'], default: 'open' },
  },
  { timestamps: true },
);

listingReportSchema.index({ status: 1, createdAt: -1 });
listingReportSchema.index({ reporterKey: 1, createdAt: -1 });

export const ListingReport = model<IListingReport>('ListingReport', listingReportSchema);
