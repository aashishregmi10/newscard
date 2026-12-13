import { describe, expect, it } from 'vitest';
import type { Limits } from '../api';
import { englishBlockers, englishTag } from '../lib/translation';

const LIMITS: Limits = {
  limitType: 'words',
  limits: { ne: { min: 45, max: 60 }, en: { min: 45, max: 60 } },
  headlineMaxChars: 90,
  pullQuoteMaxChars: 70,
};
const words = (n: number) => Array.from({ length: n }, () => 'water').join(' ');

describe('englishBlockers', () => {
  it('lets well-formed English through', () => {
    expect(englishBlockers('Sample town starts water project', words(50), LIMITS)).toEqual([]);
  });

  it('asks for the English first when there is none', () => {
    expect(englishBlockers('', '', LIMITS)).toEqual([
      'Write the English headline and summary, or draft them with AI.',
    ]);
  });

  it('says what is wrong, as the server will', () => {
    expect(englishBlockers('Too short', words(50), LIMITS)).toEqual([
      'The English headline needs at least 10 characters.',
    ]);
    expect(englishBlockers('Sample town starts water project', words(20), LIMITS)).toEqual([
      'The English summary must be 45–60 words.',
    ]);
    expect(englishBlockers('x'.repeat(91), words(50), LIMITS)).toEqual([
      'The English headline is over 90 characters.',
    ]);
  });
});

describe('englishTag', () => {
  it('tags Nepali stories by where their English stands, and not English ones', () => {
    expect(englishTag('approved')?.label).toBe('English ✓');
    expect(englishTag('draft')?.label).toBe('English draft');
    expect(englishTag('none')?.label).toBe('No English');
    expect(englishTag(null)).toBeNull();
    expect(englishTag(undefined)).toBeNull();
  });
});
