import { v2 as cloudinary } from 'cloudinary';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { Property } from '../src/models/Property';
import { User } from '../src/models/User';
import { publicIdOf } from '../src/services/media/photoCleanup';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';

const app = createApp();
const photo = (name: string) => `https://res.cloudinary.com/democloud/image/upload/v1700000000/estateai/listings/${name}.jpg`;

let deleteResources: jest.SpyInstance;

beforeAll(async () => {
  await startTestDB();
});
afterAll(async () => {
  await stopTestDB();
});
beforeEach(() => {
  env.CLOUDINARY_CLOUD_NAME = 'democloud';
  env.CLOUDINARY_API_KEY = 'key123';
  env.CLOUDINARY_API_SECRET = 'secret456';
  deleteResources = jest.spyOn(cloudinary.api, 'delete_resources').mockResolvedValue({});
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(async () => {
  jest.restoreAllMocks();
  env.CLOUDINARY_CLOUD_NAME = undefined;
  env.CLOUDINARY_API_KEY = undefined;
  env.CLOUDINARY_API_SECRET = undefined;
  await clearTestDB();
});

async function signUp(email: string) {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'supersecret123', name: 'Chinedu Okafor', role: 'agent' });
  return { token: res.body.token as string, id: res.body.user.id as string };
}

function listingFor(owner: string, media: string[]) {
  return Property.create({
    createdBy: owner,
    title: 'Flat in Yaba',
    description: 'A two bedroom flat in Yaba.',
    listingType: 'rent',
    propertyType: 'apartment',
    status: 'active',
    price: { amount: 500000, currency: 'NGN', period: 'yearly' },
    location: { country: 'Nigeria', city: 'Lagos' },
    media,
  });
}

const removeListing = (token: string, id: unknown) =>
  request(app).delete(`/api/listings/${id}`).set('Authorization', `Bearer ${token}`);

describe('publicIdOf', () => {
  it('reads the id out of an EstateAI photo address, and refuses any other', () => {
    expect(publicIdOf(photo('abc'))).toBe('estateai/listings/abc');
    expect(publicIdOf('https://res.cloudinary.com/democloud/image/upload/c_fill,w_300/v1/estateai/listings/abc.png')).toBe(
      'estateai/listings/abc',
    );
    expect(publicIdOf('https://evil.example/estateai/listings/abc.jpg')).toBeNull();
    expect(publicIdOf('https://res.cloudinary.com/othercloud/image/upload/v1/estateai/listings/abc.jpg')).toBeNull();
    expect(publicIdOf('https://res.cloudinary.com/democloud/image/upload/v1/blog/cover.jpg')).toBeNull();
  });
});

describe('photos when a listing is deleted', () => {
  it('removes its photos from Cloudinary', async () => {
    const { token, id } = await signUp('a@example.com');
    const listing = await listingFor(id, [photo('one'), photo('two')]);

    expect((await removeListing(token, listing._id)).status).toBe(204);

    expect(deleteResources).toHaveBeenCalledTimes(1);
    expect(deleteResources.mock.calls[0][0]).toEqual(['estateai/listings/one', 'estateai/listings/two']);
  });

  it('keeps a photo another listing still shows, and photos that are not EstateAI uploads', async () => {
    const { token, id } = await signUp('a@example.com');
    const other = await signUp('b@example.com');
    await listingFor(other.id, [photo('shared')]);
    const listing = await listingFor(id, [photo('shared'), photo('mine'), 'https://images.example.com/x.jpg']);

    await removeListing(token, listing._id);

    expect(deleteResources.mock.calls[0][0]).toEqual(['estateai/listings/mine']);
  });

  it('still deletes the listing when Cloudinary fails', async () => {
    deleteResources.mockRejectedValue(new Error('Cloudinary is down'));
    const { token, id } = await signUp('a@example.com');
    const listing = await listingFor(id, [photo('one')]);

    expect((await removeListing(token, listing._id)).status).toBe(204);
    expect(await Property.findById(listing._id)).toBeNull();
  });

  it('does nothing when Cloudinary is not configured', async () => {
    env.CLOUDINARY_API_SECRET = undefined;
    const { token, id } = await signUp('a@example.com');
    const listing = await listingFor(id, [photo('one')]);

    expect((await removeListing(token, listing._id)).status).toBe(204);
    expect(deleteResources).not.toHaveBeenCalled();
  });
});

describe('photos when an account is deleted', () => {
  it('removes the photos of every listing the account had, but not other accounts’', async () => {
    const { token, id } = await signUp('a@example.com');
    const other = await signUp('b@example.com');
    await listingFor(id, [photo('a1')]);
    await listingFor(id, [photo('a2'), photo('a3')]);
    await listingFor(other.id, [photo('b1')]);

    const res = await request(app).delete('/api/users/me').set('Authorization', `Bearer ${token}`).send({ password: 'supersecret123' });

    expect(res.status).toBe(204);
    expect(await User.findById(id)).toBeNull();
    expect(deleteResources.mock.calls[0][0].sort()).toEqual(['estateai/listings/a1', 'estateai/listings/a2', 'estateai/listings/a3']);
    expect(await Property.countDocuments({ createdBy: other.id })).toBe(1);
  });
});
