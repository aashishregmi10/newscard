import type { ArticleDoc } from '@saar/db';
import type { ArticleCardDto, Language } from '@saar/schemas';

/**
 * Map a stored article to the public card.  Spec Ch. 6.3.
 *
 * Fields are PICKED explicitly. Never serialise the document and delete unwanted
 * keys — a blacklist leaks every new field on the day it is added, and
 * `editorialNotes` would be first. The key set is asserted by a test in
 * @saar/schemas.
 *
 * `reading` is the one language the reader reads in, when they asked for
 * translations. An English reader of a Nepali story whose English an editor
 * approved gets the English: same story, same id and link, marked
 * `translatedFrom: 'ne'`. Anything else is the story as written.
 */
export function toArticleCard(a: ArticleDoc, reading: Language | null = null): ArticleCardDto {
  const english = englishVersion(a, reading);
  return {
    id: a._id.toString(),
    slug: a.slug,
    language: english ? 'en' : a.language,
    headline: english ? english.headline : a.headline,
    summary: english ? english.summary : a.summary,
    /* A pull quote is someone's words, quoted; it is not translated. */
    pullQuote: english ? null : (a.pullQuote ?? null),
    category: { slug: a.categorySlug, label: a.categoryLabel },
    source: { name: a.sourceName, logoUrl: a.sourceLogoUrl ?? null },
    author: a.publisherAuthor ?? null,
    originatingAgency: a.originatingAgency ?? null,
    publisherUrl: a.publisherUrl,
    // publishedAt is non-null for anything reaching this mapper, because every
    // feed query filters status: "published". The fallback keeps the DTO total
    // rather than emitting `undefined` into JSON if that ever changes.
    publishedAt: (a.publishedAt ?? a.createdAt).toISOString(),
    sourcePublishedAt: a.publisherPublishedAt ? a.publisherPublishedAt.toISOString() : null,
    image: a.image
      ? {
          credit: a.image.credit,
          blurHash: a.image.blurHash ?? null,
          width: a.image.width ?? null,
          height: a.image.height ?? null,
          urls: {
            sm: a.image.urls.sm ?? null,
            md: a.image.urls.md ?? null,
            lg: a.image.urls.lg ?? null,
          },
        }
      : null,
    translatedFrom: english ? 'ne' : null,
  };
}

/** The approved English of a Nepali story, for an English reader; else null. */
export function englishVersion(
  a: Pick<ArticleDoc, 'language' | 'translation'>,
  reading: Language | null,
): { headline: string; summary: string } | null {
  if (reading !== 'en' || a.language !== 'ne') return null;
  const t = a.translation;
  if (!t || t.status !== 'approved' || t.headline.trim() === '' || t.summary.trim() === '') return null;
  return { headline: t.headline, summary: t.summary };
}
