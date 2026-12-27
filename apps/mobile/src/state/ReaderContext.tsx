import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  AnswerError,
  deleteReaderAccount,
  endReaderSession,
  fetchReaderConfig,
  startReaderSession,
  startReaderSessionWithApple,
} from '../api/client';
import {
  googleSignIn,
  googleSignOut,
  loadSession,
  saveSession,
  signInAvailable,
  type StoredSession,
} from '../lib/googleSignIn';
import { appleSignIn, appleSignInAvailable } from '../lib/appleSignIn';
import { withAnswered } from '../lib/answeredInteractions';

/**
 * The signed-in reader, if any — for voting and rating, and nothing else.
 *
 * Reading never asks. A reader meets sign-in only by pressing Vote or Submit
 * on an Interaction card, or on the sign-in screen offered once after the
 * first run, and the vote then goes through on its own once they are in (see
 * InteractionCard). The session survives restarts in the phone's keystore
 * until it expires or they sign out in Settings — where they can also delete
 * the account and everything it holds (Google Play's rule).
 *
 * It also remembers which Interactions this reader has answered, here or on
 * another phone (each card learns it from the server), so the feed stops
 * bringing them round again (withoutAnswered). Kept on the phone, and
 * forgotten with the session: whoever signs in next starts with none.
 */

const ANSWERED_KEY = 'saar.answeredInteractions.v1';

/** ok: gone. signIn: the session had already ended, so the server cannot tell
 *  whose account to delete — sign in again, then delete. */
export type DeleteOutcome = 'ok' | 'signIn' | 'failed';

export type SignInOutcome =
  | { ok: true; token: string }
  | { ok: false; reason: 'cancelled' | 'unavailable' | 'not_set_up' | 'failed' };

interface ReaderState {
  /** False on a build without the sign-in module: "update the app to vote". */
  available: boolean;
  /** Restored from the keystore yet? Until then, a card waits rather than guessing. */
  ready: boolean;
  session: StoredSession | null;
  /** True on iOS builds where Sign in with Apple is linked in. */
  appleAvailable: boolean;
  signIn: () => Promise<SignInOutcome>;
  signInWithApple: () => Promise<SignInOutcome>;
  signOut: () => Promise<void>;
  /** Delete the account on the server — votes, ratings, every session — then sign out here. */
  deleteAccount: () => Promise<DeleteOutcome>;
  /** The server said the session has ended (401): forget it, so the next tap asks again. */
  forget: () => void;
  /** Interactions this reader has voted on or rated. */
  answered: ReadonlySet<string>;
  markAnswered: (id: string) => void;
}

const ReaderContext = createContext<ReaderState | null>(null);

export function ReaderProvider({ children }: { children: ReactNode }) {
  const [available] = useState(signInAvailable);
  const [appleAvailable] = useState(appleSignInAvailable);
  const [ready, setReady] = useState(!available);
  const [session, setSession] = useState<StoredSession | null>(null);
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    let alive = true;
    AsyncStorage.getItem(ANSWERED_KEY)
      .then((raw) => {
        const ids: unknown = raw === null ? [] : JSON.parse(raw);
        if (!alive || !Array.isArray(ids)) return;
        const loaded = ids.filter((x): x is string => typeof x === 'string');
        /* Merged, not replaced: a card may have reported one while this loaded. */
        setAnswered((now) => (loaded.length === 0 ? now : new Set([...loaded, ...now])));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const markAnswered = useCallback((id: string) => {
    setAnswered((now) => {
      if (now.has(id)) return now;
      const next = withAnswered(now, id);
      void AsyncStorage.setItem(ANSWERED_KEY, JSON.stringify([...next])).catch(() => undefined);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    void loadSession().then((s) => {
      if (!alive) return;
      setSession(s);
      setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [available]);

  const signIn = useCallback(async (): Promise<SignInOutcome> => {
    if (!available) return { ok: false, reason: 'unavailable' };
    let webClientId: string | null;
    try {
      webClientId = (await fetchReaderConfig()).googleWebClientId;
    } catch {
      return { ok: false, reason: 'failed' };
    }
    if (webClientId === null) return { ok: false, reason: 'not_set_up' };

    const google = await googleSignIn(webClientId);
    if (!google.ok) {
      if (google.reason !== 'cancelled') console.info('[ReaderContext] Google sign-in:', google.reason, google.detail);
      return { ok: false, reason: google.reason };
    }
    try {
      const s = await startReaderSession(google.idToken);
      const stored = { token: s.token, expiresAt: s.expiresAt, name: google.name };
      await saveSession(stored);
      setSession(stored);
      return { ok: true, token: s.token };
    } catch (e) {
      /* Server rejected the Google ID token, or the network dropped: an
         earlier silent catch here is what let the UI bounce back to welcome
         without any clue — log it so adb logcat has the reason. */
      console.info('[ReaderContext] startReaderSession failed:', e instanceof Error ? e.message : String(e));
      return { ok: false, reason: 'failed' };
    }
  }, [available]);

  const signInWithAppleFn = useCallback(async (): Promise<SignInOutcome> => {
    if (!appleAvailable) return { ok: false, reason: 'unavailable' };
    let serviceId: string | null;
    try {
      serviceId = (await fetchReaderConfig()).appleServiceId;
    } catch {
      return { ok: false, reason: 'failed' };
    }
    if (serviceId === null) return { ok: false, reason: 'not_set_up' };

    const apple = await appleSignIn(serviceId);
    if (!apple.ok) {
      if (apple.reason !== 'cancelled') console.info('[ReaderContext] Apple sign-in:', apple.reason, apple.detail);
      return { ok: false, reason: apple.reason };
    }
    try {
      const s = await startReaderSessionWithApple(apple.idToken, apple.name, apple.email);
      const stored = { token: s.token, expiresAt: s.expiresAt, name: apple.name };
      await saveSession(stored);
      setSession(stored);
      return { ok: true, token: s.token };
    } catch (e) {
      console.info('[ReaderContext] startReaderSessionWithApple failed:', e instanceof Error ? e.message : String(e));
      return { ok: false, reason: 'failed' };
    }
  }, [appleAvailable]);

  const forget = useCallback(() => {
    setSession(null);
    void saveSession(null);
    setAnswered(new Set());
    void AsyncStorage.removeItem(ANSWERED_KEY).catch(() => undefined);
  }, []);

  const signOut = useCallback(async () => {
    const token = session?.token;
    forget();
    await googleSignOut();
    if (token) await endReaderSession(token).catch(() => undefined);
  }, [session, forget]);

  const deleteAccount = useCallback(async (): Promise<DeleteOutcome> => {
    const token = session?.token;
    if (!token) return 'signIn';
    try {
      await deleteReaderAccount(token);
    } catch (e) {
      if (e instanceof AnswerError && e.status === 401) {
        forget();
        return 'signIn';
      }
      return 'failed';
    }
    forget();
    await googleSignOut();
    return 'ok';
  }, [session, forget]);

  const value = useMemo(
    () => ({
      available,
      appleAvailable,
      ready,
      session,
      signIn,
      signInWithApple: signInWithAppleFn,
      signOut,
      deleteAccount,
      forget,
      answered,
      markAnswered,
    }),
    [available, appleAvailable, ready, session, signIn, signInWithAppleFn, signOut, deleteAccount, forget, answered, markAnswered],
  );
  return <ReaderContext.Provider value={value}>{children}</ReaderContext.Provider>;
}

export function useReader(): ReaderState {
  const v = useContext(ReaderContext);
  if (v === null) throw new Error('useReader outside ReaderProvider');
  return v;
}
