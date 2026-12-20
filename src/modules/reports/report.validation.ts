import { z } from 'zod';
import { REPORT_REASONS } from '../../models/ListingReport';

export const createReportSchema = z.object({
  reason: z.enum(REPORT_REASONS),
  details: z.string().trim().max(1000).optional(),
});

export const listReportsSchema = z.object({
  status: z.enum(['open', 'resolved']).default('open'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const updateReportSchema = z.object({ status: z.enum(['open', 'resolved']) });
