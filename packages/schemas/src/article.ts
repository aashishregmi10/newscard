import { z } from 'zod';
import {
  ArticleStatusEnum,
  DraftSourceEnum,
  ImageLicenceEnum,
  LanguageEnum,
  SpikeReasonEnum,
} from './enums.js';
import { HttpsUrl, LocalisedText, ObjectIdString, Slug } from './common.js';

/**
 * The `articles` collection.  Spec Ch. 3.2.
 *
 * Defined ONCE here. The TypeScript type, the API DTO, and the MongoDB
 * $jsonSchema validator are all derived from this object, so they cannot drift
 * from each other — which is the whole reason the shape lives in a package
 * rather than being repeated in the API and the worker.
 */

export const ArticleImage = z.object({
  sourceUrl: z.string().url().nullable().optional(),
  /** Required whenever `image` is non-null — enforced by the object, not by a
   *  comment, because an uncredited photograph is our highest legal risk. */
  credit: z.string().min(1),
  licence: ImageLicenceEnum,
  blurHash: z.string().min(6).nullable().optional(),
  width: z.number().int().positive().nullable().optional(),
  height: z.number().int().positive().nullable().optional(),
  urls: z.object({
    sm: z.string().url().nullable().optional(),
    md: z.string().url().nullable().optional(),
    lg: z.string().url().nullable().optional(),
  }),
});
export type ArticleImage = z.infer<typeof ArticleImage>;

/**
 * The summariser's draft for a story promoted from a lead.
 *
 * Kept beside the summary rather than written into it, because the two have
 * different owners: `summary` is what the editor has, `summaryDraft` is what the
 * machine offered. The composer puts the draft into an EMPTY summary box and
 * otherwise offers it — it never overwrites words a person typed.
 *
 *   gemini         written by the AI model, from the publisher's full article
 *   key_sentences  the article's own most important sentences, picked out when
 *                  the AI was unavailable — the publisher's words, which the
 *                  publish gate will not let through until they are rewritten
 */
export const SummaryDraftStatusEnum = z.enum(['pending', 'ready', 'failed']);
export const SummaryDraftSourceEnum = z.enum(['gemini', 'key_sentences']);

export const SummaryDraft = z.object({
  status: SummaryDraftStatusEnum,
  text: z.string().max(1200).nullable(),
  source: SummaryDraftSourceEnum.nullable(),
  /** Which model wrote it, for the record — free tiers change their models. */
  model: z.string().nullable(),
  /** Why there is no draft, in words an editor can act on. */
  error: z.string().max(300).nullable(),
  requestedAt: z.date(),
  finishedAt: z.date().nullable(),
});
export type SummaryDraft = z.infer<typeof SummaryDraft>;

/**
 * The English version of a Nepali story (since 1 Nov 2026).
 *
 * On the same story rather than a second one: the publisher URL is unique, so a
 * second record is refused, and one record keeps a reader's saved stories, the
 * phone's cache and withdrawal checks working by the one id.
 *
 * The AI drafts it from the EDITOR'S Nepali headline and summary — never the
 * publisher's text — and an editor approves it. Only `status: 'approved'` reaches
 * English readers; until then the story is Nepali-only, as before.
 */
export const TranslationStatusEnum = z.enum(['draft', 'approved']);

export const TranslationDraft = z.object({
  status: SummaryDraftStatusEnum,
  headline: z.string().max(90).nullable(),
  summary: z.string().max(1200).nullable(),
  model: z.string().nullable(),
  error: z.string().max(300).nullable(),
  /** Fingerprint of the Nepali it was made from. */
  fromHash: z.string().max(64).nullable().optional(),
  requestedAt: z.date(),
  finishedAt: z.date().nullable(),
});
export type TranslationDraft = z.infer<typeof TranslationDraft>;

export const ArticleTranslation = z.object({
  language: z.literal('en'),
  headline: z.string().max(90),
  summary: z.string().max(1200),
  summaryWordCount: z.number().int().nonnegative(),
  summaryCharCount: z.number().int().nonnegative(),
  status: TranslationStatusEnum,
  approvedBy: ObjectIdString.nullable(),
  approvedAt: z.date().nullable(),
  draftSource: DraftSourceEnum,
  /** Fingerprint of the Nepali headline and summary this version was made from:
   *  when the Nepali changes, the editor is told the English may now be wrong. */
  fromHash: z.string().max(64).nullable(),
  /** INTERNAL ONLY: what the AI offered, kept beside what the editor has. */
  draft: TranslationDraft.nullable(),
});
export type ArticleTranslation = z.infer<typeof ArticleTranslation>;

export const Article = z.object({
  // --- identity and state (Ch. 3.2.1) ---
  slug: Slug,
  status: ArticleStatusEnum,
  language: LanguageEnum,
  categoryId: ObjectIdString,
  sourceId: ObjectIdString,
  publishedAt: z.date().nullable(),
  scheduledFor: z.date().nullable().optional(),
  retractedAt: z.date().nullable().optional(),
  retractionReason: z.string().min(1).nullable().optional(),
  spikeReason: SpikeReasonEnum.nullable().optional(),

  /**
   * The last time a LIVE story was changed, by whom, and why.
   *
   * A correction to something a reader has already seen is a different act
   * from editing a draft, and it needs a different record. `updatedAt` cannot
   * serve: every autosave moves it, so it answers "when did anyone last touch
   * this" rather than "when did what the public sees last change".
   *
   * The reason is required by the route that sets these — an unexplained
   * change to a published story is the thing this field exists to prevent.
   * The full history lives in `audit`, which holds the before and after of
   * every edit; these three are the latest one, denormalised so a list can
   * show "edited 2h ago" without joining.
   */
  lastEditedAt: z.date().nullable().optional(),
  lastEditedBy: ObjectIdString.nullable().optional(),
  lastEditReason: z.string().min(1).nullable().optional(),

  // --- content (Ch. 3.2.2) ---
  /**
   * Upper bounds only.
   *
   * This schema generates the MongoDB validator, which governs every article at
   * every stage — including a draft the editor has just started and has not yet
   * typed a word into. A minimum length here made an empty draft unstorable, so
   * the newsroom could not create a story at all.
   *
   * Minimum length is a PUBLISH rule, not a storage rule, and it lives with the
   * other publish preconditions in publish.service.ts. That is also where it
   * belongs for a second reason: the summary's real limit comes from
   * `config.summaryLimits`, which Gate 2 may change, and a constant baked into
   * the database validator could not follow it.
   */
  headline: z.string().max(90),
  /** Plain text only. No markup, no HTML entities, no newlines. The 1200 cap is
   *  a runaway-write rail; the REAL editorial limit lives in `config.summaryLimits`
   *  because Gate 2 may change it (Ch. 3.2.3). */
  summary: z.string().max(1200),
  summaryWordCount: z.number().int().nonnegative(),
  /** Grapheme clusters, not code points. See @saar/shared countGraphemes. */
  summaryCharCount: z.number().int().nonnegative(),
  pullQuote: z.string().max(70).nullable().optional(),
  publisherUrl: HttpsUrl,
  publisherAuthor: z.string().nullable().optional(),
  publisherPublishedAt: z.date().nullable().optional(),
  tags: z.array(z.string()).default([]),

  // --- cross-source aggregation (plan §2) ---
  /** Groups the same story arriving from several publishers. Null until clustered. */
  clusterId: ObjectIdString.nullable().optional(),
  /** Wire agency that originated the copy, where identifiable (e.g. RSS).
   *  Crediting only the republishing outlet is an attribution error. */
  originatingAgency: z.string().nullable().optional(),

  // --- images (Ch. 3.2.4) ---
  image: ArticleImage.nullable(),
  /** Why the publisher's photo is not on this draft, when promoting tried to
   *  bring it and could not. Editor-facing; never on a public DTO. */
  photoNote: z.string().max(300).nullable().optional(),

  // --- drafted from a lead ---
  /** INTERNAL ONLY, like editorialNotes. See SummaryDraft above. */
  summaryDraft: SummaryDraft.nullable().optional(),

  /** The English version of a Nepali story. See ArticleTranslation above. */
  translation: ArticleTranslation.nullable().optional(),

  // --- denormalised for the feed (Ch. 3.2.5) ---
  sourceName: z.string().min(1),
  sourceLogoUrl: z.string().url().nullable().optional(),
  categorySlug: z.string().min(1),
  categoryLabel: LocalisedText,

  // --- editorial audit (Ch. 3.2.6) ---
  authoredBy: ObjectIdString,
  reviewedBy: ObjectIdString.nullable().optional(),
  /** True when the sole-editor exception was used (Ch. 5.7). Visible in the audit
   *  trail rather than invisible in the code. */
  selfApproved: z.boolean().default(false),
  draftSource: DraftSourceEnum,
  revisionCount: z.number().int().nonnegative().default(0),
  /** INTERNAL ONLY. Must never reach a public endpoint — see ArticleCardDto. */
  editorialNotes: z.string().nullable().optional(),

  // --- ingestion flags (Ch. 4.5, 4.6) ---
  possibleDuplicate: z.boolean().default(false),
  possibleLanguageMismatch: z.boolean().default(false),

  /**
   * No small ad on this story. Set by an editor, for the story where an ad
   * beside it would be wrong — a death toll, a disaster, a funeral. Checked by
   * the feed when it attaches small ads; the full-card ad sits BETWEEN stories
   * rather than on one, and is not affected.
   */
  adsSuppressed: z.boolean().optional(),
});
export type Article = z.infer<typeof Article>;

/**
 * The public card DTO.  Spec Ch. 6.3.
 *
 * Built by explicitly PICKING fields. Never by serialising a document and
 * deleting unwanted keys — a blacklist leaks every new field on the day it is
 * added, and `editorialNotes` would be the first.
 */
export const ArticleCardDto = z.object({
  id: z.string(),
  slug: z.string(),
  language: LanguageEnum,
  headline: z.string(),
  summary: z.string(),
  pullQuote: z.string().nullable(),
  category: z.object({ slug: z.string(), label: LocalisedText }),
  source: z.object({ name: z.string(), logoUrl: z.string().nullable() }),
  author: z.string().nullable(),
  originatingAgency: z.string().nullable(),
  publisherUrl: z.string(),
  publishedAt: z.string(),
  sourcePublishedAt: z.string().nullable(),
  image: z
    .object({
      credit: z.string(),
      blurHash: z.string().nullable(),
      width: z.number().nullable(),
      height: z.number().nullable(),
      urls: z.object({
        sm: z.string().nullable(),
        md: z.string().nullable(),
        lg: z.string().nullable(),
      }),
    })
    .nullable(),
  /**
   * 'ne' when this card is the editor-approved English version of a Nepali
   * story (`language` is then 'en'); null for a story in its own language.
   * Optional on the wire so an app keeps reading a server from before.
   */
  translatedFrom: LanguageEnum.nullable().optional(),
});
export type ArticleCardDto = z.infer<typeof ArticleCardDto>;

/** The exact key set a card response may contain. Asserted by a snapshot test so
 *  an accidental addition fails CI rather than shipping. */
export const ARTICLE_CARD_KEYS = Object.keys(ArticleCardDto.shape).sort();

/**
 * The state machine.  Spec Ch. 3.3.1.
 *
 * Encoded as data so `transition.service.ts` has one lookup rather than a switch
 * that someone extends inconsistently. A client-supplied status is ignored; an
 * illegal move returns 409 INVALID_TRANSITION.
 */
export const ALLOWED_TRANSITIONS: Record<
  z.infer<typeof ArticleStatusEnum>,
  ReadonlyArray<z.infer<typeof ArticleStatusEnum>>
> = {
  draft: ['in_review', 'spiked'],
  in_review: ['approved', 'draft', 'spiked'],
  approved: ['scheduled', 'published', 'draft', 'spiked'],
  scheduled: ['published', 'approved', 'spiked'],
  published: ['retracted'],
  spiked: [],
  retracted: [],
};

export function canTransition(
  from: z.infer<typeof ArticleStatusEnum>,
  to: z.infer<typeof ArticleStatusEnum>,
): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

/** Statuses that are visible to readers. Exactly one — used by every feed query. */
export const PUBLIC_STATUSES = ['published'] as const;
