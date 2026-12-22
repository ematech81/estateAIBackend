import request from 'supertest';
import { createApp } from '../src/app';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../src/config/env';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';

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
  return res.body.token as string;
}

describe('POST /api/uploads/signature', () => {
  it('requires auth', async () => {
    const res = await request(app).post('/api/uploads/signature');
    expect(res.status).toBe(401);
  });

  it('returns a clear 500 when Cloudinary is not configured (the test-env default)', async () => {
    const token = await registerAndLogin();
    const res = await request(app).post('/api/uploads/signature').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body.message).toMatch(/not configured/i);
  });

  it('signs the allowed file types, so Cloudinary refuses anything else', async () => {
    env.CLOUDINARY_CLOUD_NAME = 'democloud';
    env.CLOUDINARY_API_KEY = 'key123';
    env.CLOUDINARY_API_SECRET = 'secret456';
    try {
      const token = await registerAndLogin();
      const res = await request(app).post('/api/uploads/signature').set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.allowedFormats.split(',')).toEqual(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);
      const expected = cloudinary.utils.api_sign_request(
        { timestamp: res.body.timestamp, folder: res.body.folder, allowed_formats: res.body.allowedFormats },
        'secret456',
      );
      expect(res.body.signature).toBe(expected);
    } finally {
      env.CLOUDINARY_CLOUD_NAME = undefined;
      env.CLOUDINARY_API_KEY = undefined;
      env.CLOUDINARY_API_SECRET = undefined;
    }
  });
});
