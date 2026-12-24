import jwt from 'jsonwebtoken';
import { autoApprove } from './helpers/autoApprove';
import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import { Property } from '../src/models/Property';
import { PropertyEvent } from '../src/models/PropertyEvent';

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

describe('GET /api/users/me', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/users/me');
    expect(res.status).toBe(401);
  });

  it('returns the authenticated user without the password hash', async () => {
    const token = await registerAndLogin();
    const res = await request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('agent@example.com');
    expect(res.body.user).not.toHaveProperty('hashedPassword');
  });
});

describe('PATCH /api/users/me', () => {
  it('updates allowed profile fields', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .patch('/api/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'Updated Name', primaryLocation: 'Ikoyi, Lagos' });

    expect(res.status).toBe(200);
    expect(res.body.user.name).toBe('Updated Name');
    expect(res.body.user.primaryLocation).toBe('Ikoyi, Lagos');
  });

  it('ignores an attempt to change email through this endpoint', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .patch('/api/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'hijacked@example.com' });

    // Zod strips unknown keys by default (no .strict()), so this succeeds
    // but the email is simply not among the fields actually applied.
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('agent@example.com');
  });
});

describe('PATCH /api/users/me/password', () => {
  it('requires auth', async () => {
    const res = await request(app)
      .patch('/api/users/me/password')
      .send({ currentPassword: 'supersecret123', newPassword: 'newpassword456' });
    expect(res.status).toBe(401);
  });

  it('rejects the wrong current password', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .patch('/api/users/me/password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'wrong-password', newPassword: 'newpassword456' });

    expect(res.status).toBe(401);
  });

  it('rejects a new password shorter than 8 characters', async () => {
    const token = await registerAndLogin();
    const res = await request(app)
      .patch('/api/users/me/password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'supersecret123', newPassword: 'short' });

    expect(res.status).toBe(400);
  });

  it('updates the password and lets the user log in with the new one', async () => {
    const email = 'password-change@example.com';
    const token = await registerAndLogin(email);
    const changeRes = await request(app)
      .patch('/api/users/me/password')
      .set('Authorization', `Bearer ${token}`)
      .send({ currentPassword: 'supersecret123', newPassword: 'newpassword456' });

    expect(changeRes.status).toBe(200);

    const oldLogin = await request(app).post('/api/auth/login').send({ email, password: 'supersecret123' });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app).post('/api/auth/login').send({ email, password: 'newpassword456' });
    expect(newLogin.status).toBe(200);
  });
});

describe('DELETE /api/users/me', () => {
  it('needs the right password, and a wrong one does not sign the person out', async () => {
    const token = await registerAndLogin();
    const del = (body: object) =>
      request(app).delete('/api/users/me').set('Authorization', `Bearer ${token}`).send(body);

    expect((await del({})).status).toBe(400);
    const wrong = await del({ password: 'not-my-password' });
    expect(wrong.status).toBe(403);
    expect(wrong.body.message).toMatch(/password is incorrect/i);
    expect(await User.countDocuments()).toBe(1);
    expect((await request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`)).status).toBe(200);
  });

  it('requires auth', async () => {
    const res = await request(app).delete('/api/users/me');
    expect(res.status).toBe(401);
  });

  it('deletes the account and cascades its listings and visitor events', async () => {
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
    const token = await registerAndLogin();
    const me = await request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`);
    const userId = me.body.user.id;

    const listingRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);
    await request(app)
      .post('/api/events')
      .send({ propertyId: listingRes.body.listing._id, type: 'view', visitorId: 'visitor-aaaa-1' });

    const res = await request(app).delete('/api/users/me').set('Authorization', `Bearer ${token}`).send({ password: 'supersecret123' });

    expect(res.status).toBe(204);
    expect(await User.findById(userId)).toBeNull();
    expect(await Property.countDocuments({ createdBy: userId })).toBe(0);
    expect(await PropertyEvent.countDocuments({ agent: userId })).toBe(0);
  });
});

// Belt-and-suspenders: exercises the Mongoose-level cascade middleware
// directly (models/User.ts) regardless of which code path triggers a
// delete — the DELETE /api/users/me tests above cover the HTTP path.
describe('User deletion cascade (models/User.ts middleware)', () => {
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

  it('findByIdAndDelete removes the user’s listings and visitor events too', async () => {
    const token = await registerAndLogin();
    const meRes = await request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`);
    const userId = meRes.body.user.id;

    const listingRes = await request(app)
      .post('/api/listings')
      .set('Authorization', `Bearer ${token}`)
      .send(validListingPayload);
    const listingId = listingRes.body.listing._id;

    await request(app)
      .post('/api/events')
      .send({ propertyId: listingId, type: 'view', visitorId: 'visitor-aaaa-1' });

    expect(await Property.countDocuments({ createdBy: userId })).toBe(1);
    expect(await PropertyEvent.countDocuments({ agent: userId })).toBe(1);

    await User.findByIdAndDelete(userId);

    expect(await User.findById(userId)).toBeNull();
    expect(await Property.countDocuments({ createdBy: userId })).toBe(0);
    expect(await PropertyEvent.countDocuments({ agent: userId })).toBe(0);
  });

  it('does not touch another user’s listings', async () => {
    const tokenA = await registerAndLogin('agent-a@example.com');
    const tokenB = await registerAndLogin('agent-b@example.com');
    const meB = await request(app).get('/api/users/me').set('Authorization', `Bearer ${tokenB}`);
    const userBId = meB.body.user.id;

    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenA}`).send(validListingPayload);
    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenB}`).send(validListingPayload);

    await User.findByIdAndDelete(userBId);

    expect(await Property.countDocuments({})).toBe(1);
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

describe('GET /api/users/agents', () => {
  it('is public and lists registered agents without email/phone', async () => {
    const token = await registerAndLogin();
    const res = await request(app).get('/api/users/agents');

    expect(res.status).toBe(200);
    expect(res.body.agents).toHaveLength(1);
    expect(res.body.agents[0]).not.toHaveProperty('email');
    expect(res.body.agents[0]).not.toHaveProperty('phone');
    expect(res.body.agents[0].name).toBe('Chinedu Okafor');
    void token;
  });

  it('excludes admin accounts', async () => {
    await registerAndLogin('real-agent@example.com');
    await User.create({
      email: 'admin@example.com',
      hashedPassword: 'irrelevant',
      name: 'Admin',
      role: 'admin',
    });

    const res = await request(app).get('/api/users/agents');

    expect(res.body.total).toBe(1);
    expect(res.body.agents.some((a: { name: string }) => a.name === 'Admin')).toBe(false);
  });

  it('reports an agent’s active listing count', async () => {
    const token = await registerAndLogin();
    await request(app).post('/api/listings').set('Authorization', `Bearer ${token}`).send(validListingPayload);

    const res = await request(app).get('/api/users/agents');

    expect(res.body.agents[0].activeListingCount).toBe(1);
  });
});

describe('GET /api/users/agents/:id', () => {
  it('returns a single public agent profile', async () => {
    const token = await registerAndLogin();
    const me = await request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`);

    const res = await request(app).get(`/api/users/agents/${me.body.user.id}`);

    expect(res.status).toBe(200);
    expect(res.body.agent.name).toBe('Chinedu Okafor');
    expect(res.body.agent).not.toHaveProperty('email');
  });

  it('404s for a malformed id instead of 500ing', async () => {
    const res = await request(app).get('/api/users/agents/not-a-valid-id');
    expect(res.status).toBe(404);
  });

  it('404s for an admin account (not a public agent)', async () => {
    const admin = await User.create({
      email: 'admin2@example.com',
      hashedPassword: 'irrelevant',
      name: 'Admin',
      role: 'admin',
    });

    const res = await request(app).get(`/api/users/agents/${admin._id}`);
    expect(res.status).toBe(404);
  });
});

describe('GET /api/listings?agentId=', () => {
  it('filters to only that agent’s listings', async () => {
    const tokenA = await registerAndLogin('agent-a@example.com');
    const tokenB = await registerAndLogin('agent-b@example.com');
    const meA = await request(app).get('/api/users/me').set('Authorization', `Bearer ${tokenA}`);

    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenA}`).send(validListingPayload);
    await request(app).post('/api/listings').set('Authorization', `Bearer ${tokenB}`).send(validListingPayload);

    const res = await request(app).get(`/api/listings?agentId=${meA.body.user.id}`);

    expect(res.body.total).toBe(1);
  });
});

describe('sessions', () => {
  async function signUp() {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'session@example.com', password: 'supersecret123', name: 'Session User', role: 'agent' });
    return res.body.token as string;
  }
  const me = (token: string) => request(app).get('/api/users/me').set('Authorization', `Bearer ${token}`);

  it('changing the password ends older tokens and returns a working one with the same expiry', async () => {
    const oldToken = await signUp();

    const res = await request(app)
      .patch('/api/users/me/password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ currentPassword: 'supersecret123', newPassword: 'evenmoresecret456' });

    expect(res.status).toBe(200);
    expect((await me(oldToken)).status).toBe(401);
    expect((await me(res.body.token)).status).toBe(200);
    const exp = (t: string) => JSON.parse(Buffer.from(t.split('.')[1], 'base64').toString()).exp;
    expect(exp(res.body.token)).toBe(exp(oldToken));
  });

  it('takes admin rights from the database, not from the token', async () => {
    const token = await signUp();
    const overview = () => request(app).get('/api/admin/overview').set('Authorization', `Bearer ${token}`);

    await User.updateOne({ email: 'session@example.com' }, { role: 'admin' });
    expect((await overview()).status).toBe(200);
    await User.updateOne({ email: 'session@example.com' }, { role: 'agent' });
    expect((await overview()).status).toBe(403);
  });
});

describe('login token checks', () => {
  it('rejects a token signed with a different method, even with the right secret', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'alg@example.com', password: 'supersecret123', name: 'Alg User', role: 'agent' });
    const sub = res.body.user.id;
    const forged = jwt.sign({ sub, role: 'agent', tv: 0 }, process.env.JWT_SECRET as string, { algorithm: 'HS512' });
    const real = jwt.sign({ sub, role: 'agent', tv: 0 }, process.env.JWT_SECRET as string, { algorithm: 'HS256' });

    expect((await request(app).get('/api/users/me').set('Authorization', `Bearer ${forged}`)).status).toBe(401);
    expect((await request(app).get('/api/users/me').set('Authorization', `Bearer ${real}`)).status).toBe(200);
  });
});
