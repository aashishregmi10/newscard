import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { connect, close, getDb, syncIndexes, interactionCollections } from '@saar/db';
import { createCmsApp } from '../../server.js';
import { createSession, SESSION_COOKIE } from '../../auth/session.js';

/**
 * Users in the editorial site: the readers who signed in with Google, over
 * HTTP, against a real database. Every name and address is synthetic.
 */

const URI = process.env.MONGO_TEST_URI ?? 'mongodb://localhost:27017/newscard_test';
const app = createCmsApp();
let cookie: string;

const get = (path: string) =>
  request(app).get(path).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');

async function reader(over: Record<string, unknown> = {}): Promise<ObjectId> {
  const _id = new ObjectId();
  await interactionCollections(getDb()).readers.insertOne({
    _id,
    subHash: _id.toString().padEnd(64, '0'),
    createdAt: new Date('2026-10-01T00:00:00Z'),
    lastSeenAt: new Date('2026-10-05T00:00:00Z'),
    ...over,
  } as never);
  return _id;
}

beforeAll(async () => {
  await connect({ uri: URI });
  await syncIndexes(getDb());
  cookie = `${SESSION_COOKIE}=${await createSession({ _id: new ObjectId(), email: 'admin@example.invalid' })}`;
});

afterAll(async () => {
  await close();
});

beforeEach(async () => {
  const c = interactionCollections(getDb());
  await Promise.all([c.readers.deleteMany({}), c.votes.deleteMany({}), c.ratings.deleteMany({}), c.readerSessions.deleteMany({})]);
});

describe('the Users list', () => {
  it('lists readers newest first, with what was kept of each', async () => {
    await reader({ name: 'Sample Older', email: 'older@example.invalid', createdAt: new Date('2026-09-01T00:00:00Z') });
    await reader({ name: 'नमुना पाठक', email: 'newer@example.invalid', createdAt: new Date('2026-10-10T00:00:00Z') });
    /* Signed in before names were kept, and not since. */
    await reader({ createdAt: new Date('2026-08-01T00:00:00Z') });

    const r = await get('/api/cms/readers');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(3);
    expect(r.body.items.map((i: { name: string | null }) => i.name)).toEqual(['नमुना पाठक', 'Sample Older', null]);
    expect(r.body.items[0]).toMatchObject({ email: 'newer@example.invalid', joinedAt: '2026-10-10T00:00:00.000Z' });
    expect(JSON.stringify(r.body)).not.toContain('subHash');
  });

  it('finds by name or email, taking the search as plain text', async () => {
    await reader({ name: 'Sample One', email: 'one@example.invalid' });
    await reader({ name: 'Another', email: 'sample.two@example.invalid' });
    await reader({ name: 'Third', email: 'third@example.invalid' });

    const r = await get('/api/cms/readers?q=SAMPLE');
    expect(r.body.items.map((i: { name: string }) => i.name).sort()).toEqual(['Another', 'Sample One']);
    expect((await get('/api/cms/readers?q=.*')).body.total).toBe(0);
  });

  it('is for signed-in staff only', async () => {
    const r = await request(app).get('/api/cms/readers').set('X-Requested-With', 'newscard-cms');
    expect(r.status).toBe(401);
  });
});

describe('one user', () => {
  it('counts the polls they answered, and never says what they chose', async () => {
    const id = await reader({ name: 'Sample Voter', email: 'voter@example.invalid' });
    const c = interactionCollections(getDb());
    const [poll, rating] = [new ObjectId(), new ObjectId()];
    await c.votes.insertOne({ _id: new ObjectId(), interactionId: poll, optionId: 'secretpick', readerId: id, createdAt: new Date() });
    await c.ratings.insertMany([
      { _id: new ObjectId(), interactionId: rating, optionId: 'opta000001', readerId: id, stars: 5, first: true, createdAt: new Date() },
      { _id: new ObjectId(), interactionId: rating, optionId: 'opta000002', readerId: id, stars: 1, createdAt: new Date() },
    ] as never);
    await c.readerSessions.insertOne({
      _id: new ObjectId(),
      tokenHash: 'x'.repeat(64),
      readerId: id,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 86_400_000),
    } as never);

    const r = await get(`/api/cms/readers/${id}`);
    expect(r.status).toBe(200);
    expect(r.body.reader).toMatchObject({ name: 'Sample Voter', votes: 1, ratings: 1, signedInOn: 1 });
    expect(JSON.stringify(r.body)).not.toMatch(/secretpick|opta00000|stars/);
  });

  it('is not found once they have deleted their account', async () => {
    expect((await get(`/api/cms/readers/${new ObjectId()}`)).status).toBe(404);
    expect((await get('/api/cms/readers/not-an-id')).status).toBe(404);
  });
});
