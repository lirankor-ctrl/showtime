import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useApp, type NewEventInput } from "../store/AppStore";
import { CATEGORIES } from "../utils/categories";
import { todayStr } from "../utils/dates";
import RatingStars from "../components/RatingStars";
import PhotoGallery from "../components/PhotoGallery";
import PosterField from "../components/PosterField";
import PosterDraftField from "../components/PosterDraftField";
import TimeSelect from "../components/TimeSelect";
import FieldNote from "../components/import/FieldNote";
import PerformancePicker from "../components/import/PerformancePicker";
import ImportPosterField, { type PosterChoice } from "../components/import/ImportPosterField";
import DuplicateWarning from "../components/import/DuplicateWarning";
import { applyPerformance, overallMessage, type FieldKey, type ImportDraft } from "../smartImport/draft";
import { findPossibleDuplicates } from "../smartImport/duplicates";
import { savePosterForEvent } from "../smartImport/posterSave";
import type { Performance } from "../../supabase/functions/_shared/smart-import/types";
import type { CategoryId, ShowEvent } from "../types";

const empty: NewEventInput = {
  title: "",
  category: "play",
  date: todayStr(),
  time: "",
  venue: "",
  city: "",
  seats: "",
  notes: "",
};

interface Props {
  /** Smart Import: pre-filled draft → this form becomes the review screen. */
  importDraft?: ImportDraft;
  onCancelImport?: () => void;
}

export default function EventForm({ importDraft, onCancelImport }: Props = {}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { events, subscriptions, saveEvent, setEventPoster } = useApp();
  const editing = Boolean(id) && !importDraft;
  const importing = Boolean(importDraft);

  const [form, setForm] = useState<NewEventInput>(importDraft?.form ?? empty);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // New events only: the poster picked before the event exists (uploaded after create).
  const [posterFile, setPosterFile] = useState<File | null>(null);
  const loadedRef = useRef(false);

  // Smart Import review state.
  const [touched, setTouched] = useState<Set<FieldKey>>(new Set());
  const [perf, setPerf] = useState<Performance | null>(null);
  const [posterChoice, setPosterChoice] = useState<PosterChoice | null>(
    importDraft?.posters[0] ? { kind: "remote", url: importDraft.posters[0].url } : null,
  );
  /** The user picked a poster themselves (never swapped automatically). */
  const [posterPicked, setPosterPicked] = useState(false);
  const [duplicates, setDuplicates] = useState<ShowEvent[] | null>(null);
  const dupConfirmedRef = useRef(false);

  // Load the existing event once it's available — but only once, so unsaved
  // edits aren't wiped when the store reloads (e.g. after a poster change).
  useEffect(() => {
    if (editing && id && !loadedRef.current) {
      const found = events.find((e) => e.id === id);
      if (found) {
        setForm({ ...found });
        loadedRef.current = true;
      }
    }
  }, [editing, id, events]);

  function set<K extends keyof NewEventInput>(key: K, value: NewEventInput[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    if (importing) setTouched((t) => new Set(t).add(key as FieldKey));
    setDuplicates(null);
  }

  /** Booking-only fields (seats, ticket count) come from pasted text or an e-ticket. */
  const fromBooking = importDraft?.origin === "text" || importDraft?.status.seats?.source === "ticket";

  /** Review-screen status line for a field (hidden once the user edits it). */
  function note(key: FieldKey) {
    if (!importDraft || touched.has(key)) return null;
    return (
      <FieldNote
        status={importDraft.status[key]}
        onPick={(v) => set(key as keyof NewEventInput, v as never)}
      />
    );
  }

  function choosePerformance(p: Performance) {
    setPerf(p);
    setForm((f) => applyPerformance(f, p));
    setTouched((t) => new Set([...t, "date", "time"] as FieldKey[]));
    setDuplicates(null);
  }

  // Memory fields appear for past dates or events already moved to the archive.
  const isPastEvent = (Boolean(form.date) && form.date < todayStr()) || Boolean(form.archived);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // guard against double-submit (e.g. Enter + click)
    if (!form.title.trim()) {
      setError("יש להזין שם לאירוע");
      return;
    }
    if (importing && !form.date) {
      setError(
        importDraft!.performances.length > 1 && !perf
          ? "יש לבחור את המועד שלכם מתוך רשימת המועדים"
          : "לא נמצא תאריך מדויק — יש להזין תאריך לאירוע",
      );
      return;
    }
    // Imported events: warn about a likely duplicate before writing anything.
    if (importing && !dupConfirmedRef.current) {
      const matches = findPossibleDuplicates(events, {
        title: form.title,
        date: form.date,
        time: form.time,
        venue: form.venue,
        ticketUrl: form.ticketUrl,
      });
      if (matches.length) {
        setDuplicates(matches);
        return;
      }
    }
    await save();
  }

  async function save() {
    // Normalize empty numeric/text fields so we don't store empty strings.
    const payload: NewEventInput = {
      ...form,
      title: form.title.trim(),
      time: form.time || undefined,
      ticketsCount: form.ticketsCount || undefined,
      ticketPrice: form.ticketPrice || undefined,
      subscriptionTicketsUsed: form.subscriptionId
        ? form.subscriptionTicketsUsed || 1
        : undefined,
      subscriptionId: form.subscriptionId || undefined,
    };
    setBusy(true);
    setError("");
    let savedId: string;
    try {
      savedId = await saveEvent(payload);
    } catch (err) {
      // Nothing was created — keep the form (and picked poster) for a retry.
      setError(err instanceof Error ? err.message : "שמירת האירוע נכשלה");
      // A retry re-runs the duplicate check, which also catches the rare case
      // where the insert reached the server but the response was lost.
      dupConfirmedRef.current = false;
      setBusy(false);
      return;
    }

    // The event exists now; a poster failure must not be reported as a
    // failed save (a retry would create a duplicate event). The chosen poster
    // is kept for retry on the event page (savePosterForEvent → pendingPoster).
    let state: { posterFailed: true } | { posterSubstituted: true } | undefined;
    const choice: PosterChoice | null = importing ? posterChoice : posterFile ? { kind: "file", file: posterFile } : null;
    if (!editing && choice) {
      const result = await savePosterForEvent(savedId, choice, {
        candidates: importing ? importDraft!.posters : [],
        // Only the default suggestion may be swapped for another suggestion.
        allowFallback: importing && !posterPicked,
        file: importing ? undefined : posterFile ?? undefined,
        setEventPoster,
      });
      if (!result.ok) {
        console.error(`[SHOW TIME] הכרזה לא נשמרה (${result.stage}): ${result.message}`);
        state = { posterFailed: true };
      } else if (result.fellBack) state = { posterSubstituted: true };
    }
    navigate(`/events/${savedId}`, { replace: importing, ...(state ? { state } : {}) });
  }

  const banner = importDraft ? overallMessage(importDraft) : null;
  const submitLabel = busy
    ? (importing ? posterChoice : posterFile) && !editing
      ? "שומר ומעלה כרזה…"
      : "שומר…"
    : importing
      ? "אישור ושמירת האירוע"
      : editing
        ? "שמירת שינויים"
        : "הוספת האירוע";

  return (
    <div className="page">
      <button className="back-link" onClick={() => (onCancelImport ? onCancelImport() : navigate(-1))}>
        → חזרה
      </button>
      <h1 style={{ marginBottom: 18 }}>
        {importing ? "בדיקה ואישור פרטי האירוע" : editing ? "עריכת אירוע" : "אירוע חדש"}
      </h1>

      {banner && <div className={banner.ok ? "import-banner ok" : "warn gold"}>{banner.text}</div>}
      {importDraft?.notes
        .filter((n) => n !== "נמצאו מספר מועדים לאירוע")
        .map((n) => (
          <div key={n} className="warn gold">
            {n}
          </div>
        ))}

      {error && <div className="warn">{error}</div>}

      <form onSubmit={onSubmit}>
        {importing && (
          <div className="field">
            <label>כרזת האירוע</label>
            <ImportPosterField
              candidates={importDraft!.posters}
              value={posterChoice}
              onChange={(v) => {
                setPosterChoice(v);
                setPosterPicked(true);
              }}
              onAutoReplace={setPosterChoice}
              disabled={busy}
            />
          </div>
        )}

        <div className="field">
          <label>שם האירוע *</label>
          <input
            value={form.title}
            onChange={(e) => set("title", e.target.value)}
            placeholder="לדוגמה: אנה קרנינה"
            autoFocus={!importing}
          />
          {note("title")}
        </div>

        <div className="field">
          <label>קטגוריה</label>
          <select
            value={form.category}
            onChange={(e) => set("category", e.target.value as CategoryId)}
          >
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.icon} {c.label}
              </option>
            ))}
          </select>
          {note("category")}
        </div>

        {!importing && (
          <div className="field">
            <label>תמונת כרזה לאירוע</label>
            {editing ? (
              <PosterField eventId={id!} />
            ) : (
              <PosterDraftField file={posterFile} onChange={setPosterFile} disabled={busy} />
            )}
          </div>
        )}

        {importing && importDraft!.performances.length > 1 && (
          <PerformancePicker
            performances={importDraft!.performances}
            selected={perf}
            onSelect={choosePerformance}
          />
        )}

        <div className="field-row">
          <div className="field">
            <label>תאריך</label>
            <input
              type="date"
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
            />
            {note("date")}
          </div>
          <div className="field">
            <label>שעה</label>
            <TimeSelect value={form.time ?? ""} onChange={(v) => set("time", v)} />
            {note("time")}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label>אולם / מקום</label>
            <input
              value={form.venue ?? ""}
              onChange={(e) => set("venue", e.target.value)}
              placeholder="תיאטרון הקאמרי"
            />
            {note("venue")}
          </div>
          <div className="field">
            <label>עיר</label>
            <input
              value={form.city ?? ""}
              onChange={(e) => set("city", e.target.value)}
              placeholder="תל אביב"
            />
            {note("city")}
          </div>
        </div>

        <div className="field">
          <label>פרטי מקומות ישיבה</label>
          <input
            value={form.seats ?? ""}
            onChange={(e) => set("seats", e.target.value)}
            placeholder="שורה 7, מקומות 12–13"
          />
          {fromBooking && note("seats")}
        </div>

        <div className="field-row">
          <div className="field">
            <label>מספר כרטיסים</label>
            <input
              type="number"
              min={0}
              value={form.ticketsCount ?? ""}
              onChange={(e) => set("ticketsCount", Number(e.target.value) || undefined)}
            />
            {fromBooking && note("ticketsCount")}
          </div>
          <div className="field">
            <label>מחיר כרטיס (₪)</label>
            <input
              type="number"
              min={0}
              step={importing ? "any" : undefined}
              value={form.ticketPrice ?? ""}
              onChange={(e) => set("ticketPrice", Number(e.target.value) || undefined)}
            />
            {note("ticketPrice")}
          </div>
        </div>

        <div className="field">
          <label>קישור לכרטיסים / אתר</label>
          <input
            type="url"
            value={form.ticketUrl ?? ""}
            onChange={(e) => set("ticketUrl", e.target.value)}
            placeholder="https://"
          />
          {note("ticketUrl")}
        </div>

        {subscriptions.length > 0 && (
          <div className="field-row">
            <div className="field">
              <label>מנוי בשימוש</label>
              <select
                value={form.subscriptionId ?? ""}
                onChange={(e) => set("subscriptionId", e.target.value || undefined)}
              >
                <option value="">ללא מנוי</option>
                {subscriptions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            {form.subscriptionId && (
              <div className="field">
                <label>כרטיסים מהמנוי</label>
                <input
                  type="number"
                  min={0}
                  value={form.subscriptionTicketsUsed ?? 1}
                  onChange={(e) =>
                    set("subscriptionTicketsUsed", Number(e.target.value) || 0)
                  }
                />
              </div>
            )}
          </div>
        )}

        <div className="field">
          <label>הערות לפני האירוע</label>
          <textarea
            value={form.notes ?? ""}
            onChange={(e) => set("notes", e.target.value)}
            placeholder="חניה, תזכורות, מי מגיע…"
          />
          {note("notes")}
        </div>

        {/* After-the-event memory fields, shown for past dates. */}
        {isPastEvent && (
          <div className="card" style={{ marginBottom: 14 }}>
            <h2 className="section-title" style={{ marginTop: 0 }}>
              📖 אחרי האירוע
            </h2>
            <div className="field">
              <label>דירוג</label>
              <RatingStars
                value={form.rating ?? 0}
                onChange={(v) => set("rating", v || undefined)}
                size="1.6rem"
              />
            </div>
            <div className="field">
              <label>סקירה / זיכרונות</label>
              <textarea
                value={form.review ?? ""}
                onChange={(e) => set("review", e.target.value)}
                placeholder="איך היה? מה הרגשתם?"
              />
            </div>
            {editing && (
              <div className="field">
                <label>תמונות</label>
                <PhotoGallery eventId={id!} />
              </div>
            )}
          </div>
        )}

        {duplicates && (
          <DuplicateWarning
            matches={duplicates}
            busy={busy}
            onCancel={() => setDuplicates(null)}
            onContinue={() => {
              dupConfirmedRef.current = true;
              setDuplicates(null);
              void save();
            }}
          />
        )}

        <div className="btn-row" style={{ marginTop: 8 }}>
          {importing && (
            <button type="button" className="btn ghost" onClick={onCancelImport} disabled={busy}>
              ביטול
            </button>
          )}
          <button
            type="submit"
            className="btn primary block"
            disabled={busy || Boolean(duplicates)}
            style={importing ? { flex: 1 } : undefined}
          >
            {submitLabel}
          </button>
        </div>
      </form>

      {!editing && (
        <p className="muted center" style={{ marginTop: 12, fontSize: "0.82rem" }}>
          תמונות אפשר להוסיף אחרי שמירת האירוע, מתוך עמוד האירוע.
        </p>
      )}
    </div>
  );
}
