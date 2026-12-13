import { describe, expect, it } from 'vitest';
import { normaliseReadingLanguage, readingLanguageOf, shortsLanguages } from '../readingLanguage';

describe('normaliseReadingLanguage', () => {
  it('keeps a single chosen language', () => {
    expect(normaliseReadingLanguage({ languages: ['en'], languageChosen: true })).toEqual({
      languages: ['en'],
      languageChosen: true,
    });
    expect(normaliseReadingLanguage({ languages: ['ne'], languageChosen: true })).toEqual({
      languages: ['ne'],
      languageChosen: true,
    });
  });

  it('asks a reader of both languages again, starting from Nepali', () => {
    expect(normaliseReadingLanguage({ languages: ['ne', 'en'], languageChosen: true })).toEqual({
      languages: ['ne'],
      languageChosen: false,
    });
  });

  it('treats a repeated language as one', () => {
    expect(normaliseReadingLanguage({ languages: ['en', 'en'], languageChosen: true })).toEqual({
      languages: ['en'],
      languageChosen: true,
    });
  });

  it('falls back to the first-run question on anything unusable', () => {
    for (const stored of [{}, { languages: [] }, { languages: 'en' }, { languages: ['fr'] }, { languages: [1, null] }]) {
      expect(normaliseReadingLanguage(stored)).toEqual({ languages: ['ne'], languageChosen: false });
    }
  });

  it('does not invent a choice the reader never made', () => {
    expect(normaliseReadingLanguage({ languages: ['en'] }).languageChosen).toBe(false);
  });
});

describe('readingLanguageOf', () => {
  it('reads the one language, Nepali when unsure', () => {
    expect(readingLanguageOf(['en'])).toBe('en');
    expect(readingLanguageOf(['ne'])).toBe('ne');
    expect(readingLanguageOf([])).toBe('ne');
  });
});

describe('shortsLanguages', () => {
  it('gives English readers the Nepali Shorts too', () => {
    expect(shortsLanguages('en')).toEqual(['ne', 'en']);
    expect(shortsLanguages('ne')).toEqual(['ne']);
  });
});
