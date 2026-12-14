import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import EventForm from "./EventForm";
import { ImportError, fetchCinemaFilms, importFromUrl } from "../smartImport/api";
import { applyOfficialFilm, buildDraft, mergeExtracted, usablePosters, type ImportDraft } from "../smartImport/draft";
import { findCinema } from "../../supabase/functions/_shared/smart-import/cinemas";
import { hasFilmList } from "../../supabase/functions/_shared/smart-import/officialFilms";
import { PdfTextError, extractPdfTextInBrowser } from "../smartImport/pdfText";
import { parseEventText } from "../../supabase/functions/_shared/smart-import/textParse";
import type { ExtractedEvent } from "../../supabase/functions/_shared/smart-import/types";
import { normalizeUrl } from "../utils/url";

type Mode = "url" | "text";
type Step =
  | { kind: "input" }
  | { kind: "loading" }
  | { kind: "enrich"; parsed: ExtractedEvent; url: string }
  | { kind: "review"; draft: ImportDraft };

interface PageResult {
  event: ExtractedEvent;
  notes: string[];
}

const LOADING_STEPS = ["מחפש את פרטי האירוע...", "בודק את המועדים הזמינים...", "מחפש כרזה מתאימה..."];
const MAX_TEXT = 20_000;

function LoadingState({ onCancel }: { onCancel: () => void }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => Math.min(x + 1, LOADING_STEPS.length - 1)), 1800);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="card center import-loading" role="status" aria-live="polite">
      <div className="spinner" aria-hidden />
      <p style={{ margin: "12px 0 16px" }}>{LOADING_STEPS[i]}</p>
      <button type="button" className="btn ghost" onClick={onCancel}>
        ביטול
      </button>
    </div>
  );
}

/** The pasted link verbatim when it is already a full http(s) URL; otherwise its normalized form. */
function exactLink(pasted: string, normalized: string): string {
  const trimmed = pasted.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : normalized;
}

function hasAnything(e: ExtractedEvent): boolean {
  return Boolean(e.title || e.date || e.venue || e.performances.length || e.url || e.seats);
}

export default function SmartImport() {
  const { mode } = useParams();
  const navigate = useNavigate();
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [step, setStep] = useState<Step>({ kind: "input" });
  const [error, setError] = useState<{ message: string; code?: string } | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  if (mode !== "url" && mode !== "text") return <Navigate to="/events/new" replace />;
  const m: Mode = mode;

  function cancelLoading() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStep({ kind: "input" });
  }

  async function fetchPage(target: string): Promise<PageResult | null> {
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setError(null);
    setStep({ kind: "loading" });
    try {
      const res = await importFromUrl(target, ctrl.signal);
      return { event: res.event, notes: res.notes };
    } catch (e) {
      if ((e as Error).name === "AbortError") return null;
      setError(
        e instanceof ImportError
          ? { message: e.message, code: e.code }
          : { message: "לא ניתן לקרוא את האתר באופן אוטומטי" },
      );
      setStep({ kind: "input" });
      return null;
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  }

  function toReview(ev: ExtractedEvent, origin: Mode, notes: string[] = [], originalUrl?: string) {
    const draft = buildDraft(ev, origin, originalUrl);
    draft.notes = [...notes, ...draft.notes];
    setStep({ kind: "review", draft });
  }

  /**
   * Text/PDF import of a cinema ticket: confirm the movie title against the
   * cinema's official film list and take the official poster. Only the chain
   * id is sent; matching runs here. Best effort — failures just skip it.
   */
  async function finishText(ev: ExtractedEvent, notes: string[] = []) {
    const chain = ev.category?.value === "movie" ? findCinema(text.split("\n"))?.chain : null;
    let out = ev;
    if (hasFilmList(chain)) {
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setStep({ kind: "loading" });
      try {
        out = applyOfficialFilm(ev, await fetchCinemaFilms(chain, ctrl.signal), text.split("\n"));
      } catch (e) {
        if ((e as Error).name === "AbortError") return;
      } finally {
        if (abortRef.current === ctrl) abortRef.current = null;
      }
    }
    toReview(out, "text", notes, ev.url?.value);
  }

  async function onImportUrl(e: React.FormEvent) {
    e.preventDefault();
    if (step.kind === "loading") return;
    const normalized = normalizeUrl(url);
    if (!normalized) {
      setError({ message: "הקישור אינו תקין. יש להדביק קישור מלא לדף האירוע." });
      return;
    }
    const page = await fetchPage(normalized);
    // Keep the link exactly as pasted (query string and all) — e.g. an
    // e-ticket link must still open the user's tickets after saving.
    if (page) toReview(page.event, "url", page.notes, exactLink(url, normalized));
  }

  function onParseText(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    // Parsed entirely on this device — the text is never sent anywhere.
    const parsed = parseEventText(text);
    if (!hasAnything(parsed)) {
      setError({ message: "לא זוהו פרטי אירוע בטקסט. אפשר לנסות טקסט אחר או להזין ידנית." });
      return;
    }
    const link = parsed.url?.value ? normalizeUrl(parsed.url.value) : null;
    if (link) setStep({ kind: "enrich", parsed, url: link });
    else void finishText(parsed);
  }

  async function onPdfChosen(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow choosing the same file again
    if (!file) return;
    setError(null);
    setPdfBusy(true);
    try {
      // Read on this device only — the file is never uploaded.
      setText(await extractPdfTextInBrowser(file));
    } catch (err) {
      setError({ message: err instanceof PdfTextError ? err.message : "לא ניתן לקרוא את קובץ ה-PDF." });
    } finally {
      setPdfBusy(false);
    }
  }

  async function onEnrich(parsed: ExtractedEvent, link: string) {
    const page = await fetchPage(link);
    if (page) {
      const merged = mergeExtracted(parsed, page.event);
      // A poster and a confirmed title → no extra lookup needed.
      if (usablePosters(merged.posters).length && merged.title?.confidence === "detected") {
        toReview(merged, "text", page.notes, parsed.url?.value);
      } else await finishText(merged, page.notes);
    } else {
      // Page unreadable / cancelled: continue with the text alone.
      await finishText(parsed);
    }
  }

  if (step.kind === "review") {
    return <EventForm importDraft={step.draft} onCancelImport={() => navigate("/events/new", { replace: true })} />;
  }

  return (
    <div className="page">
      <button className="back-link" onClick={() => navigate("/events/new")}>
        → חזרה
      </button>
      <h1 style={{ marginBottom: 6 }}>{m === "url" ? "ייבוא חכם מקישור" : "ייבוא חכם מטקסט"}</h1>
      <p className="muted" style={{ marginTop: 0, marginBottom: 16 }}>
        {m === "url"
          ? "הדביקו קישור לדף האירוע או לאתר הכרטיסים. נקרא את הפרטים הציבוריים מהדף, ותוכלו לבדוק אותם לפני השמירה."
          : "הדביקו אישור הזמנה, מייל או הודעת WhatsApp, או העלו כרטיס PDF. הטקסט מנותח במכשיר שלכם בלבד ואינו נשלח לשום שרת."}
      </p>

      {error && (
        <div className="warn" role="alert">
          {error.message}
          <div className="import-fallbacks">
            {m === "url" && (
              <Link to="/events/new/import/text" replace>
                הדבקת טקסט או העלאת PDF
              </Link>
            )}
            <Link to="/events/new/manual" replace>
              הוספה ידנית
            </Link>
          </div>
        </div>
      )}

      {step.kind === "loading" && <LoadingState onCancel={cancelLoading} />}

      {step.kind === "enrich" && (
        <div className="card">
          <p style={{ marginTop: 0 }}>
            נמצא בטקסט קישור לאירוע{" "}
            <span dir="ltr" className="muted">
              ({new URL(step.url).hostname})
            </span>
            . להשתמש בו כדי להשלים פרטים ולמצוא כרזה?
          </p>
          <p className="muted" style={{ fontSize: "0.8rem" }}>
            רק הקישור עצמו נשלח לקריאה — לא תוכן ההודעה.
          </p>
          <div className="btn-row">
            <button type="button" className="btn ghost" style={{ flex: 1 }} onClick={() => void finishText(step.parsed)}>
              המשך בלי
            </button>
            <button type="button" className="btn primary" style={{ flex: 1 }} onClick={() => onEnrich(step.parsed, step.url)}>
              השלמה מהקישור
            </button>
          </div>
        </div>
      )}

      {step.kind === "input" && m === "url" && (
        <form onSubmit={onImportUrl} noValidate>
          <div className="field">
            <label htmlFor="import-url">קישור לאירוע</label>
            <input
              id="import-url"
              type="url"
              inputMode="url"
              dir="ltr"
              autoComplete="off"
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://"
            />
          </div>
          <button type="submit" className="btn primary block" disabled={!url.trim()}>
            ייבוא פרטי האירוע
          </button>
        </form>
      )}

      {step.kind === "input" && m === "text" && (
        <form onSubmit={onParseText} noValidate>
          <div className="field">
            <label htmlFor="import-text">טקסט ההזמנה</label>
            <textarea
              id="import-text"
              dir="auto"
              rows={9}
              maxLength={MAX_TEXT}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="לדוגמה: אישור הזמנה להצגה ״אמא״, יום ה׳ 25.12.2026 בשעה 20:30, תיאטרון הבימה, שורה 7 מקומות 12-13…"
            />
          </div>
          <label className={`btn ghost block import-pdf-btn${pdfBusy ? " disabled" : ""}`}>
            {pdfBusy ? "קורא את הקובץ..." : "העלאת כרטיס PDF"}
            <input type="file" accept="application/pdf,.pdf" hidden disabled={pdfBusy} onChange={onPdfChosen} />
          </label>
          <p className="muted import-pdf-note">הקובץ נקרא במכשיר שלכם בלבד; הטקסט שזוהה יופיע בתיבה לבדיקה.</p>
          <button type="submit" className="btn primary block" disabled={!text.trim() || pdfBusy}>
            ניתוח הטקסט
          </button>
        </form>
      )}
    </div>
  );
}
