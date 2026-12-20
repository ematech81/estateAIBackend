import express, { Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env';
import { parseOrigins } from './config/origins';
import { ApiError } from './utils/ApiError';
import { authRouter } from './modules/auth/auth.routes';
import { listingRouter } from './modules/listings/listing.routes';
import { userRouter } from './modules/users/user.routes';
import { eventRouter } from './modules/events/event.routes';
import { adminRouter } from './modules/admin/admin.routes';
import { uploadRouter } from './modules/uploads/upload.routes';
import { analyticsRouter } from './modules/analytics/analytics.routes';
import { savedSearchRouter } from './modules/savedSearches/savedSearch.routes';
import { blogRouter } from './modules/blog/blog.routes';
import { blogAdminRouter } from './modules/blogAdmin/blogAdmin.routes';
import { korapayWebhookRouter, paymentRouter } from './modules/payments/payment.routes';
import { errorHandler, notFoundHandler } from './middleware/error.middleware';

// In production, only the configured origins are allowed: WEB_ORIGIN (the
// public site) and ADMIN_ORIGIN (the admin dashboard), either of which may
// be a comma-separated list. In development,
// accept any localhost/127.0.0.1 origin regardless of port — Next.js's dev
// server auto-picks the next free port if its default is already taken
// (e.g. by an unrelated project also running locally), so pinning WEB_ORIGIN
// to one port makes CORS fail unpredictably rather than reflecting an actual
// security decision.
const corsOrigin: cors.CorsOptions['origin'] =
  env.NODE_ENV === 'production'
    ? parseOrigins(env.WEB_ORIGIN, env.ADMIN_ORIGIN)
    : (origin, callback) => {
        if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
          callback(null, true);
        } else {
          // A plain Error here falls through to the generic error handler's
          // 500 branch, masking a routine "wrong/missing origin" rejection
          // as an opaque server failure — exactly the kind of thing that
          // makes a misconfigured NODE_ENV/WEB_ORIGIN look like a backend
          // outage instead of what it actually is.
          callback(ApiError.forbidden('Not allowed by CORS'));
        }
      };

export function createApp(): Express {
  const app = express();

  // Railway puts one proxy in front of the app; without this every visitor
  // would appear to have the proxy's address and share one rate limit.
  if (env.NODE_ENV === 'production') app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: corsOrigin }));
  app.use(express.json());
  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

  app.use('/api/auth', authRouter);
  app.use('/api/listings', listingRouter);
  app.use('/api/users', userRouter);
  app.use('/api/saved-searches', savedSearchRouter);
  app.use('/api/events', eventRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/uploads', uploadRouter);
  app.use('/api/analytics', analyticsRouter);
  app.use('/api/blog', blogRouter);
  app.use('/api/blog-admin', blogAdminRouter);
  app.use('/api/payments', paymentRouter);
  // This exact path is what ROUTE_EST points to on the shared
  // korapay-webhook-router once this app is deployed.
  app.use('/api/webhooks/korapay', korapayWebhookRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
