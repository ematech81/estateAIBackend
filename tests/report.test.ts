import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { ListingReport } from '../src/models/ListingReport';
import { Property } from '../src/models/Property';
import { User } from '../src/models/User';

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

async function register(email: string) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'supersecret123', name: 'Test User', role: 'agent' });
  return res.body.token as string;
}

async function makeListing(status = 'active') {
  await register('owner@example.com');
  const owner = await User.findOne({ email: 'owner@example.com' });
  return Property.create({
    source: 'internal',
    createdBy: owner!._id,
    title: 'Flat in Yaba',
    description: 'A two bedroom flat in Yaba.',
    listingType: 'rent',
    propertyType: 'apartment',
    status,
    price: { amount: 500000, currency: 'NGN', period: 'yearly' },
    location: { country: 'Nigeria', city: 'Lagos' },
  });
}

describe('listing reports', () => {
  it('lets a visitor report a listing, keeping one open report each', async () => {
    const listing = await makeListing();
    const url = `/api/listings/${listing._id}/report`;

    expect((await request(app).post(url).send({ reason: 'scam', details: 'Asked for money first' })).status).toBe(201);
    expect((await request(app).post(url).send({ reason: 'other' })).status).toBe(201);

    const saved = await ListingReport.find();
    expect(saved).toHaveLength(1);
    expect(saved[0].reason).toBe('other');
    expect(saved[0].listingTitle).toBe('Flat in Yaba');
  });

  it('rejects an unknown reason and a listing that is not public', async () => {
    const listing = await makeListing('pending_review');
    const url = `/api/listings/${listing._id}/report`;

    expect((await request(app).post(url).send({ reason: 'nonsense' })).status).toBe(400);
    expect((await request(app).post(url).send({ reason: 'scam' })).status).toBe(404);
  });

  it('shows reports to admins only, and lets them resolve one', async () => {
    const listing = await makeListing();
    await request(app).post(`/api/listings/${listing._id}/report`).send({ reason: 'scam' });
    const userToken = await register('nosy@example.com');
    expect((await request(app).get('/api/admin/reports').set('Authorization', `Bearer ${userToken}`)).status).toBe(403);

    await register('boss@example.com');
    await User.updateOne({ email: 'boss@example.com' }, { role: 'admin' });
    const login = await request(app).post('/api/auth/login').send({ email: 'boss@example.com', password: 'supersecret123' });
    const auth = `Bearer ${login.body.token}`;

    const open = await request(app).get('/api/admin/reports').set('Authorization', auth);
    expect(open.body.total).toBe(1);
    expect(open.body.reports[0].reporterKey).toBeUndefined();

    await request(app).patch(`/api/admin/reports/${open.body.reports[0]._id}`).set('Authorization', auth).send({ status: 'resolved' });
    expect((await request(app).get('/api/admin/reports').set('Authorization', auth)).body.total).toBe(0);
  });
});
