import { autoApprove } from './helpers/autoApprove';
import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import { PLANS } from '../src/config/plans';

const app = createApp();

beforeEach(() => autoApprove());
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
  return res.body.token as string;
}

const payload = {
  title: 'Newly built 3 bedroom duplex, Lekki Phase 1',
  description: 'Newly built 3 bedroom duplex at Lekki Phase 1, ₦8 million per year with BQ and pool.',
  listingType: 'rent',
  propertyType: 'duplex',
  price: { amount: 8_000_000, currency: 'NGN', period: 'yearly' },
  location: { country: 'Nigeria', state: 'Lagos', city: 'Lagos', district: 'Lekki Phase 1' },
  specifications: { bedrooms: 3, bathrooms: 4, amenities: ['BQ', 'swimming pool'] },
  media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
};

const post = (token: string) => request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(payload);
const quota = (token: string) => request(app).get('/api/listings/quota').set('Authorization', `Bearer ${token}`);
const setPlan = (email: string, planTier: 'basic' | 'premium', days = 30) =>
  User.updateOne({ email }, { planTier, planExpiresAt: new Date(Date.now() + days * 86_400_000) });

describe('plan rules', () => {
  it('matches the published plans', () => {
    expect(PLANS.free.listingQuotaPerMonth).toBe(2);
    expect(PLANS.free.searchPriority).toBe(0);
    expect(PLANS.free.fullStatistics).toBe(false);
    expect(PLANS.basic.priceNGN).toBe(5000);
    expect(PLANS.basic.listingQuotaPerMonth).toBe(5);
    expect(PLANS.basic.durationDays).toBe(30);
    expect(PLANS.basic.searchPriority).toBeGreaterThan(PLANS.free.searchPriority);
    expect(PLANS.basic.fullStatistics).toBe(true);
    expect(PLANS.premium.priceNGN).toBe(15000);
    expect(PLANS.premium.listingQuotaPerMonth).toBe(Infinity);
  });
});

describe('GET /api/listings/quota', () => {
  it('requires auth', async () => {
    expect((await request(app).get('/api/listings/quota')).status).toBe(401);
  });

  it('reports a Free account\'s allowance and updates as listings are created', async () => {
    const token = await registerAndLogin();
    const before = await quota(token);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ tier: 'free', planName: 'Free', limit: 2, used: 0, remaining: 2, canList: true });
    expect(new Date(before.body.resetsAt).getTime()).toBeGreaterThan(Date.now());

    await post(token);
    await post(token);
    const after = await quota(token);
    expect(after.body).toMatchObject({ used: 2, remaining: 0, canList: false });
  });

  it('Basic allows 5 a month, Premium is unlimited', async () => {
    const basicToken = await registerAndLogin('basic@example.com');
    await setPlan('basic@example.com', 'basic');
    expect((await quota(basicToken)).body).toMatchObject({ tier: 'basic', limit: 5, remaining: 5, canList: true });

    const premiumToken = await registerAndLogin('premium@example.com');
    await setPlan('premium@example.com', 'premium');
    expect((await quota(premiumToken)).body).toMatchObject({ tier: 'premium', limit: null, remaining: null, canList: true });
  });
});

describe('listing limits are enforced per plan', () => {
  it('Free: the 3rd listing in a month is refused with a machine-readable reason', async () => {
    const token = await registerAndLogin();
    expect((await post(token)).status).toBe(201);
    expect((await post(token)).status).toBe(201);

    const third = await post(token);
    expect(third.status).toBe(403);
    expect(third.body.message).toMatch(/limit of 2 listings.*upgrade/i);
    expect(third.body.details).toMatchObject({ code: 'LISTING_LIMIT_REACHED', tier: 'free', limit: 2, used: 2 });
  });

  it('Basic: 5 are allowed and the 6th is refused', async () => {
    const token = await registerAndLogin('basic@example.com');
    await setPlan('basic@example.com', 'basic');
    for (let i = 0; i < 5; i++) expect((await post(token)).status).toBe(201);

    const sixth = await post(token);
    expect(sixth.status).toBe(403);
    expect(sixth.body.details).toMatchObject({ code: 'LISTING_LIMIT_REACHED', tier: 'basic', limit: 5 });
  });

  it('Premium is never refused', async () => {
    const token = await registerAndLogin('premium@example.com');
    await setPlan('premium@example.com', 'premium');
    for (let i = 0; i < 7; i++) expect((await post(token)).status).toBe(201);
  });

  it('deleting a listing does not free up a slot', async () => {
    const token = await registerAndLogin();
    const first = await post(token);
    await post(token);
    const del = await request(app).delete(`/api/listings/${first.body.listing._id}`).set('Authorization', `Bearer ${token}`);
    expect(del.status).toBe(204);

    expect((await post(token)).status).toBe(403);
  });

  it('a lapsed paid plan falls back to the Free limit', async () => {
    const token = await registerAndLogin('lapsed@example.com');
    await setPlan('lapsed@example.com', 'basic', -1);
    expect((await quota(token)).body).toMatchObject({ tier: 'free', limit: 2 });
  });
});
