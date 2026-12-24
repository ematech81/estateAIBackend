import { reviewListing } from '../src/modules/admin/admin.service';
import { autoApprove } from './helpers/autoApprove';
import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { setAIProvider } from '../src/services/ai/extraction.service';
import { AIProvider, ListingDraft } from '../src/services/ai/AIProvider';
import { User } from '../src/models/User';
import { Property } from '../src/models/Property';
import { env } from '../src/config/env';
import * as emailService from '../src/services/email/email.service';

// tests/setup.ts already globally mocks this module (so every registration
// email across every test file is a harmless no-op) — this just gets a
// typed handle on that same mock to assert on calls in the tests below.
const mockedSendNewListingEmail = emailService.sendNewListingEmail as jest.MockedFunction<
  typeof emailService.sendNewListingEmail
>;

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
  mockedSendNewListingEmail.mockClear();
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

const fakeDraft: ListingDraft = {
  title: 'Newly built 3 bedroom duplex, Lekki Phase 1',
  description: 'Newly built 3 bedroom duplex at Lekki Phase 1, ₦8 million per year. BQ, pool, parking, 24/7 security, prepaid meter.',
  listingType: 'rent',
  propertyType: 'duplex',
  price: { amount: 8_000_000, currency: 'NGN', period: 'yearly' },
  location: { country: 'Nigeria', state: 'Lagos', city: 'Lagos', district: 'Lekki Phase 1', address: null },
  specifications: { bedrooms: 3, bathrooms: null, sizeSqm: null, amenities: ['BQ', 'swimming pool', 'parking space', '24/7 security', 'prepaid meter'] },
};

describe('POST /api/listings/draft', () => {
  it('needs a verified email', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .post('/api/listings/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'a'.repeat(20) });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/verify your email/i);
  });

  it('rejects an over-long description', async () => {
    const token = await registerAndLogin();
    await User.updateMany({}, { emailVerified: true });
    const res = await request(app)
      .post('/api/listings/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'a'.repeat(4001) });
    expect(res.status).toBe(400);
  });

  it('requires auth', async () => {
    const res = await request(app).post('/api/listings/draft').send({ text: 'a'.repeat(20) });
    expect(res.status).toBe(401);
  });

  it('returns a structured draft from a mocked AI provider, unmodified', async () => {
    const mockProvider: AIProvider = {
      extractListingDraft: jest.fn().mockResolvedValue(fakeDraft),
    };
    setAIProvider(mockProvider);

    const token = await registerAndLogin();
    await User.updateMany({}, { emailVerified: true });
    const res = await request(app)
      .post('/api/listings/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Newly built 3 bedroom duplex at Lekki Phase 1, ₦8 million per year...' });

    expect(res.status).toBe(200);
    expect(res.body.draft).toEqual(fakeDraft);
    expect(mockProvider.extractListingDraft).toHaveBeenCalledTimes(1);
  });

  it('rejects text that is too short to be worth extracting', async () => {
    const token = await registerAndLogin();
    await User.updateMany({}, { emailVerified: true });
    const res = await request(app)
      .post('/api/listings/draft')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'too short' });

    expect(res.status).toBe(400);
  });
});

const validListingPayload = {
  title: 'Newly built 3 bedroom duplex, Lekki Phase 1',
  description: 'Newly built 3 bedroom duplex at Lekki Phase 1, ₦8 million per year with BQ and pool.',
  listingType: 'rent',
  propertyType: 'duplex',
  price: { amount: 8_000_000, currency: 'NGN', period: 'yearly' },
  location: { country: 'Nigeria', state: 'Lagos', city: 'Lagos', district: 'Lekki Phase 1' },
  specifications: { bedrooms: 3, bathrooms: 4, amenities: ['BQ', 'swimming pool'] },
  media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
};

describe('POST /api/listings', () => {
  it('creates a listing for the authenticated agent (approval is skipped here; see review.test.ts)', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);

    expect(res.status).toBe(201);
    expect(res.body.listing.status).toBe('active');
    expect(res.body.listing.source).toBe('internal');
  });

  it('rejects a listing with a non-positive price even if everything else is valid', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, price: { ...validListingPayload.price, amount: -100 } });

    expect(res.status).toBe(400);
  });

  it('rejects a listing missing a required city', async () => {
    const token = await registerAndLogin();
    const { city, ...locationWithoutCity } = validListingPayload.location;
    void city;
    const res = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, location: locationWithoutCity });

    expect(res.status).toBe(400);
  });
});

describe('GET /api/listings (search/pagination)', () => {
  // These tests are about pagination, not the listing-quota feature — bump
  // to Premium (unlimited) first so a Free plan's 2/month cap doesn't
  // silently make most of these creates fail.
  async function createNListings(token: string, n: number, email = 'agent@example.com') {
    await User.updateOne({ email }, { planTier: 'premium', planExpiresAt: new Date(Date.now() + 30 * 86_400_000) });
    for (let i = 0; i < n; i++) {
      await request(app)
        .post('/api/listings')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...validListingPayload, title: `${validListingPayload.title} #${i}` });
    }
  }

  it('defaults to 12 per page and reports pagination metadata', async () => {
    const token = await registerAndLogin();
    await createNListings(token, 15);

    const res = await request(app).get('/api/listings');

    expect(res.status).toBe(200);
    expect(res.body.listings).toHaveLength(12);
    expect(res.body).toMatchObject({ total: 15, page: 1, limit: 12, totalPages: 2 });
  });

  it('returns the remainder on page 2, with no overlap with page 1', async () => {
    const token = await registerAndLogin();
    await createNListings(token, 15);

    const page1 = await request(app).get('/api/listings?page=1');
    const page2 = await request(app).get('/api/listings?page=2');

    expect(page2.body.listings).toHaveLength(3);
    expect(page2.body.page).toBe(2);

    const page1Ids = page1.body.listings.map((l: { _id: string }) => l._id);
    const page2Ids = page2.body.listings.map((l: { _id: string }) => l._id);
    expect(page1Ids.some((id: string) => page2Ids.includes(id))).toBe(false);
  });

  it('an empty-of-results page still reports correct totals, not an error', async () => {
    const token = await registerAndLogin();
    await createNListings(token, 5);

    const res = await request(app).get('/api/listings?page=99');

    expect(res.status).toBe(200);
    expect(res.body.listings).toHaveLength(0);
    expect(res.body).toMatchObject({ total: 5, page: 99, totalPages: 1 });
  });

  it('filters by state, matching spelling variants and the city', async () => {
    const token = await registerAndLogin();
    const create = (title: string, state: string | undefined, city: string) =>
      request(app)
        .post('/api/listings')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...validListingPayload, title, location: { country: 'Nigeria', state, city } });
    // Free plan allows two listings a month.
    await create('Flat in Lekki area', 'Lagos State', 'Lekki');
    await create('House in Abuja area', 'FCT', 'Gwarinpa');

    const titles = async (query: string) =>
      (await request(app).get(`/api/listings?${query}`)).body.listings.map((l: { title: string }) => l.title);

    expect(await titles('state=Lagos')).toEqual(['Flat in Lekki area']);
    expect(await titles('state=Abuja')).toEqual(['House in Abuja area']);
    expect(await titles('state=Lekki')).toEqual(['Flat in Lekki area']);
    expect(await titles('state=Kano')).toEqual([]);
    expect(await titles('state=Lagos&q=Abuja')).toEqual([]);
  });

  it('filters by international (location.country !== Nigeria)', async () => {
    const token = await registerAndLogin();
    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload); // Nigeria
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({
        ...validListingPayload,
        location: { ...validListingPayload.location, country: 'United States', state: 'TX', city: 'Austin' },
      });

    const noFilter = await request(app).get('/api/listings');
    const internationalOnly = await request(app).get('/api/listings?international=true');
    const localOnly = await request(app).get('/api/listings?international=false');

    expect(noFilter.body.total).toBe(2);
    expect(internationalOnly.body.total).toBe(1);
    expect(internationalOnly.body.listings[0].location.country).toBe('United States');
    expect(localOnly.body.total).toBe(1);
    expect(localOnly.body.listings[0].location.country).toBe('Nigeria');
  });

  it('filters by propertyType', async () => {
    const token = await registerAndLogin();
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, propertyType: 'apartment' });
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, propertyType: 'land' });

    const res = await request(app).get('/api/listings?propertyType=land');

    expect(res.body.total).toBe(1);
    expect(res.body.listings[0].propertyType).toBe('land');
  });

  it('filters by min/max price range', async () => {
    const token = await registerAndLogin();
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, price: { ...validListingPayload.price, amount: 2_000_000 } });
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, price: { ...validListingPayload.price, amount: 10_000_000 } });

    const res = await request(app).get('/api/listings?minPrice=5000000&maxPrice=15000000');

    expect(res.body.total).toBe(1);
    expect(res.body.listings[0].price.amount).toBe(10_000_000);
  });
});

describe('New-listing email notification (Premium plan only)', () => {
  // Approval fires this without awaiting it (fire-and-forget) so it
  // never blocks or fails the create response — give the microtask queue
  // one tick to let it actually run before asserting on the mock.
  const flush = () => new Promise((r) => setTimeout(r, 50));
  beforeEach(() => jest.restoreAllMocks());
  const publish = async (token: string, body: object) => {
    const res = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(body);
    const { _id, updatedAt } = res.body.listing;
    await reviewListing('64b64b64b64b64b64b64b64b', _id, { action: 'approve', seenUpdatedAt: updatedAt });
  };

  it('does not email anyone when a Free-plan agent publishes', async () => {
    const token = await registerAndLogin();
    await User.updateOne({ email: 'agent@example.com' }, { emailMarketingOptIn: false });
    await publish(token, validListingPayload);
    await flush();

    expect(mockedSendNewListingEmail).not.toHaveBeenCalled();
  });

  it('emails opted-in users when a Premium-plan agent publishes', async () => {
    const posterToken = await registerAndLogin('premium-poster@example.com');
    await User.updateOne(
      { email: 'premium-poster@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() + 30 * 86_400_000) },
    );
    await registerAndLogin('opted-in@example.com');
    await User.updateOne({ email: 'opted-in@example.com' }, { emailMarketingOptIn: true });
    await registerAndLogin('opted-out@example.com'); // opted-in defaults false — deliberately left as-is

    await publish(posterToken, { ...validListingPayload, title: 'A Premium Listing' });
    await flush();

    expect(mockedSendNewListingEmail).toHaveBeenCalledTimes(1);
    const [toEmail, , listingTitle] = mockedSendNewListingEmail.mock.calls[0];
    expect(toEmail).toBe('opted-in@example.com');
    expect(listingTitle).toBe('A Premium Listing');
  });

  it('never emails the poster themselves, even if they are opted in', async () => {
    const posterToken = await registerAndLogin('premium-poster2@example.com');
    await User.updateOne(
      { email: 'premium-poster2@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() + 30 * 86_400_000), emailMarketingOptIn: true },
    );

    await publish(posterToken, validListingPayload);
    await flush();

    expect(mockedSendNewListingEmail).not.toHaveBeenCalled();
  });
});

describe('Listing quota (Free plan default)', () => {
  it('allows up to the Free plan\'s 2-per-month limit', async () => {
    const token = await registerAndLogin();
    const first = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);
    const second = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
  });

  it('blocks a 3rd listing in the same month with a clear upgrade message', async () => {
    const token = await registerAndLogin();
    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);
    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);

    const third = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);

    expect(third.status).toBe(403);
    expect(third.body.message).toMatch(/upgrade/i);
  });

  it('an active Premium plan is not capped', async () => {
    const token = await registerAndLogin();
    await User.updateOne(
      { email: 'agent@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() + 30 * 86_400_000) },
    );

    for (let i = 0; i < 4; i++) {
      const res = await request(app)
        .post('/api/listings')
        .set('Authorization', `Bearer ${token}`)
        .send({ ...validListingPayload, title: `${validListingPayload.title} #${i}` });
      expect(res.status).toBe(201);
    }
  });

  it('an expired Premium plan is lazily treated as Free — capped again', async () => {
    const token = await registerAndLogin();
    await User.updateOne(
      { email: 'agent@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() - 1000) }, // already lapsed
    );

    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);
    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);
    const third = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);

    expect(third.status).toBe(403);
  });
});

describe('Search priority (paid plans rank first)', () => {
  it('ranks an active Premium listing above a Free listing, regardless of recency', async () => {
    const freeToken = await registerAndLogin('free-agent@example.com');
    const premiumToken = await registerAndLogin('premium-agent@example.com');
    await User.updateOne(
      { email: 'premium-agent@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() + 30 * 86_400_000) },
    );

    // Free listing created first (would normally sort first by recency).
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${freeToken}`)
      .send({ ...validListingPayload, title: 'Free agent listing' });
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${premiumToken}`)
      .send({ ...validListingPayload, title: 'Premium agent listing' });

    const res = await request(app).get('/api/listings');

    expect(res.body.listings[0].title).toBe('Premium agent listing');
    expect(res.body.listings[0].featured).toBe(true);
    expect(res.body.listings[1].title).toBe('Free agent listing');
    expect(res.body.listings[1].featured).toBe(false);
  });

  it('returns only active paid listings when featured=true', async () => {
    const freeToken = await registerAndLogin('free-f@example.com');
    const paidToken = await registerAndLogin('paid-f@example.com');
    const lapsedToken = await registerAndLogin('lapsed-f@example.com');
    await User.updateOne({ email: 'paid-f@example.com' }, { planTier: 'basic', planExpiresAt: new Date(Date.now() + 86_400_000) });
    await User.updateOne({ email: 'lapsed-f@example.com' }, { planTier: 'premium', planExpiresAt: new Date(Date.now() - 1000) });
    for (const [token, title] of [[freeToken, 'Free one'], [paidToken, 'Paid one'], [lapsedToken, 'Lapsed one']]) {
      await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send({ ...validListingPayload, title });
    }

    const res = await request(app).get('/api/listings?featured=true');

    expect(res.body.total).toBe(1);
    expect(res.body.listings.map((l: { title: string }) => l.title)).toEqual(['Paid one']);
  });

  it('finds a listing in a state capital when the state is picked', async () => {
    const token = await registerAndLogin('ibadan@example.com');
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, location: { country: 'Nigeria', city: 'Ibadan' } });

    const res = await request(app).get('/api/listings?state=Oyo');

    expect(res.body.total).toBe(1);
  });

  it('does not let an expired paid plan jump the queue', async () => {
    const freeToken = await registerAndLogin('free-agent2@example.com');
    const lapsedToken = await registerAndLogin('lapsed-agent@example.com');
    await User.updateOne(
      { email: 'lapsed-agent@example.com' },
      { planTier: 'premium', planExpiresAt: new Date(Date.now() - 1000) },
    );

    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${lapsedToken}`)
      .send({ ...validListingPayload, title: 'Lapsed premium listing' });
    await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${freeToken}`)
      .send({ ...validListingPayload, title: 'Newer free listing' });

    const res = await request(app).get('/api/listings');

    // Both effectively Free now, so plain recency order applies.
    expect(res.body.listings[0].title).toBe('Newer free listing');
    expect(res.body.listings[0].featured).toBe(false);
  });
});

describe('GET /api/listings/mine', () => {
  it('only returns listings created by the requesting agent', async () => {
    const tokenA = await registerAndLogin('agent-a@example.com');
    const tokenB = await registerAndLogin('agent-b@example.com');

    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenA}`).send(validListingPayload);
    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenB}`).send(validListingPayload);

    const res = await request(app).get('/api/listings/mine').set('Authorization', `Bearer ${tokenA}`);

    expect(res.status).toBe(200);
    expect(res.body.listings).toHaveLength(1);
  });
});

describe('GET /api/listings/mine (routing order regression)', () => {
  it('still requires auth and is not shadowed by the GET /:id route', async () => {
    // Guards against the exact bug the routes file comments call out:
    // '/:id' registered before the literal '/mine' would treat "mine" as an
    // id and 404/misbehave instead of 401ing for an unauthenticated request.
    const res = await request(app).get('/api/listings/mine');
    expect(res.status).toBe(401);
  });
});

describe('GET /api/listings/:id', () => {
  it('returns a public listing without leaking createdBy', async () => {
    const token = await registerAndLogin();
    const createRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);
    const listingId = createRes.body.listing._id;

    const res = await request(app).get(`/api/listings/${listingId}`);

    expect(res.status).toBe(200);
    expect(res.body.listing._id).toBe(listingId);
    expect(res.body.listing.agentVerified).toBe(false);
    expect(res.body.listing.createdBy).toBeUndefined();
  });

  it('404s for a well-formed id that does not exist', async () => {
    const res = await request(app).get('/api/listings/64b7f9f9f9f9f9f9f9f9f9f9');
    expect(res.status).toBe(404);
  });

  it('404s for a malformed id instead of 500ing', async () => {
    const res = await request(app).get('/api/listings/not-a-valid-object-id');
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/listings/:id', () => {
  it('rejects edits from a user who does not own the listing', async () => {
    const owner = await registerAndLogin('owner@example.com');
    const intruder = await registerAndLogin('intruder@example.com');

    const createRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${owner}`)
      .send(validListingPayload);
    const listingId = createRes.body.listing._id;

    const res = await request(app)
      .patch(`/api/listings/${listingId}`)
      .set('Authorization', `Bearer ${intruder}`)
      .send({ title: 'Hijacked title' });

    expect(res.status).toBe(403);
  });

  it('404s editing a listing that does not exist', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .patch('/api/listings/64b7f9f9f9f9f9f9f9f9f9f9')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Does not matter' });

    expect(res.status).toBe(404);
  });

  it('lets the owner update their own listing, persisting the change', async () => {
    const token = await registerAndLogin();
    const createRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);
    const listingId = createRes.body.listing._id;

    const res = await request(app)
      .patch(`/api/listings/${listingId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ...validListingPayload, title: 'Updated title', price: { ...validListingPayload.price, amount: 9_500_000 } });

    expect(res.status).toBe(200);
    expect(res.body.listing.title).toBe('Updated title');
    expect(res.body.listing.price.amount).toBe(9_500_000);

    const mine = await request(app).get('/api/listings/mine').set('Authorization', `Bearer ${token}`);
    expect(mine.body.listings[0]).toMatchObject({ title: 'Updated title', status: 'pending_review' });
  });

  it('rejects an edit that would make the price non-positive, even for the owner', async () => {
    const token = await registerAndLogin();
    const createRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);
    const listingId = createRes.body.listing._id;

    const res = await request(app)
      .patch(`/api/listings/${listingId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ price: { ...validListingPayload.price, amount: -1 } });

    expect(res.status).toBe(400);
  });
});

describe('POST /api/listings/:id/contact', () => {
  async function createPublishedListing(token: string) {
    const res = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Newly built 3 bedroom duplex, Lekki Phase 1',
        description: 'Newly built 3 bedroom duplex at Lekki Phase 1 with BQ and parking.',
        listingType: 'rent',
        propertyType: 'duplex',
        price: { amount: 8_000_000, currency: 'NGN', period: 'yearly' },
        location: { country: 'Nigeria', state: 'Lagos', city: 'Lagos', district: 'Lekki Phase 1' },
        specifications: { bedrooms: 3, amenities: [] },
        media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
      });
    return res.body.listing._id as string;
  }

  it('returns the agent name/email/phone without auth, and keeps them out of the public listing', async () => {
    const reg = await request(app).post('/api/auth/register').send({
      email: 'agent@example.com',
      password: 'supersecret123',
      name: 'Chinedu Okafor',
      role: 'agent',
      phone: '+2348012345678',
    });
    const id = await createPublishedListing(reg.body.token);

    const contact = await request(app).post(`/api/listings/${id}/contact`).send({ visitorId: 'visitor-abc-123' });
    expect(contact.status).toBe(200);
    expect(contact.body.contact).toEqual({
      name: 'Chinedu Okafor',
      email: 'agent@example.com',
      phone: '+2348012345678',
    });

    const listing = await request(app).get(`/api/listings/${id}`);
    expect(JSON.stringify(listing.body)).not.toContain('agent@example.com');
    expect(JSON.stringify(listing.body)).not.toContain('+2348012345678');
  });

  it('404s for an unknown or malformed id', async () => {
    const body = { visitorId: 'visitor-abc-123' };
    expect((await request(app).post('/api/listings/not-an-id/contact').send(body)).status).toBe(404);
    expect((await request(app).post('/api/listings/64b64b64b64b64b64b64b64b/contact').send(body)).status).toBe(404);
  });

  it('rejects a request with no visitorId', async () => {
    expect((await request(app).post('/api/listings/64b64b64b64b64b64b64b64b/contact').send({})).status).toBe(400);
  });
});

describe('PATCH /api/listings/:id/availability', () => {
  const payload = (listingType: string, period: string) => ({
    title: 'Newly built 3 bedroom duplex, Lekki Phase 1',
    description: 'Newly built 3 bedroom duplex at Lekki Phase 1 with BQ and parking.',
    listingType,
    propertyType: 'duplex',
    price: { amount: 8_000_000, currency: 'NGN', period },
    location: { country: 'Nigeria', state: 'Lagos', city: 'Lagos', district: 'Lekki Phase 1' },
    specifications: { bedrooms: 3, amenities: [] },
    media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
  });

  async function setup(listingType = 'sale', period = 'one_time', email = 'agent@example.com') {
    const token = await registerAndLogin(email);
    const res = await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(payload(listingType, period));
    return { token, id: res.body.listing._id as string };
  }
  const patch = (id: string, token: string, body: object) =>
    request(app).patch(`/api/listings/${id}/availability`).set('Authorization', `Bearer ${token}`).send(body);

  it('requires auth', async () => {
    const { id } = await setup();
    expect((await request(app).patch(`/api/listings/${id}/availability`).send({ available: false })).status).toBe(401);
  });

  it('hides a sold listing from the public but keeps it in the owner’s listings, and can restore it', async () => {
    const { token, id } = await setup('sale');

    const sold = await patch(id, token, { available: false, reason: 'sold' });
    expect(sold.status).toBe(200);
    expect(sold.body.listing).toMatchObject({ status: 'inactive', unavailableReason: 'sold' });

    expect((await request(app).get(`/api/listings/${id}`)).status).toBe(404);
    expect((await request(app).post(`/api/listings/${id}/contact`).send({ visitorId: 'visitor-abc-123' })).status).toBe(404);
    const search = await request(app).get('/api/listings');
    expect(search.body.listings).toHaveLength(0);

    const mine = await request(app).get('/api/listings/mine').set('Authorization', `Bearer ${token}`);
    expect(mine.body.listings).toHaveLength(1);
    expect(mine.body.listings[0].status).toBe('inactive');

    const back = await patch(id, token, { available: true });
    expect(back.body.listing.status).toBe('active');
    expect(back.body.listing.unavailableReason).toBeUndefined();
    expect((await request(app).get(`/api/listings/${id}`)).status).toBe(200);
  });

  it('defaults to "withdrawn" when no reason is given', async () => {
    const { token, id } = await setup();
    const res = await patch(id, token, { available: false });
    expect(res.body.listing.unavailableReason).toBe('withdrawn');
  });

  it('only allows "sold" for sale listings and "rented" for rent/shortlet', async () => {
    const sale = await setup('sale', 'one_time', 'a@example.com');
    expect((await patch(sale.id, sale.token, { available: false, reason: 'rented' })).status).toBe(400);

    const rent = await setup('rent', 'yearly', 'b@example.com');
    expect((await patch(rent.id, rent.token, { available: false, reason: 'sold' })).status).toBe(400);
    expect((await patch(rent.id, rent.token, { available: false, reason: 'rented' })).status).toBe(200);
  });

  it('rejects another agent and unknown listings', async () => {
    const { id } = await setup();
    const other = await registerAndLogin('other@example.com');
    expect((await patch(id, other, { available: false })).status).toBe(403);
    expect((await patch('64b64b64b64b64b64b64b64b', other, { available: false })).status).toBe(404);
    expect((await patch('not-an-id', other, { available: false })).status).toBe(404);
  });

  it('keeps the listing’s visitor stats in the performance report after it is marked unavailable', async () => {
    const { token, id } = await setup();
    // The per-listing breakdown is a Basic/Premium feature.
    await User.updateOne({ planTier: 'free' }, { planTier: 'basic', planExpiresAt: new Date(Date.now() + 30 * 86_400_000) });
    await request(app).post('/api/events').send({ propertyId: id, type: 'view', visitorId: 'visitor-aaaa-1' });
    await patch(id, token, { available: false, reason: 'sold' });

    const res = await request(app).get('/api/analytics/performance').set('Authorization', `Bearer ${token}`);
    expect(res.body.listings[0]).toMatchObject({ id, status: 'inactive', views: 1 });
  });
});

describe('Currency spelling', () => {
  it('stores "naira" and the naira sign as NGN, in drafts and listings', async () => {
    const token = await registerAndLogin();
    await User.updateMany({}, { emailVerified: true });
    setAIProvider({ extractListingDraft: async () => ({ ...fakeDraft, price: { ...fakeDraft.price, currency: 'naira' } }) });
    const auth = { Authorization: `Bearer ${token}` };
    const draft = await request(app).post('/api/listings/draft').set(auth).send({ text: 'a'.repeat(20) });
    expect(draft.body.draft.price.currency).toBe('NGN');

    for (const currency of ['Naira', '₦']) {
      const res = await request(app)
        .post('/api/listings')
        .set(auth)
        .send({ ...validListingPayload, price: { ...validListingPayload.price, currency } });
      expect(res.body.listing.price.currency).toBe('NGN');
    }
  });
});

describe('Rent fees', () => {
  const rent = {
    title: 'Two bedroom flat at Shelter Extension',
    description: 'Ensuite rooms with Band A light, now vacant.',
    listingType: 'rent',
    propertyType: 'apartment',
    price: { amount: 2500000, period: 'yearly' },
    location: { city: 'Port Harcourt' },
    specifications: {},
    media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
  };
  const fees = { agency: 250000, legal: 250000, caution: 200000 };

  it('saves the fees, shows them publicly and keeps them when another field is edited', async () => {
    const auth = { Authorization: `Bearer ${await registerAndLogin()}` };
    const created = await request(app).post('/api/listings').set(auth).send({ ...rent, fees });
    expect(created.status).toBe(201);
    const id = created.body.listing._id;

    await request(app).patch(`/api/listings/${id}`).set(auth).send({ title: 'A renamed flat' });

    const mine = await request(app).get('/api/listings/mine').set(auth);
    expect(mine.body.listings.find((l: { _id: string }) => l._id === id).fees).toEqual(fees);
  });

  it('keeps only "other" fees on a listing that is not for rent', async () => {
    const auth = { Authorization: `Bearer ${await registerAndLogin()}` };
    const created = await request(app).post('/api/listings').set(auth).send({ ...rent, fees: { ...fees, other: 50000 } });

    const sale = await request(app)
      .patch(`/api/listings/${created.body.listing._id}`)
      .set(auth)
      .send({ listingType: 'sale', price: { amount: 90000000, period: 'one_time' } });

    expect(sale.body.listing.fees).toEqual({ other: 50000 });
  });

  it('rejects a negative fee', async () => {
    const auth = { Authorization: `Bearer ${await registerAndLogin()}` };
    const res = await request(app).post('/api/listings').set(auth).send({ ...rent, fees: { agency: -1 } });
    expect(res.status).toBe(400);
  });
});

describe('Deleting a listing', () => {
  it('is owner-only, permanent, and still counts toward the monthly limit', async () => {
    const owner = { Authorization: `Bearer ${await registerAndLogin()}` };
    const other = { Authorization: `Bearer ${await registerAndLogin('other@example.com')}` };
    const create = () => request(app).post('/api/listings').set(owner).send(validListingPayload);
    const id = (await create()).body.listing._id;

    expect((await request(app).delete(`/api/listings/${id}`)).status).toBe(401);
    expect((await request(app).delete(`/api/listings/${id}`).set(other)).status).toBe(403);
    expect((await request(app).delete(`/api/listings/${id}`).set(owner)).status).toBe(204);
    expect((await request(app).get(`/api/listings/${id}`)).status).toBe(404);
    expect((await request(app).get('/api/listings/mine').set(owner)).body.listings).toHaveLength(0);
    expect((await request(app).delete(`/api/listings/${id}`).set(owner)).status).toBe(404);

    // Free plan: two a month, and the deleted one is still one of them.
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(403);
  });
});

describe('photo addresses', () => {
  const own = 'https://res.cloudinary.com/democloud/image/upload/v1/estateai/listings/a.jpg';
  const own2 = 'https://res.cloudinary.com/democloud/image/upload/v1/estateai/listings/b.jpg';
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const create = (token: string, media: string[]) =>
    request(app).post('/api/listings').set(auth(token)).send({ ...validListingPayload, media });

  beforeEach(() => {
    env.CLOUDINARY_CLOUD_NAME = 'democloud';
  });
  afterEach(() => {
    env.CLOUDINARY_CLOUD_NAME = undefined;
  });

  it('accepts a photo uploaded through EstateAI', async () => {
    const token = await registerAndLogin();
    expect((await create(token, [own, own2])).status).toBe(201);
  });

  it.each([
    ['another website', 'https://evil.example/pixel.png'],
    ['someone else’s Cloudinary account', 'https://res.cloudinary.com/othercloud/image/upload/v1/estateai/listings/a.jpg'],
    ['a folder EstateAI does not upload to', 'https://res.cloudinary.com/democloud/image/upload/v1/other/a.jpg'],
    ['a look-alike address', 'https://res.cloudinary.com@evil.example/democloud/image/upload/v1/estateai/listings/a.jpg'],
    ['an unencrypted address', 'http://res.cloudinary.com/democloud/image/upload/v1/estateai/listings/a.jpg'],
  ])('refuses %s', async (_label, url) => {
    const token = await registerAndLogin();
    const res = await create(token, [own, url]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/uploaded through EstateAI/);
  });

  it('lets an older listing keep its saved photos, but not add outside ones', async () => {
    const token = await registerAndLogin();
    const created = await create(token, [own, own2]);
    const id = created.body.listing._id as string;
    const oldPhoto = 'https://images.example.com/old.jpg';
    const oldPhoto2 = 'https://images.example.com/old2.jpg';
    await Property.updateOne({ _id: id }, { media: [oldPhoto, oldPhoto2] });

    const edit = (media: string[]) =>
      request(app).patch(`/api/listings/${id}`).set(auth(token)).send({ title: 'A new title here', media });

    expect((await edit([oldPhoto, oldPhoto2])).status).toBe(200);
    expect((await edit([oldPhoto, 'https://evil.example/pixel.png'])).status).toBe(400);
  });

  it('needs at least 2 photos, on a new listing and when the photos are changed', async () => {
    const token = await registerAndLogin();
    const none = await request(app).post('/api/listings').set(auth(token)).send({ ...validListingPayload, media: [] });
    expect(none.status).toBe(400);
    expect(JSON.stringify(none.body)).toMatch(/at least 2 photos/);
    expect((await create(token, [own])).status).toBe(400);

    const created = await create(token, [own, own2]);
    const id = created.body.listing._id as string;
    const edit = (media: string[]) =>
      request(app).patch(`/api/listings/${id}`).set(auth(token)).send({ title: 'A new title here', media });
    expect((await edit([own])).status).toBe(400);
    expect((await edit([own, own2])).status).toBe(200);
    // Leaving the photos out keeps the saved ones.
    expect((await request(app).patch(`/api/listings/${id}`).set(auth(token)).send({ title: 'Another new title' })).status).toBe(200);
  });
});

describe('size limits', () => {
  const post = (token: string, body: object) =>
    request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send({ ...validListingPayload, ...body });

  it('refuses oversized text and lists, but takes ordinary ones', async () => {
    const token = await registerAndLogin();
    const spec = validListingPayload.specifications;

    const tooManyAmenities = await post(token, { specifications: { ...spec, amenities: Array(61).fill('pool') } });
    const longAmenity = await post(token, { specifications: { ...spec, amenities: ['x'.repeat(101)] } });
    const longAddress = await post(token, { location: { ...validListingPayload.location, address: 'x'.repeat(301) } });
    const fine = await post(token, { specifications: { ...spec, amenities: Array(60).fill('pool') } });

    expect(tooManyAmenities.status).toBe(400);
    expect(longAmenity.status).toBe(400);
    expect(longAddress.status).toBe(400);
    expect(fine.status).toBe(201);
  });

  it('refuses a very long search', async () => {
    const res = await request(app).get('/api/listings').query({ q: 'x'.repeat(201) });
    expect(res.status).toBe(400);
  });
});
