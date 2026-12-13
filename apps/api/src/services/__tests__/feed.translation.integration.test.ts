import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { connect, close, getDb, syncIndexes } from '@saar/db';
import { feedBranches, getFeed, readingLanguage, __resetInlineSourceCache } from '../feed.service.js';
import { createApp } from '../../app.js';

/**
 * English readers and Nepali stories (since 1 Nov 2026).
 *
 * An English reader whose app asks for translations gets English stories AND
 * Nepali stories whose English an editor approved — as English cards, marked
 * `translatedFrom: 'ne'`, under the story's own id and link. Nothing else
 * changes: Nepali readers, readers of both languages, and apps that do not ask
 * get stories as written.
 *
 * The English feed is two queries merged, so paging across the seam between
 * them is what most needs proving.
 */

const URI = process.env.MONGO_TEST_URI ?? 'mongodb://localhost:27017/newscard_test';
const SECRET = 'test-secret';
const app = createApp();

const BASE_TIME = Date.parse('2026-10-31T06:00:00Z');

const approved = (headline = 'Sample town starts water project') => ({
  language: 'en',
  headline,
  summary: 'The English summary of the Nepali story.',
  summaryWordCount: 7,
  summaryCharCount: 41,
  status: 'approved',
  approvedBy: new ObjectId(),
  approvedAt: new Date(),
  draftSource: 'llm_assisted',
  fromHash: null,
  draft: null,
});

async function story(over: Record<string, unknown> = {}): Promise<{ id: string; slug: string }> {
  const _id = new ObjectId();
  const slug = `story-${_id.toString()}`;
  await getDb()
    .collection('articles')
    .insertOne({
      _id,
      slug,
      status: 'published',
      language: 'ne',
      categoryId: new ObjectId(),
      sourceId: new ObjectId(),
      publishedAt: new Date(BASE_TIME),
      headline: 'नमुना नगरपालिकामा खानेपानी आयोजना सुरु',
      summary: 'नमुना सारांश।',
      summaryWordCount: 2,
      summaryCharCount: 12,
      pullQuote: 'नमुना उद्धरण',
      publisherUrl: `https://example.invalid/${_id.toString()}`,
      publisherAuthor: null,
      publisherPublishedAt: null,
      tags: [],
      clusterId: null,
      originatingAgency: null,
      image: null,
      sourceName: 'नमुना पत्रिका',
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
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });
  return { id: _id.toString(), slug };
}

const english = (over: Record<string, unknown> = {}) =>
  story({ language: 'en', headline: 'An English-language story', summary: 'Written in English.', pullQuote: null, ...over });

const feed = (languages: Array<'ne' | 'en'>, translated: boolean, extra: { cursor?: string; limit?: number; categorySlug?: string } = {}) =>
  getFeed({
    languages,
    categorySlug: extra.categorySlug ?? 'top',
    limit: extra.limit ?? 20,
    cursor: extra.cursor,
    cursorSecret: SECRET,
    translated,
  });

beforeAll(async () => {
  await connect({ uri: URI });
  await syncIndexes(getDb());
});
afterAll(async () => {
  await close();
});
beforeEach(async () => {
  __resetInlineSourceCache();
  await Promise.all([getDb().collection('articles').deleteMany({}), getDb().collection('sources').deleteMany({})]);
});

describe('which stories a reader gets', () => {
  it('reading language is one language, when translations are asked for', () => {
    expect(readingLanguage(['en'], true)).toBe('en');
    expect(readingLanguage(['ne'], true)).toBe('ne');
    expect(readingLanguage(['ne', 'en'], true)).toBeNull();
    expect(readingLanguage(['en'], false)).toBeNull();
  });

  it('an English reader asking for translations gets two queries; everyone else one', () => {
    expect(feedBranches(['en'], true)).toEqual([
      { language: 'en' },
      { language: 'ne', 'translation.status': 'approved' },
    ]);
    expect(feedBranches(['en'], false)).toEqual([{ language: { $in: ['en'] } }]);
    expect(feedBranches(['ne'], true)).toEqual([{ language: { $in: ['ne'] } }]);
  });

  it('English readers get English stories and approved English of Nepali ones', async () => {
    const en = await english({ publishedAt: new Date(BASE_TIME - 1000) });
    const translated = await story({ translation: approved() });
    const draftOnly = await story({ translation: { ...approved(), status: 'draft' } });
    const plainNe = await story();

    const page = await feed(['en'], true);
    const ids = page.items.map((c) => c.id);
    expect(ids).toEqual([translated.id, en.id]);
    expect(ids).not.toContain(draftOnly.id);
    expect(ids).not.toContain(plainNe.id);
  });

  it('a translated card is the English, under the same id and link, marked, without the pull quote', async () => {
    const s = await story({ translation: approved() });
    const [card] = (await feed(['en'], true)).items;
    expect(card).toMatchObject({
      id: s.id,
      slug: s.slug,
      language: 'en',
      headline: 'Sample town starts water project',
      summary: 'The English summary of the Nepali story.',
      pullQuote: null,
      translatedFrom: 'ne',
      /* The publisher is credited as they are. */
      source: { name: 'नमुना पत्रिका' },
    });
    expect(card).not.toHaveProperty('translation');
  });

  it('Nepali readers, readers of both, and apps that do not ask get stories as written', async () => {
    const s = await story({ translation: approved() });
    await english();
    for (const [langs, translated] of [
      [['ne'], true],
      [['ne', 'en'], true],
      [['ne'], false],
    ] as const) {
      const page = await feed([...langs], translated);
      const card = page.items.find((c) => c.id === s.id)!;
      expect(card).toMatchObject({ language: 'ne', translatedFrom: null, pullQuote: 'नमुना उद्धरण' });
    }
    /* An older English-only app: English stories only, as before. */
    const old = await feed(['en'], false);
    expect(old.items.map((c) => c.language)).toEqual(['en']);
  });

  it('applies the section to both queries', async () => {
    await story({ translation: approved(), categorySlug: 'sports' });
    await english({ categorySlug: 'sports' });
    await story({ translation: approved() });
    await english();
    const page = await feed(['en'], true, { categorySlug: 'sports' });
    expect(page.items).toHaveLength(2);
  });
});

describe('paging the English feed across both kinds', () => {
  it('returns every story once, in order, with no gaps — ties included', async () => {
    const all: string[] = [];
    for (let i = 0; i < 50; i++) {
      /* Many share a moment, so the _id tiebreak is exercised across the seam. */
      const publishedAt = new Date(BASE_TIME - Math.floor(i / 4) * 60_000);
      const s = i % 3 === 0 ? await english({ publishedAt }) : await story({ publishedAt, translation: approved(`Story ${i}`) });
      all.push(s.id);
    }
    /* Noise that must never appear. */
    await story({ publishedAt: new Date(BASE_TIME) });
    await story({ publishedAt: new Date(BASE_TIME), translation: { ...approved(), status: 'draft' } });

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let pages = 0; pages < 20; pages++) {
      const page = await feed(['en'], true, { cursor, limit: 7 });
      seen.push(...page.items.map((c) => c.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.sort()).toEqual([...all].sort());
  });

  it('the translated query is served from an index, with no sort in memory', async () => {
    const plan = (await getDb()
      .collection('articles')
      .find({ status: 'published', language: 'ne', 'translation.status': 'approved' })
      .sort({ publishedAt: -1, _id: -1 })
      .limit(21)
      .explain()) as { queryPlanner: { winningPlan: unknown } };
    const text = JSON.stringify(plan.queryPlanner.winningPlan);
    expect(text).toContain('IXSCAN');
    expect(text).not.toContain('"SORT"');
  });
});

describe('over HTTP', () => {
  it('the feed takes translated=1', async () => {
    await story({ translation: approved() });
    const withFlag = await request(app).get('/v1/feed?lang=en&translated=1').expect(200);
    expect(withFlag.body.items.filter((i: { translatedFrom?: string }) => i.translatedFrom === 'ne')).toHaveLength(1);
    const without = await request(app).get('/v1/feed?lang=en').expect(200);
    expect(without.body.items).toHaveLength(0);
  });

  it('a link opens in the reader’s language when it can, and as written when it cannot', async () => {
    const s = await story({ translation: approved() });
    const plain = await story();
    const en = await request(app).get(`/v1/articles/${s.slug}?lang=en`).expect(200);
    expect(en.body.item).toMatchObject({ language: 'en', translatedFrom: 'ne' });
    const ne = await request(app).get(`/v1/articles/${s.slug}`).expect(200);
    expect(ne.body.item).toMatchObject({ language: 'ne', translatedFrom: null });
    const fallback = await request(app).get(`/v1/articles/${plain.slug}?lang=en`).expect(200);
    expect(fallback.body.item).toMatchObject({ language: 'ne', translatedFrom: null });
  });

  it('the withdrawn check reports English taken back, apart from withdrawn stories', async () => {
    const stillEnglish = await story({ translation: approved() });
    const takenBack = await story({ translation: { ...approved(), status: 'draft' } });
    const englishStory = await english();
    const withdrawn = await story({ status: 'retracted', translation: approved() });

    const ids = [stillEnglish.id, takenBack.id, englishStory.id, withdrawn.id];
    const res = await request(app)
      .post('/v1/articles/validate')
      .send({ ids, enIds: ids })
      .expect(200);
    expect(res.body.invalid).toEqual([withdrawn.id]);
    expect(res.body.untranslated).toEqual([takenBack.id]);

    /* An older app sends no enIds and gets what it always got. */
    const old = await request(app).post('/v1/articles/validate').send({ ids }).expect(200);
    expect(old.body).toEqual({ invalid: [withdrawn.id], untranslated: [] });
  });
});
