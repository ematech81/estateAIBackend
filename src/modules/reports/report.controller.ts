import { Request, Response } from 'express';
import { asyncHandler } from '../../utils/asyncHandler';
import { createReport, listReports, reporterKeyFor, setReportStatus } from './report.service';
import { createReportSchema, listReportsSchema, updateReportSchema } from './report.validation';

export const report = asyncHandler(async (req: Request, res: Response) => {
  const input = createReportSchema.parse(req.body);
  // The last X-Forwarded-For entry is the one added by the host's proxy.
  const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim();
  const userId = req.user?.sub;
  await createReport(req.params.id, input, reporterKeyFor(userId, forwarded || req.ip || 'unknown'), userId);
  res.status(201).json({ ok: true });
});

export const reports = asyncHandler(async (req: Request, res: Response) => {
  res.status(200).json(await listReports(listReportsSchema.parse(req.query)));
});

export const updateReport = asyncHandler(async (req: Request, res: Response) => {
  const { status } = updateReportSchema.parse(req.body);
  res.status(200).json({ report: await setReportStatus(req.params.id, status) });
});
