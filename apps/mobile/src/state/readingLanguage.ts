/**
 * One reading language (since 1 Nov 2026).
 *
 * A reader reads in Nepali or in English. A Nepali reader gets the Nepali
 * stories; an English reader gets the English ones plus Nepali stories whose
 * English our editors have checked. Reading both at once is no longer offered:
 * with translations, it would show the same story twice.
 *
 * Settings still hold a `languages` list, always of one, so everything that
 * passes it to the server or the cache works unchanged.
 *
 * Kept free of React so it can be tested on its own.
 */

export type Lang = 'ne' | 'en';

const VALID: ReadonlySet<string> = new Set(['ne', 'en']);

/**
 * The stored choice, brought up to date.
 *
 *   - one valid language: kept, and kept as chosen
 *   - both (the old default, or an old deliberate choice): Nepali, and the
 *     reader is asked again once — "both" no longer exists, and guessing which
 *     of the two they meant would be wrong for half of them
 *   - nothing usable: Nepali, not chosen, so the first-run question appears
 */
export function normaliseReadingLanguage(stored: {
  languages?: unknown;
  languageChosen?: unknown;
}): { languages: [Lang]; languageChosen: boolean } {
  const list = Array.isArray(stored.languages)
    ? [...new Set(stored.languages.filter((l): l is Lang => typeof l === 'string' && VALID.has(l)))]
    : [];
  if (list.length === 1) {
    return { languages: [list[0]!], languageChosen: stored.languageChosen === true };
  }
  return { languages: ['ne'], languageChosen: false };
}

/** The language of the app's own words and of the stories: they are the same. */
export function readingLanguageOf(languages: readonly Lang[]): Lang {
  return languages[0] === 'en' ? 'en' : 'ne';
}

/**
 * Which languages of Shorts to ask for. English readers keep seeing the Nepali
 * Shorts as well (decided 1 Nov 2026): a video is not translated, and most are
 * Nepali.
 */
export function shortsLanguages(lang: Lang): Lang[] {
  return lang === 'en' ? ['ne', 'en'] : ['ne'];
}
