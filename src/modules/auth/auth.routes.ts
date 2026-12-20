import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.middleware';
import {
  forgotPasswordLimits,
  loginLimits,
  registerLimit,
  resendVerificationLimit,
  resetPasswordLimit,
} from '../../middleware/rateLimit';
import {
  forgotPassword,
  login,
  register,
  resendVerification,
  resetPasswordHandler,
  verifyEmailHandler,
} from './auth.controller';

export const authRouter = Router();

authRouter.post('/register', registerLimit, register);
authRouter.post('/login', loginLimits, login);
authRouter.post('/forgot-password', forgotPasswordLimits, forgotPassword);
authRouter.post('/reset-password', resetPasswordLimit, resetPasswordHandler);
authRouter.post('/verify-email', requireAuth, verifyEmailHandler);
authRouter.post('/resend-verification', requireAuth, resendVerificationLimit, resendVerification);
