import { Router } from 'express';
import { optionalAuth, requireAuth, requireVerifiedEmail } from '../../middleware/auth.middleware';
import { contactLimits, draftLimit } from '../../middleware/rateLimit';
import { create, dismissApproval, generateDraft, getById, getContact, listMine, quota, remove, search, setAvailability, update } from './listing.controller';
import { report } from '../reports/report.controller';

export const listingRouter = Router();

// Public. '/mine' is a literal path and must stay registered before the
// '/:id' param route below it, or Express would treat "mine" as an id.
listingRouter.get('/', search);
listingRouter.get('/mine', requireAuth, listMine);
listingRouter.get('/quota', requireAuth, quota);
listingRouter.get('/:id', getById);
listingRouter.post('/:id/contact', contactLimits, optionalAuth, getContact);
listingRouter.post('/:id/report', optionalAuth, report);

// Authenticated.
listingRouter.post('/draft', requireAuth, requireVerifiedEmail, draftLimit, generateDraft);
listingRouter.post('/', requireAuth, create);
listingRouter.patch('/:id', requireAuth, update);
listingRouter.post('/:id/dismiss-approval', requireAuth, dismissApproval);
listingRouter.delete('/:id', requireAuth, remove);
listingRouter.patch('/:id/availability', requireAuth, setAvailability);
