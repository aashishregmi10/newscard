import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { connect, close, collections, getDb, applyValidators, syncIndexes } from '@saar/db';
import { createCmsApp } from '../../server.js';
import { createSession, SESSION_COOKIE } from '../../auth/session.js';

/**
 * Correcting and withdrawing a live story, driven over HTTP.
 *
 * -- The regression this file exists for ------------------------------------
 *
 * The first attempt at "edit a published story" withdrew it and inserted a
 * copy as a new draft. The copy carried the same `publisherUrl`, which
 * `publisher_url_unique` refuses — so the insert failed AFTER the withdrawal
 * had succeeded, and two live stories were pulled with nothing to replace
 * them. The editor saw an error, looked at the list, and reasonably concluded
 * that withdrawing was broken.
 *
 * `syncIndexes` below is therefore not optional: without the unique index that
 * bug cannot be reproduced, and a test that cannot fail the way production
 * failed is not guarding anything.
 */

const URI = process.env.MONGO_TEST_URI ?? 'mongodb://localhost:27017/newscard_test';

const app = createCmsApp();

let adminCookie: string;
let otherAdminCookie: string;
let sourceId: ObjectId;

/** A signed-in editor. Every account is an admin, so there is only one kind. */
async function signedIn(email = 'admin@example.invalid'): Promise<string> {
  const token = await createSession({ _id: new ObjectId(), email });
  return `${SESSION_COOKIE}=${token}`;
}

function post(path: string, cookie: string) {
  return request(app).post(path).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');
}
function patch(path: string, cookie: string) {
  return request(app).patch(path).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');
}
function get(path: string, cookie: string) {
  return request(app).get(path).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');
}

/** Inside the default 45–60 word band. */
function words(n: number, word = 'relief'): string {
  return Array.from({ length: n }, () => word).join(' ');
}

const PUBLISHED_AT = new Date('2026-09-20T06:00:00Z');

async function insertArticle(status: 'published' | 'retracted' | 'draft'): Promise<ObjectId> {
  const _id = new ObjectId();
  await collections(getDb()).articles.insertOne({
    _id,
    slug: `story-${_id.toString()}`,
    status,
    language: 'en',
    categoryId: new ObjectId(),
    sourceId,
    publishedAt: status === 'draft' ? null : PUBLISHED_AT,
    headline: 'First tranche of flood relief fund released',
    summary: words(50),
    summaryWordCount: 50,
    summaryCharCount: 50 * 7,
    pullQuote: null,
    publisherUrl: `https://samplepost.example.invalid/${_id.toString()}`,
    publisherAuthor: null,
    publisherPublishedAt: null,
    tags: [],
    clusterId: null,
    originatingAgency: null,
    image: null,
    sourceName: 'Sample Post',
    sourceLogoUrl: null,
    categorySlug: 'nepal',
    categoryLabel: { ne: 'नेपाल', en: 'Nepal' },
    authoredBy: new ObjectId(),
    reviewedBy: null,
    selfApproved: false,
    draftSource: 'human',
    revisionCount: 0,
    possibleDuplicate: false,
    possibleLanguageMismatch: false,
    ...(status === 'retracted'
      ? { retractedAt: new Date('2026-09-21T00:00:00Z'), retractionReason: 'Wrong district named.' }
      : {}),
    createdAt: new Date('2026-09-19T00:00:00Z'),
    updatedAt: new Date('2026-09-20T06:00:00Z'),
  } as never);
  return _id;
}

const GOOD_EDIT = {
  headline: 'First tranche of flood relief fund released to districts',
  summary: words(52, 'corrected'),
  reason: 'The headline did not say where the money went.',
};

beforeAll(async () => {
  await connect({ uri: URI });
  await applyValidators(getDb());
  await syncIndexes(getDb());
  [adminCookie, otherAdminCookie] = await Promise.all([
    signedIn(),
    signedIn('second.admin@example.invalid'),
  ]);
});

afterAll(async () => {
  await close();
});

beforeEach(async () => {
  const c = collections(getDb());
  await Promise.all([c.sources.deleteMany({}), c.articles.deleteMany({}), c.audit.deleteMany({})]);

  sourceId = new ObjectId();
  await c.sources.insertOne({
    _id: sourceId,
    slug: 'sample-post',
    displayName: 'Sample Post',
    homepageUrl: 'https://samplepost.example.invalid',
    language: 'en',
    licence: {
      status: 'agreed',
      agreementRef: 'FIXTURE — not a real agreement',
      agreedAt: new Date('2026-09-01T00:00:00Z'),
      contactEmail: 'takedown@samplepost.example.invalid',
    },
    ingest: { method: 'manual', pollIntervalMin: 15 },
    priority: 50,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
});

describe('moving a draft to another section', () => {
  beforeEach(async () => {
    await getDb().collection('categories').deleteMany({ slug: { $in: ['nepal', 'sports'] } });
    await getDb().collection('categories').insertMany([
      { slug: 'nepal', label: { ne: 'नेपाल', en: 'Nepal' }, order: 20, isActive: true },
      { slug: 'sports', label: { ne: 'खेलकुद', en: 'Sports' }, order: 60, isActive: true },
    ]);
  });

  it('moves the section and the copies of it the story carries', async () => {
    const id = await insertArticle('draft');
    const r = await patch(`/api/cms/articles/${id}`, adminCookie).send({ categorySlug: 'sports' });
    expect(r.status).toBe(200);

    const sports = await getDb().collection('categories').findOne({ slug: 'sports' });
    const after = await collections(getDb()).articles.findOne({ _id: id });
    expect(after).toMatchObject({ categorySlug: 'sports', categoryLabel: { ne: 'खेलकुद', en: 'Sports' } });
    expect(String(after!.categoryId)).toBe(String(sports!._id));
  });

  it('refuses a section that does not exist, and Top Stories, which is not one', async () => {
    const id = await insertArticle('draft');
    for (const categorySlug of ['no-such-section', 'top']) {
      const r = await patch(`/api/cms/articles/${id}`, adminCookie).send({ categorySlug });
      expect(r.status).toBe(422);
    }
    expect((await collections(getDb()).articles.findOne({ _id: id }))!.categorySlug).toBe('nepal');
  });

  it('is not how a live story moves', async () => {
    const id = await insertArticle('published');
    const r = await patch(`/api/cms/articles/${id}`, adminCookie).send({ categorySlug: 'sports' });
    expect(r.status).toBe(409);
  });
});

describe('editing a live story', () => {
  it('saves the change, stamps the time and keeps the reason', async () => {
    const id = await insertArticle('published');
    const before = Date.now();

    const res = await post(`/api/cms/articles/${id.toString()}/edit`, otherAdminCookie).send(GOOD_EDIT);
    expect(res.status).toBe(200);
    expect(typeof res.body.lastEditedAt).toBe('string');

    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.headline).toBe(GOOD_EDIT.headline);
    expect(doc?.summary).toBe(GOOD_EDIT.summary);
    expect(doc?.summaryWordCount).toBe(52);
    expect(doc?.lastEditReason).toBe(GOOD_EDIT.reason);
    expect(doc?.lastEditedAt).toBeInstanceOf(Date);
    expect(doc!.lastEditedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('leaves it live, and where it was in the feed', async () => {
    /* publishedAt is half of the feed cursor. Moving it would put a days-old
       story at the top of every reader feed. */
    const id = await insertArticle('published');
    await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send(GOOD_EDIT);

    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.status).toBe('published');
    expect(doc?.publishedAt?.toISOString()).toBe(PUBLISHED_AT.toISOString());
  });

  it('writes the whole before and after to the audit trail', async () => {
    const id = await insertArticle('published');
    await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send(GOOD_EDIT);

    const row = await collections(getDb()).audit.findOne({ action: 'article.edit' });
    expect(row).not.toBeNull();
    expect(row?.entityId).toBe(id.toString());
    expect((row?.before as { headline: string }).headline).toBe(
      'First tranche of flood relief fund released',
    );
    expect((row?.after as { headline: string; reason: string }).headline).toBe(GOOD_EDIT.headline);
    expect((row?.after as { reason: string }).reason).toBe(GOOD_EDIT.reason);
  });

  it('refuses without a reason, and changes nothing', async () => {
    const id = await insertArticle('published');
    for (const reason of [undefined, '', 'typo', '         ']) {
      const res = await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send({
        ...GOOD_EDIT,
        reason,
      });
      expect(res.status).toBe(422);
    }
    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.headline).toBe('First tranche of flood relief fund released');
    expect(doc?.lastEditedAt ?? null).toBeNull();
  });

  it('runs the publish rules again on the new text', async () => {
    /* Otherwise this would be the one way to publish a two-word summary. */
    const id = await insertArticle('published');
    const short = await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send({
      ...GOOD_EDIT,
      summary: words(12),
    });
    expect(short.status).toBe(422);

    const tinyHeadline = await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send({
      ...GOOD_EDIT,
      headline: 'Relief',
    });
    expect(tinyHeadline.status).toBe(422);
  });

  it('is refused without a session', async () => {
    const id = await insertArticle('published');
    const res = await request(app)
      .post(`/api/cms/articles/${id.toString()}/edit`)
      .set('X-Requested-With', 'newscard-cms')
      .send(GOOD_EDIT);
    expect(res.status).toBe(401);
  });

  it('refuses a withdrawn story and a draft', async () => {
    const withdrawn = await insertArticle('retracted');
    const draft = await insertArticle('draft');
    expect(
      (await post(`/api/cms/articles/${withdrawn.toString()}/edit`, adminCookie).send(GOOD_EDIT)).status,
    ).toBe(409);
    expect(
      (await post(`/api/cms/articles/${draft.toString()}/edit`, adminCookie).send(GOOD_EDIT)).status,
    ).toBe(409);
  });

  it('is still refused by the autosave route, which records nothing', async () => {
    const id = await insertArticle('published');
    const res = await patch(`/api/cms/articles/${id.toString()}`, adminCookie).send({
      headline: GOOD_EDIT.headline,
    });
    expect(res.status).toBe(409);
    expect(String(res.body.error?.message)).toMatch(/edit screen/);
  });

  it('shows up on the published list', async () => {
    const id = await insertArticle('published');
    await post(`/api/cms/articles/${id.toString()}/edit`, adminCookie).send(GOOD_EDIT);

    const res = await get('/api/cms/published', adminCookie);
    expect(res.status).toBe(200);
    const row = (res.body.items as Array<{ id: string; lastEditedAt: string | null; lastEditReason: string | null }>).find(
      (r) => r.id === id.toString(),
    );
    expect(row?.lastEditedAt).not.toBeNull();
    expect(row?.lastEditReason).toBe(GOOD_EDIT.reason);
  });
});

describe('withdrawing a live story', () => {
  it('withdraws it, keeps the reason, and moves it to the withdrawn list', async () => {
    const id = await insertArticle('published');
    const res = await post(`/api/cms/articles/${id.toString()}/retract`, adminCookie).send({
      reason: 'The figures were from last year.',
    });
    expect(res.status).toBe(200);

    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.status).toBe('retracted');
    expect(doc?.retractionReason).toBe('The figures were from last year.');

    const list = await get('/api/cms/published?status=retracted', adminCookie);
    expect(list.body.counts).toEqual({ published: 0, retracted: 1 });
    expect(list.body.items[0].id).toBe(id.toString());
  });

  it('no longer offers the withdraw-and-copy route that pulled stories and failed', async () => {
    /* The regression itself. The route is gone; this asserts it stays gone,
       and that calling where it was does not touch the story. */
    const id = await insertArticle('published');
    const res = await post(`/api/cms/articles/${id.toString()}/correct`, adminCookie).send({
      reason: 'The figures were from last year.',
    });
    expect(res.status).toBe(404);

    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.status).toBe('published');
  });
});

describe('no small ad on this story', () => {
  it('can be set on a live story without a reason, and changes nothing readers read', async () => {
    const id = await insertArticle('published');
    const res = await post(`/api/cms/articles/${id.toString()}/ads`, adminCookie).send({ suppressed: true });
    expect(res.status).toBe(200);
    const doc = await collections(getDb()).articles.findOne({ _id: id });
    expect(doc?.adsSuppressed).toBe(true);
    expect(doc?.headline).toBe('First tranche of flood relief fund released');
    expect(doc?.lastEditedAt ?? null).toBeNull();

    const detail = await get(`/api/cms/articles/${id.toString()}`, adminCookie);
    expect(detail.body.article.adsSuppressed).toBe(true);
  });

  it('is audited both ways', async () => {
    const id = await insertArticle('draft');
    await post(`/api/cms/articles/${id.toString()}/ads`, adminCookie).send({ suppressed: true });
    await post(`/api/cms/articles/${id.toString()}/ads`, adminCookie).send({ suppressed: false });
    const rows = await collections(getDb()).audit.find({ action: 'article.ads' }).sort({ at: 1 }).toArray();
    expect(rows.map((r) => (r.after as { adsSuppressed: boolean }).adsSuppressed)).toEqual([true, false]);
  });

  it('refuses anything but a yes or no', async () => {
    const id = await insertArticle('draft');
    expect((await post(`/api/cms/articles/${id.toString()}/ads`, adminCookie).send({ suppressed: 'yes' })).status).toBe(400);
  });
});
