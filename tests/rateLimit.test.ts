import request from 'supertest';
import { createApp } from '../src/app';
import { rateLimitSettings } from '../src/middleware/rateLimit';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';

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

  it('limits password-reset emails per address', async () => {
    const ask = () => request(app).post('/api/auth/forgot-password').send({ email: 'someone@example.com' });
    for (let i = 0; i < 3; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });
});
