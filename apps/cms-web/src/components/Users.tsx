import { useEffect, useState } from 'react';
import { api, type ReaderDetail, type ReaderRow } from '../api';
import { useResource } from '../hooks/useResource';
import { crumbs } from '../lib/crumbs';
import { countOf, dateTime, relativeTime } from '../lib/format';
import { Routes, type PerPage } from '../nav';
import { navigate } from '../useRoute';
import {
  Banner,
  Breadcrumbs,
  Button,
  EmptyState,
  Icon,
  Pagination,
  Panel,
  SearchInput,
  Skeleton,
} from '../ui';

/**
 * Users: the readers who have signed in with Google — to vote or rate.
 *
 * Shown as kept (apps/api readers.service): the name on the Google account,
 * its verified email, when they joined and last signed in. Since 12 Oct 2026;
 * someone who signed in before and not since has no name here yet.
 *
 * What anyone chose in a poll is shown nowhere: a list of named people and the
 * candidate each picked is data a newsroom should never hold, so a person's
 * page counts the polls they answered and stops there.
 */

/** The first letter of a name, or of an email, for the round badge. */
function initialOf(r: ReaderRow): string {
  const from = r.name ?? r.email ?? '';
  return (Array.from(from.trim())[0] ?? '?').toLocaleUpperCase();
}

/** The server's page (apps/cms-api readers.routes). */
const PER_PAGE: PerPage = 20;

const UNKNOWN_NAME = 'Name not known yet';

/** The search is typed into the address, a moment after the typing stops. */
const SEARCH_MS = 300;

export function Users({ page, search }: { page: number; search: string }) {
  const { data, error, loading, reload } = useResource<{ items: ReaderRow[]; total: number; perPage: number }>(
    (signal) => api.readers(page, search, signal),
    `readers:${page}:${search}`,
    'Could not load the users.',
  );

  const [typed, setTyped] = useState(search);
  useEffect(() => {
    if (typed.trim() === search) return;
    const id = setTimeout(() => navigate(Routes.users({ q: typed.trim() }), { replace: true }), SEARCH_MS);
    return () => clearTimeout(id);
  }, [typed, search]);

  const searching = search !== '';

  return (
    <div className="page">
      <h1 className="sr-only">Users</h1>
      <div className="detail-bar">
        <Breadcrumbs items={crumbs({ label: 'Users' })} showBack={false} />
        <div className="detail-bar-actions">
          <Button size="sm" icon="refresh" onClick={reload}>
            Refresh
          </Button>
        </div>
      </div>

      <Banner tone="info" live={false}>
        Readers who signed in with Google to vote or rate. Their name and email are kept from 12 Oct 2026; anyone
        who signed in before shows without them until they next sign in. What they chose in a poll is never shown.
      </Banner>

      {error !== null && (
        <>
          <Banner tone="error">{error}</Banner>
          <div className="actions actions-plain">
            <Button icon="refresh" onClick={reload}>
              Try again
            </Button>
          </div>
        </>
      )}

      <div className="toolbar">
        <SearchInput
          value={typed}
          onChange={setTyped}
          busy={loading && searching}
          placeholder="Find by name or email"
          aria-label="Find a user by name or email"
        />
        {data !== null && (
          <p className="page-sub" role="status">
            {searching ? `${countOf(data.total, 'match', 'matches')}` : countOf(data.total, 'user')}
          </p>
        )}
      </div>

      {loading || data === null ? (
        error === null && <UsersSkeleton />
      ) : data.items.length === 0 ? (
        searching ? (
          <EmptyState
            icon="search"
            title="Nobody matches"
            action={
              <Button icon="x" onClick={() => setTyped('')}>
                Clear the search
              </Button>
            }
          >
            No user’s name or email contains “{search}”.
          </EmptyState>
        ) : (
          <EmptyState icon="users" title="No users yet">
            A reader appears here the first time they sign in with Google, to vote or rate in the app.
          </EmptyState>
        )
      ) : (
        <>
          <ul className="list">
            {data.items.map((r) => (
              <li className="item item-selectable" key={r.id} onClick={() => navigate(Routes.user(r.id))}>
                <span className="user-badge" aria-hidden="true">
                  {initialOf(r)}
                </span>
                <span className="item-body">
                  <a
                    className="item-title item-link"
                    href={`#/users/${encodeURIComponent(r.id)}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {r.name ?? UNKNOWN_NAME}
                  </a>
                  <span className="item-meta">
                    <span>{r.email ?? 'No email kept yet'}</span>
                    {r.joinedAt !== null && <span>Joined {dateTime(r.joinedAt)}</span>}
                  </span>
                </span>
                <span className="item-tail">
                  {r.lastSignedInAt !== null && (
                    <span className="item-when">Signed in {relativeTime(r.lastSignedInAt)}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <Pagination
            page={page}
            perPage={PER_PAGE}
            total={data.total}
            onPageChange={(next) => navigate(Routes.users({ page: next, q: search }))}
            noun="user"
          />
        </>
      )}
    </div>
  );
}

function UsersSkeleton() {
  return (
    <ul className="list" aria-busy="true" aria-label="Loading users">
      {[0, 1, 2].map((i) => (
        <li className="item" key={i} style={{ opacity: 1 - i * 0.25 }}>
          <span className="user-badge" />
          <span className="item-body">
            <Skeleton height={14} width="40%" />
            <Skeleton height={10} width="60%" style={{ marginTop: 8 }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One user: everything kept about them, and how many polls they answered. */
export function UserDetail({ id }: { id: string }) {
  const { data, error, loading, reload } = useResource<{ reader: ReaderDetail }>(
    (signal) => api.reader(id, signal),
    `reader:${id}`,
    'Could not open this user.',
  );
  const r = data?.reader ?? null;
  const title = r === null ? 'User' : (r.name ?? UNKNOWN_NAME);

  return (
    <div className="page">
      <h1 className="sr-only">{title}</h1>
      <div className="detail-bar">
        <Breadcrumbs items={crumbs({ label: 'Users', route: Routes.users() }, { label: title })} />
      </div>

      {error !== null && r === null ? (
        <>
          <Banner tone="error">{error}</Banner>
          <div className="actions actions-plain">
            <Button icon="arrowLeft" onClick={() => navigate(Routes.users())}>
              Back to Users
            </Button>
            <Button icon="refresh" onClick={reload}>
              Try again
            </Button>
          </div>
        </>
      ) : loading || r === null ? (
        <div className="panel" aria-busy="true">
          <div className="panel-body">
            <Skeleton height={56} width={56} style={{ borderRadius: '50%' }} />
            <Skeleton height={14} width="45%" style={{ marginTop: 16 }} />
            <Skeleton height={10} width="70%" style={{ marginTop: 10 }} />
          </div>
        </div>
      ) : (
        <div className="grid">
          <div className="col-7">
            <Panel title="Profile">
              <div className="user-head">
                <span className="user-badge user-badge-lg" aria-hidden="true">
                  {initialOf(r)}
                </span>
                <span>
                  <span className="user-name">{r.name ?? UNKNOWN_NAME}</span>
                  {r.email !== null && (
                    <a className="user-email" href={`mailto:${r.email}`}>
                      {r.email}
                    </a>
                  )}
                </span>
              </div>
              <dl className="edit-record">
                <dt>Full name</dt>
                <dd>{r.name ?? `${UNKNOWN_NAME} — kept from their next sign-in`}</dd>
                <dt>Email</dt>
                <dd>{r.email ?? 'Not kept yet, or not verified by Google'}</dd>
                <dt>Joined</dt>
                <dd>{dateTime(r.joinedAt) ?? '—'}</dd>
                <dt>Last signed in</dt>
                <dd>
                  {r.lastSignedInAt === null
                    ? '—'
                    : `${dateTime(r.lastSignedInAt)} (${relativeTime(r.lastSignedInAt)})`}
                </dd>
                <dt>Signed in now on</dt>
                <dd>{r.signedInOn === 0 ? 'No phone — signed out everywhere' : countOf(r.signedInOn, 'phone')}</dd>
              </dl>
            </Panel>
          </div>
          <div className="col-5">
            <Panel title="Taking part">
              <dl className="edit-record">
                <dt>Votes</dt>
                <dd>{countOf(r.votes, 'poll')} voted in</dd>
                <dt>Ratings</dt>
                <dd>{countOf(r.ratings, 'poll')} rated</dd>
              </dl>
              <p className="field-note user-note">
                <Icon name="eyeOff" /> What they chose is not shown, here or anywhere: a named person’s vote stays
                theirs.
              </p>
            </Panel>
          </div>
        </div>
      )}
    </div>
  );
}
