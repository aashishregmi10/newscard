import type { Card } from '../api/client';

/**
 * How a card says it is a translation (since 1 Nov 2026).
 *
 * An English reader's card for a Nepali story carries the English our editors
 * checked, marked `translatedFrom: 'ne'`. The reader is told so on the card,
 * in what they share, and before the link that opens the publisher's page —
 * which is in Nepali.
 *
 * Checked with `=== 'ne'`, so a card cached before the field existed reads as
 * a story in its own language, which it is.
 */
export function isTranslated(card: Pick<Card, 'translatedFrom'>): boolean {
  return card.translatedFrom === 'ne';
}

/** The words in the card's bottom strip: a note above, and the link. */
export function stripText(card: Pick<Card, 'translatedFrom' | 'language'>): {
  note: string | null;
  cta: string;
} {
  if (isTranslated(card)) {
    return { note: 'Translated from Nepali · checked by our editors', cta: 'Read the original (in Nepali)' };
  }
  return { note: null, cta: card.language === 'ne' ? 'पूरा समाचार पढ्नुहोस्' : 'Read the full story' };
}

/** What Share sends. Attribution travels with it, and so does the translation. */
export function shareMessage(
  card: Pick<Card, 'headline' | 'summary' | 'source' | 'publisherUrl' | 'translatedFrom'>,
): string {
  const translated = isTranslated(card) ? '\nTranslated from Nepali by SAAR' : '';
  return `${card.headline}\n\n${card.summary}\n\nSource: ${card.source.name}${translated}\n${card.publisherUrl}`;
}
