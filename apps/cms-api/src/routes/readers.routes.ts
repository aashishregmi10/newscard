import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { z } from 'zod';
import { getDb, interactionCollections, type ReaderDoc } from '@saar/db';
import { AppError } from '@saar/shared';
import { requireAuth } from '../auth/requireAuth.js';
import { asyncRoute } from '../middleware/index.js';

/**
 * Users: the readers who have signed in with Google, for the editorial site.
 *
 * What is shown is what is kept (apps/api readers.service): the name on the
 * Google account, its verified email, when they joined and last signed in, and
 * how many polls they answered. Never which candidate they chose or how they
 * rated: those stay with the reader id only, and are joined to a name nowhere.
 *
 * Read only. A reader deletes their own account, from the app or the web; the
 * editorial site does not.
 */

export const readerRoutes = Router();
readerRoutes.use(requireAuth);

const PER_PAGE = 20;

const ListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  q: z.string().trim().max(100).default(''),
});

/** The search text as itself, not as a pattern. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const iso = (d: Date | undefined) => (d instanceof Date ? d.toISOString() : null);

function toRow(r: ReaderDoc) {
  return {
    id: String(r._id),
    /* Null for a reader who has not signed in since names began to be kept. */
    name: r.name ?? null,
    email: r.email ?? null,
    joinedAt: iso(r.createdAt),
    lastSignedInAt: iso(r.lastSeenAt),
  };
}

/** GET /cms/readers?page=&q= — newest first; `q` matches the name or the email. */
readerRoutes.get(
  '/cms/readers',
  asyncRoute(async (req, res) => {
    const parsed = ListQuery.safeParse(req.query);
    if (!parsed.success) throw new AppError('BAD_REQUEST', 'That page or search is not one the list can show.');
    const { page, q } = parsed.data;
    const { readers } = interactionCollections(getDb());

    const pattern = { $regex: literal(q), $options: 'i' };
    const filter = q === '' ? {} : { $or: [{ name: pattern }, { email: pattern }] };
    const [total, docs] = await Promise.all([
      readers.countDocuments(filter),
      readers
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * PER_PAGE)
        .limit(PER_PAGE)
        .toArray(),
    ]);

    res.json({ items: docs.map(toRow), total, perPage: PER_PAGE });
  }),
);

/** GET /cms/readers/:id — one reader, with how many polls they answered. */
readerRoutes.get(
  '/cms/readers/:id',
  asyncRoute(async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!ObjectId.isValid(id)) throw new AppError('NOT_FOUND', 'No such user.');
    const c = interactionCollections(getDb());
    const reader = await c.readers.findOne({ _id: new ObjectId(id) });
    if (!reader) throw new AppError('NOT_FOUND', 'No such user. They may have deleted their account.');

    const [votes, rated, phones] = await Promise.all([
      c.votes.countDocuments({ readerId: reader._id }),
      /* A rating is one per option, sent together: count the polls, not the stars. */
      c.ratings.distinct('interactionId', { readerId: reader._id }),
      c.readerSessions.countDocuments({ readerId: reader._id, expiresAt: { $gt: new Date() } }),
    ]);

    res.json({ reader: { ...toRow(reader), votes, ratings: rated.length, signedInOn: phones } });
  }),
);
