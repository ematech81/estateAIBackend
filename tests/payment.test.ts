import crypto from 'crypto';
import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import { Payment } from '../src/models/Payment';
import { env } from '../src/config/env';
import { handleChargeSuccess, verifyKorapaySignature } from '../src/modules/payments/payment.service';

const app = createApp();

beforeAll(async () => {
  await startTestDB();
});

afterAll(async () => {
  await stopTestDB();
});

afterEach(async () => {
  await clearTestDB();
});

async function registerAndLogin(email = 'agent@example.com') {
  const res = await request(app).post('/api/auth/register').send({
    email,
    password: 'supersecret123',
    name: 'Chinedu Okafor',
    role: 'agent',
  });
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

const paid = (amount: number) => ({ status: 'success', amount, currency: 'NGN' });
const PRICE: Record<string, number> = { 'EST-test-ref-1': 15000, 'EST-test-ref-2': 5000, 'EST-does-not-exist': 5000 };

describe('verifyKorapaySignature', () => {
  const secret = 'test-korapay-secret';
  const data = { reference: 'EST-abc123', status: 'success', amount: 5000 };

  it('accepts a correctly computed HMAC-SHA256 signature', () => {
    const validSignature = crypto.createHmac('sha256', secret).update(JSON.stringify(data)).digest('hex');
    expect(verifyKorapaySignature(data, validSignature, secret)).toBe(true);
  });

  it('rejects a forged/incorrect signature', () => {
    expect(verifyKorapaySignature(data, 'a'.repeat(64), secret)).toBe(false);
  });

  it('rejects a signature computed with the wrong secret', () => {
    const wrongSecretSignature = crypto.createHmac('sha256', 'someone-elses-secret').update(JSON.stringify(data)).digest('hex');
    expect(verifyKorapaySignature(data, wrongSecretSignature, secret)).toBe(false);
  });

  it('rejects when no secret is configured (secure-by-default)', () => {
    const validSignature = crypto.createHmac('sha256', secret).update(JSON.stringify(data)).digest('hex');
    expect(verifyKorapaySignature(data, validSignature, undefined)).toBe(false);
  });

  it('rejects when no signature header is present', () => {
    expect(verifyKorapaySignature(data, undefined, secret)).toBe(false);
  });
});

describe('handleChargeSuccess', () => {
  it('activates the purchased plan with the correct expiry, for the right user', async () => {
    const { userId } = await registerAndLogin();
    await Payment.create({
      user: userId,
      plan: 'premium',
      amount: 15000,
      currency: 'NGN',
      checkoutReference: 'EST-test-ref-1',
      status: 'pending',
    });

    const before = Date.now();
    await handleChargeSuccess('EST-test-ref-1', paid(PRICE['EST-test-ref-1']));

    const user = await User.findById(userId);
    expect(user!.planTier).toBe('premium');
    expect(user!.planExpiresAt!.getTime()).toBeGreaterThan(before + 29 * 86_400_000);
    expect(user!.planExpiresAt!.getTime()).toBeLessThan(before + 31 * 86_400_000);

    const payment = await Payment.findOne({ checkoutReference: 'EST-test-ref-1' });
    expect(payment!.status).toBe('success');
  });

  it('is idempotent — processing the same reference twice does not re-extend the expiry', async () => {
    const { userId } = await registerAndLogin();
    await Payment.create({
      user: userId,
      plan: 'basic',
      amount: 5000,
      currency: 'NGN',
      checkoutReference: 'EST-test-ref-2',
      status: 'pending',
    });

    await handleChargeSuccess('EST-test-ref-2', paid(PRICE['EST-test-ref-2']));
    const firstExpiry = (await User.findById(userId))!.planExpiresAt!.getTime();

    // Simulate the router's retry delivering the same webhook again.
    await handleChargeSuccess('EST-test-ref-2', paid(PRICE['EST-test-ref-2']));
    const secondExpiry = (await User.findById(userId))!.planExpiresAt!.getTime();

    expect(secondExpiry).toBe(firstExpiry);
  });

  it('is a silent no-op for a reference that does not exist', async () => {
    await expect(handleChargeSuccess('EST-does-not-exist', paid(PRICE['EST-does-not-exist']))).resolves.toBeUndefined();
  });
});

describe('POST /api/payments/checkout', () => {
  it('requires auth', async () => {
    const res = await request(app).post('/api/payments/checkout').send({ plan: 'basic' });
    expect(res.status).toBe(401);
  });

  it('rejects an invalid plan', async () => {
    const { token } = await registerAndLogin();
    const res = await request(app)
      .post('/api/payments/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ plan: 'free' }); // not payable

    expect(res.status).toBe(400);
  });

  it('returns a clear 500 when KoraPay is not configured (the test-env default)', async () => {
    const { token } = await registerAndLogin();
    const res = await request(app)
      .post('/api/payments/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ plan: 'basic' });

    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/not configured/i);
  });
});

describe('POST /api/webhooks/korapay', () => {
  it('rejects a request with a missing/invalid signature (secure-by-default when unconfigured)', async () => {
    const res = await request(app)
      .post('/api/webhooks/korapay')
      .send({ event: 'charge.success', data: { reference: 'EST-whatever', status: 'success' } });

    expect(res.status).toBe(401);
  });

  it('does not require auth (no 401 from requireAuth for a missing token — the signature check is the real gate)', async () => {
    // Distinguishes "rejected because no auth token" (would mean requireAuth
    // was wrongly applied) from "rejected because signature invalid" (the
    // correct, intended reason) — both currently 401, so assert the
    // message is the signature one, not requireAuth's.
    const res = await request(app).post('/api/webhooks/korapay').send({});
    expect(res.body.message).toMatch(/signature/i);
  });
});

async function pendingPayment(userId: string, reference: string) {
  await Payment.create({
    user: userId,
    plan: 'basic',
    amount: 5000,
    currency: 'NGN',
    checkoutReference: reference,
    status: 'pending',
  });
}

describe('amount and currency check', () => {
  it.each([
    ['too little', { status: 'success', amount: 100, currency: 'NGN' }],
    ['the wrong currency', { status: 'success', amount: 5000, currency: 'USD' }],
  ])('does not activate when the charge is %s', async (_label, charge) => {
    const { userId } = await registerAndLogin();
    await pendingPayment(userId, 'EST-bad');

    await handleChargeSuccess('EST-bad', charge);

    expect((await User.findById(userId))!.planTier).toBe('free');
    expect((await Payment.findOne({ checkoutReference: 'EST-bad' }))!.status).toBe('pending');
  });
});

describe('GET /api/payments/:reference', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
    env.KORAPAY_SECRET_KEY = '';
  });

  function korapayAnswers(data: object) {
    env.KORAPAY_SECRET_KEY = 'sk_test_fake';
    const mock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data }) });
    global.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  const check = (token: string, reference: string) =>
    request(app).get(`/api/payments/${reference}`).set('Authorization', `Bearer ${token}`);

  it('activates a pending payment that KoraPay says was paid', async () => {
    const { token, userId } = await registerAndLogin();
    await pendingPayment(userId, 'EST-lost-webhook');
    korapayAnswers({ status: 'success', amount: '5000.00', currency: 'NGN' });

    const res = await check(token, 'EST-lost-webhook');

    expect(res.body).toEqual({ status: 'success', plan: 'basic' });
    expect((await User.findById(userId))!.planTier).toBe('basic');
  });

  it('stays pending while KoraPay has not been paid', async () => {
    const { token, userId } = await registerAndLogin();
    await pendingPayment(userId, 'EST-unpaid');
    korapayAnswers({ status: 'processing', amount: '5000.00', currency: 'NGN' });

    const res = await check(token, 'EST-unpaid');

    expect(res.body.status).toBe('pending');
    expect((await User.findById(userId))!.planTier).toBe('free');
  });

  it("never reveals or activates someone else's payment", async () => {
    const owner = await registerAndLogin();
    const other = await registerAndLogin('other@example.com');
    await pendingPayment(owner.userId, 'EST-private');
    const mock = korapayAnswers({ status: 'success', amount: '5000.00', currency: 'NGN' });

    const res = await check(other.token, 'EST-private');

    expect(res.status).toBe(404);
    expect(mock).not.toHaveBeenCalled();
  });
});

describe('POST /api/payments/cancel', () => {
  const cancel = (token: string) =>
    request(app).post('/api/payments/cancel').set('Authorization', `Bearer ${token}`);

  it('ends the active plan, and a repeated webhook does not bring it back', async () => {
    const { token, userId } = await registerAndLogin();
    await pendingPayment(userId, 'EST-cancel');
    await handleChargeSuccess('EST-cancel', paid(5000));

    const res = await cancel(token);

    expect(res.status).toBe(200);
    expect(res.body.user.planTier).toBe('free');
    await handleChargeSuccess('EST-cancel', paid(5000));
    expect((await User.findById(userId))!.planTier).toBe('free');
  });

  it('refuses when there is no active plan', async () => {
    const { token } = await registerAndLogin();
    expect((await cancel(token)).status).toBe(400);
  });
});
