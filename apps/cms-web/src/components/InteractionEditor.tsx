import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  problemsOf,
  type FieldProblem,
  type InteractionInputData,
  type InteractionRow,
  type InteractionType,
  type NewStoryOptions,
  type OptionImageData,
  type SponsorLogoData,
} from '../api';
import { useAsyncAction } from '../hooks/useAsyncAction';
import { useResource } from '../hooks/useResource';
import { crumbs } from '../lib/crumbs';
import { countOf, dateTime } from '../lib/format';
import { INTERACTION_LIMITS, interactionProblems, optionRange } from '../lib/interactions';
import { mediaUrl } from '../lib/media';
import { Routes, type InteractionKind } from '../nav';
import { navigate } from '../useRoute';
import {
  Badge,
  Banner,
  Breadcrumbs,
  Button,
  Counter,
  Field,
  Fieldset,
  Icon,
  Panel,
  Segmented,
  Skeleton,
  ToggleGroup,
} from '../ui';
import { KIND_WORDS, PhonePreview, RatingResults, TYPE_LABEL, VoteResults } from './Interactions';

/** The list with two entries swapped — for moving a candidate up or down. */
function swap<T>(list: readonly T[], a: number, b: number): T[] {
  const next = [...list];
  [next[a], next[b]] = [next[b]!, next[a]!];
  return next;
}

/**
 * Making and running one Interaction — a vote on the Voting screen, a rating
 * on the Rating screen, each its own kind from the start.
 *
 * A draft is the whole form: rating or vote, the question, its options or
 * candidates with their photos, the dates, a sponsor if one paid — with the
 * card as a reader will see
 * it alongside, redrawn as the editor types. Each problem is shown on its own
 * field (lib/interactions, the same rules the server enforces), but only once
 * the field has been touched or Save pressed: a new form covered in red before
 * anyone has typed is a form that shouts.
 *
 * Once published, the options are locked — readers answered what they saw.
 * What is left is the card with its results, the closing date, and Close now.
 */

interface OptionDraft {
  /** React's key: stable while the editor types, unlike the name. */
  key: string;
  id?: string;
  name: string;
  detail: string;
  image: OptionImageData | null;
  /** The credit typed before the photo is chosen; the upload needs it. */
  credit: string;
}

interface Draft {
  type: InteractionType;
  language: 'ne' | 'en';
  /** Sections besides the top feed; none is the top feed only. */
  categorySlugs: string[];
  title: string;
  options: OptionDraft[];
  /** datetime-local values, '' for "when published" and "never". */
  opensAt: string;
  closesAt: string;
  /** Kept while unticked, so ticking it again brings the sponsor back. */
  sponsored: boolean;
  sponsorName: string;
  sponsorUrl: string;
  sponsorLogo: SponsorLogoData | null;
}

const count = (n: number, max: number) => (
  <Counter state={n > max ? 'over' : 'ok'}>
    {n} / {max}
  </Counter>
);
let keySeq = 0;
const newKey = () => `o${++keySeq}`;

const blankOption = (): OptionDraft => ({ key: newKey(), name: '', detail: '', image: null, credit: '' });

/** yyyy-mm-ddThh:mm in the browser's own time, as datetime-local wants. */
function toLocal(iso: string | null): string {
  if (iso === null) return '';
  const d = new Date(iso);
  const p = (n: number) => `${n}`.padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocal = (v: string): string | null => (v === '' ? null : new Date(v).toISOString());

/** A week from now, at the end of that evening: a sensible default for a vote. */
function aWeekOn(): string {
  const d = new Date(Date.now() + 7 * 86_400_000);
  d.setHours(20, 0, 0, 0);
  return toLocal(d.toISOString());
}

/** A vote closes a week on by default; a rating stays open until an editor closes it. */
function blankDraft(kind: InteractionKind): Draft {
  return {
    type: kind,
    language: 'ne',
    categorySlugs: [],
    title: '',
    options: [blankOption(), blankOption()],
    opensAt: '',
    closesAt: kind === 'vote' ? aWeekOn() : '',
    sponsored: false,
    sponsorName: '',
    sponsorUrl: '',
    sponsorLogo: null,
  };
}

function draftFrom(row: InteractionRow): Draft {
  return {
    type: row.type,
    language: row.language,
    categorySlugs: row.categorySlugs,
    title: row.title,
    options: row.options.map((o) => ({
      key: newKey(),
      id: o.id,
      name: o.name,
      detail: o.detail ?? '',
      image: o.image,
      credit: o.image?.credit ?? '',
    })),
    opensAt: row.status === 'draft' ? toLocal(row.opensAt) : toLocal(row.opensAt),
    closesAt: toLocal(row.closesAt),
    sponsored: row.sponsor !== null,
    sponsorName: row.sponsor?.name ?? '',
    sponsorUrl: row.sponsor?.url ?? '',
    sponsorLogo: row.sponsor?.logo ?? null,
  };
}

function toInput(d: Draft): InteractionInputData {
  return {
    type: d.type,
    language: d.language,
    categorySlugs: d.categorySlugs,
    title: d.title,
    options: d.options.map((o) => ({
      ...(o.id !== undefined ? { id: o.id } : {}),
      name: o.name,
      detail: o.detail.trim() === '' ? null : o.detail,
      image: o.image,
    })),
    opensAt: fromLocal(d.opensAt),
    closesAt: fromLocal(d.closesAt),
    sponsor: d.sponsored
      ? { name: d.sponsorName, url: d.sponsorUrl.trim() === '' ? null : d.sponsorUrl.trim(), logo: d.sponsorLogo }
      : null,
  };
}

/* ─────────────────────────────────────────────────────────── one option */

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * One candidate or option as a compact card: its square photo on the left —
 * click or drop to add or replace it, the credit beneath — and its name and
 * detail on the right, with up, down and remove.
 */
function OptionEditor({
  index,
  type,
  o,
  disabled,
  problem,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown,
  onTouch,
}: {
  index: number;
  type: InteractionType;
  o: OptionDraft;
  disabled: boolean;
  problem: (field: string) => string | null;
  onChange: (next: OptionDraft) => void;
  onRemove: (() => void) | null;
  onMoveUp: (() => void) | null;
  onMoveDown: (() => void) | null;
  onTouch: (field: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const noun = type === 'vote' ? 'candidate' : 'option';
  const Noun = type === 'vote' ? 'Candidate' : 'Option';
  const nameProblem = problem(`options.${index}.name`);
  const detailProblem = problem(`options.${index}.detail`);
  const imageProblem = problem(`options.${index}.image`);
  const src = mediaUrl(o.image?.urls.md ?? o.image?.urls.sm ?? null);
  const photoNote = uploadError ?? imageProblem;

  const onFile = async (file: File) => {
    if (!PHOTO_TYPES.includes(file.type)) {
      setUploadError('Use a JPEG, PNG or WebP photo.');
      return;
    }
    const credit = o.credit.trim();
    if (credit.length < INTERACTION_LIMITS.credit.min) {
      setUploadError('Write the photo credit first — who took it, or whose it is.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setUploadError('That file is over 15 MB. Use a smaller copy of the photo.');
      return;
    }
    setBusy(true);
    setUploadError(null);
    try {
      const { image } = await api.uploadOptionImage(file, credit);
      onChange({ ...o, image });
      onTouch(`options.${index}.image`);
    } catch (e) {
      setUploadError(e instanceof ApiError ? e.message : 'The upload failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ix-opt">
      <div className="ix-opt-photo-col">
        <button
          type="button"
          className={`ix-opt-photo${dragging ? ' ix-opt-photo-drop' : ''}${photoNote !== null ? ' ix-opt-photo-bad' : ''}`}
          disabled={disabled || busy}
          onClick={() => fileInput.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const file = e.dataTransfer.files[0];
            if (file) void onFile(file);
          }}
          aria-label={src !== null ? `Replace the photo of ${noun} ${index + 1}` : `Add a photo for ${noun} ${index + 1}`}
        >
          {busy ? (
            <span className="spinner" aria-hidden="true" />
          ) : src !== null ? (
            <img src={src} alt="" />
          ) : (
            <span className="ix-opt-photo-empty">
              <Icon name="image" />
              Add photo
            </span>
          )}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept={PHOTO_TYPES.join(',')}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void onFile(file);
          }}
        />
        {o.image !== null ? (
          <span className="ix-opt-credit">
            Photo: {o.image.credit}{' '}
            <button
              type="button"
              className="ix-link"
              disabled={disabled || busy}
              onClick={() => onChange({ ...o, image: null })}
            >
              Remove
            </button>
          </span>
        ) : (
          <Field label="Credit">
            {(f) => (
              <input
                {...f}
                className="input"
                disabled={disabled || busy}
                maxLength={INTERACTION_LIMITS.credit.max}
                aria-label={`Photo credit for ${noun} ${index + 1}`}
                value={o.credit}
                onChange={(e) => onChange({ ...o, credit: e.target.value })}
              />
            )}
          </Field>
        )}
      </div>

      <div className="ix-opt-fields">
        <div className="ix-opt-head">
          <span className="field-heading">
            {Noun} {index + 1}
          </span>
          <span className="ix-opt-tools">
            <Button
              size="sm"
              variant="ghost"
              icon="chevronDown"
              className="ix-up"
              aria-label="Move up"
              title="Move up"
              disabled={disabled || onMoveUp === null}
              onClick={onMoveUp ?? undefined}
            />
            <Button
              size="sm"
              variant="ghost"
              icon="chevronDown"
              aria-label="Move down"
              title="Move down"
              disabled={disabled || onMoveDown === null}
              onClick={onMoveDown ?? undefined}
            />
            {onRemove !== null && (
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                aria-label={`Remove ${noun} ${index + 1}`}
                title="Remove"
                disabled={disabled}
                onClick={onRemove}
              />
            )}
          </span>
        </div>
        <div className="ix-opt-inputs">
          <Field
            label="Name"
            invalid={nameProblem !== null}
            note={nameProblem ?? undefined}
            noteTone={nameProblem !== null ? 'bad' : 'default'}
            counter={count(o.name.trim().length, INTERACTION_LIMITS.name.max)}
          >
            {(f) => (
              <input
                {...f}
                className="input"
                disabled={disabled}
                maxLength={INTERACTION_LIMITS.name.max + 20}
                value={o.name}
                onChange={(e) => onChange({ ...o, name: e.target.value })}
                onBlur={() => onTouch(`options.${index}.name`)}
              />
            )}
          </Field>
          <Field
            label="Detail"
            optional="optional"
            invalid={detailProblem !== null}
            note={detailProblem ?? (type === 'vote' ? 'A party, a place, a role.' : 'Optional. A few words under the name.')}
            noteTone={detailProblem !== null ? 'bad' : 'default'}
          >
            {(f) => (
              <input
                {...f}
                className="input"
                disabled={disabled}
                maxLength={INTERACTION_LIMITS.detail.max + 20}
                value={o.detail}
                onChange={(e) => onChange({ ...o, detail: e.target.value })}
                onBlur={() => onTouch(`options.${index}.detail`)}
              />
            )}
          </Field>
        </div>
        {photoNote !== null && (
          <p className="field-note ix-bad" role="alert">
            {photoNote}
          </p>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────── the sponsor */

type SponsorFields = Pick<Draft, 'sponsored' | 'sponsorName' | 'sponsorUrl' | 'sponsorLogo'>;

/**
 * Who paid for it, if anyone: "Sponsored by" under the card's kicker, with
 * their logo and, when given, a link to their page. Off unless ticked — most
 * Interactions are the newsroom's own. The logo goes through the advertiser
 * route, squared and with no credit: the sponsor supplies it for this use.
 */
function SponsorEditor({
  d,
  disabled,
  problem,
  onChange,
  onTouch,
}: {
  d: SponsorFields;
  disabled: boolean;
  problem: (field: string) => string | null;
  onChange: (patch: Partial<SponsorFields>) => void;
  onTouch: (field: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const nameProblem = problem('sponsor.name');
  const urlProblem = problem('sponsor.url');
  const logo = mediaUrl(d.sponsorLogo?.urls.sm ?? d.sponsorLogo?.urls.md ?? null);
  const initial = Array.from(d.sponsorName.trim())[0]?.toLocaleUpperCase() ?? null;

  const onFile = async (file: File) => {
    if (!PHOTO_TYPES.includes(file.type)) {
      setUploadError('Use a JPEG, PNG or WebP logo.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setUploadError('That file is over 15 MB. Use a smaller copy of the logo.');
      return;
    }
    setBusy(true);
    setUploadError(null);
    try {
      const { image } = await api.uploadAdImage(file, 'logo');
      onChange({
        sponsorLogo: { blurHash: image.blurHash, width: image.width ?? 1, height: image.height ?? 1, urls: image.urls },
      });
    } catch (e) {
      setUploadError(e instanceof ApiError ? e.message : 'The upload failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <label className="check-row">
        <input
          type="checkbox"
          checked={d.sponsored}
          disabled={disabled}
          onChange={(e) => onChange({ sponsored: e.target.checked })}
        />
        Sponsored — the card says “Sponsored by” and who
      </label>
      {d.sponsored && (
        <div className="ix-sponsor">
          <div className="ix-sponsor-logo-col">
            <button
              type="button"
              className="ix-sponsor-logo"
              disabled={disabled || busy}
              onClick={() => fileInput.current?.click()}
              aria-label={logo !== null ? 'Replace the sponsor’s logo' : 'Add the sponsor’s logo'}
            >
              {busy ? (
                <span className="spinner" aria-hidden="true" />
              ) : logo !== null ? (
                <img src={logo} alt="" />
              ) : initial !== null ? (
                <span className="ix-sponsor-initial">{initial}</span>
              ) : (
                <Icon name="image" />
              )}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept={PHOTO_TYPES.join(',')}
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void onFile(file);
              }}
            />
            {d.sponsorLogo !== null ? (
              <button
                type="button"
                className="ix-link ix-sponsor-logo-note"
                disabled={disabled || busy}
                onClick={() => onChange({ sponsorLogo: null })}
              >
                Remove logo
              </button>
            ) : (
              <span className="ix-sponsor-logo-note">{busy ? 'Uploading…' : 'Logo, optional'}</span>
            )}
          </div>
          <div className="ix-sponsor-fields">
            <Field
              label="Sponsor"
              invalid={nameProblem !== null}
              note={nameProblem ?? 'Their real name, as readers know it. Readers are owed who paid.'}
              noteTone={nameProblem !== null ? 'bad' : 'default'}
              counter={count(d.sponsorName.trim().length, INTERACTION_LIMITS.sponsor.max)}
            >
              {(f) => (
                <input
                  {...f}
                  className="input"
                  disabled={disabled}
                  maxLength={INTERACTION_LIMITS.sponsor.max + 20}
                  value={d.sponsorName}
                  onChange={(e) => onChange({ sponsorName: e.target.value })}
                  onBlur={() => onTouch('sponsor.name')}
                />
              )}
            </Field>
            <Field
              label="Website"
              optional="optional"
              invalid={urlProblem !== null}
              note={urlProblem ?? 'A reader who taps the label opens it. https:// only.'}
              noteTone={urlProblem !== null ? 'bad' : 'default'}
            >
              {(f) => (
                <input
                  {...f}
                  className="input"
                  type="url"
                  inputMode="url"
                  disabled={disabled}
                  value={d.sponsorUrl}
                  onChange={(e) => onChange({ sponsorUrl: e.target.value })}
                  onBlur={() => onTouch('sponsor.url')}
                />
              )}
            </Field>
          </div>
        </div>
      )}
      {uploadError !== null && (
        <p className="field-note ix-bad" role="alert">
          {uploadError}
        </p>
      )}
    </>
  );
}

/* ─────────────────────────────────────────────────────────── the screen */

export function InteractionEditor({ id, kind }: { id: string | null; kind: InteractionKind }) {
  const detail = useResource<{ interaction: InteractionRow } | null>(
    async (signal) => (id === null ? null : api.interaction(id, signal)),
    `interaction:${id ?? 'new'}`,
    'Could not open this Interaction.',
  );
  const options = useResource<NewStoryOptions>(
    (signal) => api.options(signal),
    'options',
    'Could not load the sections.',
  );

  const action = useAsyncAction('Could not save the Interaction.');
  const [d, setD] = useState<Draft>(() => blankDraft(kind));
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [serverProblems, setServerProblems] = useState<FieldProblem[]>([]);
  const [confirming, setConfirming] = useState<'publish' | 'close' | 'delete' | null>(null);
  const [closesAtLive, setClosesAtLive] = useState('');

  const seededFrom = useRef<string | null>(null);
  useEffect(() => {
    const row = detail.data?.interaction;
    if (!row) return;
    const stamp = JSON.stringify(row);
    if (seededFrom.current === stamp) return;
    seededFrom.current = stamp;
    setD(draftFrom(row));
    setClosesAtLive(toLocal(row.closesAt));
  }, [detail.data]);

  /* A link from before Voting and Rating were apart lands on Voting: once the
     Interaction is loaded, its own kind's address replaces it. */
  const loadedType = detail.data?.interaction.type;
  useEffect(() => {
    if (id !== null && loadedType !== undefined && loadedType !== kind) {
      navigate(Routes.interaction(id, loadedType), { replace: true });
    }
  }, [id, kind, loadedType]);

  const touch = (field: string) => setTouched((t) => (t.has(field) ? t : new Set(t).add(field)));
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setD((prev) => ({ ...prev, [key]: value }));
    setServerProblems([]);
  };

  const problems = useMemo(
    () =>
      interactionProblems({
        type: d.type,
        title: d.title,
        options: d.options.map((o) => ({
          name: o.name,
          detail: o.detail.trim() === '' ? null : o.detail,
          image: o.image,
        })),
        opensAt: fromLocal(d.opensAt),
        closesAt: fromLocal(d.closesAt),
        sponsor: d.sponsored ? { name: d.sponsorName, url: d.sponsorUrl.trim() || null } : null,
      }),
    [d],
  );

  const problemFor = (field: string): string | null => {
    const server = serverProblems.find((p) => p.field === field);
    if (server) return server.message;
    if (!showAll && !touched.has(field)) return null;
    return problems.find((p) => p.field === field)?.message ?? null;
  };

  const row = detail.data?.interaction ?? null;
  const isDraft = row === null || row.status === 'draft';
  /* A vote with any photo is a vote of photos: a 2×2 grid, so four. */
  const photoVote = d.type === 'vote' && d.options.some((o) => o.image !== null);
  const range = optionRange(d.type, photoVote);
  const noun = d.type === 'vote' ? 'candidate' : 'option';
  const categories = options.data?.categories ?? [];

  if (id !== null && detail.error !== null && detail.data === null) {
    return (
      <div className="page">
        <Banner tone="error">{detail.error}</Banner>
        <div className="actions actions-plain">
          <Button icon="arrowLeft" onClick={() => navigate(Routes.interactions({ kind }))}>
            Back to {KIND_WORDS[kind].screen}
          </Button>
        </div>
      </div>
    );
  }
  if (id !== null && (detail.loading || detail.data === null)) {
    return (
      <div className="page" aria-busy="true">
        <div className="detail-bar">
          <Skeleton height={16} width={240} />
        </div>
        <div className="panel">
          <div className="panel-body">
            <Skeleton height={40} />
            <Skeleton height={140} style={{ marginTop: 20 }} />
          </div>
        </div>
      </div>
    );
  }

  /** Save the draft. Resolves to its id, or null when it was refused. */
  const save = async (): Promise<string | null> => {
    setShowAll(true);
    if (problems.length > 0) {
      action.setError(`Fix ${problems.length === 1 ? 'the problem' : `the ${problems.length} problems`} marked below first.`);
      return null;
    }
    let savedId: string | null = null;
    const ok = await action.run(async () => {
      try {
        const r = id === null ? await api.createInteraction(toInput(d)) : await api.editInteraction(id, toInput(d));
        savedId = r.interaction.id;
      } catch (e) {
        setServerProblems(problemsOf(e));
        throw e;
      }
    }, 'Saved.');
    if (ok && id === null && savedId !== null) navigate(Routes.interaction(savedId, d.type), { replace: true });
    else if (ok) detail.reload();
    return ok ? savedId : null;
  };

  const publish = async () => {
    setConfirming(null);
    const savedId = await save();
    if (savedId === null) return;
    const ok = await action.run(() => api.publishInteraction(savedId), 'Published. It is now in the app’s feed.');
    if (ok) {
      if (id === null) navigate(Routes.interaction(savedId, d.type), { replace: true });
      else detail.reload();
    }
  };

  const closeNow = async () => {
    if (id === null) return;
    setConfirming(null);
    if (await action.run(() => api.closeInteraction(id), 'Closed. Its results are final.')) detail.reload();
  };

  const remove = async () => {
    if (id === null) return;
    setConfirming(null);
    if (await action.run(() => api.deleteInteraction(id))) navigate(Routes.interactions({ kind: d.type, tab: 'drafts' }));
  };

  const moveClosing = async () => {
    if (id === null) return;
    const ok = await action.run(
      () => api.editInteraction(id, { closesAt: fromLocal(closesAtLive) }),
      'Closing date changed.',
    );
    if (ok) detail.reload();
  };

  const words = KIND_WORDS[row?.type ?? kind];
  const title = id === null ? words.make : row?.title || TYPE_LABEL[row?.type ?? kind];
  const titleProblem = problemFor('title');
  const closesProblem = problemFor('closesAt');
  const opensProblem = problemFor('opensAt');
  const optionsProblem = problemFor('options');

  return (
    <div className="page">
      <h1 className="sr-only">{title}</h1>
      <div className="detail-bar">
        <Breadcrumbs
          items={crumbs(
            { label: words.screen, route: Routes.interactions({ kind: row?.type ?? kind }) },
            { label: title },
          )}
        />
        <div className="detail-bar-actions">
          {isDraft ? (
            <>
              {id !== null && (
                <Button size="sm" icon="trash" disabled={action.busy} onClick={() => setConfirming('delete')}>
                  Delete
                </Button>
              )}
              <Button disabled={action.busy} onClick={() => void save()}>
                Save draft
              </Button>
              <Button variant="primary" icon="send" disabled={action.busy} onClick={() => setConfirming('publish')}>
                Publish
              </Button>
            </>
          ) : (
            row?.phase !== 'closed' && (
              <Button icon="ban" disabled={action.busy} onClick={() => setConfirming('close')}>
                Close now
              </Button>
            )
          )}
        </div>
      </div>

      {action.error !== null && <Banner tone="error">{action.error}</Banner>}
      {action.notice !== null && (
        <Banner tone="ok" onDismiss={action.clear}>
          {action.notice}
        </Banner>
      )}

      {confirming !== null && (
        <div className="confirm-strip" role="alert">
          <p>
            {confirming === 'publish'
              ? `Publish it to the app? Once readers can answer, its ${noun}s, names and photos${d.sponsored ? ', and its sponsor,' : ''} cannot change.`
              : confirming === 'close'
                ? 'Close it now? Readers can no longer answer, and the results become final.'
                : 'Delete this draft? This cannot be undone.'}
          </p>
          <div className="actions actions-plain">
            <Button
              variant={confirming === 'delete' ? 'danger' : 'primary'}
              disabled={action.busy}
              onClick={() => void (confirming === 'publish' ? publish() : confirming === 'close' ? closeNow() : remove())}
            >
              {confirming === 'publish' ? 'Publish now' : confirming === 'close' ? 'Close now' : 'Delete'}
            </Button>
            <Button disabled={action.busy} onClick={() => setConfirming(null)}>
              Not yet
            </Button>
          </div>
        </div>
      )}

      <div className="grid">
        <div className="col-7">
          {isDraft ? (
            <>
            <Panel title="1 · Question">
              <div className="grid">
                <div className="col-12">
                  <Fieldset legend="Readers">
                    {(g) => (
                      <Segmented
                        {...g}
                        aria-label="Language"
                        value={d.language}
                        onChange={(v) => set('language', v)}
                        options={[
                          { value: 'ne', label: 'नेपाली', lang: 'ne' },
                          { value: 'en', label: 'English', lang: 'en' },
                        ]}
                      />
                    )}
                  </Fieldset>
                </div>

                <div className="col-12">
                  <Field
                    label="Question"
                    invalid={titleProblem !== null}
                    note={
                      titleProblem ??
                      (d.type === 'vote' ? 'What readers are choosing between.' : 'For example, “How was the service at the new bus park?”')
                    }
                    noteTone={titleProblem !== null ? 'bad' : 'default'}
                    counter={count(d.title.trim().length, INTERACTION_LIMITS.title.max)}
                  >
                    {(f) => (
                      <input
                        {...f}
                        className="input"
                        lang={d.language}
                        maxLength={INTERACTION_LIMITS.title.max + 40}
                        value={d.title}
                        onChange={(e) => set('title', e.target.value)}
                        onBlur={() => touch('title')}
                      />
                    )}
                  </Field>
                </div>

                <div className="col-12">
                  <Fieldset
                    legend="Sections"
                    note={
                      d.categorySlugs.length === 0
                        ? 'None picked: the top feed only. It is always in the top feed too.'
                        : 'Shown in each section picked, and in the top feed.'
                    }
                  >
                    {(g) => (
                      <ToggleGroup
                        {...g}
                        aria-label="Sections"
                        value={d.categorySlugs}
                        onChange={(v) => set('categorySlugs', v)}
                        options={categories
                          .filter((c) => c.slug !== 'top')
                          .map((c) => ({ value: c.slug, label: d.language === 'ne' ? c.label.ne : c.label.en }))}
                      />
                    )}
                  </Fieldset>
                </div>

                <div className="col-6">
                  <Field
                    label="Opens"
                    optional="optional"
                    invalid={opensProblem !== null}
                    note={opensProblem ?? 'Empty: as soon as it is published.'}
                    noteTone={opensProblem !== null ? 'bad' : 'default'}
                  >
                    {(f) => (
                      <input
                        {...f}
                        className="input"
                        type="datetime-local"
                        value={d.opensAt}
                        onChange={(e) => set('opensAt', e.target.value)}
                        onBlur={() => touch('opensAt')}
                      />
                    )}
                  </Field>
                </div>
                <div className="col-6">
                  <Field
                    label="Closes"
                    optional={d.type === 'rating' ? 'optional' : undefined}
                    invalid={closesProblem !== null}
                    note={closesProblem ?? (d.type === 'rating' ? 'Empty: open until you close it.' : undefined)}
                    noteTone={closesProblem !== null ? 'bad' : 'default'}
                  >
                    {(f) => (
                      <input
                        {...f}
                        className="input"
                        type="datetime-local"
                        min={d.opensAt || undefined}
                        value={d.closesAt}
                        onChange={(e) => set('closesAt', e.target.value)}
                        onBlur={() => touch('closesAt')}
                      />
                    )}
                  </Field>
                </div>
              </div>

              {d.type === 'vote' && (
                <Banner tone="info" live={false}>
                  A vote about candidates in an election can be restricted during an election period. Check the
                  Election Commission’s code of conduct before publishing one.
                </Banner>
              )}
            </Panel>
            </>
          ) : (
            row !== null && (
              <Panel title="Running">
                <p className="meta-line">
                  <Badge tone={row.phase === 'open' ? 'ok' : row.phase === 'scheduled' ? 'accent' : 'neutral'}>
                    {row.phase === 'open' ? 'Open' : row.phase === 'scheduled' ? 'Opens later' : 'Closed'}
                  </Badge>
                  <span>{TYPE_LABEL[row.type]}</span>
                  {row.opensAt !== null && <span>Opened {dateTime(row.opensAt)}</span>}
                  {row.closedAt !== null && <span>Closed {dateTime(row.closedAt)}</span>}
                </p>
                <p className="field-note ix-locked-note">
                  Readers have answered what they saw, so its {noun}s
                  {row.options.some((o) => o.image !== null) ? ' and their photos are' : ' are'} locked.
                </p>
                {row.sponsor !== null && (
                  <p className="meta-line">
                    <span>
                      Sponsored by <strong>{row.sponsor.name}</strong>
                    </span>
                    {row.sponsor.url !== null && (
                      <a href={row.sponsor.url} target="_blank" rel="noreferrer">
                        {row.sponsor.url}
                      </a>
                    )}
                  </p>
                )}
                {row.phase !== 'closed' && (
                  <div className="grid">
                    <div className="col-6">
                      <Field
                        label="Closes"
                        optional={row.type === 'rating' ? 'optional' : undefined}
                        note={row.type === 'rating' ? 'Empty: open until you close it.' : undefined}
                      >
                        {(f) => (
                          <input
                            {...f}
                            className="input"
                            type="datetime-local"
                            value={closesAtLive}
                            onChange={(e) => setClosesAtLive(e.target.value)}
                          />
                        )}
                      </Field>
                    </div>
                    <div className="col-6">
                      <div className="actions actions-plain">
                        <Button
                          disabled={action.busy || closesAtLive === toLocal(row.closesAt)}
                          onClick={() => void moveClosing()}
                        >
                          Change closing date
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </Panel>
            )
          )}

          {!isDraft && row !== null && (
            <Panel
              title="Results"
              note={`${
                row.results.type === 'vote'
                  ? countOf(row.results.total, 'vote')
                  : `${countOf(row.results.respondents, 'person', 'people')} rated`
              }${row.results.today > 0 ? ` · ${row.results.today.toLocaleString()} today` : ''}`}
            >
              {row.type === 'vote' ? (
                <VoteResults options={row.options} results={row.results} />
              ) : (
                <RatingResults options={row.options} results={row.results} detailed />
              )}
            </Panel>
          )}

          {isDraft && (
            <Panel
              title={`2 · ${d.type === 'vote' ? 'Candidates' : 'Options'}`}
              note={`${d.options.length} of ${range.max}${d.type === 'vote' ? (photoVote ? ' · photos on all' : ' · names only, or add photos to all') : ' · photos optional'}`}
            >
              {optionsProblem !== null && <Banner tone="error">{optionsProblem}</Banner>}
              {d.options.map((o, i) => (
                <OptionEditor
                  key={o.key}
                  index={i}
                  type={d.type}
                  o={o}
                  disabled={action.busy}
                  problem={problemFor}
                  onTouch={touch}
                  onChange={(next) => set('options', d.options.map((x) => (x.key === o.key ? next : x)))}
                  onRemove={
                    d.options.length > range.min
                      ? () => set('options', d.options.filter((x) => x.key !== o.key))
                      : null
                  }
                  onMoveUp={i > 0 ? () => set('options', swap(d.options, i, i - 1)) : null}
                  onMoveDown={i < d.options.length - 1 ? () => set('options', swap(d.options, i, i + 1)) : null}
                />
              ))}
              {d.options.length < range.max && (
                <button
                  type="button"
                  className="ix-opt-add"
                  disabled={action.busy}
                  onClick={() => set('options', [...d.options, blankOption()])}
                >
                  <Icon name="plus" />
                  Add a {noun}
                </button>
              )}
            </Panel>
          )}

          {isDraft && (
            <Panel title="3 · Sponsor" note="Optional">
              <SponsorEditor
                d={d}
                disabled={action.busy}
                problem={problemFor}
                onTouch={touch}
                onChange={(patch) => {
                  setD((prev) => ({ ...prev, ...patch }));
                  setServerProblems([]);
                }}
              />
            </Panel>
          )}
        </div>

        <div className="col-5 ix-side">
          <div className="ix-sticky">
            <Panel title="How readers see it">
              <PhonePreview
                type={isDraft ? d.type : row!.type}
                language={isDraft ? d.language : row!.language}
                title={isDraft ? d.title : row!.title}
                options={
                  isDraft
                    ? d.options.map((o) => ({ name: o.name, detail: o.detail.trim() || null, image: o.image }))
                    : row!.options
                }
                results={isDraft || row!.type === 'vote' ? null : row!.results}
                sponsor={
                  isDraft
                    ? d.sponsored
                      ? { name: d.sponsorName, url: d.sponsorUrl.trim() || null, logo: d.sponsorLogo }
                      : null
                    : row!.sponsor
                }
              />
            </Panel>
          </div>
        </div>
      </div>
    </div>
  );
}
