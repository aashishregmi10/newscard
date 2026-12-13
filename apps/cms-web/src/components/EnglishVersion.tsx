import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, type ArticleTranslationData, type Limits, type TranslationDraftData } from '../api';
import { bandState, measure } from '../lib/measure';
import { englishBlockers } from '../lib/translation';
import { Badge, Banner, Button, Counter, Field, Spinner } from '../ui';

/**
 * The English version of a Nepali story, beside the Nepali (since 1 Nov 2026).
 *
 * ── What it is ──────────────────────────────────────────────────────────────
 *
 * English readers get Nepali stories in English, translated by the AI from the
 * editor's Nepali and checked by an editor. Nothing here reaches a reader until
 * "English checked" is pressed; until then the story is Nepali only.
 *
 * ── Side by side ────────────────────────────────────────────────────────────
 *
 * The Nepali headline and summary are passed in and laid out on the left, the
 * English on the right, row by row: checking a translation is reading the two
 * against each other, and that is a glance across rather than a scroll down.
 *
 * ── Drafted without being asked ─────────────────────────────────────────────
 *
 * Once the Nepali headline and summary are written and saved, the AI drafts the
 * English by itself, and again whenever the Nepali changes — as long as the
 * English is still the AI's own words. English an editor has changed is never
 * replaced: a fresh draft is offered beside it, with "Use this".
 *
 * ── Its own autosave ────────────────────────────────────────────────────────
 *
 * Unapproved English is no reader's, so it autosaves even on a live story —
 * where the Nepali does not. Approved English on a live story is a correction,
 * made on the edit screen with a reason. The server takes approval back when
 * the Nepali it was checked against changes; this shows the same as soon as
 * the editor types.
 */

const AUTOSAVE_MS = 1500;
const POLL_MS = 2_000;
/** The AI tries several models in turn on the free tier; give it time. */
const GIVE_UP_MS = 90_000;
/** After the Nepali is saved, wait this long for the editor to stop before
 *  translating — each draft spends free-tier quota. */
const AUTO_DRAFT_AFTER_MS = 2_500;
const REASON_MIN = 10;

interface Props {
  articleId: string;
  /** The story's own status: `published` makes approved English live. */
  storyStatus: string;
  limits: Limits;
  initial: ArticleTranslationData | null;
  /** The Nepali as it is now, on screen. */
  nepali: { headline: string; summary: string };
  /** The Nepali is saved and complete, so the AI may translate it. */
  nepaliReady: boolean;
  /** The Nepali fields, laid out on the left. Without them, English stacks alone. */
  left?: { headline: ReactNode; summary: ReactNode; below?: ReactNode };
  /** Full width, between the headline row and the summary row. */
  between?: ReactNode;
  /** On the edit screen, live English is corrected with the Nepali, under one
   *  reason: its fields come from that form and stand in for these. */
  liveFields?: { headline: ReactNode; summary: ReactNode } | undefined;
  /** After approve or take-back, for the page to refresh what it shows. */
  onStatusChange?: () => void;
  disabled?: boolean;
}

type SaveState = 'idle' | 'saving' | 'saved' | 'error';

/** Two columns, Nepali then English, stacking on a narrow screen. `fill`
 *  stretches the two boxes to the taller one: Devanagari sets taller lines, so
 *  the same seven rows are not the same height. */
export function Bilingual({ left, right, fill = false }: { left: ReactNode; right: ReactNode; fill?: boolean }) {
  return (
    <div className={fill ? 'bilingual bilingual-fill' : 'bilingual'}>
      <div className="bilingual-col">{left}</div>
      <div className="bilingual-col">{right}</div>
    </div>
  );
}

export function EnglishVersion({
  articleId,
  storyStatus,
  limits,
  initial,
  nepali,
  nepaliReady,
  left,
  between,
  liveFields,
  onStatusChange,
  disabled = false,
}: Props) {
  const nepaliKey = `${nepali.headline}\n${nepali.summary}`;

  const [headline, setHeadline] = useState(initial?.headline ?? '');
  const [summary, setSummary] = useState(initial?.summary ?? '');
  const [status, setStatus] = useState<'draft' | 'approved'>(initial?.status ?? 'draft');
  const [draft, setDraft] = useState<TranslationDraftData | null>(initial?.draft ?? null);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [save, setSave] = useState<SaveState>('idle');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'approve' | 'unapprove' | null>(null);
  const [reason, setReason] = useState('');

  const live = storyStatus === 'published';
  const englishLive = live && status === 'approved';
  const hasEnglish = headline.trim() !== '' || summary.trim() !== '';

  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirty = useRef(false);
  const latest = useRef({ headline, summary, status });
  latest.current = { headline, summary, status };
  const latestNepali = useRef(nepaliKey);
  latestNepali.current = nepaliKey;

  /*
   * Which Nepali the English in the boxes was made from, or checked against.
   * Different from the Nepali on screen means the English may be out of date.
   * Assigned in handlers, read in render; every assignment comes with a state
   * change, so the render that reads it follows.
   */
  const englishFor = useRef<string | null>(
    initial === null || (initial.headline === '' && initial.summary === '')
      ? null
      : initial.stale
        ? '\u0000changed'
        : nepaliKey,
  );
  /** The Nepali the latest draft was asked for. One already pending was asked
   *  for the Nepali as saved, which is what is on screen at mount. */
  const requestedFor = useRef(nepaliKey);
  /** The last Nepali an automatic draft was started for, so a failure is not
   *  retried on a loop: once per Nepali, and again when it changes. */
  const autoFor = useRef<string | null>(
    initial?.draft && initial.draft.status !== 'failed' && !initial.stale ? nepaliKey : null,
  );
  /** The AI's latest words, to tell its untouched English from an editor's. */
  const lastDraft = useRef<{ headline: string; summary: string } | null>(
    initial?.draft?.status === 'ready'
      ? { headline: initial.draft.headline ?? '', summary: initial.draft.summary ?? '' }
      : null,
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const untouched =
    !hasEnglish ||
    (lastDraft.current !== null && headline === lastDraft.current.headline && summary === lastDraft.current.summary);
  const stale = hasEnglish && englishFor.current !== null && englishFor.current !== nepaliKey;

  /* Typing in the Nepali takes approval back, as the server does when that
     text is saved. A live story's Nepali changes only on the edit screen's
     Save, which says what happens to the English itself. */
  useEffect(() => {
    if (status === 'approved' && stale && !live) setStatus('draft');
  }, [status, stale, live]);

  const persist = useCallback(
    async (patch: { headline?: string; summary?: string }): Promise<boolean> => {
      if (mounted.current) setSave('saving');
      try {
        const r = await api.saveTranslation(articleId, patch);
        dirty.current = false;
        if (mounted.current) {
          setSave('saved');
          setStatus(r.status);
        }
        return true;
      } catch (e) {
        if (mounted.current) {
          setSave('error');
          if (e instanceof ApiError) setError(e.message);
        }
        return false;
      }
    },
    [articleId],
  );

  const scheduleSave = useCallback(() => {
    dirty.current = true;
    setSave('idle');
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void persist({ headline: latest.current.headline, summary: latest.current.summary });
    }, AUTOSAVE_MS);
  }, [persist]);

  /* Flush on leaving, and guard the tab, as the composer does. */
  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      if (dirty.current) {
        void api
          .saveTranslation(articleId, { headline: latest.current.headline, summary: latest.current.summary })
          .catch(() => undefined);
      }
    };
  }, [articleId]);
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    return dirty.current ? persist({ headline: latest.current.headline, summary: latest.current.summary }) : true;
  }, [persist]);

  /** The AI's English into the boxes, saved at once like the Nepali draft. */
  const adoptDraft = useCallback(
    (d: { headline: string | null; summary: string | null }) => {
      const next = { headline: d.headline ?? '', summary: d.summary ?? '' };
      setHeadline(next.headline);
      setSummary(next.summary);
      latest.current = { ...latest.current, ...next };
      englishFor.current = requestedFor.current;
      if (timer.current !== null) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      void persist(next);
    },
    [persist],
  );

  /*
   * A draft the server started — approving a story with no English asks for
   * one — arrives with the page's reload. Taken up here so its wait shows, or,
   * when it is already written, so its words reach the boxes the server filled.
   */
  const draftNow = useRef(draft);
  draftNow.current = draft;
  const serverDraft = initial?.draft ?? null;
  useEffect(() => {
    if (serverDraft === null) return;
    const mine = draftNow.current;
    if (mine !== null && mine.requestedAt >= serverDraft.requestedAt) return;
    requestedFor.current = latestNepali.current;
    autoFor.current = latestNepali.current;
    if (serverDraft.status === 'ready') {
      const now = latest.current;
      const prev = lastDraft.current;
      const replaceable =
        (now.headline.trim() === '' && now.summary.trim() === '') ||
        (prev !== null && now.headline === prev.headline && now.summary === prev.summary);
      lastDraft.current = { headline: serverDraft.headline ?? '', summary: serverDraft.summary ?? '' };
      if (replaceable && now.status !== 'approved') adoptDraft(serverDraft);
    }
    setDraft(serverDraft);
  }, [serverDraft, adoptDraft]);

  /* Waiting for the AI. English the AI wrote and nobody has touched is
     replaced by the new draft; anything else is offered, never overwritten. */
  const pendingSince = draft?.status === 'pending' ? draft.requestedAt : null;
  useEffect(() => {
    if (pendingSince === null) return;
    const started = Date.now();
    const ctrl = new AbortController();
    let t: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const r = await api.translationDraft(articleId, ctrl.signal);
        if (r.draft !== null && r.draft.status !== 'pending') {
          const now = latest.current;
          const prev = lastDraft.current;
          const replaceable =
            (now.headline.trim() === '' && now.summary.trim() === '') ||
            (prev !== null && now.headline === prev.headline && now.summary === prev.summary);
          if (r.draft.status === 'ready') {
            lastDraft.current = { headline: r.draft.headline ?? '', summary: r.draft.summary ?? '' };
            if (replaceable && now.status !== 'approved') adoptDraft(r.draft);
          }
          setDraft(r.draft);
          return;
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      if (Date.now() - started > GIVE_UP_MS) {
        setDraft((d) =>
          d === null ? d : { ...d, status: 'failed', error: 'Still not ready. Press Regenerate to try again.' },
        );
        return;
      }
      t = setTimeout(() => void tick(), POLL_MS);
    };
    t = setTimeout(() => void tick(), POLL_MS);
    return () => {
      ctrl.abort();
      if (t !== undefined) clearTimeout(t);
    };
  }, [articleId, pendingSince, adoptDraft]);

  const requestDraft = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await flush())) return;
      requestedFor.current = nepaliKey;
      const r = await api.requestTranslationDraft(articleId);
      if (!mounted.current) return;
      setDraft({
        status: 'pending',
        headline: null,
        summary: null,
        model: null,
        error: null,
        requestedAt: r.requestedAt,
        finishedAt: null,
      });
    } catch (e) {
      if (mounted.current) setError(e instanceof ApiError ? e.message : 'Could not ask the AI.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [articleId, nepaliKey, flush]);

  /*
   * The automatic draft: the Nepali is written and saved, the editor has
   * stopped, and the English is empty or still the AI's own — and has not
   * already been drafted for this Nepali. Never over approved English.
   */
  const pending = draft?.status === 'pending';
  const wantsDraft =
    nepaliReady && !disabled && !busy && !pending && status !== 'approved' && untouched && autoFor.current !== nepaliKey;
  useEffect(() => {
    if (!wantsDraft) return;
    const t = setTimeout(() => {
      autoFor.current = nepaliKey;
      void requestDraft();
    }, AUTO_DRAFT_AFTER_MS);
    return () => clearTimeout(t);
  }, [wantsDraft, nepaliKey, requestDraft]);

  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!(await flush())) return;
      await api.approveTranslation(articleId);
      englishFor.current = nepaliKey;
      setStatus('approved');
      setConfirming(null);
      onStatusChange?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not approve the English.');
    } finally {
      setBusy(false);
    }
  };

  const unapprove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.unapproveTranslation(articleId, englishLive ? reason.trim() : undefined);
      setStatus('draft');
      setConfirming(null);
      setReason('');
      onStatusChange?.();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not take the English back.');
    } finally {
      setBusy(false);
    }
  };

  const band = limits.limits.en;
  const count = measure(summary, limits, 'en');
  const state = bandState(count, band);
  const blockers = englishBlockers(headline, summary, limits);
  const fieldsLocked = disabled || busy || englishLive;
  const inBoxes =
    draft?.status === 'ready' && (draft.headline ?? '') === headline && (draft.summary ?? '') === summary;
  const offer =
    draft?.status === 'ready' && !inBoxes && !englishLive && dismissedFor !== draft.requestedAt && draft.summary;
  const elsewhere = englishLive && liveFields !== undefined;

  const badge =
    status === 'approved' ? (
      <Badge tone="ok" icon="checkCircle">
        {live ? 'Live in English' : 'Checked'}
      </Badge>
    ) : !hasEnglish ? (
      <Badge tone="neutral" icon="globe">
        None yet
      </Badge>
    ) : (
      <Badge tone="warn" icon="globe">
        Not checked
      </Badge>
    );

  const saveHint =
    save === 'saving' ? (
      <span className="field-note">Saving…</span>
    ) : save === 'saved' ? (
      <span className="field-note">Saved</span>
    ) : save === 'error' ? (
      <span className="field-note field-note-bad">Not saved</span>
    ) : null;

  const englishHeadline = (
    <Field
      label="English headline"
      counter={
        <Counter state={headline.length > limits.headlineMaxChars ? 'over' : 'ok'}>
          {headline.length} / {limits.headlineMaxChars}
        </Counter>
      }
    >
      {(f) => (
        <input
          {...f}
          className="input"
          lang="en"
          disabled={fieldsLocked}
          value={headline}
          maxLength={limits.headlineMaxChars}
          onChange={(e) => {
            setHeadline(e.target.value);
            scheduleSave();
          }}
        />
      )}
    </Field>
  );

  const englishSummary = (
    <Field
      label="English summary"
      counter={
        <Counter state={summary === '' ? 'ok' : state}>
          {count} / {band.min}–{band.max} {limits.limitType}
        </Counter>
      }
    >
      {(f) => (
        <textarea
          {...f}
          className="textarea textarea-prose"
          lang="en"
          disabled={fieldsLocked}
          value={summary}
          rows={7}
          onChange={(e) => {
            setSummary(e.target.value);
            scheduleSave();
          }}
        />
      )}
    </Field>
  );

  /* What the editor needs to do next, in the order it matters. */
  const controls = (
    <div className="english-controls">
      {error !== null && <Banner tone="error">{error}</Banner>}

      {pending && (
        <p className="summary-draft-status" aria-live="polite">
          <Spinner /> {hasEnglish ? 'Translating the changed Nepali…' : 'Translating your Nepali into English…'}
        </p>
      )}
      {!pending && !nepaliReady && !hasEnglish && status !== 'approved' && (
        <p className="field-note">
          The English is drafted by itself once the Nepali headline and summary are written.
        </p>
      )}
      {draft?.status === 'failed' && !pending && (
        <Banner tone="info" live={false}>
          <strong>No English was drafted.</strong> {draft.error}
        </Banner>
      )}
      {/* Not for the AI's own untouched English: that is redrafted by itself
          once the Nepali is saved, so a warning would only flash while typing. */}
      {stale && !pending && status !== 'approved' && !untouched && (
        <Banner tone="warn" live={false}>
          <strong>The Nepali has changed</strong> since this English was written. Read it against the
          Nepali again, or press Regenerate.
        </Banner>
      )}
      {inBoxes && status !== 'approved' && !pending && (
        <Banner tone="info" live={false}>
          <strong>AI translation.</strong> Check it against the Nepali — every name, number and date,
          and that nothing is left out — before you press English checked.
        </Banner>
      )}
      {englishLive && (
        <p className="field-note">
          {liveFields !== undefined
            ? 'English readers see this story in English. Correct the English beside the Nepali, under the same reason.'
            : 'English readers see this now. It is corrected on the edit screen, with a reason.'}
        </p>
      )}

      {offer && (
        <div className="summary-draft-card">
          <p className="summary-draft-label">Suggested English</p>
          <p className="summary-draft-text">
            <strong>{draft.headline}</strong>
            <br />
            {draft.summary}
          </p>
          <div className="actions actions-plain">
            <Button size="sm" variant="primary" icon="check" disabled={fieldsLocked} onClick={() => adoptDraft(draft)}>
              Use this
            </Button>
            <Button size="sm" onClick={() => setDismissedFor(draft.requestedAt)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}

      {confirming === null && (
        <div className="actions actions-plain">
          {status !== 'approved' && (
            <Button
              variant="primary"
              size="sm"
              icon="check"
              busy={busy}
              disabled={disabled || busy || blockers.length > 0 || pending}
              onClick={() => (live ? setConfirming('approve') : void approve())}
            >
              English checked
            </Button>
          )}
          {status !== 'approved' && nepaliReady && (hasEnglish || draft?.status === 'failed') && (
            <Button size="sm" icon="refresh" disabled={disabled || busy || pending} onClick={() => void requestDraft()}>
              Regenerate
            </Button>
          )}
          {status === 'approved' && (
            <Button
              size="sm"
              icon="x"
              disabled={disabled || busy}
              onClick={() => (englishLive ? setConfirming('unapprove') : void unapprove())}
            >
              {englishLive ? 'Take the English back' : 'Not checked after all'}
            </Button>
          )}
        </div>
      )}

      {confirming === null && status !== 'approved' && hasEnglish && blockers.length > 0 && !pending && (
        <p className="field-note">{blockers[0]}</p>
      )}
      <p className="field-note">
        English readers see this only after it is checked and <strong>English checked</strong> is
        pressed.
      </p>

      {confirming === 'approve' && (
        <div className="confirm-strip" role="alert">
          <p>
            <strong>Show this to English readers?</strong> The story is live, so they see it in
            English at once.
          </p>
          <Button variant="primary" size="sm" icon="check" busy={busy} onClick={() => void approve()}>
            Yes, it is checked
          </Button>
          <Button size="sm" disabled={busy} onClick={() => setConfirming(null)}>
            Not yet
          </Button>
        </div>
      )}

      {confirming === 'unapprove' && (
        <div className="confirm-strip" role="alert">
          <p>
            <strong>Take the English back?</strong> English readers stop seeing this story; the
            Nepali stays live. Say why — it is kept in the audit trail.
          </p>
          <input
            className="input"
            aria-label="Reason for taking the English back"
            maxLength={300}
            placeholder="The English got the number of injured wrong"
            value={reason}
            disabled={busy}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            variant="danger"
            size="sm"
            icon="x"
            busy={busy}
            disabled={reason.trim().length < REASON_MIN}
            onClick={() => void unapprove()}
          >
            Take it back
          </Button>
          <Button size="sm" disabled={busy} onClick={() => setConfirming(null)}>
            Keep it
          </Button>
        </div>
      )}
    </div>
  );

  const englishHead = (
    <div className="bilingual-head">
      <span className="bilingual-head-label" lang="en">
        English
      </span>
      {badge}
      {saveHint}
    </div>
  );

  if (left !== undefined) {
    return (
      <div className="bilingual-editor">
        <Bilingual
          left={
            <div className="bilingual-head">
              <span className="bilingual-head-label" lang="ne">
                नेपाली
              </span>
            </div>
          }
          right={englishHead}
        />
        <Bilingual left={left.headline} right={elsewhere ? liveFields.headline : englishHeadline} />
        {between}
        <Bilingual fill left={left.summary} right={elsewhere ? liveFields.summary : englishSummary} />
        <Bilingual left={left.below ?? null} right={controls} />
      </div>
    );
  }

  return (
    <section className="english-version" aria-label="English version">
      {englishHead}
      {elsewhere ? liveFields.headline : englishHeadline}
      {elsewhere ? liveFields.summary : englishSummary}
      {controls}
    </section>
  );
}
