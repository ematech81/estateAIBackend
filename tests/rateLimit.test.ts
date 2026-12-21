import request from 'supertest';
import { createApp } from '../src/app';
import { rateLimitSettings } from '../src/middleware/rateLimit';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { Property } from '../src/models/Property';
import { User } from '../src/models/User';

const app = createApp();

beforeAll(async () => {
  await startTestDB();
  rateLimitSettings.enabled = true;
});
afterAll(async () => {
  rateLimitSettings.enabled = false;
  await stopTestDB();
});
afterEach(async () => {
  await clearTestDB();
});

const register = (email: string) =>
  request(app).post('/api/auth/register').send({ email, password: 'supersecret123', name: 'Test User', role: 'agent' });
const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password });

describe('rate limits', () => {
  it('blocks repeated wrong passwords for one email without affecting others', async () => {
    await register('victim@example.com');
    await register('other@example.com');

    for (let i = 0; i < 10; i++) {
      expect((await login('victim@example.com', 'wrong-password')).status).toBe(401);
    }
    const blocked = await login('VICTIM@example.com', 'wrong-password');
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toContain('Too many attempts');

    expect((await login('other@example.com', 'supersecret123')).status).toBe(200);
  });

  it('does not count successful logins', async () => {
    await register('busy@example.com');
    for (let i = 0; i < 12; i++) {
      expect((await login('busy@example.com', 'supersecret123')).status).toBe(200);
    }
  });

  it('limits how many agent contacts one visitor can reveal', async () => {
    await register('owner@example.com');
    const owner = await User.findOne({ email: 'owner@example.com' });
    const listing = await Property.create({
      createdBy: owner!._id,
      title: 'Flat in Yaba',
      description: 'A two bedroom flat in Yaba.',
      listingType: 'rent',
      propertyType: 'apartment',
      status: 'active',
      price: { amount: 500000, currency: 'NGN', period: 'yearly' },
      location: { country: 'Nigeria', city: 'Lagos' },
    });
    const reveal = (visitorId: string) =>
      request(app).post(`/api/listings/${listing._id}/contact`).send({ visitorId });

    for (let i = 0; i < 30; i++) expect((await reveal('visitor-aaaa')).status).toBe(200);
    expect((await reveal('visitor-aaaa')).status).toBe(429);
    // Someone else on the same network is not blocked.
    expect((await reveal('visitor-bbbb')).status).toBe(200);
  });

  it('limits password-reset emails per address', async () => {
    const ask = () => request(app).post('/api/auth/forgot-password').send({ email: 'someone@example.com' });
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });

  it('allows 20 AI drafts per account per day', async () => {
    const token = (await register('drafter@example.com')).body.token as string;
    await User.updateMany({}, { emailVerified: true });
    // Too short to reach the AI, but it still counts against the allowance.
    const draft = () =>
      request(app).post('/api/listings/draft').set('Authorization', `Bearer ${token}`).send({ text: 'short' });

    for (let i = 0; i < 20; i++) expect((await draft()).status).toBe(400);
    const blocked = await draft();
    expect(blocked.status).toBe(429);
    expect(blocked.body.message).toMatch(/20 AI drafts/);
  });
});
