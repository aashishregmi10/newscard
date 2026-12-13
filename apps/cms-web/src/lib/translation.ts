import type { EnglishState, Limits } from '../api';
import type { BadgeTone } from '../ui/Badge';
import type { IconName } from '../ui/Icon';
import { bandState, countGraphemes, measure } from './measure';

/**
 * The English version of a Nepali story (since 1 Nov 2026).
 *
 * The AI drafts it from the editor's Nepali; an editor checks it and presses
 * "English checked". Only then do English readers see the story, in English.
 * Pure, so the rules the buttons follow can be tested without a browser.
 */

/** Shorter than this is not a headline; the server agrees. */
export const EN_HEADLINE_MIN = 10;

/**
 * Why "English checked" cannot be pressed yet, in words, or none. The same
 * rules the server applies when it is pressed.
 */
export function englishBlockers(headline: string, summary: string, limits: Limits): string[] {
  const out: string[] = [];
  if (headline.trim() === '' && summary.trim() === '') {
    return ['Write the English headline and summary, or draft them with AI.'];
  }
  if (countGraphemes(headline.trim(), 'en') < EN_HEADLINE_MIN) {
    out.push(`The English headline needs at least ${EN_HEADLINE_MIN} characters.`);
  }
  if (headline.length > limits.headlineMaxChars) {
    out.push(`The English headline is over ${limits.headlineMaxChars} characters.`);
  }
  const band = limits.limits.en;
  const state = bandState(measure(summary, limits, 'en'), band);
  if (state !== 'ok') {
    out.push(`The English summary must be ${band.min}–${band.max} ${limits.limitType}.`);
  }
  return out;
}

/** The tag a list shows beside a Nepali story; null for an English story. */
export function englishTag(
  state: EnglishState | undefined,
): { label: string; tone: BadgeTone; icon: IconName; title: string } | null {
  switch (state) {
    case 'approved':
      return { label: 'English ✓', tone: 'ok', icon: 'globe', title: 'English version checked: English readers see it' };
    case 'draft':
      return { label: 'English draft', tone: 'warn', icon: 'globe', title: 'English version not yet checked' };
    case 'none':
      return { label: 'No English', tone: 'neutral', icon: 'globe', title: 'No English version yet' };
    default:
      return null;
  }
}
