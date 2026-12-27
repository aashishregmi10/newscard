import { Platform } from 'react-native';
import type * as AppleAuthModule from 'expo-apple-authentication';

/**
 * Signing in with Apple, on iOS only.
 *
 * App Store Review Guideline 4.8 requires any app offering Google sign-in to
 * also offer Sign in with Apple as an equivalent option. This helper mirrors
 * `googleSignIn.ts`: the native module is loaded lazily so a build without it
 * can still read, voting then says to update the app.
 *
 * ── What Apple returns ──────────────────────────────────────────────────────
 *
 * On the FIRST sign-in only: `identityToken`, the user's `fullName` and
 * `email`. On subsequent sign-ins only the `identityToken` (the JWT still
 * carries the `sub`, which is what identifies them). The app passes what
 * Apple gives it to the backend; the backend keeps what it is sent and
 * leaves what it already has alone when nothing new is sent.
 *
 * ── What leaves the phone ───────────────────────────────────────────────────
 *
 * Apple's identity token, once, to our server, which verifies the signature
 * against Apple's JWKS and keeps an HMAC of the Apple user id and, where
 * given, the account's name and email. Hide-my-email relay addresses are
 * kept as sent; the server never resolves the relay to the real address.
 */

type AppleAuth = typeof AppleAuthModule;

let appleModule: AppleAuth | null | undefined;

function getApple(): AppleAuth | null {
  if (appleModule !== undefined) return appleModule;
  if (Platform.OS !== 'ios') {
    appleModule = null;
    return null;
  }
  try {
    appleModule = require('expo-apple-authentication') as AppleAuth;
  } catch {
    appleModule = null;
  }
  if (appleModule === null) {
    console.info('[appleSignIn] Sign in with Apple is not in this build; voting asks for an update.');
  }
  return appleModule;
}

/** Can this build sign in with Apple? iOS only; Android never shows the button. */
export function appleSignInAvailable(): boolean {
  return getApple() !== null;
}

export type AppleSignInResult =
  | {
      ok: true;
      idToken: string;
      /** Apple only sends these on the FIRST sign-in; `null` otherwise. */
      name: string | null;
      email: string | null;
    }
  | { ok: false; reason: 'cancelled' | 'unavailable' | 'not_set_up' | 'failed'; detail: string };

/** Apple's sheet, then its identity token. `serviceId` is the app's iOS bundle
 *  identifier (e.g. `com.saar.news`) — the backend must be configured with the
 *  same value as its APPLE_SERVICE_ID. */
export async function appleSignIn(_serviceId: string): Promise<AppleSignInResult> {
  const m = getApple();
  if (m === null) return { ok: false, reason: 'unavailable', detail: 'not in this build' };
  try {
    const available = await m.isAvailableAsync();
    if (!available) return { ok: false, reason: 'unavailable', detail: 'device does not support Sign in with Apple' };
    const credential = await m.signInAsync({
      requestedScopes: [m.AppleAuthenticationScope.FULL_NAME, m.AppleAuthenticationScope.EMAIL],
    });
    const idToken = credential.identityToken;
    if (!idToken) return { ok: false, reason: 'failed', detail: 'no identity token' };
    const fullName = credential.fullName;
    const name =
      fullName && (fullName.givenName || fullName.familyName)
        ? [fullName.givenName, fullName.familyName].filter(Boolean).join(' ')
        : null;
    return { ok: true, idToken, name, email: credential.email ?? null };
  } catch (e) {
    /* Apple surfaces cancel as `ERR_REQUEST_CANCELED`. */
    const code =
      typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : '';
    if (code === 'ERR_REQUEST_CANCELED') return { ok: false, reason: 'cancelled', detail: code };
    if (code === 'ERR_REQUEST_NOT_HANDLED' || code === 'ERR_REQUEST_NOT_INTERACTIVE') {
      return { ok: false, reason: 'not_set_up', detail: code };
    }
    return { ok: false, reason: 'failed', detail: e instanceof Error ? e.message : String(e) };
  }
}
