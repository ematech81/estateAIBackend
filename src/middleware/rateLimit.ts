import { Request, RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env';

// Off in tests, which register and log in far more often than a person would.
// tests/rateLimit.test.ts switches it on.
export const rateLimitSettings = { enabled: env.NODE_ENV !== 'test' };

const MINUTE = 60_000;

interface LimitOptions {
  windowMs: number;
  limit: number;
  // Defaults to the caller's IP address.
  key?: (req: Request) => string;
  failuresOnly?: boolean;
  message?: string;
}

// Counts are held in memory: they reset on deploy and are per server instance.
function limiter({ windowMs, limit, key, failuresOnly, message }: LimitOptions): RequestHandler {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => !rateLimitSettings.enabled,
    skipSuccessfulRequests: failuresOnly,
    keyGenerator: (req) => key?.(req) ?? ipKeyGenerator(req.ip ?? ''),
    handler: (_req, res) => {
      res.status(429).json({
        error: 'TooManyRequests',
        message: message ?? 'Too many attempts. Please wait a few minutes and try again.',
      });
    },
  });
}

const emailOf = (req: Request) => String(req.body?.email ?? '').trim().toLowerCase().slice(0, 254);
const userOf = (req: Request) => req.user?.sub ?? ipKeyGenerator(req.ip ?? '');

// Many phone users share one IP address, so the tight login limit is per IP
// AND email, and the IP-only limit is generous. Both count failures only.
export const loginLimits = [
  limiter({ windowMs: 15 * MINUTE, limit: 100, failuresOnly: true }),
  limiter({
    windowMs: 15 * MINUTE,
    limit: 10,
    failuresOnly: true,
    key: (req) => `${ipKeyGenerator(req.ip ?? '')}|${emailOf(req)}`,
  }),
];

export const registerLimit = limiter({ windowMs: 60 * MINUTE, limit: 20 });

// Per email so nobody's inbox can be flooded, whether or not the account exists.
export const forgotPasswordLimits = [
  limiter({ windowMs: 60 * MINUTE, limit: 20 }),
  limiter({ windowMs: 60 * MINUTE, limit: 3, key: emailOf }),
];

export const resetPasswordLimit = limiter({ windowMs: 15 * MINUTE, limit: 20 });

// These run after requireAuth, so they count per account.
export const resendVerificationLimit = limiter({ windowMs: 60 * MINUTE, limit: 10, key: userOf });
export const changePasswordLimit = limiter({ windowMs: 15 * MINUTE, limit: 10, key: userOf, failuresOnly: true });
export const uploadSignatureLimit = limiter({ windowMs: 60 * MINUTE, limit: 60, key: userOf });

// Agents' phone and email are public on request, so slow down bulk collection.
// The visitor id is chosen by the client, hence the IP-only cap as well.
export const contactLimits = [
  limiter({ windowMs: 60 * MINUTE, limit: 100 }),
  limiter({
    windowMs: 60 * MINUTE,
    limit: 30,
    key: (req) => `${ipKeyGenerator(req.ip ?? '')}|${String(req.body?.visitorId ?? '').slice(0, 64)}`,
  }),
];

// A daily allowance per account for AI drafts.
export const draftLimit = limiter({
  windowMs: 24 * 60 * MINUTE,
  limit: 20,
  key: userOf,
  message: "You've used today's 20 AI drafts. You can still fill in the form yourself.",
});

export const eventLimit = limiter({ windowMs: 15 * MINUTE, limit: 600 });
