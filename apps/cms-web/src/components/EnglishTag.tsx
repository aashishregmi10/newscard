import type { EnglishState } from '../api';
import { englishTag } from '../lib/translation';

/**
 * Where a Nepali story's English version stands, beside its language tag:
 * checked, waiting to be checked, or none. Nothing for an English story.
 */
export function EnglishTag({ state }: { state: EnglishState | undefined }) {
  const t = englishTag(state);
  if (t === null) return null;
  return (
    <span className={`tag-lang tag-en tag-en-${state}`} lang="en" title={t.title} aria-label={t.title}>
      {t.label}
    </span>
  );
}
