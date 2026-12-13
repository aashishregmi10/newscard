import { createHash } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { collections, getDb } from '@saar/db';
import { DEFAULT_CONFIG } from '@saar/schemas';
import { countGraphemes, countWords, createLogger } from '@saar/shared';
import { translate } from '@saar/summarise';

/**
 * Drafting the English version of a Nepali story, in the background.
 *
 * ── What is sent ────────────────────────────────────────────────────────────
 *
 * The EDITOR'S Nepali headline and summary, nothing else. Never the publisher's
 * article: the English version is a translation of our story, so no publisher
 * text goes to the AI and no licence term is involved.
 *
 * ── Where the draft goes ────────────────────────────────────────────────────
 *
 * Into `translation.draft`, and ALSO into the English headline and summary when
 * those are still empty. Unlike the Nepali summary, the English is usually
 * drafted when the story is approved — after the composer has closed — and an
 * editor reviewing it from the queue should find the text already there. Words
 * an editor typed are never replaced: the fill is conditional on the field being
 * empty at the moment of writing.
 *
 * Nothing here makes the English visible to readers. Only an editor's approval
 * does that (`translation.status: 'approved'`).
 *
 * ── Races ───────────────────────────────────────────────────────────────────
 *
 * As for summaries: every write is conditional on the `requestedAt` it started
 * with, so a newer request supersedes an older one finishing late.
 */

const log = createLogger({ level: 'info', service: 'translation' });

/** A draft still pending after this was interrupted — the process restarted. */
const STALE_AFTER_MS = 2 * 60_000;

/** The longest headline the card holds, in any language. */
const HEADLINE_MAX = 90;

/**
 * A fingerprint of the Nepali text an English version was made from. When the
 * Nepali changes afterwards the editorial site says the English may be out of
 * date.
 */
export function nepaliFingerprint(headline: string, summary: string): string {
  return createHash('sha256').update(`${headline.trim()}\n${summary.trim()}`).digest('hex');
}

/** The English version a story starts with: empty, unapproved, written by no one yet. */
export function emptyTranslation<D>(draft: D) {
  return {
    language: 'en' as const,
    headline: '',
    summary: '',
    summaryWordCount: 0,
    summaryCharCount: 0,
    status: 'draft' as const,
    approvedBy: null,
    approvedAt: null,
    draftSource: 'human' as const,
    fromHash: null,
    draft,
  };
}

type Outcome =
  | { status: 'ready'; headline: string; summary: string; model: string; fromHash: string }
  | { status: 'failed'; error: string };

/** Record the request and start the work. Resolves once recorded, not when done. */
export async function requestTranslationDraft(articleId: ObjectId): Promise<Date> {
  const c = collections(getDb());
  const requestedAt = new Date();
  const draft = {
    status: 'pending',
    headline: null,
    summary: null,
    model: null,
    error: null,
    requestedAt,
    finishedAt: null,
  };

  /* A story with no English version yet gets one, empty; otherwise only the
     draft is replaced. `translation: null` matches the field missing too. */
  const created = await c.articles.updateOne(
    { _id: articleId, translation: null } as never,
    { $set: { translation: emptyTranslation(draft) } } as never,
  );
  if (created.matchedCount === 0) {
    await c.articles.updateOne({ _id: articleId }, { $set: { 'translation.draft': draft } } as never);
  }

  void writeTranslationDraft(articleId, requestedAt).catch((e: unknown) => {
    log.error('translation draft crashed', {
      articleId: articleId.toString(),
      error: e instanceof Error ? e.message : String(e),
    });
  });
  return requestedAt;
}

/** Exported for tests, which await it rather than the fire-and-forget above,
 *  and stand in for the AI with `run`. */
export async function writeTranslationDraft(
  articleId: ObjectId,
  requestedAt: Date,
  run: typeof translate = translate,
): Promise<void> {
  const outcome = await draftFor(articleId, run);
  const c = collections(getDb());
  const finishedAt = new Date();
  const mine = { _id: articleId, 'translation.draft.requestedAt': requestedAt };

  if (outcome.status === 'failed') {
    await c.articles.updateOne(mine as never, {
      $set: {
        'translation.draft.status': 'failed',
        'translation.draft.error': outcome.error,
        'translation.draft.finishedAt': finishedAt,
      },
    } as never);
    log.info('translation drafted', { articleId: articleId.toString(), status: 'failed' });
    return;
  }

  const recorded = await c.articles.updateOne(mine as never, {
    $set: {
      'translation.draft.status': 'ready',
      'translation.draft.headline': outcome.headline,
      'translation.draft.summary': outcome.summary,
      'translation.draft.model': outcome.model,
      'translation.draft.fromHash': outcome.fromHash,
      'translation.draft.error': null,
      'translation.draft.finishedAt': finishedAt,
    },
  } as never);

  /* Superseded by a newer request: that one fills the boxes, not this. */
  if (recorded.matchedCount > 0) {
    /* Each box only if it is still empty, checked in the write itself, so an
       editor typing at this moment keeps their words. */
    await c.articles.updateOne(
      { ...mine, 'translation.headline': '' } as never,
      { $set: { 'translation.headline': outcome.headline } } as never,
    );
    const filled = await c.articles.updateOne(
      { ...mine, 'translation.summary': '' } as never,
      {
        $set: {
          'translation.summary': outcome.summary,
          'translation.summaryWordCount': countWords(outcome.summary),
          'translation.summaryCharCount': countGraphemes(outcome.summary),
          /* An English version the AI wrote is an assisted draft, whatever the
             editor goes on to do with it, as for summaries. */
          'translation.draftSource': 'llm_assisted',
          'translation.fromHash': outcome.fromHash,
        },
      } as never,
    );
    log.info('translation drafted', {
      articleId: articleId.toString(),
      status: 'ready',
      model: outcome.model,
      filled: filled.modifiedCount > 0,
    });
  }
}

async function draftFor(articleId: ObjectId, run: typeof translate): Promise<Outcome> {
  const c = collections(getDb());
  const article = await c.articles.findOne(
    { _id: articleId },
    { projection: { language: 1, headline: 1, summary: 1, status: 1 } },
  );
  if (!article) return { status: 'failed', error: 'The story no longer exists.' };
  if (article.language !== 'ne') {
    return { status: 'failed', error: 'Only Nepali stories get an English version.' };
  }

  const cfg = (await c.config.findOne({})) ?? DEFAULT_CONFIG;
  const limits = cfg.summaryLimits ?? DEFAULT_CONFIG.summaryLimits;
  const band = limits.limits.en;

  const out = await run({
    headline: article.headline,
    summary: article.summary,
    band: { limitType: limits.limitType, min: band.min, max: band.max },
    headlineMax: HEADLINE_MAX,
  });
  if (!out.ok) return { status: 'failed', error: out.note.slice(0, 300) };
  return {
    status: 'ready',
    headline: out.headline,
    summary: out.summary,
    model: out.model,
    fromHash: nepaliFingerprint(article.headline, article.summary),
  };
}

/**
 * Close out drafts a restart interrupted, as for summaries: marked failed with
 * a reason, so the editor sees "Draft again" rather than a spinner.
 */
export async function sweepInterruptedTranslationDrafts(now = new Date()): Promise<number> {
  const c = collections(getDb());
  const res = await c.articles.updateMany(
    {
      'translation.draft.status': 'pending',
      'translation.draft.requestedAt': { $lt: new Date(now.getTime() - STALE_AFTER_MS) },
    } as never,
    {
      $set: {
        'translation.draft.status': 'failed',
        'translation.draft.error': 'Drafting was interrupted. Press "Draft again" to try again.',
        'translation.draft.finishedAt': now,
      },
    } as never,
  );
  return res.modifiedCount;
}
