import { useCallback, useEffect, useState } from 'react';
import { ApiError, api, isAbort, type Staff } from './api';
import {
  Routes,
  isPublicRoute,
  screenKeyOf,
  sectionOf,
  type Route,
} from './nav';
import { navigate, useRoute } from './useRoute';
import { AppShell } from './components/AppShell';
import { Booting, Login } from './components/Login';
import { Composer } from './components/Composer';
import { NewShort } from './components/NewShort';
import { EditShort } from './components/EditShort';
import { Ads } from './components/Ads';
import { AdCampaign } from './components/AdCampaign';
import { Advertisers } from './components/Advertisers';
import { Interactions } from './components/Interactions';
import { InteractionEditor } from './components/InteractionEditor';
import { UserDetail, Users } from './components/Users';
import { NewSource } from './components/NewSource';
import { NewStory } from './components/NewStory';
import { Leads } from './components/Leads';
import { Published } from './components/Published';
import { EditPublished } from './components/EditPublished';
import { Notify } from './components/Notify';
import { PublicSite } from './components/PublicSite';
import { Queue } from './components/Queue';
import { Shorts } from './components/Shorts';
import { SourceDetail } from './components/SourceDetail';
import { Sources } from './components/Sources';

/**
 * The root.
 *
 * Its whole job is three decisions: are we signed in, where are we, and is this
 * person allowed to be there. Everything else belongs to a screen.
 *
 * Note what is NOT here any more — the four booleans that used to encode the
 * current screen, and the nested ternary that read them. See nav.ts for why.
 */

/** 'pending' is distinct from null: unknown is not the same as signed out. */
type Session = Staff | null | 'pending';

export default function App() {
  const [session, setSession] = useState<Session>('pending');
  /** Why there is no session, when the reason is not "you are signed out". */
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  /**
   * Last known queue depth, for the badge on the rail.
   *
   * Reported by the queue when it loads rather than fetched again here. It goes
   * stale while another section is open, which is the right trade: a count that
   * is a few minutes old still answers "is there a pile waiting", and a poll to
   * keep it exact would be a request every few seconds for a number nobody acts
   * on that precisely.
   */
  const [queueCount, setQueueCount] = useState<number | null>(null);

  const requested = useRoute();

  /**
   * Is there a usable session?
   *
   * Three outcomes, and collapsing them is what broke this.
   *
   * 1. ABORTED. Our own cleanup cancelled the request. In StrictMode React runs
   *    an effect, tears it down and runs it again, so the first check is always
   *    aborted in development. A bare `catch` read that as "not signed in" and
   *    set the session to null; the second check then raced to put it back, and
   *    against a server on localhost that race is close enough to lose — which
   *    is why a reload sometimes landed on the login screen with a perfectly
   *    good cookie. An abort is not an answer, so it is ignored.
   *
   * 2. REFUSED (401/403). A genuine answer: there is no session. Straight to
   *    the login form with nothing to explain.
   *
   * 3. UNREACHABLE. The server is down or the network dropped. This says
   *    nothing about the cookie, so presenting a bare login form is a lie — it
   *    invites someone to retype a password that was never the problem. The
   *    form is shown (there is nothing else to show) with the real reason
   *    above it.
   */
  const checkSession = useCallback(async (signal?: AbortSignal) => {
    try {
      const { staff } = await api.me(signal);
      setSession(staff);
      setSessionError(null);
    } catch (e) {
      if (isAbort(e)) return;

      const refused = e instanceof ApiError && (e.status === 401 || e.status === 403);
      setSession(null);
      setSessionError(
        refused ? null : e instanceof ApiError ? e.message : 'Could not reach the CMS server.',
      );
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void checkSession(controller.signal);
    return () => controller.abort();
  }, [checkSession]);

  const signOut = useCallback(async () => {
    setSigningOut(true);
    /* A failed logout still signs you out locally. The cookie may already have
       expired — which is the most likely reason the call failed — and refusing
       to clear the screen because the server did not confirm leaves someone
       staring at a queue they can no longer act on. */
    await api.logout().catch(() => undefined);
    setSession(null);
    setSigningOut(false);
    setQueueCount(null);
    navigate(Routes.queue(), { replace: true });
  }, []);

  /*
   * The public site, before anything is known about who is asking.
   *
   * Ahead of the session gate on purpose. A visitor who has never signed in
   * must not watch the sign-in form appear and vanish, and must not wait on
   * a request that can only ever answer "nobody" — so these routes never
   * consult the session at all, in either direction.
   */
  if (isPublicRoute(requested)) return <PublicSite route={requested} />;

  if (session === 'pending') return <Booting />;
  if (session === null) {
    return <Login problem={sessionError} onSignedIn={() => void checkSession()} />;
  }

  const route = requested;

  return (
    <AppShell
      staff={session}
      section={sectionOf(route)}
      queueCount={queueCount}
      /* The SCREEN, not the route: paging a list or switching a tab must not
         count as arriving somewhere new, or the column would scroll to the top
         and take focus on every keystroke in the search box. */
      routeKey={screenKeyOf(route)}
      onSignOut={() => void signOut()}
      signingOut={signingOut}
    >
      <Screen route={route} onQueueCount={setQueueCount} />
    </AppShell>
  );
}

/**
 * The route, rendered.
 *
 * A switch over the union rather than a ternary chain, so adding a route is a
 * compile error here until it is handled — `Route` has no default case and
 * TypeScript checks the switch is exhaustive.
 */
function Screen({
  route,
  onQueueCount,
}: {
  route: Route;
  onQueueCount: (count: number) => void;
}) {
  switch (route.name) {
    case 'queue':
      return (
        <Queue page={route.page} perPage={route.perPage} search={route.q} onCount={onQueueCount} />
      );
    case 'new':
      return <NewStory />;
    case 'article':
      /* Keyed by id so that moving between two stories rebuilds the composer
         rather than reusing it. Without the key, the previous story's text
         would sit in the fields until the new one arrived. The TAB is not part
         of the key — switching tabs must not discard unsaved edits. */
      return <Composer key={route.id} id={route.id} tab={route.tab} from={route.from} />;
    case 'shorts':
      return <Shorts tab={route.tab} page={route.page} />;
    case 'shortNew':
      return <NewShort />;
    case 'shortEdit':
      /* Keyed by id so moving between two shorts rebuilds the form. */
      return <EditShort key={route.id} id={route.id} />;
    case 'sources':
      return (
        <Sources tab={route.tab} page={route.page} search={route.q} />
      );
    case 'sourceNew':
      return <NewSource />;
    case 'ads':
      return <Ads tab={route.tab} page={route.page} />;
    case 'adNew':
      return <AdCampaign key="new" id={null} />;
    case 'ad':
      /* Keyed by id so moving between two campaigns rebuilds the form. */
      return <AdCampaign key={route.id} id={route.id} />;
    case 'interactions':
      /* Keyed by kind so Voting and Rating each start at their own top. */
      return <Interactions key={route.kind} kind={route.kind} tab={route.tab} page={route.page} />;
    case 'interactionNew':
      return <InteractionEditor key={`new:${route.kind}`} id={null} kind={route.kind} />;
    case 'interaction':
      /* Keyed by id so moving between two Interactions rebuilds the form. */
      return <InteractionEditor key={route.id} id={route.id} kind={route.kind} />;
    case 'advertisers':
      return <Advertisers />;
    case 'users':
      return <Users page={route.page} search={route.q} />;
    case 'user':
      return <UserDetail key={route.id} id={route.id} />;
    case 'source':
      /* Keyed by slug so moving between two publishers rebuilds the form
         rather than leaving the previous one's values in the fields. */
      return <SourceDetail key={route.slug} slug={route.slug} />;
    /* Rendered above, outside the shell. Unreachable here, and named so the
       switch stays exhaustive — adding a route is a compile error until it
       is handled somewhere. */
    case 'home':
    case 'about':
    case 'contact':
      return null;

    case 'published':
      return <Published tab={route.tab} page={route.page} />;
    case 'publishedEdit':
      /* Keyed by id, as the publisher screen is by slug: moving between two
         stories must rebuild the form rather than keep the first one's text. */
      return <EditPublished key={route.id} id={route.id} />;

    case 'leads':
      return <Leads tab={route.tab} page={route.page} />;

    case 'notifications':
      return <Notify tab={route.tab} />;
  }
}
