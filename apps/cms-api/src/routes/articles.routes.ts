import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { collections, getDb } from '@saar/db';
import {
  AppError,
  countGraphemes,
  countWords,
  measureSummary,
  type LimitType,
} from '@saar/shared';
import { ArticleStatusEnum, DEFAULT_CONFIG, ImageLicenceEnum } from '@saar/schemas';
import { requireAuth } from '../auth/requireAuth.js';
import { asyncRoute } from '../middleware/index.js';
import { transitionArticle } from '../services/transition.service.js';
import { publishArticle, retractArticle } from '../services/publish.service.js';
import { writeAudit } from '../audit/writeAudit.js';
import { requestSummaryDraft } from '../services/summaryDraft.service.js';
import {
  emptyTranslation,
  nepaliFingerprint,
  requestTranslationDraft,
} from '../services/translationDraft.service.js';
import { importPublisherPhoto, leadMaterial } from '../services/leadImport.service.js';

export const articleRoutes = Router();

/** The summariser's draft as stored. See SummaryDraft in @saar/schemas. */
interface StoredSummaryDraft {
  status: 'pending' | 'ready' | 'failed';
  text: string | null;
  source: 'gemini' | 'key_sentences' | null;
  model: string | null;
  error: string | null;
  requestedAt: Date;
  finishedAt: Date | null;
}

function summaryDraftOut(d: StoredSummaryDraft | null) {
  if (d === null) return null;
  return {
    status: d.status,
    text: d.text,
    source: d.source,
    model: d.model,
    error: d.error,
    requestedAt: d.requestedAt.toISOString(),
    finishedAt: d.finishedAt?.toISOString() ?? null,
  };
}

/** The English version as stored. See ArticleTranslation in @saar/schemas. */
interface StoredTranslationDraft {
  status: 'pending' | 'ready' | 'failed';
  headline: string | null;
  summary: string | null;
  model: string | null;
  error: string | null;
  /** Fingerprint of the Nepali it was made from. */
  fromHash?: string | null;
  requestedAt: Date;
  finishedAt: Date | null;
}

interface StoredTranslation {
  language: 'en';
  headline: string;
  summary: string;
  summaryWordCount: number;
  summaryCharCount: number;
  status: 'draft' | 'approved';
  approvedBy: ObjectId | null;
  approvedAt: Date | null;
  draftSource: 'human' | 'llm_assisted';
  fromHash: string | null;
  draft: StoredTranslationDraft | null;
}

function storedTranslation(d: object): StoredTranslation | null {
  return (d as { translation?: StoredTranslation | null }).translation ?? null;
}

function translationDraftOut(d: StoredTranslationDraft | null) {
  if (d === null) return null;
  return {
    status: d.status,
    headline: d.headline,
    summary: d.summary,
    model: d.model,
    error: d.error,
    requestedAt: d.requestedAt.toISOString(),
    finishedAt: d.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Where a story's English version stands, for the lists: null for an English
 * story (there is nothing to translate), 'none' when nothing is written yet.
 */
function englishState(d: { language: string; translation?: unknown }): 'approved' | 'draft' | 'none' | null {
  if (d.language !== 'ne') return null;
  const t = storedTranslation(d);
  if (t === null) return 'none';
  if (t.status === 'approved') return 'approved';
  return t.headline.trim() === '' && t.summary.trim() === '' ? 'none' : 'draft';
}

/**
 * Approved English goes back to unapproved when the Nepali it was checked
 * against changes. A correction exists because something was wrong, and the
 * English very likely carries the same mistake; on a live story this takes the
 * English out of English readers' feeds until an editor checks it again.
 */
function englishResetFor(
  existing: { headline: string; summary: string; translation?: unknown },
  next: { headline?: string | undefined; summary?: string | undefined },
): Record<string, unknown> {
  if (storedTranslation(existing)?.status !== 'approved') return {};
  const changed =
    (next.headline !== undefined && next.headline !== existing.headline) ||
    (next.summary !== undefined && next.summary !== existing.summary);
  if (!changed) return {};
  return {
    'translation.status': 'draft',
    'translation.approvedBy': null,
    'translation.approvedAt': null,
  };
}

/** Everything below needs a signed-in editor. */
articleRoutes.use(requireAuth);

/**
 * GET /cms/queue — the editorial queue.  Spec Ch. 5.3.
 *
 * The landing screen. Ordered oldest-first within status so nothing rots at the
 * bottom: a queue sorted newest-first quietly starves its own backlog.
 */
articleRoutes.get(
  '/cms/queue',
  asyncRoute(async (req, res) => {
    const status = z
      .array(ArticleStatusEnum)
      .default(['draft', 'in_review', 'approved'])
      .parse(
        typeof req.query.status === 'string'
          ? String(req.query.status).split(',')
          : undefined,
      );

    const c = collections(getDb());
    const docs = await c.articles
      .find({ status: { $in: status } })
      .sort({ createdAt: 1 })
      .limit(200)
      .toArray();

    const cfg = (await c.config.findOne({})) ?? DEFAULT_CONFIG;
    const limits = cfg.summaryLimits ?? DEFAULT_CONFIG.summaryLimits;

    res.json({
      limits,
      items: docs.map((d) => ({
        id: d._id.toString(),
        status: d.status,
        language: d.language,
        headline: d.headline,
        sourceName: d.sourceName,
        categorySlug: d.categorySlug,
        createdAt: d.createdAt.toISOString(),
        measured: measureSummary(d.summary, limits.limitType as LimitType, d.language),
        possibleDuplicate: d.possibleDuplicate,
        possibleLanguageMismatch: d.possibleLanguageMismatch,
        clusterId: d.clusterId?.toString() ?? null,
        authoredBy: d.authoredBy.toString(),
        english: englishState(d),
      })),
    });
  }),
);

/**
 * GET /cms/published — what a reader can actually see.
 *
 * The queue above deliberately excludes it: a queue is work outstanding, and a
 * published story is work finished. But the finished pile had no screen at all,
 * so the only way to answer "is that story still live" was to open the app and
 * scroll for it.
 *
 * Newest first, unlike the queue. The queue sorts oldest-first so nothing rots
 * at the bottom of a backlog; this is a record rather than a backlog, and the
 * story someone is looking for is almost always a recent one.
 *
 * Paged on the server. It only grows, and 200 rows with no paging is the bug
 * the triage queue had — rows past the cap are not on another page, they are
 * invisible.
 */
const PublishedQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(10),
  status: z.enum(['published', 'retracted']).default('published'),
});

articleRoutes.get(
  '/cms/published',
  asyncRoute(async (req, res) => {
    const parsed = PublishedQuery.safeParse(req.query);
    if (!parsed.success) throw new AppError('BAD_REQUEST', 'Unknown query.');
    const { page, perPage, status } = parsed.data;

    const c = collections(getDb());
    const filter = { status };

    const [total, docs, retractedCount, publishedCount] = await Promise.all([
      c.articles.countDocuments(filter),
      c.articles
        .find(filter)
        .sort({ publishedAt: -1, _id: -1 })
        .skip((page - 1) * perPage)
        .limit(perPage)
        .toArray(),
      c.articles.countDocuments({ status: 'retracted' }),
      c.articles.countDocuments({ status: 'published' }),
    ]);

    res.json({
      total,
      counts: { published: publishedCount, retracted: retractedCount },
      items: docs.map((d) => ({
        id: d._id.toString(),
        slug: d.slug,
        status: d.status,
        language: d.language,
        headline: d.headline,
        sourceName: d.sourceName,
        categorySlug: d.categorySlug,
        categoryLabel: d.categoryLabel,
        publisherUrl: d.publisherUrl,
        publishedAt: d.publishedAt?.toISOString() ?? null,
        retractionReason: d.retractionReason ?? null,
        retractedAt: d.retractedAt?.toISOString() ?? null,
        lastEditedAt: d.lastEditedAt?.toISOString() ?? null,
        lastEditReason: d.lastEditReason ?? null,
        hasImage: d.image !== null && d.image !== undefined,
        english: englishState(d),
      })),
    });
  }),
);

/** GET /cms/articles/:id — everything the composer needs, in one request. */
articleRoutes.get(
  '/cms/articles/:id',
  asyncRoute(async (req, res) => {
    const c = collections(getDb());
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');

    const d = await c.articles.findOne({ _id: new ObjectId(id) });
    if (!d) throw new AppError('NOT_FOUND');

    const cfg = (await c.config.findOne({})) ?? DEFAULT_CONFIG;
    const limits = cfg.summaryLimits ?? DEFAULT_CONFIG.summaryLimits;

    // Cluster siblings — "4 sources covering this" (plan §2b). The whole point
    // is that the editor summarises once instead of four times.
    const siblings = d.clusterId
      ? await c.articles
          .find({ clusterId: d.clusterId, _id: { $ne: d._id } })
          .project({ headline: 1, sourceName: 1, language: 1, publisherUrl: 1 })
          .toArray()
      : [];

    /*
     * The original, for a draft that came from a lead.
     *
     * It is fetched from `leads` rather than copied onto the article, and that
     * is the whole design: the publisher’s own words never enter the
     * `articles` collection, so they cannot reach a reader through a DTO that
     * grows a field, and they expire on the lead’s own 30-day clock rather
     * than living as long as the story does.
     *
     * A hand-written story has no lead and gets null, which is correct — there
     * is no original to show.
     */
    const lead = await c.leads.findOne(
      { promotedArticleId: d._id },
      { projection: { headline: 1, feedExtract: 1, feedContent: 1, canonicalUrl: 1 } },
    );

    res.json({
      limits,
      /* Not nested inside `article`, deliberately: it is not a property of our
         story, it is the thing our story is about. */
      original:
        lead === null
          ? null
          : {
              headline: lead.headline,
              text: (lead as { feedContent?: string | null }).feedContent ?? lead.feedExtract,
              url: lead.canonicalUrl,
            },
      article: {
        id: d._id.toString(),
        status: d.status,
        language: d.language,
        headline: d.headline,
        summary: d.summary,
        pullQuote: d.pullQuote ?? null,
        categorySlug: d.categorySlug,
        sourceName: d.sourceName,
        publisherUrl: d.publisherUrl,
        publisherAuthor: d.publisherAuthor ?? null,
        image: d.image,
        /* Why promoting could not bring the publisher's photo, if it tried. */
        photoNote: (d as { photoNote?: string | null }).photoNote ?? null,
        summaryDraft: summaryDraftOut(
          (d as { summaryDraft?: StoredSummaryDraft | null }).summaryDraft ?? null,
        ),
        editorialNotes: d.editorialNotes ?? null,
        revisionCount: d.revisionCount,
        adsSuppressed: d.adsSuppressed === true,
        publishedAt: d.publishedAt?.toISOString() ?? null,
        retractedAt: d.retractedAt?.toISOString() ?? null,
        retractionReason: d.retractionReason ?? null,
        lastEditedAt: d.lastEditedAt?.toISOString() ?? null,
        lastEditReason: d.lastEditReason ?? null,
        authoredBy: d.authoredBy.toString(),
        measured: measureSummary(d.summary, limits.limitType as LimitType, d.language),
        /* The English version, for a Nepali story. `stale` when the Nepali has
           changed since the English was drafted or approved. */
        translation: (() => {
          const t = storedTranslation(d);
          if (d.language !== 'ne' || t === null) return null;
          return {
            headline: t.headline,
            summary: t.summary,
            status: t.status,
            approvedAt: t.approvedAt?.toISOString() ?? null,
            draftSource: t.draftSource,
            stale: t.fromHash !== null && t.fromHash !== nepaliFingerprint(d.headline, d.summary),
            measured: measureSummary(t.summary, limits.limitType as LimitType, 'en'),
            draft: translationDraftOut(t.draft),
          };
        })(),
      },
      cluster: siblings.map((s) => ({
        id: s._id.toString(),
        headline: s.headline,
        sourceName: s.sourceName,
        language: s.language,
        publisherUrl: s.publisherUrl,
      })),
    });
  }),
);

/**
 * A media URL, relative OR absolute.
 *
 * `ArticleImage.urls` in @saar/schemas uses `z.string().url()`, which a
 * relative path fails — and relative is what this system deliberately stores
 * outside production, so the URLs survive the development machine's IP
 * changing. Production sets CDN_BASE_URL and they become absolute.
 *
 * Declared here rather than by loosening the shared schema: that one is the
 * storage contract and the DTO-leak test asserts against it.
 */
const MediaUrl = z
  .string()
  .min(1)
  .refine((u) => u.startsWith('/') || /^https?:\/\//i.test(u), {
    message: 'must be an absolute URL or a path beginning with /',
  });

/**
 * The image, as the composer sends it back after an upload.
 *
 * Credit and licence are required whenever there is an image at all, because
 * an uncredited photograph is the highest legal risk this product carries and
 * publishing refuses one without a recognised licence. Setting `image` to null
 * removes it, which is how an editor changes their mind.
 */
const ImagePatch = z
  .object({
    credit: z.string().min(1),
    licence: ImageLicenceEnum,
    blurHash: z.string().min(6).nullable().optional(),
    width: z.number().int().positive().nullable().optional(),
    height: z.number().int().positive().nullable().optional(),
    urls: z.object({
      sm: MediaUrl.nullable().optional(),
      md: MediaUrl.nullable().optional(),
      lg: MediaUrl.nullable().optional(),
    }),
  })
  .nullable();

const PatchSchema = z.object({
  headline: z.string().min(1).max(90).optional(),
  summary: z.string().min(1).max(1200).optional(),
  pullQuote: z.string().max(70).nullable().optional(),
  image: ImagePatch.optional(),
  /** Moves the story to another section, if the one it came in under is wrong. */
  categorySlug: z.string().trim().min(1).max(40).optional(),
});

/** PATCH /cms/articles/:id — autosave from the composer. */
articleRoutes.patch(
  '/cms/articles/:id',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');

    const parsed = PatchSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Invalid field values.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }

    const c = collections(getDb());
    const existing = await c.articles.findOne({ _id: new ObjectId(id) });
    if (!existing) throw new AppError('NOT_FOUND');

    /*
     * A published article is not a draft, and this is the autosave route.
     *
     * Silently rewriting what a reader already saw, on a 1.5-second timer,
     * with no record of what changed or why, is the one newsroom failure that
     * costs more than the error being fixed. Corrections to a live story go
     * through POST /cms/articles/:id/edit, which demands a reason, stamps the
     * time, and writes the before and after into the audit trail.
     */
    if (existing.status === 'published' || existing.status === 'retracted') {
      throw new AppError(
        'INVALID_TRANSITION',
        existing.status === 'published'
          ? 'This story is live, so it is corrected rather than autosaved. Use the edit screen, which records your reason.'
          : 'This story was withdrawn and is no longer edited.',
      );
    }

    const { categorySlug, ...fields } = parsed.data;
    const set: Record<string, unknown> = { ...fields, updatedAt: new Date() };

    /*
     * The section, with the copies of it the story carries — denormalised at
     * creation so the queue and the feed never need a join, so all three move
     * together. Not "top": that is assembled from every section, never a
     * story's own.
     */
    if (categorySlug !== undefined && categorySlug !== existing.categorySlug) {
      const category = categorySlug === 'top' ? null : await c.categories.findOne({ slug: categorySlug });
      if (!category) {
        throw new AppError('VALIDATION_FAILED', `No such section: ${categorySlug}.`, {
          issues: [{ path: 'categorySlug', message: 'Pick one of the sections.' }],
        });
      }
      set.categoryId = category._id;
      set.categorySlug = category.slug;
      set.categoryLabel = category.label;
    }

    if (parsed.data.summary !== undefined) {
      // Recomputed server-side. A client-supplied count is a client-supplied
      // opinion, and the publish gate must not trust it.
      set.summaryWordCount = countWords(parsed.data.summary);
      set.summaryCharCount = countGraphemes(parsed.data.summary);
    }

    Object.assign(set, englishResetFor(existing, parsed.data));

    await c.articles.updateOne({ _id: existing._id }, { $set: set });
    res.json({ ok: true, savedAt: new Date().toISOString() });
  }),
);

/** POST /cms/articles/:id/transition — submit, approve, reject, spike. */
articleRoutes.post(
  '/cms/articles/:id/transition',
  asyncRoute(async (req, res) => {
    const Body = z.object({
      to: ArticleStatusEnum,
      note: z.string().optional(),
      spikeReason: z.enum(['editorial', 'clustered', 'duplicate', 'stale']).optional(),
    });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) throw new AppError('BAD_REQUEST', 'A target status is required.');

    const status = await transitionArticle({
      articleId: String(req.params.id ?? ''),
      to: parsed.data.to,
      note: parsed.data.note,
      spikeReason: parsed.data.spikeReason,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      ip: req.ip ?? null,
    });

    res.json({ status });
  }),
);

/** POST /cms/articles/:id/publish */
articleRoutes.post(
  '/cms/articles/:id/publish',
  asyncRoute(async (req, res) => {
    const Body = z.object({ scheduledFor: z.coerce.date().optional() });
    const parsed = Body.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError('BAD_REQUEST', 'Invalid schedule date.');

    const result = await publishArticle({
      articleId: String(req.params.id ?? ''),
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      ip: req.ip ?? null,
      scheduledFor: parsed.data.scheduledFor,
    });

    res.json(result);
  }),
);

/**
 * POST /cms/articles/:id/ads — whether this story may carry a small ad.
 *
 * An editorial judgement, not an edit: a hotel offer beside a death toll is
 * wrong for the reader, the publisher and the advertiser alike. So it is its
 * own route, settable at any status — a live story included — without the
 * reason a correction to the TEXT requires, and it touches nothing a reader
 * reads. It is audited all the same: which stories were kept ad-free, and by
 * whom, is a question someone will ask.
 *
 * The full-card ad sits BETWEEN stories rather than on one, and is not
 * affected.
 */
articleRoutes.post(
  '/cms/articles/:id/ads',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');
    const parsed = z.object({ suppressed: z.boolean() }).safeParse(req.body);
    if (!parsed.success) throw new AppError('BAD_REQUEST', 'Say whether ads are suppressed.');

    const c = collections(getDb());
    const existing = await c.articles.findOne({ _id: new ObjectId(id) }, { projection: { adsSuppressed: 1 } });
    if (!existing) throw new AppError('NOT_FOUND');

    await c.articles.updateOne(
      { _id: existing._id },
      { $set: { adsSuppressed: parsed.data.suppressed, updatedAt: new Date() } },
    );

    await writeAudit({
      action: 'article.ads',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: { adsSuppressed: existing.adsSuppressed === true },
      after: { adsSuppressed: parsed.data.suppressed },
      ip: req.ip ?? null,
    });

    res.json({ ok: true, adsSuppressed: parsed.data.suppressed });
  }),
);

/**
 * GET /cms/articles/:id/summary-draft — just the draft, for the composer to
 * check while one is being written. A whole-story reload would redraw the
 * screen every two seconds; this is a few hundred bytes.
 */
articleRoutes.get(
  '/cms/articles/:id/summary-draft',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');
    const c = collections(getDb());
    const d = await c.articles.findOne({ _id: new ObjectId(id) }, { projection: { summaryDraft: 1 } });
    if (!d) throw new AppError('NOT_FOUND');
    res.json({
      summaryDraft: summaryDraftOut(
        (d as { summaryDraft?: StoredSummaryDraft | null }).summaryDraft ?? null,
      ),
    });
  }),
);

/**
 * POST /cms/articles/:id/summary-draft — draft the summary again.
 *
 * Changes nothing a reader sees, and not even the summary box: the new draft
 * arrives in `summaryDraft`, and the composer offers it. Works on a live story
 * too, because a correction may want a fresh start — the edit screen still
 * needs a reason before anything is saved. Not on a withdrawn story, which is
 * a record.
 */
articleRoutes.post(
  '/cms/articles/:id/summary-draft',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');

    const c = collections(getDb());
    const existing = await c.articles.findOne(
      { _id: new ObjectId(id) },
      { projection: { status: 1 } },
    );
    if (!existing) throw new AppError('NOT_FOUND');
    if (existing.status === 'retracted') {
      throw new AppError('INVALID_TRANSITION', 'A withdrawn story cannot be redrafted.');
    }
    const hasOriginal = await c.leads.countDocuments({ promotedArticleId: existing._id }, { limit: 1 });
    if (hasOriginal === 0) {
      throw new AppError(
        'VALIDATION_FAILED',
        'This story has no original to summarise — it was written by hand, or its original has expired.',
      );
    }

    const requestedAt = await requestSummaryDraft(existing._id);

    await writeAudit({
      action: 'article.summaryDraft',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: null,
      after: { requestedAt: requestedAt.toISOString() },
      ip: req.ip ?? null,
    });

    res.status(202).json({ status: 'pending', requestedAt: requestedAt.toISOString() });
  }),
);

/* ────────────────────────────────────────────────────────────────────────────
 * The English version of a Nepali story.
 *
 * Lives on the story (`translation`), drafted by the AI from the editor's
 * Nepali and shown to English readers only once an editor approves it. Its own
 * routes rather than fields on PATCH, for one reason: until it is approved, the
 * English is not something any reader sees, so it can be autosaved even on a
 * story that is already live — where PATCH refuses. Once approved AND live, it
 * is corrected like the Nepali: on the edit screen, with a reason.
 * ──────────────────────────────────────────────────────────────────────────── */

/** Refuses what has no English version: an English story, or a withdrawn one. */
async function nepaliStory(id: string) {
  if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');
  const c = collections(getDb());
  const d = await c.articles.findOne({ _id: new ObjectId(id) });
  if (!d) throw new AppError('NOT_FOUND');
  if (d.language !== 'ne') {
    throw new AppError('VALIDATION_FAILED', 'Only Nepali stories have an English version.');
  }
  if (d.status === 'retracted' || d.status === 'spiked') {
    throw new AppError(
      'INVALID_TRANSITION',
      d.status === 'retracted' ? 'This story was withdrawn and is no longer edited.' : 'This story was spiked.',
    );
  }
  return d;
}

/** GET /cms/articles/:id/translation-draft — just the draft, for the composer to poll. */
articleRoutes.get(
  '/cms/articles/:id/translation-draft',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');
    const c = collections(getDb());
    const d = await c.articles.findOne({ _id: new ObjectId(id) }, { projection: { translation: 1 } });
    if (!d) throw new AppError('NOT_FOUND');
    const t = storedTranslation(d);
    res.json({
      draft: translationDraftOut(t?.draft ?? null),
      /* The boxes too: the draft may have just filled them. */
      headline: t?.headline ?? '',
      summary: t?.summary ?? '',
    });
  }),
);

/**
 * POST /cms/articles/:id/translation-draft — ask the AI for the English.
 *
 * Changes nothing a reader sees. Fills the English boxes only where they are
 * empty; otherwise the draft is offered beside what the editor has.
 */
articleRoutes.post(
  '/cms/articles/:id/translation-draft',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    const existing = await nepaliStory(id);
    if (existing.headline.trim() === '' || existing.summary.trim() === '') {
      throw new AppError(
        'VALIDATION_FAILED',
        'Write the Nepali headline and summary first: they are what is translated.',
      );
    }

    const requestedAt = await requestTranslationDraft(existing._id);

    await writeAudit({
      action: 'article.translationDraft',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: null,
      after: { requestedAt: requestedAt.toISOString() },
      ip: req.ip ?? null,
    });

    res.status(202).json({ status: 'pending', requestedAt: requestedAt.toISOString() });
  }),
);

const TranslationPatch = z.object({
  headline: z.string().max(90).optional(),
  summary: z.string().max(1200).optional(),
});

/**
 * PATCH /cms/articles/:id/translation — autosave of the English boxes.
 *
 * Changing English an editor already approved puts it back to unapproved: an
 * approval is of particular words, and these are different ones.
 */
articleRoutes.patch(
  '/cms/articles/:id/translation',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    const parsed = TranslationPatch.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Invalid field values.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const existing = await nepaliStory(id);
    const t = storedTranslation(existing);
    if (t?.status === 'approved' && existing.status === 'published') {
      throw new AppError(
        'INVALID_TRANSITION',
        'The English version is live, so it is corrected rather than autosaved. Use the edit screen, which records your reason.',
      );
    }

    const c = collections(getDb());
    const headline = parsed.data.headline ?? t?.headline ?? '';
    const summary = parsed.data.summary ?? t?.summary ?? '';
    const changed = headline !== (t?.headline ?? '') || summary !== (t?.summary ?? '');

    const next: StoredTranslation = {
      ...(t ?? emptyTranslation(null)),
      headline,
      summary,
      /* Recomputed here, never taken from the client, as for the Nepali. */
      summaryWordCount: countWords(summary),
      summaryCharCount: countGraphemes(summary),
    };
    /* The AI's draft, taken as it stands — automatically, or by Use this: the
       English now matches the Nepali the draft was made from, and is assisted. */
    const d = t?.draft ?? null;
    if (changed && d?.status === 'ready' && d.fromHash && headline === d.headline && summary === d.summary) {
      next.fromHash = d.fromHash;
      next.draftSource = 'llm_assisted';
    }
    if (changed && next.status === 'approved') {
      next.status = 'draft';
      next.approvedBy = null;
      next.approvedAt = null;
    }

    await c.articles.updateOne(
      { _id: existing._id },
      { $set: { translation: next, updatedAt: new Date() } } as never,
    );
    res.json({ ok: true, status: next.status, savedAt: new Date().toISOString() });
  }),
);

/**
 * POST /cms/articles/:id/translation/approve — "English checked: show it to
 * English readers".
 *
 * The same content rules as publishing the Nepali, against the English band.
 * Works on a live story too, so the English can follow a story already out.
 * Records which Nepali it was checked against, so a later change to the Nepali
 * shows as "the English may now be out of date".
 */
articleRoutes.post(
  '/cms/articles/:id/translation/approve',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    const existing = await nepaliStory(id);
    const t = storedTranslation(existing);
    if (!t || t.headline.trim() === '' || t.summary.trim() === '') {
      throw new AppError('VALIDATION_FAILED', 'Write the English headline and summary first.');
    }
    if (countGraphemes(t.headline.trim()) < 10) {
      throw new AppError('VALIDATION_FAILED', 'The English headline is too short to publish.');
    }

    const c = collections(getDb());
    const cfg = (await c.config.findOne({})) ?? DEFAULT_CONFIG;
    const limits = cfg.summaryLimits ?? DEFAULT_CONFIG.summaryLimits;
    const band = limits.limits.en;
    const measured = measureSummary(t.summary, limits.limitType as LimitType, 'en');
    if (measured < band.min || measured > band.max) {
      throw new AppError(
        'VALIDATION_FAILED',
        `The English summary is ${measured} ${limits.limitType}; allowed ${band.min}–${band.max}.`,
        { measured, min: band.min, max: band.max, unit: limits.limitType },
      );
    }

    const now = new Date();
    /* Conditional on the words approved being the words stored: an autosave
       landing between the read and this write leaves it unapproved. */
    const write = await c.articles.updateOne(
      {
        _id: existing._id,
        status: { $ne: 'retracted' },
        'translation.headline': t.headline,
        'translation.summary': t.summary,
      } as never,
      {
        $set: {
          'translation.status': 'approved',
          'translation.approvedBy': new ObjectId(req.staff!.staffId),
          'translation.approvedAt': now,
          'translation.fromHash': nepaliFingerprint(existing.headline, existing.summary),
          updatedAt: now,
        },
      } as never,
    );
    if (write.matchedCount === 0) {
      throw new AppError(
        'INVALID_TRANSITION',
        'The English changed while you were approving it. Check it and approve again.',
      );
    }

    await writeAudit({
      action: 'article.translationApprove',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: { status: t.status },
      after: { status: 'approved', headline: t.headline, summary: t.summary, storyStatus: existing.status },
      ip: req.ip ?? null,
    });

    res.json({ ok: true, status: 'approved', approvedAt: now.toISOString() });
  }),
);

/**
 * POST /cms/articles/:id/translation/unapprove — take the English back.
 *
 * On a live story this removes it from English readers' feeds at once; the
 * Nepali is untouched.
 */
articleRoutes.post(
  '/cms/articles/:id/translation/unapprove',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    const existing = await nepaliStory(id);
    const t = storedTranslation(existing);
    if (t?.status !== 'approved') {
      throw new AppError('INVALID_TRANSITION', 'The English version is not approved.');
    }
    const reason = z.object({ reason: z.string().optional() }).safeParse(req.body ?? {});
    const why = reason.success ? (reason.data.reason ?? '').trim() : '';
    if (existing.status === 'published' && why.length < 10) {
      throw new AppError(
        'VALIDATION_FAILED',
        'English readers can see this now. Say why it is being taken back, in at least ten characters.',
      );
    }

    const c = collections(getDb());
    await c.articles.updateOne(
      { _id: existing._id },
      {
        $set: {
          'translation.status': 'draft',
          'translation.approvedBy': null,
          'translation.approvedAt': null,
          updatedAt: new Date(),
        },
      } as never,
    );

    await writeAudit({
      action: 'article.translationUnapprove',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: { status: 'approved' },
      after: { status: 'draft', storyStatus: existing.status, reason: why === '' ? null : why },
      ip: req.ip ?? null,
    });

    res.json({ ok: true, status: 'draft' });
  }),
);

/**
 * POST /cms/articles/:id/publisher-photo — put the publisher's own photo on a
 * draft that does not have one.
 *
 * For a story promoted before "Their photos" was switched on, or whose photo
 * could not be fetched at the time. Reads their page if the photo was never
 * collected, then runs it through the same pipeline as promote. Only for a
 * draft without a picture: a live story's picture changes on the edit screen,
 * with a reason, and an editor's own choice is never replaced.
 */
articleRoutes.post(
  '/cms/articles/:id/publisher-photo',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');

    const c = collections(getDb());
    const article = await c.articles.findOne({ _id: new ObjectId(id) });
    if (!article) throw new AppError('NOT_FOUND');
    if (article.status === 'published' || article.status === 'retracted') {
      throw new AppError('INVALID_TRANSITION', 'Change a live story’s picture on its edit screen.');
    }
    if (article.image) {
      throw new AppError('INVALID_TRANSITION', 'This story already has a picture. Remove it first to use theirs.');
    }

    const source = await c.sources.findOne({ _id: article.sourceId });
    if (source?.licence?.images !== true) {
      throw new AppError(
        'VALIDATION_FAILED',
        `${source?.displayName ?? 'This publisher'}'s licence does not cover their photos. Turn on "Their photos" on their page if their agreement allows it.`,
      );
    }
    const lead = await c.leads.findOne({ promotedArticleId: article._id });
    if (!lead) {
      throw new AppError('VALIDATION_FAILED', 'The original has expired, so their photo cannot be found.');
    }

    const { imageUrl } = await leadMaterial(lead as never, { images: true });
    if (imageUrl === null) {
      throw new AppError('VALIDATION_FAILED', 'Their page has no photo for this story.');
    }
    const imported = await importPublisherPhoto(imageUrl, source.displayName);
    if (!imported.ok) throw new AppError('VALIDATION_FAILED', imported.reason);

    await c.articles.updateOne(
      { _id: article._id, image: null },
      { $set: { image: imported.image, photoNote: null, updatedAt: new Date() } } as never,
    );

    await writeAudit({
      action: 'article.publisherPhoto',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: { image: null },
      after: { credit: imported.image.credit, licence: imported.image.licence, sourceUrl: imageUrl },
      ip: req.ip ?? null,
    });

    res.json({ image: imported.image });
  }),
);

/** POST /cms/articles/:id/retract */
articleRoutes.post(
  '/cms/articles/:id/retract',
  asyncRoute(async (req, res) => {
    const Body = z.object({ reason: z.string().min(10) });
    const parsed = Body.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'A retraction reason of at least 10 characters is required.');
    }

    await retractArticle({
      articleId: String(req.params.id ?? ''),
      reason: parsed.data.reason,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      ip: req.ip ?? null,
    });

    res.json({ ok: true });
  }),
);

/**
 * POST /cms/articles/:id/edit — correct a story a reader has already seen.
 *
 * ── Why this is a route of its own and not PATCH ────────────────────────
 *
 * PATCH is the composer autosave: it fires on a 1.5-second timer and records
 * nothing about what changed. That is right for a draft and wrong for a story
 * that is already out, where the question asked afterwards is never "what does
 * it say now" but "what did it say before, and who changed it, and why".
 *
 * So this one is deliberate rather than automatic: it takes the whole text at
 * once, demands a reason, stamps the time, and writes the before and after to
 * the audit trail. There is no autosave on a live story.
 *
 * ── Why the story is edited in place rather than replaced ───────────────
 *
 * An earlier attempt withdrew the story and opened a copy of it as a fresh
 * draft, on the reasoning that a published story should be immutable. It could
 * not work, and the failure is instructive: `publisher_url_unique` allows
 * exactly one article per publisher URL, so the copy was refused by the index
 * — after the original had already been retracted. Two live stories were
 * pulled and neither replacement was ever created.
 *
 * The index is not the obstacle, it is the design: this collection holds one
 * row per publisher story for the whole life of that story. Correcting it
 * means changing that row, and the history lives where history belongs.
 *
 * ── What is deliberately NOT changed ───────────────────────────────
 *
 * `publishedAt`. It is half of the feed cursor and the whole of the sort
 * order, so touching it would move a three-day-old story to the top of every
 * reader feed and duplicate or skip cards for anyone paging at that moment. A
 * corrected story stays where it was published.
 *
 * `status`, for the reason it is not re-approved either: this route corrects a
 * live story, it does not take one down. That is withdrawal, and it is next
 * door.
 */
const EditSchema = z.object({
  headline: z.string().min(1).max(90),
  summary: z.string().min(1).max(1200),
  pullQuote: z.string().max(70).nullable().optional(),
  /* Absent leaves the picture alone; null removes it. The same convention as
     the autosave route, so the composer and the edit screen agree. */
  image: ImagePatch.optional(),
  /* The English version of a Nepali story, when it is being corrected too.
     Absent leaves it alone. */
  translation: z
    .object({ headline: z.string().min(1).max(90), summary: z.string().min(1).max(1200) })
    .optional(),
  reason: z.string().min(10).max(300),
});

articleRoutes.post(
  '/cms/articles/:id/edit',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('BAD_REQUEST', 'Malformed id.');

    const parsed = EditSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(
        'VALIDATION_FAILED',
        'A headline, a summary and a reason of at least ten characters are all required.',
        {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      );
    }

    const reason = parsed.data.reason.trim();
    if (reason.length < 10) {
      throw new AppError(
        'VALIDATION_FAILED',
        'Say why this is being changed, in at least ten characters. It is kept with the story.',
      );
    }

    const c = collections(getDb());
    const existing = await c.articles.findOne({ _id: new ObjectId(id) });
    if (!existing) throw new AppError('NOT_FOUND');

    if (existing.status !== 'published') {
      throw new AppError(
        'INVALID_TRANSITION',
        existing.status === 'retracted'
          ? 'This story was withdrawn. A withdrawal is final, and a replacement is written as a new story.'
          : `Only a live story is corrected this way. This one is ${existing.status}, so it is edited in the composer.`,
        { status: existing.status },
      );
    }

    /*
     * The publish preconditions that are about the CONTENT, run again.
     *
     * They were checked when the story went out, against text that has just
     * been replaced. Skipping them here would make this route the one way to
     * put a two-word summary or an uncredited photograph in front of a reader
     * — through the screen whose whole purpose is fixing mistakes.
     *
     * What is NOT re-checked is the source licence. If an agreement has lapsed
     * the story should come down, and that is a withdrawal; refusing the
     * correction would leave a wrong story up and forbid fixing it.
     */
    const headline = parsed.data.headline.trim();
    if (countGraphemes(headline) < 10) {
      throw new AppError('VALIDATION_FAILED', 'The headline is too short to publish.');
    }

    const cfg = (await c.config.findOne({})) ?? DEFAULT_CONFIG;
    const limits = cfg.summaryLimits ?? DEFAULT_CONFIG.summaryLimits;
    const band = limits.limits[existing.language];
    const measured = measureSummary(
      parsed.data.summary,
      limits.limitType as LimitType,
      existing.language,
    );
    if (measured < band.min || measured > band.max) {
      throw new AppError(
        'VALIDATION_FAILED',
        `Summary is ${measured} ${limits.limitType}; allowed ${band.min}–${band.max}.`,
        { measured, min: band.min, max: band.max, unit: limits.limitType },
      );
    }

    const image = parsed.data.image === undefined ? existing.image : parsed.data.image;
    if (image) {
      const valid = ['publisher_licensed', 'agency', 'cc_by', 'own'];
      if (!image.licence || !valid.includes(image.licence)) {
        throw new AppError('VALIDATION_FAILED', 'Image has no recognised licence.');
      }
      if (!image.credit) throw new AppError('VALIDATION_FAILED', 'Image has no credit.');
    }

    /*
     * The English, held to the same rules when English readers see it. One not
     * yet approved is only saved, as autosave would; it is checked when it is
     * approved.
     */
    const t = storedTranslation(existing);
    let translation: StoredTranslation | null = null;
    if (parsed.data.translation !== undefined) {
      if (existing.language !== 'ne') {
        throw new AppError('VALIDATION_FAILED', 'Only Nepali stories have an English version.');
      }
      const en = { headline: parsed.data.translation.headline.trim(), summary: parsed.data.translation.summary };
      if (t?.status === 'approved') {
        if (countGraphemes(en.headline) < 10) {
          throw new AppError('VALIDATION_FAILED', 'The English headline is too short to publish.');
        }
        const enBand = limits.limits.en;
        const enMeasured = measureSummary(en.summary, limits.limitType as LimitType, 'en');
        if (enMeasured < enBand.min || enMeasured > enBand.max) {
          throw new AppError(
            'VALIDATION_FAILED',
            `The English summary is ${enMeasured} ${limits.limitType}; allowed ${enBand.min}–${enBand.max}.`,
            { measured: enMeasured, min: enBand.min, max: enBand.max, unit: limits.limitType },
          );
        }
      }
      translation = {
        ...(t ?? emptyTranslation(null)),
        headline: en.headline,
        summary: en.summary,
        summaryWordCount: countWords(en.summary),
        summaryCharCount: countGraphemes(en.summary),
        /* Corrected alongside the Nepali as it now reads. */
        fromHash: nepaliFingerprint(headline, parsed.data.summary),
      };
    }

    const now = new Date();

    /* Compare-and-swap on the status, as publishing does. If someone withdrew
       this story while the edit was being written the filter matches nothing,
       and we refuse rather than quietly editing a story that is now down. */
    /* Typed loosely for the same reason the autosave route is: the collection
       type describes ids as strings, and the stored value is an ObjectId. */
    const set: Record<string, unknown> = {
      headline,
      summary: parsed.data.summary,
      /* Recomputed here, never taken from the client: the publish gate and the
         reader app both read these. */
      summaryWordCount: countWords(parsed.data.summary),
      summaryCharCount: countGraphemes(parsed.data.summary),
      pullQuote: parsed.data.pullQuote ?? existing.pullQuote ?? null,
      lastEditedAt: now,
      lastEditedBy: new ObjectId(req.staff!.staffId),
      lastEditReason: reason,
      updatedAt: now,
    };
    if (parsed.data.image !== undefined) set.image = parsed.data.image;
    if (translation !== null) set.translation = translation;
    const englishReset =
      translation === null ? englishResetFor(existing, { headline, summary: parsed.data.summary }) : {};
    Object.assign(set, englishReset);

    const write = await c.articles.updateOne(
      { _id: existing._id, status: 'published' },
      /* Not `revisionCount`. That already means "sent back to the author in
         review" and the transition service counts it; folding live
         corrections into the same number would make both meaningless. */
      { $set: set },
    );

    if (write.matchedCount === 0) {
      throw new AppError(
        'INVALID_TRANSITION',
        'This story was withdrawn while you were editing it, so nothing has been saved.',
      );
    }

    /* The whole before and after, not a diff. The trail is read long afterwards
       by someone who needs to know what the story said, and a diff of text they
       no longer have is not an answer. */
    await writeAudit({
      action: 'article.edit',
      entityType: 'article',
      entityId: id,
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: {
        headline: existing.headline,
        summary: existing.summary,
        pullQuote: existing.pullQuote ?? null,
        image: existing.image ?? null,
        ...(translation !== null
          ? { translation: t === null ? null : { headline: t.headline, summary: t.summary, status: t.status } }
          : {}),
      },
      after: {
        headline,
        summary: parsed.data.summary,
        pullQuote: parsed.data.pullQuote ?? existing.pullQuote ?? null,
        image: image ?? null,
        ...(translation !== null
          ? { translation: { headline: translation.headline, summary: translation.summary, status: translation.status } }
          : {}),
        ...(Object.keys(englishReset).length > 0 ? { translation: { status: 'draft' } } : {}),
        reason,
      },
      ip: req.ip ?? null,
    });

    res.json({
      ok: true,
      lastEditedAt: now.toISOString(),
      /* What happened to the English, so the edit screen can say so. */
      english:
        translation !== null
          ? 'corrected'
          : Object.keys(englishReset).length > 0
            ? 'withdrawn'
            : t === null
              ? 'none'
              : 'unchanged',
    });
  }),
);

/* ────────────────────────────────────────────────────────────────────────────
 * Creating a story.
 *
 * This is the route the whole product turns on and it was missing: the queue
 * could list, the composer could edit, the workflow could publish — and there
 * was no way to bring an article into existence. Manual entry is the launch
 * content strategy (ingestion is a later phase), so without this nobody could
 * put a single story into the app.
 *
 * A new article starts almost empty on purpose. The composer autosaves through
 * PATCH, so requiring a finished headline and summary up front would mean the
 * editor writes into a form that cannot be saved until it is complete. What IS
 * required is the three things that decide where the story belongs and cannot
 * be inferred later: language, section and publisher.
 * ──────────────────────────────────────────────────────────────────────────── */

const CreateSchema = z.object({
  language: z.enum(['ne', 'en']),
  categorySlug: z.string().min(1).max(40),
  sourceSlug: z.string().min(1).max(60),
  headline: z.string().max(90).optional(),
});

/**
 * A slug that is unique, readable, and never derived from a headline the editor
 * has not written yet. Devanagari is transliterated away rather than
 * percent-encoded, because the slug ends up in a shareable URL.
 */
export function draftSlug(language: string, categorySlug: string): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${categorySlug}-${language}-${stamp}-${rand}`;
}

articleRoutes.post(
  '/cms/articles',
  asyncRoute(async (req, res) => {
    const parsed = CreateSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Language, section and publisher are required.', {
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }

    const c = collections(getDb());
    const { language, categorySlug, sourceSlug } = parsed.data;

    const category = await c.categories.findOne({ slug: categorySlug });
    if (!category) throw new AppError('BAD_REQUEST', `No such section: ${categorySlug}.`);

    const source = await c.sources.findOne({ slug: sourceSlug });
    if (!source) throw new AppError('BAD_REQUEST', `No such publisher: ${sourceSlug}.`);

    // The licence gate, checked at creation as well as at publication. Starting
    // a story against a publisher we have no agreement with wastes the editor's
    // time — the publish precondition would refuse it at the end.
    if (source.licence?.status !== 'agreed') {
      throw new AppError(
        'VALIDATION_FAILED',
        `${source.displayName} has no agreed licence, so stories cannot be written against it.`,
        { licenceStatus: source.licence?.status ?? null },
      );
    }

    const now = new Date();
    const _id = new ObjectId();

    await c.articles.insertOne({
      _id,
      slug: draftSlug(language, categorySlug),
      status: 'draft',
      language,
      categoryId: category._id,
      sourceId: source._id,
      publishedAt: null,
      headline: parsed.data.headline ?? '',
      summary: '',
      summaryWordCount: 0,
      summaryCharCount: 0,
      pullQuote: null,
      publisherUrl: source.homepageUrl,
      publisherAuthor: null,
      publisherPublishedAt: null,
      tags: [],
      clusterId: null,
      originatingAgency: null,
      image: null,
      // Denormalised at creation so the queue and the feed never need a join.
      sourceName: source.displayName,
      sourceLogoUrl: source.logoUrl ?? null,
      categorySlug: category.slug,
      categoryLabel: category.label,
      authoredBy: new ObjectId(req.staff!.staffId),
      reviewedBy: null,
      selfApproved: false,
      // Written by a person. Recorded from day one so that when a machine draft
      // arrives later there is a human baseline to measure it against (Ch. 4.7).
      draftSource: 'human',
      revisionCount: 0,
      possibleDuplicate: false,
      possibleLanguageMismatch: false,
      createdAt: now,
      updatedAt: now,
    } as never);

    await writeAudit({
      action: 'article.create',
      entityType: 'article',
      entityId: _id.toString(),
      actorId: req.staff!.staffId,
      actorEmail: req.staff!.email,
      before: null,
      after: { language, categorySlug, sourceSlug, status: 'draft' },
      ip: req.ip ?? null,
    });

    res.status(201).json({ id: _id.toString() });
  }),
);

/**
 * GET /cms/options — the sections and publishers a new story can be filed
 * against.
 *
 * Publishers with no agreed licence are returned but marked, rather than hidden.
 * An editor who cannot find a publisher they expect needs to know it is a
 * licensing question, not a bug.
 */
articleRoutes.get(
  '/cms/options',
  asyncRoute(async (_req, res) => {
    const c = collections(getDb());
    const [categories, sources] = await Promise.all([
      c.categories.find({ isActive: true }).sort({ order: 1 }).toArray(),
      c.sources.find({ isActive: true }).sort({ priority: 1 }).toArray(),
    ]);

    res.json({
      categories: categories
        // `top` is virtual — it is the mixed feed, and no article is filed there.
        .filter((cat) => cat.slug !== 'top' && cat.slug !== 'all')
        .map((cat) => ({ slug: cat.slug, label: cat.label })),
      sources: sources.map((s) => ({
        slug: s.slug,
        displayName: s.displayName,
        language: s.language,
        licensed: s.licence?.status === 'agreed',
      })),
    });
  }),
);
