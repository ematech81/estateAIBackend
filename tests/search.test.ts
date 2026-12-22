import request from 'supertest';
import { createApp } from '../src/app';
import { startTestDB, stopTestDB, clearTestDB } from './helpers/testDb';
import { User } from '../src/models/User';
import { Property } from '../src/models/Property';
import { parseSearchText, type VocabularyTerm } from '../src/modules/listings/listing.queryParser';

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

type Seed = {
  key: string;
  title: string;
  description?: string;
  propertyType: string;
  bedrooms?: number;
  amount: number;
  city: string;
  state?: string;
  district?: string;
  address?: string;
};

const SEEDS: Seed[] = [
  { key: 'lekki-3bed-flat', title: 'Modern 3 bedroom flat', propertyType: 'apartment', bedrooms: 3, amount: 8_000_000, city: 'Lekki', state: 'Lagos', district: 'Lekki Phase 1' },
  { key: 'lekki-4bed-duplex', title: 'Spacious duplex with pool', propertyType: 'duplex', bedrooms: 4, amount: 25_000_000, city: 'Lekki', state: 'Lagos', district: 'Chevron' },
  { key: 'ikeja-2bed-flat', title: 'Neat 2 bedroom flat', propertyType: 'apartment', bedrooms: 2, amount: 3_000_000, city: 'Ikeja', state: 'Lagos' },
  { key: 'ikeja-self-contained', title: 'Clean self-contained room', propertyType: 'apartment', bedrooms: 1, amount: 900_000, city: 'Ikeja', state: 'Lagos', district: 'Ikeja GRA' },
  { key: 'ikeja-land', title: 'Dry plot of land', propertyType: 'land', amount: 40_000_000, city: 'Ikeja', state: 'Lagos' },
  { key: 'garki-3bed-bungalow', title: 'Quiet 3 bedroom bungalow', propertyType: 'bungalow', bedrooms: 3, amount: 6_000_000, city: 'Garki', state: 'Abuja', district: '1, Governor lane, garki Abuja' },
  { key: 'yaba-3bed-flat', title: 'Yaba 3 bedroom flat', propertyType: 'apartment', bedrooms: 3, amount: 4_000_000, city: 'Yaba', state: 'Lagos' },
];

async function seed(): Promise<Record<string, string>> {
  await request(app).post('/api/auth/register').send({
    email: 'agent@example.com',
    password: 'supersecret123',
    name: 'Chinedu Okafor',
    role: 'agent',
  });
  const user = await User.findOne({ email: 'agent@example.com' });
  const ids: Record<string, string> = {};
  for (const s of SEEDS) {
    const doc = await Property.create({
      title: s.title,
      description: s.description ?? `${s.title}. Available now.`,
      listingType: 'rent',
      propertyType: s.propertyType,
      status: 'active',
      price: { amount: s.amount, currency: 'NGN', period: 'yearly' },
      location: { country: 'Nigeria', city: s.city, state: s.state, district: s.district, address: s.address },
      specifications: { bedrooms: s.bedrooms, amenities: s.key === 'lekki-4bed-duplex' ? ['swimming pool'] : [] },
      createdBy: user!._id,
      source: 'internal',
    });
    ids[String(doc._id)] = s.key;
  }
  return ids;
}

async function search(ids: Record<string, string>, query: string, extra = '') {
  const res = await request(app).get(`/api/listings?q=${encodeURIComponent(query)}${extra}`);
  expect(res.status).toBe(200);
  const keys = (res.body.listings as { _id: string }[]).map((l) => ids[l._id]).sort();
  // eslint-disable-next-line no-console
  console.log(`RESULT "${query}"${extra} -> tier=${res.body.matchTier} total=${res.body.total} [${keys.join(', ')}]`);
  return { tier: res.body.matchTier as string, total: res.body.total as number, keys, parsed: res.body.parsed };
}

describe('search text parser', () => {
  const vocab: VocabularyTerm[] = [
    { term: 'lekki', rank: 2 },
    { term: 'lekki phase 1', rank: 2 },
    { term: 'ikeja', rank: 1 },
    { term: 'lagos', rank: 1 },
  ];

  it.each([
    ['3 bedroom', 3],
    ['3 bed', 3],
    ['3br', 3],
    ['3-bedroom', 3],
    ['three bedroom', 3],
    ['3 Bedrooms', 3],
    ['2bdrm', 2],
  ])('reads bedrooms from "%s"', (text, expected) => {
    expect(parseSearchText(`${text} flat in lekki`, vocab).bedrooms).toBe(expected);
  });

  it('reads type, area and keywords', () => {
    const p = parseSearchText('Newly built 3 bedroom Flats in Lekki Phase 1 with pool', vocab);
    expect(p).toMatchObject({ location: 'lekki phase 1', bedrooms: 3, propertyType: 'apartment' });
    expect(p.keywords).toEqual(expect.arrayContaining(['newly', 'built', 'pool']));
    expect(p.keywords).not.toContain('lekki');
  });

  it('keeps semi-detached apart from detached', () => {
    expect(parseSearchText('semi-detached house lagos', vocab).propertyType).toBe('semi_detached_house');
    expect(parseSearchText('detached house lagos', vocab).propertyType).toBe('detached_house');
  });

  it('prefers an area over a state named beside it', () => {
    const p = parseSearchText('flat in lekki lagos', vocab);
    expect(p.location).toBe('lekki');
    expect(p.keywords).not.toContain('lagos');
  });

  it('reads self-contained as a keyword flag', () => {
    expect(parseSearchText('Self Contained in ikeja', vocab)).toMatchObject({ selfContained: true, location: 'ikeja' });
  });

  it('reads prices', () => {
    expect(parseSearchText('flat in lekki under 5m', vocab).maxPrice).toBe(5_000_000);
    expect(parseSearchText('flat in lekki ₦5,000,000', vocab).maxPrice).toBe(5_000_000);
    expect(parseSearchText('flat in lekki 5m - 8m', vocab)).toMatchObject({ minPrice: 5_000_000, maxPrice: 8_000_000 });
    expect(parseSearchText('flat in lekki from 2 million', vocab).minPrice).toBe(2_000_000);
  });

  it('does not mistake bedrooms for a price', () => {
    const p = parseSearchText('2 to 3 bedroom flat in lekki', vocab);
    expect(p.maxPrice).toBeUndefined();
    expect(p.minPrice).toBeUndefined();
  });
});

describe('GET /api/listings tiered search', () => {
  it('finds the exact match for "3 bedroom apartment in lekki"', async () => {
    const ids = await seed();
    const r = await search(ids, '3 bedroom apartment in lekki');
    expect(r).toMatchObject({ tier: 'exact', keys: ['lekki-3bed-flat'] });
    expect(r.parsed).toMatchObject({ location: 'lekki', bedrooms: 3, propertyType: 'apartment' });
  });

  it('lists everything in an area for just the area name', async () => {
    const ids = await seed();
    expect(await search(ids, 'lekki')).toMatchObject({ tier: 'exact', keys: ['lekki-3bed-flat', 'lekki-4bed-duplex'] });
    expect(await search(ids, 'LEKKI')).toMatchObject({ tier: 'exact', total: 2 });
  });

  it('handles area, bedrooms and no type', async () => {
    const ids = await seed();
    expect(await search(ids, '2 bedroom ikeja')).toMatchObject({ tier: 'exact', keys: ['ikeja-2bed-flat'] });
  });

  it('matches self-contained as a keyword', async () => {
    const ids = await seed();
    expect(await search(ids, 'self-contained in ikeja')).toMatchObject({ tier: 'exact', keys: ['ikeja-self-contained'] });
  });

  it('matches a named area part ("Lekki Phase 1") and a bare area', async () => {
    const ids = await seed();
    expect(await search(ids, '3 bed lekki phase 1')).toMatchObject({ tier: 'exact', keys: ['lekki-3bed-flat'] });
  });

  it('understands number words and "flat"', async () => {
    const ids = await seed();
    expect(await search(ids, 'three bedroom flat lekki')).toMatchObject({ tier: 'exact', keys: ['lekki-3bed-flat'] });
  });

  it('finds land', async () => {
    const ids = await seed();
    expect(await search(ids, 'land in ikeja')).toMatchObject({ tier: 'exact', keys: ['ikeja-land'] });
  });

  it('returns nothing, honestly, for nonsense', async () => {
    const ids = await seed();
    expect(await search(ids, 'xyzzy qwerty')).toMatchObject({ tier: 'none', total: 0, keys: [] });
  });

  it('falls back to the area when the bedrooms are not there', async () => {
    const ids = await seed();
    const r = await search(ids, '5 bedroom duplex in lekki');
    expect(r).toMatchObject({ tier: 'location', keys: ['lekki-3bed-flat', 'lekki-4bed-duplex'] });
  });

  it('keeps bedrooms when only the type is wrong', async () => {
    const ids = await seed();
    expect(await search(ids, '4 bedroom flat in lekki')).toMatchObject({ tier: 'location_bedrooms', keys: ['lekki-4bed-duplex'] });
  });

  it('does not show other places for a place with no listings', async () => {
    const ids = await seed();
    expect(await search(ids, '3 bedroom apartment in kano')).toMatchObject({ tier: 'none', total: 0 });
  });

  it('searches bedrooms and type everywhere when no place is typed', async () => {
    const ids = await seed();
    expect(await search(ids, '3 bedroom flat')).toMatchObject({
      tier: 'exact',
      keys: ['lekki-3bed-flat', 'yaba-3bed-flat'],
    });
  });

  it('applies a typed price', async () => {
    const ids = await seed();
    expect(await search(ids, 'flat in lekki under 10m')).toMatchObject({ tier: 'exact', keys: ['lekki-3bed-flat'] });
  });

  it('finds amenities as keywords', async () => {
    const ids = await seed();
    expect(await search(ids, 'duplex with pool')).toMatchObject({ tier: 'exact', keys: ['lekki-4bed-duplex'] });
  });

  it('keeps filters picked on the screen as strict rules', async () => {
    const ids = await seed();
    expect(await search(ids, '3 bedroom', '&state=abuja')).toMatchObject({ keys: ['garki-3bed-bungalow'] });
    // A state name finds its capital's listings too.
    expect((await search(ids, '2 bedroom lagos')).keys).toEqual(['ikeja-2bed-flat']);
  });

  it('still lists everything without a search', async () => {
    const ids = await seed();
    const res = await request(app).get('/api/listings');
    expect(res.body.total).toBe(SEEDS.length);
    expect(res.body.matchTier).toBe('exact');
    expect(Object.keys(ids)).toHaveLength(SEEDS.length);
  });
});
