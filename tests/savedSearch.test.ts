import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import { SavedSearch } from '../src/models/SavedSearch';
import { reviewListing } from '../src/modules/admin/admin.service';
import * as emailService from '../src/services/email/email.service';

const sendAlert = emailService.sendSearchAlertEmail as jest.MockedFunction<typeof emailService.sendSearchAlertEmail>;
const app = createApp();

beforeAll(async () => {
  await startTestDB();
});
afterAll(async () => {
  await stopTestDB();
});
afterEach(async () => {
  await clearTestDB();
  sendAlert.mockClear();
});

async function register(email: string) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'supersecret123', name: 'Ada Obi', role: 'agent' });
  return { Authorization: `Bearer ${res.body.token}` };
}

const listing = {
  title: 'Three bedroom flat in Lekki',
  description: 'A bright three bedroom flat with parking.',
  listingType: 'rent',
  propertyType: 'apartment',
  price: { amount: 5_000_000, currency: 'NGN', period: 'yearly' },
  location: { country: 'Nigeria', state: 'Lagos', city: 'Lekki' },
  specifications: { bedrooms: 3, amenities: [] },
  media: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
};
const flush = () => new Promise((r) => setTimeout(r, 200));

describe('Saved searches', () => {
  it('needs sign-in and at least one filter', async () => {
    expect((await request(app).post('/api/saved-searches').send({ filters: { state: 'Lagos' } })).status).toBe(401);
    const auth = await register('a@example.com');
    expect((await request(app).post('/api/saved-searches').set(auth).send({ filters: {} })).status).toBe(400);
  });

  it('saves once, toggles alerts and deletes, only for the owner', async () => {
    const auth = await register('a@example.com');
    const other = await register('b@example.com');
    const save = (alerts: boolean) =>
      request(app).post('/api/saved-searches').set(auth).send({ filters: { state: 'Lagos' }, alerts });
    const id = (await save(false)).body.search._id;
    expect((await save(true)).body.search).toMatchObject({ _id: id, alerts: true });
    expect((await save(false)).body.search.alerts).toBe(true);
    expect((await request(app).get('/api/saved-searches').set(auth)).body.searches).toHaveLength(1);

    expect((await request(app).patch(`/api/saved-searches/${id}`).set(other).send({ alerts: false })).status).toBe(404);
    expect((await request(app).delete(`/api/saved-searches/${id}`).set(other)).status).toBe(404);
    expect((await request(app).delete(`/api/saved-searches/${id}`).set(auth)).status).toBe(204);
  });

  it('emails verified owners of matching searches, once each', async () => {
    const seeker = await register('seeker@example.com');
    const unverified = await register('unverified@example.com');
    const poster = await register('poster@example.com');
    await User.updateOne({ email: 'seeker@example.com' }, { emailVerified: true });
    const save = (auth: { Authorization: string }, filters: object) =>
      request(app).post('/api/saved-searches').set(auth).send({ filters, alerts: true });
    await save(seeker, { state: 'Lagos' });
    await save(seeker, { maxPrice: 6_000_000 });
    await save(unverified, { state: 'Lagos' });
    await save(poster, { state: 'Lagos' });

    const publish = async (body: object) => {
      const { _id, updatedAt } = (await request(app).post('/api/listings').set(poster).send(body)).body.listing;
      await reviewListing('64b64b64b64b64b64b64b64b', _id, { action: 'approve', seenUpdatedAt: updatedAt });
    };
    await publish(listing);
    // Alerts are sent in the background: wait for the send, not a fixed time.
    for (let i = 0; i < 100 && sendAlert.mock.calls.length === 0; i++) await flush();
    await flush(); // room for an unwanted second email to show up
    expect(sendAlert.mock.calls.map((c) => c[0])).toEqual(['seeker@example.com']);

    sendAlert.mockClear();
    await publish({ ...listing, price: { ...listing.price, amount: 9_000_000 }, location: { country: 'Nigeria', city: 'Kano' } });
    await flush();
    expect(sendAlert).not.toHaveBeenCalled();
  });

  it('are removed with the account', async () => {
    const auth = await register('a@example.com');
    await request(app).post('/api/saved-searches').set(auth).send({ filters: { city: 'Lekki' } });
    await request(app).delete('/api/users/me').set(auth).send({ password: 'supersecret123' });
    expect(await SavedSearch.countDocuments()).toBe(0);
  });
});

describe('Editing a listing', () => {
  it('changes the sent fields, keeps photos and rejects other users', async () => {
    const owner = await register('a@example.com');
    const other = await register('b@example.com');
    const id = (await request(app).post('/api/listings').set(owner).send(listing)).body.listing._id;
    const { media, ...withoutMedia } = listing;

    const res = await request(app).patch(`/api/listings/${id}`).set(owner).send({ ...withoutMedia, title: 'Updated title here' });
    expect(res.body.listing).toMatchObject({ title: 'Updated title here', media });
    expect((await request(app).patch(`/api/listings/${id}`).set(other).send({ title: 'Hijacked title' })).status).toBe(403);
    expect((await request(app).patch('/api/listings/nonsense').set(owner).send({ title: 'Anything at all' })).status).toBe(404);
  });
});
