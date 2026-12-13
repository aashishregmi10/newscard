/**
 * The rules an Interaction must meet — the editorial site's copy.
 *
 * The rules themselves live in packages/shared/src/interactions.ts, and it is
 * the server's copy that refuses to save. This one exists so an editor sees
 * each problem on its field while typing rather than after pressing Save; the
 * editorial site is built apart from the server packages, so it is restated
 * here (as overlap.ts restates the own-words rule). The two must agree:
 * src/__tests__/interactions.test.ts holds them to the same cases.
 */

export type InteractionType = 'rating' | 'vote';

export const INTERACTION_LIMITS = {
  title: { min: 5, max: 120 },
  name: { min: 2, max: 60 },
  detail: { max: 60 },
  credit: { min: 2, max: 120 },
  /**
   * How many options or candidates. A rating is a list of rows, each a name
   * over five stars, and a vote of names is a list too; six is what fits on one
   * card at the reader's normal text size without the card having to scroll
   * inside a feed that scrolls. A vote of photos is a 2×2 grid, so four
   * (`photoVote`).
   */
  options: { rating: { min: 2, max: 6 }, vote: { min: 2, max: 6 } },
  photoVote: { max: 4 },
  /** A sponsor's name, printed after "Sponsored by" on one line of the card. */
  sponsor: { min: 2, max: 40 },
} as const;

/**
 * How many options an Interaction may have. A vote is all photos or all
 * names: with photos it is a 2×2 grid, so four; as names, a list of six.
 */
export function optionRange(type: InteractionType, withPhotos: boolean): { min: number; max: number } {
  const r = INTERACTION_LIMITS.options[type];
  return type === 'vote' && withPhotos ? { min: r.min, max: INTERACTION_LIMITS.photoVote.max } : r;
}

export interface InteractionShape {
  type: InteractionType;
  title: string;
  options: ReadonlyArray<{
    name: string;
    detail: string | null;
    image: { credit: string } | null;
  }>;
  /** ISO dates, or null for "now" and "never". */
  opensAt: string | null;
  closesAt: string | null;
  /** Who paid for it, if anyone: "Sponsored by" on the card. */
  sponsor?: { name: string; url: string | null } | null;
}

export interface InteractionProblem {
  /** 'title', 'options', 'options.2.name', 'options.0.image', 'closesAt', 'sponsor.url'. */
  field: string;
  message: string;
}

/** Names compare as a reader would: case, spacing and Unicode form aside. */
function sameNameKey(name: string): string {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

/** A secure web address the in-app browser can open. */
function isHttpsUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname.includes('.');
  } catch {
    return false;
  }
}

/** Every problem with an Interaction, in field order. Empty means it may be saved. */
export function interactionProblems(v: InteractionShape): InteractionProblem[] {
  const out: InteractionProblem[] = [];
  const L = INTERACTION_LIMITS;
  const noun = v.type === 'vote' ? 'candidate' : 'option';

  const title = v.title.trim();
  if (title.length < L.title.min) {
    out.push({
      field: 'title',
      message:
        title.length === 0
          ? v.type === 'vote'
            ? 'Write the question readers are voting on.'
            : 'Write the question readers are rating, such as "How was the service?"'
          : `At least ${L.title.min} characters.`,
    });
  } else if (title.length > L.title.max) {
    out.push({ field: 'title', message: `At most ${L.title.max} characters (now ${title.length}).` });
  }

  /* A vote with any photo is a vote of photos: every candidate needs one. */
  const photos = v.type === 'vote' && v.options.some((o) => o.image !== null);
  const range = optionRange(v.type, photos);
  if (v.options.length < range.min) {
    out.push({ field: 'options', message: `Add at least ${range.min} ${noun}s.` });
  } else if (v.options.length > range.max) {
    out.push({
      field: 'options',
      message: photos
        ? `At most ${range.max} candidates with photos — the card is a 2×2 grid. Without photos, up to ${L.options.vote.max}.`
        : `At most ${range.max} ${noun}s.`,
    });
  }

  const seen = new Map<string, number>();
  v.options.forEach((o, i) => {
    const name = o.name.trim();
    if (name.length < L.name.min) {
      out.push({
        field: `options.${i}.name`,
        message: name.length === 0 ? `Give this ${noun} a name.` : `At least ${L.name.min} characters.`,
      });
    } else if (name.length > L.name.max) {
      out.push({ field: `options.${i}.name`, message: `At most ${L.name.max} characters.` });
    } else {
      const key = sameNameKey(name);
      const first = seen.get(key);
      if (first !== undefined) {
        out.push({ field: `options.${i}.name`, message: `Same name as ${noun} ${first + 1}.` });
      } else {
        seen.set(key, i);
      }
    }

    if (o.detail !== null && o.detail.trim().length > L.detail.max) {
      out.push({ field: `options.${i}.detail`, message: `At most ${L.detail.max} characters.` });
    }

    if (o.image === null) {
      if (photos) {
        out.push({
          field: `options.${i}.image`,
          message: 'Give every candidate a photo, or none: a vote shows all photos or all names.',
        });
      }
    } else {
      const credit = o.image.credit.trim();
      if (credit.length < L.credit.min || credit.length > L.credit.max) {
        out.push({
          field: `options.${i}.image`,
          message: 'Say who took or owns this photo — the credit is printed with it.',
        });
      }
    }
  });

  /* Who paid, shown as "Sponsored by" on the card: a name that fits the
     label's one line, and a link only to a secure page. */
  if (v.sponsor != null) {
    const name = v.sponsor.name.trim();
    if (name.length < L.sponsor.min) {
      out.push({
        field: 'sponsor.name',
        message: name.length === 0 ? 'Name the sponsor, or turn Sponsored off.' : `At least ${L.sponsor.min} characters.`,
      });
    } else if (name.length > L.sponsor.max) {
      out.push({ field: 'sponsor.name', message: `At most ${L.sponsor.max} characters, so it fits on the label.` });
    } else if (/^(sponsored\s+by\b|प्रायोज)/iu.test(name)) {
      /* The card prints the words itself: typed again, it says them twice. */
      out.push({ field: 'sponsor.name', message: 'Only their name: the card already says “Sponsored by”.' });
    }
    const url = v.sponsor.url?.trim() ?? '';
    if (url !== '' && !isHttpsUrl(url)) {
      out.push({ field: 'sponsor.url', message: 'A full https:// address, such as https://example.com.' });
    }
  }

  const opens = v.opensAt === null ? null : Date.parse(v.opensAt);
  const closes = v.closesAt === null ? null : Date.parse(v.closesAt);
  if (opens !== null && Number.isNaN(opens)) out.push({ field: 'opensAt', message: 'Not a date.' });
  if (closes !== null && Number.isNaN(closes)) out.push({ field: 'closesAt', message: 'Not a date.' });
  if (v.type === 'vote' && v.closesAt === null) {
    out.push({ field: 'closesAt', message: 'A vote needs a closing date.' });
  }
  if (opens !== null && closes !== null && !Number.isNaN(opens) && !Number.isNaN(closes) && closes <= opens) {
    out.push({ field: 'closesAt', message: 'The closing date must be after the opening date.' });
  }

  return out;
}
