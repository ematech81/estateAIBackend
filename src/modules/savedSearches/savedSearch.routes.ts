import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { ApiError } from '../../utils/ApiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { deleteSavedSearch, listSavedSearches, saveSearch, setSavedSearchAlerts } from './savedSearch.service';
import { saveSearchSchema, updateSavedSearchSchema } from './savedSearch.validation';

export const savedSearchRouter = Router();
savedSearchRouter.use(requireAuth);

savedSearchRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    if (!req.user) throw ApiError.unauthorized();
    res.json({ searches: await listSavedSearches(req.user.sub) });
  }),
);

savedSearchRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    if (!req.user) throw ApiError.unauthorized();
    const input = saveSearchSchema.parse(req.body);
    res.status(201).json({ search: await saveSearch(req.user.sub, input) });
  }),
);

savedSearchRouter.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!req.user) throw ApiError.unauthorized();
    const { alerts } = updateSavedSearchSchema.parse(req.body);
    res.json({ search: await setSavedSearchAlerts(req.user.sub, req.params.id, alerts) });
  }),
);

savedSearchRouter.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    if (!req.user) throw ApiError.unauthorized();
    await deleteSavedSearch(req.user.sub, req.params.id);
    res.status(204).end();
  }),
);
