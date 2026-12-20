import crypto from 'crypto';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { ListingReport } from '../../models/ListingReport';
import { Property } from '../../models/Property';
import { ApiError } from '../../utils/ApiError';
import { createReportSchema, listReportsSchema } from './report.validation';

// Reporting is open to visitors, so one person can't flood the queue.
const DAILY_LIMIT = 10;

export function reporterKeyFor(userId: string | undefined, ip: string): string {
  return userId ?? `ip:${crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24)}`;
}

export async function createReport(
  listingId: string,
  input: z.infer<typeof createReportSchema>,
  reporterKey: string,
  userId?: string,
): Promise<void> {
  if (!isValidObjectId(listingId)) throw ApiError.notFound('Listing not found');
  const listing = await Property.findOne({ _id: listingId, status: 'active' }).select('title');
  if (!listing) throw ApiError.notFound('Listing not found');

  // Reporting the same listing again updates the open report.
  const existing = await ListingReport.findOne({ property: listing._id, reporterKey, status: 'open' });
  if (existing) {
    existing.set({ reason: input.reason, details: input.details });
    await existing.save();
    return;
  }

  const since = new Date(Date.now() - 86_400_000);
  if ((await ListingReport.countDocuments({ reporterKey, createdAt: { $gte: since } })) >= DAILY_LIMIT) {
    throw new ApiError(429, 'You have sent many reports today. Please try again tomorrow.');
  }

  await ListingReport.create({
    ...input,
    property: listing._id,
    listingTitle: listing.title,
    reporterKey,
    reporter: userId,
  });
}

export async function listReports({ status, page, limit }: z.infer<typeof listReportsSchema>) {
  const [reports, total] = await Promise.all([
    ListingReport.find({ status })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .select('-reporterKey')
      .populate('reporter', 'name email'),
    ListingReport.countDocuments({ status }),
  ]);
  return { reports, total, page, limit, totalPages: Math.max(1, Math.ceil(total / limit)) };
}

export async function setReportStatus(id: string, status: 'open' | 'resolved') {
  if (!isValidObjectId(id)) throw ApiError.notFound('Report not found');
  const report = await ListingReport.findByIdAndUpdate(id, { status }, { new: true }).select('-reporterKey');
  if (!report) throw ApiError.notFound('Report not found');
  return report;
}
