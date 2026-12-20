import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import { uploadSignatureLimit } from '../../middleware/rateLimit';
import { signature } from './upload.controller';

export const uploadRouter = Router();

// Auth-gated so random visitors can't spend our Cloudinary quota.
uploadRouter.post('/signature', requireAuth, uploadSignatureLimit, signature);
