import { describe, expect, it } from 'vitest';
import { ANSWERED_MAX, withAnswered, withoutAnswered } from '../answeredInteractions';

const story = (id: string) => ({ id, kind: 'article' });
const poll = (id: string) => ({ id, kind: 'interaction' });
const feed = [story('s1'), story('s2'), poll('vote-a'), story('s3'), poll('rating-b'), story('s4')];
const ids = (entries: Array<{ id: string }>) => entries.map((e) => e.id);

describe('withoutAnswered', () => {
  it('leaves the feed alone while nothing has been answered', () => {
    expect(withoutAnswered(feed, new Set(), null)).toBe(feed);
  });

  it('drops every answered card from a feed nobody is reading yet — after a refresh, or a new day', () => {
    expect(ids(withoutAnswered(feed, new Set(['vote-a']), null))).toEqual(['s1', 's2', 's3', 'rating-b', 's4']);
  });

  it('keeps the card just answered on screen, and drops it only further down', () => {
    expect(ids(withoutAnswered(feed, new Set(['vote-a']), 'vote-a'))).toEqual(ids(feed));
    expect(ids(withoutAnswered(feed, new Set(['rating-b']), 's2'))).toEqual(['s1', 's2', 'vote-a', 's3', 's4']);
  });

  it('keeps answered cards the reader has already scrolled past', () => {
    expect(ids(withoutAnswered(feed, new Set(['vote-a', 'rating-b']), 's3'))).toEqual([
      's1',
      's2',
      'vote-a',
      's3',
      's4',
    ]);
  });

  it('never drops a story, whatever its id', () => {
    expect(ids(withoutAnswered(feed, new Set(['s4']), null))).toEqual(ids(feed));
  });
});

describe('withAnswered', () => {
  it('adds an Interaction, and forgets the oldest past the limit', () => {
    let set: ReadonlySet<string> = new Set();
    for (let i = 0; i < ANSWERED_MAX + 2; i++) set = withAnswered(set, `id-${i}`);
    expect(set.size).toBe(ANSWERED_MAX);
    expect(set.has('id-0')).toBe(false);
    expect(set.has(`id-${ANSWERED_MAX + 1}`)).toBe(true);
  });
});
