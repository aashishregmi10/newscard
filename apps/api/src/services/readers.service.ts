import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { OAuth2Client } from 'google-auth-library';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Db, ObjectId } from 'mongodb';
import { getDb, interactionCollections } from '@saar/db';
import { AppError, createLogger } from '@saar/shared';
import { loadEnv } from '../config/index.js';

/**
 * Readers who sign in — with Google, only to vote and rate.
 *
 * ── What is kept ────────────────────────────────────────────────────────────
 *
 * Google's account number for the reader (`sub`), only as an HMAC under a
 * server secret: the same account always maps to the same reader, so it gets
 * one vote, and the stored value cannot be turned back into the account.
 *
 * And, since 12 Oct 2026 (the newsroom's decision, so the editorial site can
 * show who has an account), the name on the Google account and its email —
 * the email only when Google has verified it. Refreshed at each sign-in;
 * gone with the account (deleteReader). No photo. The privacy policy, the
 * app's sign-in words and the Play Data safety answers say exactly this.
 *
 * Never kept against a name: which candidate anyone voted for, or how they
 * rated. The answers carry only the reader id, and the editorial site shows
 * a reader how many polls they answered, never what they chose.
 *
 * ── The session ─────────────────────────────────────────────────────────────
 *
 * Google's ID token proves who the reader is once, at sign-in, and expires in
 * an hour. The app is given its own random token for 180 days, sent as
 * `Authorization: Reader <token>`; only its SHA-256 is stored, so a copy of
 * the database is not a copy of everyone's sign-in.
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      readerId?: ObjectId;
    }
  }
}

const log = createLogger({ service: 'readers' });
const SESSION_DAYS = 180;

/** What a verified Google ID token tells us that we keep. */
export interface GoogleAccount {
  sub: string;
  name?: string | null;
  /** Only when Google says it is verified. */
  email?: string | null;
}

export type GoogleVerifier = (idToken: string, audiences: string[]) => Promise<GoogleAccount>;

let googleClient: OAuth2Client | null = null;

const verifyWithGoogle: GoogleVerifier = async (idToken, audiences) => {
  googleClient ??= new OAuth2Client();
  const ticket = await googleClient.verifyIdToken({ idToken, audience: audiences });
  const payload = ticket.getPayload();
  if (!payload?.sub) throw new Error('The token names no account.');
  if (payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com') {
    throw new Error('The token was not issued by Google.');
  }
  return {
    sub: payload.sub,
    name: payload.name ?? null,
    email: payload.email_verified === true ? (payload.email ?? null) : null,
  };
};

let verifier: GoogleVerifier = verifyWithGoogle;

/** Tests stand in for Google; nothing else should call this. */
export function setGoogleVerifierForTests(v: GoogleVerifier | null): void {
  verifier = v ?? verifyWithGoogle;
}

/* ── Sign in with Apple ───────────────────────────────────────────────────────
 *
 * App Store Review Guideline 4.8 requires any app that offers Google (or
 * other third-party) sign-in to also offer Sign in with Apple. The reader
 * document is the same either way; only the `provider:sub` prefix on the
 * HMAC differs, so a Google and an Apple sign-in for the same person map
 * to two readers for now, by design — Apple's "Hide my email" relay makes
 * email-based linking unreliable, and a reader can delete either account
 * from Settings.
 *
 * Apple sends `name` and `email` ONLY on the first sign-in: subsequent ones
 * only carry the `sub`. The app passes what Apple hands it on each sign-in;
 * the backend keeps what is sent, and leaves the stored name/email alone
 * when the sign-in sends nothing. The JWT's `email` claim arrives on the
 * first sign-in too; we prefer it over what the app supplies, because only
 * Apple's signature is authoritative.
 */

export interface AppleAccount {
  sub: string;
  email?: string | null;
  isPrivateRelay?: boolean;
}

export type AppleVerifier = (idToken: string, audience: string) => Promise<AppleAccount>;

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_JWKS = createRemoteJWKSet(new URL('https://appleid.apple.com/auth/keys'));

const verifyWithApple: AppleVerifier = async (idToken, audience) => {
  const { payload } = await jwtVerify(idToken, APPLE_JWKS, {
    issuer: APPLE_ISSUER,
    audience,
  });
  if (!payload.sub) throw new Error('The Apple token names no account.');
  const emailRaw = typeof payload.email === 'string' ? payload.email : null;
  const emailVerified = payload.email_verified === true || payload.email_verified === 'true';
  return {
    sub: payload.sub,
    email: emailVerified ? emailRaw : null,
    isPrivateRelay: payload.is_private_email === true || payload.is_private_email === 'true',
  };
};

let appleVerifier: AppleVerifier = verifyWithApple;

/** Tests stand in for Apple; nothing else should call this. */
export function setAppleVerifierForTests(v: AppleVerifier | null): void {
  appleVerifier = v ?? verifyWithApple;
}

let warnedNoReaderSecret = false;

function readerKey(): string {
  const env = loadEnv();
  if (env.READER_ID_SECRET) return env.READER_ID_SECRET;
  if (env.NODE_ENV === 'production') {
    throw new AppError('INTERNAL', 'Reader sign-in is not configured on the server (READER_ID_SECRET).');
  }
  if (!warnedNoReaderSecret) {
    warnedNoReaderSecret = true;
    log.warn('READER_ID_SECRET is not set; using CURSOR_SECRET for reader ids. Set it before production.');
  }
  return env.CURSOR_SECRET;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** The account a Google ID token names, once Google has confirmed it: its stored
 *  form, and the name and email to keep with it. */
async function verifiedAccount(
  idToken: string,
): Promise<{ subHash: string; name: string | null; email: string | null }> {
  const audiences = loadEnv()
    .GOOGLE_WEB_CLIENT_ID.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (audiences.length === 0) {
    throw new AppError('INTERNAL', 'Google sign-in is not set up on the server yet (GOOGLE_WEB_CLIENT_ID).');
  }

  let account: GoogleAccount;
  try {
    account = await verifier(idToken, audiences);
  } catch (e) {
    log.info('google sign-in refused', { reason: e instanceof Error ? e.message : String(e) });
    throw new AppError('UNAUTHENTICATED', 'Google did not confirm that sign-in. Please try again.');
  }
  const name = account.name?.trim().slice(0, 200) || null;
  const email = account.email?.trim().toLowerCase().slice(0, 320) || null;
  return { subHash: createHmac('sha256', readerKey()).update(`google:${account.sub}`).digest('hex'), name, email };
}

/** The account an Apple identity token names, once Apple has confirmed it: its
 *  stored form, plus the display-name and email the app supplies (only sent on
 *  the first sign-in — subsequent calls leave what is already stored alone). */
async function verifiedAppleAccount(
  idToken: string,
  supplied: { name?: string | null; email?: string | null },
): Promise<{ subHash: string; name: string | null; email: string | null }> {
  const audience = loadEnv().APPLE_SERVICE_ID.trim();
  if (audience === '') {
    throw new AppError('INTERNAL', 'Apple sign-in is not set up on the server yet (APPLE_SERVICE_ID).');
  }

  let account: AppleAccount;
  try {
    account = await appleVerifier(idToken, audience);
  } catch (e) {
    log.info('apple sign-in refused', { reason: e instanceof Error ? e.message : String(e) });
    throw new AppError('UNAUTHENTICATED', 'Apple did not confirm that sign-in. Please try again.');
  }
  const name = supplied.name?.trim().slice(0, 200) || null;
  /* The JWT email wins when Apple gives one; otherwise take what the app sent. */
  const emailRaw = account.email ?? supplied.email ?? null;
  const email = emailRaw?.trim().toLowerCase().slice(0, 320) || null;
  return { subHash: createHmac('sha256', readerKey()).update(`apple:${account.sub}`).digest('hex'), name, email };
}

/** Verify an Apple identity token and start a session. */
export async function signInWithApple(
  idToken: string,
  supplied: { name?: string | null; email?: string | null },
  db: Db = getDb(),
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const { subHash, name, email } = await verifiedAppleAccount(idToken, supplied);
  const c = interactionCollections(db);
  const profile = { ...(name !== null && { name }), ...(email !== null && { email }) };
  const reader = await c.readers.findOneAndUpdate(
    { subHash },
    { $setOnInsert: { subHash, createdAt: now }, $set: { lastSeenAt: now, ...profile } },
    { upsert: true, returnDocument: 'after' },
  );
  if (!reader) throw new AppError('INTERNAL', 'Could not record the sign-in.');

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await c.readerSessions.insertOne({
    tokenHash: sha256(token),
    readerId: reader._id,
    createdAt: now,
    expiresAt,
  } as never);
  return { token, expiresAt };
}

/** Verify a Google ID token and start a session. */
export async function signInWithGoogle(
  idToken: string,
  db: Db = getDb(),
  now = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const { subHash, name, email } = await verifiedAccount(idToken);
  const c = interactionCollections(db);
  /* A token without them (scopes not granted) leaves what was kept before. */
  const profile = { ...(name !== null && { name }), ...(email !== null && { email }) };
  const reader = await c.readers.findOneAndUpdate(
    { subHash },
    { $setOnInsert: { subHash, createdAt: now }, $set: { lastSeenAt: now, ...profile } },
    { upsert: true, returnDocument: 'after' },
  );
  if (!reader) throw new AppError('INTERNAL', 'Could not record the sign-in.');

  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  await c.readerSessions.insertOne({
    tokenHash: sha256(token),
    readerId: reader._id,
    createdAt: now,
    expiresAt,
  } as never);
  return { token, expiresAt };
}

function tokenFrom(req: Request): string | null {
  const h = req.header('authorization') ?? '';
  const m = /^Reader\s+([A-Za-z0-9_-]{20,100})$/.exec(h.trim());
  return m ? m[1]! : null;
}

/** For a signed-in reader only. Sets `req.readerId`. */
export async function requireReader(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = tokenFrom(req);
    if (token === null) throw new AppError('UNAUTHENTICATED', 'Sign in with Google to vote or rate.');
    const session = await interactionCollections(getDb()).readerSessions.findOne({
      tokenHash: sha256(token),
      expiresAt: { $gt: new Date() },
    });
    if (!session) throw new AppError('UNAUTHENTICATED', 'Your sign-in has ended. Please sign in again.');
    req.readerId = session.readerId;
    next();
  } catch (e) {
    next(e);
  }
}

/** Sign out: this session only. */
export async function signOut(req: Request): Promise<void> {
  const token = tokenFrom(req);
  if (token === null) return;
  await interactionCollections(getDb()).readerSessions.deleteOne({ tokenHash: sha256(token) });
}

/* ── deleting an account ─────────────────────────────────────────────────────
 *
 * Google Play requires a reader who made an account to be able to delete it —
 * and what it holds — from the app and from the web. Everything goes: the
 * reader, every session on every phone, and every vote and rating. A deleted
 * reader's answers come out of the results too, closed ones included: the
 * results are counted from the answers, so there is nothing else to adjust.
 */

export interface DeletedReader {
  deleted: boolean;
  votes: number;
  ratings: number;
  sessions: number;
}

export async function deleteReader(readerId: ObjectId, db: Db = getDb()): Promise<DeletedReader> {
  const c = interactionCollections(db);
  const [votes, ratings, sessions] = await Promise.all([
    c.votes.deleteMany({ readerId }),
    c.ratings.deleteMany({ readerId }),
    c.readerSessions.deleteMany({ readerId }),
  ]);
  const reader = await c.readers.deleteOne({ _id: readerId });
  log.info('reader deleted', { votes: votes.deletedCount, ratings: ratings.deletedCount });
  return {
    deleted: reader.deletedCount > 0,
    votes: votes.deletedCount,
    ratings: ratings.deletedCount,
    sessions: sessions.deletedCount,
  };
}

/**
 * From the web, where there is no session: the person signs in with Google on
 * the deletion page, and that token names the account: only Google can say
 * the person deleting is the account's owner, so the kept email is not used to
 * look anyone up. An account that was never here is not created, only
 * reported as not found.
 */
export async function deleteReaderByGoogle(idToken: string, db: Db = getDb()): Promise<DeletedReader> {
  const { subHash } = await verifiedAccount(idToken);
  const reader = await interactionCollections(db).readers.findOne({ subHash }, { projection: { _id: 1 } });
  if (!reader) return { deleted: false, votes: 0, ratings: 0, sessions: 0 };
  return deleteReader(reader._id, db);
}

/** Same as deleteReaderByGoogle, from the web, with an Apple identity token. */
export async function deleteReaderByApple(idToken: string, db: Db = getDb()): Promise<DeletedReader> {
  const { subHash } = await verifiedAppleAccount(idToken, { name: null, email: null });
  const reader = await interactionCollections(db).readers.findOne({ subHash }, { projection: { _id: 1 } });
  if (!reader) return { deleted: false, votes: 0, ratings: 0, sessions: 0 };
  return deleteReader(reader._id, db);
}
