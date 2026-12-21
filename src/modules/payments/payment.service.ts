import crypto from 'crypto';
import { env } from '../../config/env';
import { ApiError } from '../../utils/ApiError';
import { PLANS, PayablePlan } from '../../config/plans';
import { IUser, User } from '../../models/User';
import { IPayment, Payment } from '../../models/Payment';
import { sendNewListingEmail } from '../../services/email/email.service';
import { getEffectivePlanTier } from '../../services/plans/plan.service';

// This app's prefix on the shared korapay-webhook-router. Every checkout
// reference is {PREFIX}-{uuid}, never the Mongo _id — the router routes on
// this prefix, and the webhook looks the Payment up by the full reference.
const REFERENCE_PREFIX = 'EST';

const KORAPAY_INITIALIZE_URL = 'https://api.korapay.com/merchant/api/v1/charges/initialize';
const KORAPAY_CHARGE_URL = 'https://api.korapay.com/merchant/api/v1/charges';
const KORAPAY_TIMEOUT_MS = 10_000;

// The parts of a KoraPay charge that decide whether a plan gets activated.
// The query endpoint returns amounts as strings ("5000.00"), webhooks as numbers.
export interface KorapayCharge {
  status?: string;
  amount?: number | string;
  currency?: string;
}

// Confirmed against developers.korapay.com/docs/checkout-redirect: POST,
// Bearer {secret key}, response is { data: { reference, checkout_url } }.
// Amount unit is under-specified in KoraPay's own docs — best available
// evidence (their card-payment examples) points to whole Naira, not kobo,
// which is what this assumes. Verify with one real small test-mode
// transaction before this ever handles a live customer, per the plan
// discussed with the user — don't just trust this comment either.
interface KorapayInitializeResponse {
  status: boolean;
  message: string;
  data: { reference: string; checkout_url: string };
}

export async function initiateCheckout(
  userId: string,
  plan: PayablePlan,
): Promise<{ checkoutUrl: string; reference: string }> {
  if (!env.KORAPAY_SECRET_KEY) {
    throw new ApiError(500, 'Payments are not configured on the server yet');
  }

  const user = await User.findById(userId);
  if (!user) {
    throw ApiError.unauthorized();
  }

  const reference = `${REFERENCE_PREFIX}-${crypto.randomUUID()}`;
  const amount = PLANS[plan].priceNGN;

  const payment = await Payment.create({
    user: user._id,
    plan,
    amount,
    currency: 'NGN',
    checkoutReference: reference,
    status: 'pending',
  });

  let body: KorapayInitializeResponse;
  try {
    const res = await fetch(KORAPAY_INITIALIZE_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${env.KORAPAY_SECRET_KEY}`,
      },
      // Deliberately no notification_url — the router (registered once,
      // directly on the KoraPay dashboard) is the only webhook destination
      // that matters; a per-transaction notification_url here would
      // bypass it and likely fail this app's own router-secret check.
      body: JSON.stringify({
        amount,
        currency: 'NGN',
        reference,
        customer: { email: user.email, name: user.name },
        redirect_url: `${env.WEB_URL}/agent/upgrade?reference=${reference}`,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`KoraPay initialize failed (${res.status}): ${errText}`);
    }
    body = (await res.json()) as KorapayInitializeResponse;
  } catch (err) {
    payment.status = 'failed';
    await payment.save();
    console.error('KoraPay checkout initialization failed:', err);
    throw new ApiError(502, 'Could not start checkout — please try again in a moment.');
  }

  payment.checkoutUrl = body.data.checkout_url;
  await payment.save();

  return { checkoutUrl: body.data.checkout_url, reference };
}

// Confirmed against developers.korapay.com/docs/webhooks: HMAC-SHA256 of
// JSON.stringify(req.body.data) — the data object only, not the full body
// — keyed with the account's secret key. Works fine against an
// already-JSON-parsed body (KoraPay's own scheme re-stringifies the parsed
// object; it isn't a raw-byte signature), so express.json() upstream is
// not a problem here.
// secretKey defaults to the real configured key (production callers never
// pass a third argument); exposed as a parameter purely so tests can
// exercise the actual HMAC math with an explicit key, independent of
// tests/setup.ts blanking KORAPAY_SECRET_KEY (env.ts's config is read once
// at process start, so a test can't un-blank it after the fact).
export function verifyKorapaySignature(
  data: unknown,
  signatureHeader: string | undefined,
  secretKey: string | undefined = env.KORAPAY_SECRET_KEY,
): boolean {
  if (!secretKey || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secretKey).update(JSON.stringify(data)).digest('hex');
  // Timing-safe compare — both must be the same length for timingSafeEqual,
  // so a length mismatch (any forged/garbage signature) is checked first.
  const expectedBuf = Buffer.from(expected, 'hex');
  const receivedBuf = Buffer.from(signatureHeader, 'hex');
  if (expectedBuf.length !== receivedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

// Idempotent: the router retries on 5xx/timeout up to 3 times, so the same
// event can arrive more than once. Re-processing an already-'success'
// Payment is a safe no-op — it never re-extends planExpiresAt or
// double-sends anything.
export async function handleChargeSuccess(reference: string, charge: KorapayCharge): Promise<void> {
  const payment = await Payment.findOne({ checkoutReference: reference });
  if (!payment) {
    console.warn('KoraPay webhook for unknown reference (not this app\'s or already deleted):', reference);
    return;
  }
  if (payment.status === 'success') {
    return; // already processed — duplicate delivery, not an error
  }
  if (!paysInFull(payment, charge)) {
    console.error('KoraPay charge does not match the expected amount or currency:', reference);
    return;
  }

  await activatePlan(payment);
}

function paysInFull(payment: IPayment, charge: KorapayCharge): boolean {
  return charge.currency === payment.currency && Number(charge.amount) >= payment.amount;
}

// The plan is set before the payment is marked 'success', so a failure in
// between is repaired by the next webhook retry or status check. Running it
// twice is harmless: the expiry is set, never added to.
async function activatePlan(payment: IPayment): Promise<void> {
  const user = await User.findById(payment.user);
  if (user) {
    const plan = PLANS[payment.plan];
    user.planTier = payment.plan;
    user.planExpiresAt = new Date(Date.now() + (plan.durationDays as number) * 24 * 60 * 60 * 1000);
    await user.save();
  }

  payment.status = 'success';
  await payment.save();
}

async function fetchKorapayCharge(reference: string): Promise<KorapayCharge | null> {
  if (!env.KORAPAY_SECRET_KEY) return null;
  try {
    const res = await fetch(`${KORAPAY_CHARGE_URL}/${encodeURIComponent(reference)}`, {
      headers: { Authorization: `Bearer ${env.KORAPAY_SECRET_KEY}` },
      signal: AbortSignal.timeout(KORAPAY_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: KorapayCharge };
    return body.data ?? null;
  } catch (err) {
    console.error('KoraPay charge lookup failed:', err);
    return null;
  }
}

// Called when the buyer comes back from checkout. If the webhook hasn't
// arrived, KoraPay is asked directly, so a lost webhook can't leave a paid
// user on the free plan. Only the buyer can look up their own reference.
export async function getPaymentStatus(
  userId: string,
  reference: string,
): Promise<{ status: 'pending' | 'success' | 'failed'; plan: PayablePlan }> {
  const payment = await Payment.findOne({ checkoutReference: reference, user: userId });
  if (!payment) {
    throw ApiError.notFound('Payment not found');
  }

  if (payment.status === 'pending') {
    const charge = await fetchKorapayCharge(reference);
    if (charge?.status === 'success' && paysInFull(payment, charge)) {
      await activatePlan(payment);
    } else if (charge?.status === 'failed') {
      return { status: 'failed', plan: payment.plan };
    }
  }

  return { status: payment.status, plan: payment.plan };
}

// Plans are one-time passes, so there is no billing to stop: cancelling just
// ends the current pass now. Payment history is kept.
export async function cancelPlan(userId: string): Promise<IUser> {
  const user = await User.findById(userId);
  if (!user) {
    throw ApiError.unauthorized();
  }
  if (getEffectivePlanTier(user) === 'free') {
    throw ApiError.badRequest('You have no active plan to cancel');
  }

  user.planTier = 'free';
  user.planExpiresAt = undefined;
  await user.save();
  return user;
}

// Fire-and-forget from listing.service.ts's createListing — a Premium
// agent's new listing triggers this. Recipients are strictly opt-in (see
// User.emailMarketingOptIn); the Privacy Policy promises no marketing
// email without it.
//
// Sequential, not Promise.all — same reasoning as the photo-upload loop in
// the listing wizard: keeps this predictable and avoids bursting Brevo
// with N simultaneous requests. Flagged simplification: at meaningful
// recipient-list scale this needs real batching/a queue, not a loop.
export async function notifyNewListingIfPremium(
  property: { _id: unknown; title: string },
  posterId: string,
): Promise<void> {
  const poster = await User.findById(posterId);
  if (!poster) return;
  if (getEffectivePlanTier(poster) !== 'premium') return;

  const recipients = await User.find({ emailMarketingOptIn: true, _id: { $ne: posterId } }).select('email name');
  const listingUrl = `${env.WEB_URL}/properties/${property._id}`;

  for (const recipient of recipients) {
    try {
      await sendNewListingEmail(recipient.email, recipient.name, property.title, listingUrl);
    } catch (err) {
      console.error('New-listing email failed for', recipient.email, err);
    }
  }
}
