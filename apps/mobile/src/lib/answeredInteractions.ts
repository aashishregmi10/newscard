/**
 * The feed without the Interactions this reader has already answered — among
 * the cards still ahead of them.
 *
 * Once answered, a vote or rating should not come round again: after a
 * refresh, or the next time the app opens, it is gone. But the card the reader
 * has just answered stays where it is, its results showing, and so does
 * anything they have already scrolled past: taking a card out from under the
 * reader's thumb, or from behind them, would make the feed jump. So only
 * answered cards after `currentId` (the card on screen) are dropped — and with
 * nothing on screen yet, all of them.
 *
 * Done on the phone, not the server: the feed is cached and shared, and who
 * answered what is not something it should carry.
 */
export function withoutAnswered<E extends { id: string; kind?: string }>(
  entries: E[],
  answered: ReadonlySet<string>,
  currentId: string | null,
): E[] {
  if (answered.size === 0) return entries;
  const here = currentId === null ? -1 : entries.findIndex((e) => e.id === currentId);
  return entries.filter((e, i) => e.kind !== 'interaction' || i <= here || !answered.has(e.id));
}

/** Enough for many months of Interactions; past it, the oldest are forgotten first. */
export const ANSWERED_MAX = 300;

/** The set with `id` added at the end, trimmed to the newest ANSWERED_MAX. */
export function withAnswered(answered: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = [...answered, id];
  return new Set(next.length > ANSWERED_MAX ? next.slice(next.length - ANSWERED_MAX) : next);
}
