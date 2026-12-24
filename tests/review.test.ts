import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import * as emailService from '../src/services/email/email.service';

const sendNewListing = emailService.sendNewListingEmail as jest.MockedFunction<typeof emailService.sendNewListingEmail>;
const app = createApp();

beforeAll(async () => {
  await startTestDB();
});
afterAll(async () => {
  await stopTestDB();
});
afterEach(async () => {
  await clearTestDB();
  sendNewListing.mockClear();
});

const listing = {
  title: 'Two bedroom flat in Lekki',
  description: 'A bright two bedroom flat with parking.',
  listingType: 'rent',
  propertyType: 'apartment',
  price: { amount: 2_500_000, period: 'yearly' },
  location: { city: 'Lekki' },
  specifications: {},
  media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
};
const flush = () => new Promise((r) => setTimeout(r, 200));

async function register(email: string) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'supersecret123', name: 'Ada Obi', role: 'agent' });
  return { Authorization: `Bearer ${res.body.token}` };
}

async function setup() {
  const agent = await register('agent@example.com');
  await register('admin@example.com');
  await User.updateOne({ email: 'admin@example.com' }, { role: 'admin' });
  // Signed in again so the token carries the admin role.
  const login = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'supersecret123' });
  const admin = { Authorization: `Bearer ${login.body.token}` };
  const created = (await request(app).post('/api/listings').set(agent).send(listing)).body.listing;
  const id = created._id as string;

  const mine = async () => (await request(app).get('/api/listings/mine').set(agent)).body.listings[0];
  const review = async (action: 'approve' | 'reject', reason?: string, seenUpdatedAt?: string) =>
    request(app)
      .patch(`/api/admin/listings/${id}/review`)
      .set(admin)
      .send({ action, reason, seenUpdatedAt: seenUpdatedAt ?? (await mine()).updatedAt });
  const edit = (body: object) => request(app).patch(`/api/listings/${id}`).set(agent).send(body);
  const availability = (available: boolean) =>
    request(app).patch(`/api/listings/${id}/availability`).set(agent).send({ available });
  const publicStatus = async () => (await request(app).get(`/api/listings/${id}`)).status;
  return { agent, admin, id, created, mine, review, edit, availability, publicStatus };
}

describe('Listing review', () => {
  it('keeps a new listing private until an admin approves it', async () => {
    const t = await setup();
    expect(t.created.status).toBe('pending_review');
    expect(await t.publicStatus()).toBe(404);
    expect((await request(app).get('/api/listings')).body.total).toBe(0);
    expect((await request(app).post(`/api/listings/${t.id}/contact`).send({ visitorId: 'visitor-abc-123' })).status).toBe(404);

    const queue = await request(app).get('/api/admin/listings?status=pending_review').set(t.admin);
    expect(queue.body.listings[0]).toMatchObject({ id: t.id, description: listing.description });

    const detail = await request(app).get(`/api/admin/listings/${t.id}`).set(t.admin);
    expect(detail.body.listing).toMatchObject({ id: t.id, status: 'pending_review', agent: { email: 'agent@example.com' } });
    expect((await request(app).get(`/api/admin/listings/${t.id}`).set(t.agent)).status).toBe(403);

    expect((await t.review('approve')).body.listing.status).toBe('active');
    expect(await t.publicStatus()).toBe(200);
  });

  it('rejects with a reason the agent sees, and takes a fixed listing back', async () => {
    const t = await setup();
    expect((await t.review('reject')).status).toBe(400);
    expect((await t.review('reject', 'The photos are of another property')).status).toBe(200);
    expect(await t.mine()).toMatchObject({ status: 'rejected', rejectionReason: 'The photos are of another property' });
    expect(await t.publicStatus()).toBe(404);
    expect((await t.availability(true)).status).toBe(400);

    expect((await t.edit({ title: listing.title })).body.listing.status).toBe('rejected');
    const fixed = (await t.edit({ title: 'Two bedroom flat, new photos' })).body.listing;
    expect(fixed.status).toBe('pending_review');
    expect(fixed.rejectionReason).toBeUndefined();
  });

  it('reviews a live listing again after a change, but not after a save without changes', async () => {
    const t = await setup();
    await t.review('approve');

    expect((await t.edit({ title: listing.title, price: listing.price })).body.listing.status).toBe('active');
    expect((await t.edit({ price: { amount: 9_000_000, period: 'yearly' } })).body.listing.status).toBe('pending_review');
    expect(await t.publicStatus()).toBe(404);
  });

  it('cannot be bypassed by withdrawing and republishing', async () => {
    const t = await setup();
    await t.availability(false);
    expect((await t.availability(true)).body.listing.status).toBe('pending_review');

    await t.review('approve');
    await t.availability(false);
    expect((await t.availability(true)).body.listing.status).toBe('active');

    await t.availability(false);
    await t.edit({ title: 'Changed while withdrawn' });
    expect((await t.availability(true)).body.listing.status).toBe('pending_review');
  });

  it('will not approve a version the admin has not seen, and only lets admins review', async () => {
    const t = await setup();
    const seen = t.created.updatedAt;
    await flush();
    await t.edit({ title: 'Swapped while under review' });
    expect((await t.review('approve', undefined, seen)).status).toBe(400);
    const asAgent = await request(app)
      .patch(`/api/admin/listings/${t.id}/review`)
      .set(t.agent)
      .send({ action: 'approve', seenUpdatedAt: seen });
    expect(asAgent.status).toBe(403);
  });

  it('allows at most five photos', async () => {
    const t = await setup();
    const photos = (n: number) => Array.from({ length: n }, (_, i) => `https://example.com/${i}.jpg`);
    expect((await t.edit({ media: photos(5) })).status).toBe(200);
    expect((await t.edit({ media: photos(6) })).status).toBe(400);
    const created = await request(app).post('/api/listings').set(t.agent).send({ ...listing, media: photos(6) });
    expect(created.status).toBe(400);
  });

  it('sends new-listing emails on first approval only', async () => {
    const t = await setup();
    await User.updateOne({ email: 'agent@example.com' }, { planTier: 'premium', planExpiresAt: new Date(Date.now() + 86_400_000) });
    await register('fan@example.com');
    await User.updateOne({ email: 'fan@example.com' }, { emailMarketingOptIn: true });
    await flush();
    expect(sendNewListing).not.toHaveBeenCalled();

    await t.review('approve');
    await flush();
    await t.edit({ title: 'A renamed flat' });
    await t.review('approve');
    await flush();
    expect(sendNewListing).toHaveBeenCalledTimes(1);
  });
});
