import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { connect, close, collections, getDb, applyValidators, syncIndexes } from '@saar/db';
import { createCmsApp } from '../../server.js';
import { createSession, SESSION_COOKIE } from '../../auth/session.js';
import {
  requestTranslationDraft,
  sweepInterruptedTranslationDrafts,
  writeTranslationDraft,
} from '../../services/translationDraft.service.js';

/**
 * The English version of a Nepali story, driven over HTTP (since 1 Nov 2026).
 *
 * The rules under test: nothing reaches English readers until an editor
 * approves it; approval is of particular words, so changing them — or the
 * Nepali they were checked against — takes it back; and a live English is
 * corrected only with a reason. The AI is never called: drafts either fail
 * for want of a key or come from a stand-in.
 */

const URI = process.env.MONGO_TEST_URI ?? 'mongodb://localhost:27017/newscard_test';

const app = createCmsApp();

let cookie: string;
let sourceId: ObjectId;
let categoryId: ObjectId;

async function signedIn(email = 'admin@example.invalid'): Promise<string> {
  const token = await createSession({ _id: new ObjectId(), email });
  return `${SESSION_COOKIE}=${token}`;
}

const post = (path: string) =>
  request(app).post(`/api${path}`).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');
const patch = (path: string) =>
  request(app).patch(`/api${path}`).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');
const get = (path: string) =>
  request(app).get(`/api${path}`).set('Cookie', cookie).set('X-Requested-With', 'newscard-cms');

function words(n: number, word = 'water'): string {
  return Array.from({ length: n }, () => word).join(' ');
}

/** A synthetic Nepali summary, 50 words. */
const NE_SUMMARY = words(50, 'नमुना');
const EN = { headline: 'Sample town starts drinking water project', summary: words(50) };

async function insertStory(
  status: 'draft' | 'in_review' | 'approved' | 'published' | 'retracted',
  extra: Record<string, unknown> = {},
): Promise<ObjectId> {
  const _id = new ObjectId();
  await collections(getDb()).articles.insertOne({
    _id,
    slug: `story-${_id.toString()}`,
    status,
    language: 'ne',
    categoryId,
    sourceId,
    publishedAt: status === 'published' || status === 'retracted' ? new Date('2026-10-30T06:00:00Z') : null,
    headline: 'नमुना नगरपालिकामा खानेपानी आयोजना सुरु',
    summary: NE_SUMMARY,
    summaryWordCount: 50,
    summaryCharCount: 300,
    pullQuote: null,
    publisherUrl: `https://sample.example.invalid/${_id.toString()}`,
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
    createdAt: new Date('2026-10-29T00:00:00Z'),
    updatedAt: new Date('2026-10-29T00:00:00Z'),
    ...extra,
  } as never);
  return _id;
}

async function story(id: ObjectId) {
  return (await collections(getDb()).articles.findOne({ _id: id })) as unknown as {
    status: string;
    translation?: {
      headline: string;
      summary: string;
      summaryWordCount: number;
      status: string;
      approvedAt: Date | null;
      draftSource: string;
      fromHash: string | null;
      draft: { status: string; headline: string | null; error: string | null; requestedAt: Date } | null;
    } | null;
  };
}

/**
 * Wait for the background draft a request started — with no AI it fails at
 * once — so a test's own write never races it.
 */
async function settled(id: ObjectId) {
  for (let i = 0; i < 40; i++) {
    if ((await story(id)).translation?.draft?.status !== 'pending') return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('The background draft never finished.');
}

/** Give a story English and approve it, over HTTP. */
async function approvedEnglish(id: ObjectId) {
  await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
  await post(`/cms/articles/${id.toString()}/translation/approve`).send({}).expect(200);
}

beforeAll(async () => {
  /* No AI in tests: background drafts fail at once, saying why. */
  process.env.GEMINI_API_KEY = '';
  await connect({ uri: URI });
  await applyValidators(getDb());
  await syncIndexes(getDb());
  cookie = await signedIn();
});

afterAll(async () => {
  await close();
});

beforeEach(async () => {
  const c = collections(getDb());
  await Promise.all([
    c.sources.deleteMany({}),
    c.articles.deleteMany({}),
    c.audit.deleteMany({}),
    c.categories.deleteMany({}),
  ]);
  sourceId = new ObjectId();
  categoryId = new ObjectId();
  await c.categories.insertOne({
    _id: categoryId,
    slug: 'nepal',
    label: { ne: 'नेपाल', en: 'Nepal' },
    order: 1,
    isActive: true,
  } as never);
  await c.sources.insertOne({
    _id: sourceId,
    slug: 'sample-patrika',
    displayName: 'नमुना पत्रिका',
    homepageUrl: 'https://sample.example.invalid',
    language: 'ne',
    licence: { status: 'agreed', agreementRef: 'FIXTURE', agreedAt: new Date(), contactEmail: 'x@example.invalid' },
    ingest: { method: 'manual', pollIntervalMin: 15 },
    priority: 50,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as never);
});

describe('autosaving the English', () => {
  it('creates the English version, counting on the server', async () => {
    const id = await insertStory('draft');
    const res = await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
    expect(res.body.status).toBe('draft');
    const t = (await story(id)).translation!;
    expect(t).toMatchObject({ headline: EN.headline, summary: EN.summary, summaryWordCount: 50, status: 'draft' });
  });

  it('works on a live story whose English is not yet approved', async () => {
    const id = await insertStory('published');
    await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
    expect((await story(id)).translation?.headline).toBe(EN.headline);
  });

  it('refuses live English, which is corrected with a reason', async () => {
    const id = await insertStory('published');
    await approvedEnglish(id);
    const res = await patch(`/cms/articles/${id.toString()}/translation`).send({ headline: 'Changed quietly here' });
    expect(res.status).toBe(409);
    expect((await story(id)).translation?.headline).toBe(EN.headline);
  });

  it('refuses an English story and a withdrawn one', async () => {
    const en = await insertStory('draft', { language: 'en' });
    expect((await patch(`/cms/articles/${en.toString()}/translation`).send(EN)).status).toBe(422);
    const gone = await insertStory('retracted');
    expect((await patch(`/cms/articles/${gone.toString()}/translation`).send(EN)).status).toBe(409);
  });

  it('takes approval back when approved English is changed', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    const res = await patch(`/cms/articles/${id.toString()}/translation`)
      .send({ summary: words(52) })
      .expect(200);
    expect(res.body.status).toBe('draft');
    expect((await story(id)).translation).toMatchObject({ status: 'draft', approvedAt: null });
  });

  it('keeps approval when the same words are saved again', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
    expect((await story(id)).translation?.status).toBe('approved');
  });
});

describe('approving the English', () => {
  it('approves English inside the band, records who and when, and audits it', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    const t = (await story(id)).translation!;
    expect(t.status).toBe('approved');
    expect(t.approvedAt).toBeInstanceOf(Date);
    expect(t.fromHash).toMatch(/^[0-9a-f]{64}$/);
    const audit = await collections(getDb()).audit.findOne({ action: 'article.translationApprove' });
    expect(audit?.after).toMatchObject({ status: 'approved', headline: EN.headline });
  });

  it('refuses a short headline and a summary outside the English band', async () => {
    const id = await insertStory('approved');
    await patch(`/cms/articles/${id.toString()}/translation`).send({ headline: 'Too short', summary: EN.summary });
    let res = await post(`/cms/articles/${id.toString()}/translation/approve`).send({});
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/headline/);

    await patch(`/cms/articles/${id.toString()}/translation`).send({ headline: EN.headline, summary: words(20) });
    res = await post(`/cms/articles/${id.toString()}/translation/approve`).send({});
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/English summary is 20 words/);
    expect((await story(id)).translation?.status).toBe('draft');
  });

  it('refuses when there is no English at all', async () => {
    const id = await insertStory('approved');
    expect((await post(`/cms/articles/${id.toString()}/translation/approve`).send({})).status).toBe(422);
  });

  it('needs a reason to take live English back, and not otherwise', async () => {
    const draft = await insertStory('approved');
    await approvedEnglish(draft);
    await post(`/cms/articles/${draft.toString()}/translation/unapprove`).send({}).expect(200);
    expect((await story(draft)).translation?.status).toBe('draft');

    const live = await insertStory('published');
    await approvedEnglish(live);
    expect((await post(`/cms/articles/${live.toString()}/translation/unapprove`).send({})).status).toBe(422);
    await post(`/cms/articles/${live.toString()}/translation/unapprove`)
      .send({ reason: 'The English named the wrong district.' })
      .expect(200);
    expect((await story(live)).translation?.status).toBe('draft');
    const audit = await collections(getDb()).audit.findOne({ action: 'article.translationUnapprove', entityId: live.toString() });
    expect(audit?.after).toMatchObject({ reason: 'The English named the wrong district.' });
  });
});

describe('when the Nepali changes', () => {
  it('autosaving different Nepali takes approval back', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    await patch(`/cms/articles/${id.toString()}`).send({ summary: words(51, 'नयाँ') }).expect(200);
    expect((await story(id)).translation?.status).toBe('draft');
  });

  it('autosaving the same Nepali, or only the section, keeps it', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    await patch(`/cms/articles/${id.toString()}`).send({ summary: NE_SUMMARY }).expect(200);
    await patch(`/cms/articles/${id.toString()}`).send({ categorySlug: 'nepal' }).expect(200);
    expect((await story(id)).translation?.status).toBe('approved');
  });

  it('the composer is told the English may be out of date', async () => {
    const id = await insertStory('approved');
    await approvedEnglish(id);
    let res = await get(`/cms/articles/${id.toString()}`).expect(200);
    expect(res.body.article.translation).toMatchObject({ status: 'approved', stale: false, measured: 50 });
    await patch(`/cms/articles/${id.toString()}`).send({ headline: 'नमुना नगरपालिकामा नयाँ आयोजना' }).expect(200);
    res = await get(`/cms/articles/${id.toString()}`).expect(200);
    expect(res.body.article.translation).toMatchObject({ status: 'draft', stale: true });
  });
});

describe('correcting a live story', () => {
  const NE_EDIT = {
    headline: 'नमुना नगरपालिकामा खानेपानी आयोजना औपचारिक रूपमा सुरु',
    summary: words(52, 'सच्याइएको'),
    reason: 'The headline left out that the start was formal.',
  };

  it('a Nepali-only correction takes live English back, and says so', async () => {
    const id = await insertStory('published');
    await approvedEnglish(id);
    const res = await post(`/cms/articles/${id.toString()}/edit`).send(NE_EDIT).expect(200);
    expect(res.body.english).toBe('withdrawn');
    expect((await story(id)).translation?.status).toBe('draft');
  });

  it('a correction with the English keeps it live, checked against the band', async () => {
    const id = await insertStory('published');
    await approvedEnglish(id);
    const bad = await post(`/cms/articles/${id.toString()}/edit`).send({
      ...NE_EDIT,
      translation: { headline: EN.headline, summary: words(10) },
    });
    expect(bad.status).toBe(422);

    const res = await post(`/cms/articles/${id.toString()}/edit`)
      .send({ ...NE_EDIT, translation: { headline: `${EN.headline}, formally`, summary: words(53) } })
      .expect(200);
    expect(res.body.english).toBe('corrected');
    const t = (await story(id)).translation!;
    expect(t).toMatchObject({ status: 'approved', headline: `${EN.headline}, formally`, summaryWordCount: 53 });
    const audit = await collections(getDb()).audit.findOne({ action: 'article.edit', entityId: id.toString() });
    expect(audit?.before).toMatchObject({ translation: { headline: EN.headline } });
    expect(audit?.after).toMatchObject({ translation: { headline: `${EN.headline}, formally` } });
  });

  it('a picture-only correction leaves the English alone', async () => {
    const id = await insertStory('published');
    await approvedEnglish(id);
    const res = await post(`/cms/articles/${id.toString()}/edit`)
      .send({ headline: 'नमुना नगरपालिकामा खानेपानी आयोजना सुरु', summary: NE_SUMMARY, reason: 'Only checking it saves.' })
      .expect(200);
    expect(res.body.english).toBe('unchanged');
    expect((await story(id)).translation?.status).toBe('approved');
  });

  it('an English story cannot be sent English', async () => {
    const id = await insertStory('published', { language: 'en', headline: 'An English story headline', summary: words(50) });
    const res = await post(`/cms/articles/${id.toString()}/edit`).send({
      headline: 'An English story headline, corrected',
      summary: words(51),
      reason: 'Adding the missing detail here.',
      translation: EN,
    });
    expect(res.status).toBe(422);
  });
});

describe('drafting the English', () => {
  it('approving a Nepali story asks for it; with no AI it fails and says why', async () => {
    const id = await insertStory('in_review');
    await post(`/cms/articles/${id.toString()}/transition`).send({ to: 'approved' }).expect(200);
    /* The draft runs in the background; give it the moment it needs. */
    await settled(id);
    const t = (await story(id)).translation;
    expect(t?.draft?.status).toBe('failed');
    expect(t?.draft?.error).toMatch(/GEMINI_API_KEY/);
    expect(t?.headline).toBe('');
  });

  it('approving again keeps English an editor already has', async () => {
    const id = await insertStory('in_review');
    await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
    await post(`/cms/articles/${id.toString()}/transition`).send({ to: 'approved' }).expect(200);
    expect((await story(id)).translation?.draft ?? null).toBeNull();
  });

  it('an English story is not translated on approval', async () => {
    const id = await insertStory('in_review', { language: 'en', headline: 'An English story headline', summary: words(50) });
    await post(`/cms/articles/${id.toString()}/transition`).send({ to: 'approved' }).expect(200);
    expect((await story(id)).translation ?? null).toBeNull();
  });

  it('a ready draft fills empty boxes and marks the English AI-assisted', async () => {
    const id = await insertStory('approved');
    const requestedAt = await requestTranslationDraft(id);
    await settled(id);
    await writeTranslationDraft(id, requestedAt, async () => ({ ok: true, ...EN, model: 'stand-in' }));
    const t = (await story(id)).translation!;
    expect(t).toMatchObject({ headline: EN.headline, summary: EN.summary, summaryWordCount: 50, draftSource: 'llm_assisted' });
    expect(t.draft).toMatchObject({ status: 'ready', headline: EN.headline });
    expect(t.fromHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a ready draft never replaces words an editor typed', async () => {
    const id = await insertStory('approved');
    await patch(`/cms/articles/${id.toString()}/translation`).send({ headline: 'The editor wrote this headline' });
    const requestedAt = await requestTranslationDraft(id);
    await settled(id);
    await writeTranslationDraft(id, requestedAt, async () => ({ ok: true, ...EN, model: 'stand-in' }));
    const t = (await story(id)).translation!;
    expect(t.headline).toBe('The editor wrote this headline');
    expect(t.summary).toBe(EN.summary);
    expect(t.draft?.headline).toBe(EN.headline);
  });

  it('taking an offered draft as it stands marks the English AI-assisted and current', async () => {
    const id = await insertStory('approved');
    await patch(`/cms/articles/${id.toString()}/translation`).send({ headline: 'The editor wrote this headline', summary: words(50, 'mine') });
    const requestedAt = await requestTranslationDraft(id);
    await settled(id);
    await writeTranslationDraft(id, requestedAt, async () => ({ ok: true, ...EN, model: 'stand-in' }));
    /* Offered beside the editor's words, not written over them. */
    expect((await story(id)).translation).toMatchObject({ headline: 'The editor wrote this headline', draftSource: 'human' });

    await patch(`/cms/articles/${id.toString()}/translation`).send(EN).expect(200);
    const t = (await story(id)).translation!;
    expect(t).toMatchObject({ headline: EN.headline, draftSource: 'llm_assisted' });
    expect(t.fromHash).toMatch(/^[0-9a-f]{64}$/);
    const res = await get(`/cms/articles/${id.toString()}`).expect(200);
    expect(res.body.article.translation.stale).toBe(false);
  });

  it('a superseded draft finishing late writes nothing', async () => {
    const id = await insertStory('approved');
    const first = await requestTranslationDraft(id);
    await new Promise((r) => setTimeout(r, 5));
    await requestTranslationDraft(id);
    await settled(id);
    await writeTranslationDraft(id, first, async () => ({ ok: true, ...EN, model: 'late' }));
    const t = (await story(id)).translation!;
    expect(t.headline).toBe('');
    expect(t.draft?.headline ?? null).toBeNull();
  });

  it('the routes refuse a story with no Nepali to translate', async () => {
    const id = await insertStory('draft', { summary: '' });
    expect((await post(`/cms/articles/${id.toString()}/translation-draft`).send({})).status).toBe(422);
  });

  it('a restart marks old pending drafts failed', async () => {
    const id = await insertStory('approved', {
      translation: {
        language: 'en',
        headline: '',
        summary: '',
        summaryWordCount: 0,
        summaryCharCount: 0,
        status: 'draft',
        approvedBy: null,
        approvedAt: null,
        draftSource: 'human',
        fromHash: null,
        draft: {
          status: 'pending',
          headline: null,
          summary: null,
          model: null,
          error: null,
          requestedAt: new Date(Date.now() - 10 * 60_000),
          finishedAt: null,
        },
      },
    });
    expect(await sweepInterruptedTranslationDrafts()).toBe(1);
    expect((await story(id)).translation?.draft?.status).toBe('failed');
  });
});

describe('the lists', () => {
  it('show where each Nepali story’s English stands', async () => {
    const none = await insertStory('draft');
    const draft = await insertStory('draft');
    await patch(`/cms/articles/${draft.toString()}/translation`).send(EN);
    const approved = await insertStory('approved');
    await approvedEnglish(approved);
    const en = await insertStory('draft', { language: 'en' });

    const res = await get('/cms/queue').expect(200);
    const by = Object.fromEntries(
      (res.body.items as Array<{ id: string; english: string | null }>).map((i) => [i.id, i.english]),
    );
    expect(by[none.toString()]).toBe('none');
    expect(by[draft.toString()]).toBe('draft');
    expect(by[approved.toString()]).toBe('approved');
    expect(by[en.toString()]).toBeNull();
  });
});
