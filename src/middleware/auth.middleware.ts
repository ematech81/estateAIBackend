import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { ApiError } from '../utils/ApiError';
import { User, UserRole } from '../models/User';

export interface AuthTokenPayload {
  sub: string; // user id
  role: UserRole;
  tv?: number; // User.tokenVersion when issued; absent on older tokens
  exp?: number;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthTokenPayload;
    }
  }
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw ApiError.unauthorized('Missing or malformed Authorization header');
  }

  const token = header.slice('Bearer '.length);
  let payload: AuthTokenPayload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] }) as AuthTokenPayload;
  } catch {
    throw ApiError.unauthorized('Invalid or expired token');
  }

  // A JWT stays valid until it expires, so suspension, a changed password and
  // the current role are checked against the database — one indexed lookup
  // per authenticated request.
  User.findById(payload.sub)
    .select('suspended role tokenVersion')
    .then((user) => {
      if (!user || (payload.tv ?? 0) !== (user.tokenVersion ?? 0)) {
        next(ApiError.unauthorized('Your session has ended. Please log in again.'));
        return;
      }
      if (user.suspended) {
        next(ApiError.forbidden('Your account has been suspended. Contact EstateAI support.'));
        return;
      }
      req.user = { ...payload, role: user.role };
      next();
    })
    .catch(next);
}

// Used after requireAuth, on actions that cost money per call.
export function requireVerifiedEmail(req: Request, _res: Response, next: NextFunction): void {
  User.exists({ _id: req.user?.sub, emailVerified: true })
    .then((verified) => {
      if (verified) next();
      else next(ApiError.forbidden('Verify your email to use AI drafting. You can still fill in the form yourself.'));
    })
    .catch(next);
}

// Always used after requireAuth (which populates req.user from the JWT) —
// checks the role requireAuth has just read from the database.
// There's no self-serve way to become an admin; role is only ever set via
// scripts/promoteToAdmin.ts.
export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    throw ApiError.unauthorized();
  }
  if (req.user.role !== 'admin') {
    throw ApiError.forbidden('Admin access required');
  }
  next();
}

// For public routes that behave slightly differently for a logged-in agent
// (e.g. not counting their own views). A missing or bad token is simply
// treated as "anonymous visitor" — never an error.
export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    try {
      req.user = jwt.verify(header.slice('Bearer '.length), env.JWT_SECRET, { algorithms: ['HS256'] }) as AuthTokenPayload;
    } catch {
      // ignore — treat as anonymous
    }
  }
  next();
}
