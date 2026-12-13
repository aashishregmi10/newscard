import { describe, expect, it } from 'vitest';
import { isTranslated, shareMessage, stripText } from '../translation';

const base = {
  headline: 'Floods close the highway',
  summary: 'The road reopens tomorrow.',
  source: { name: 'कान्तिपुर', logoUrl: null },
  publisherUrl: 'https://example.com/story',
};

describe('translated cards', () => {
  it('knows a translation only by translatedFrom ne', () => {
    expect(isTranslated({ translatedFrom: 'ne' })).toBe(true);
    expect(isTranslated({ translatedFrom: null })).toBe(false);
    /* A card cached before the field existed. */
    expect(isTranslated({})).toBe(false);
  });

  it('says so in the strip, and that the original is Nepali', () => {
    expect(stripText({ translatedFrom: 'ne', language: 'en' })).toEqual({
      note: 'Translated from Nepali · checked by our editors',
      cta: 'Read the original (in Nepali)',
    });
    expect(stripText({ translatedFrom: null, language: 'en' })).toEqual({ note: null, cta: 'Read the full story' });
    expect(stripText({ language: 'ne' }).cta).toBe('पूरा समाचार पढ्नुहोस्');
  });

  it('carries the translation into what is shared', () => {
    expect(shareMessage({ ...base, translatedFrom: 'ne' })).toContain('Translated from Nepali by SAAR');
    expect(shareMessage({ ...base, translatedFrom: null })).not.toContain('Translated');
    expect(shareMessage({ ...base, translatedFrom: 'ne' })).toContain('Source: कान्तिपुर');
  });
});
