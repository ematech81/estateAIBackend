import { Router } from 'express';
import { optionalAuth } from '../../middleware/auth.middleware';
import { eventLimit } from '../../middleware/rateLimit';
import { track } from './event.controller';

export const eventRouter = Router();

eventRouter.post('/', eventLimit, optionalAuth, track);
