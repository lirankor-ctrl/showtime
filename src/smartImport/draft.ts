// Turns an extraction (from a URL or pasted text) into a reviewable draft for
// the existing event form, plus a per-field status for the review screen.
// Pure functions — no I/O.

import type {
  Extracted,
  ExtractedEvent,
  FieldSource,
  Performance,
  PosterCandidate,
} from "../../supabase/functions/_shared/smart-import/types";
import { isPrivateTicketUrl } from "../../supabase/functions/_shared/smart-import/privateLinks";
import type { NewEventInput } from "../store/AppStore";
import type { CategoryId } from "../types";

export type ImportOrigin = "url" | "text";

export type FieldKey =
  | "title"
  | "category"
  | "date"
  | "time"
  | "venue"
  | "city"
  | "seats"
  | "ticketsCount"
  | "ticketPrice"
  | "ticketUrl"
  | "notes";

export type FieldState = "detected" | "verify" | "missing" | "conflict";

export interface FieldStatus {
  state: FieldState;
  source?: FieldSource;
  /** Other values found for the field (conflict) — offered as one-tap fixes. */
  alternatives?: string[];
  /** Extra explanation, e.g. how a price was computed. */
  hint?: string;
}

export interface ImportDraft {
  origin: ImportOrigin;
  form: NewEventInput;
  status: Partial<Record<FieldKey, FieldStatus>>;
  performances: Performance[];
  posters: PosterCandidate[];
  notes: string[];
  /** A public URL found in pasted text, usable to enrich the import. */
  enrichUrl?: string;
}

export const SOURCE_LABELS: Record<FieldSource, string> = {
  jsonld: "נתוני האירוע המובנים באתר",
  microdata: "נתוני האירוע המובנים באתר",
  opengraph: "תגיות השיתוף של הדף",
  meta: "כותרת הדף",
  html: "תוכן הדף",
  adapter: "זיהוי לפי האתר",
  text: "ניתוח הטקסט",
  url: "הקישור",
  ticket: "הכרטיס האלקטרוני",
  official: "האתר הרשמי",
};

function statusOf<T>(f: Extracted<T> | undefined, fmt: (v: T) => string = String): FieldStatus {
  if (!f) return { state: "missing" };
  const alts = (f.alternatives ?? []).map(fmt).filter((a) => a && a !== fmt(f.value));
  if (alts.length) return { state: "conflict", source: f.source, alternatives: alts };
  return { state: f.confidence, source: f.source };
}

const money = (n: number) => `${Number.isInteger(n) ? n : n.toFixed(2)} ₪`;

/**
 * @param originalUrl The exact link the user gave (pasted URL, or the link found
 * in pasted text). It is always kept as the event's link — even a private
 * e-ticket link, so the saved event opens the user's actual tickets; it is
 * private to the owner and left out when sharing (see data/shares.ts).
 */
export function buildDraft(ev: ExtractedEvent, origin: ImportOrigin, originalUrl?: string): ImportDraft {
  const status: ImportDraft["status"] = {};
  const notesLines: string[] = [];
  const messages: string[] = [];
  const link = originalUrl || ev.url?.value || "";
  const linkSource = originalUrl ? "url" : ev.url?.source;

  const form: NewEventInput = {
    title: ev.title?.value ?? "",
    category: (ev.category?.value ?? "other") as CategoryId,
    date: ev.date?.value ?? "",
    time: ev.time?.value ?? "",
    venue: ev.venue?.value ?? "",
    city: ev.city?.value ?? "",
    seats: ev.seats?.value ?? "",
    notes: "",
    ticketUrl: link,
    ticketsCount: ev.ticketsCount?.value,
  };

  status.title = statusOf(ev.title);
  status.category = statusOf(ev.category);
  status.venue = statusOf(ev.venue);
  status.city = statusOf(ev.city);
  status.ticketUrl = link
    ? {
        state: "detected",
        source: linkSource,
        hint: isPrivateTicketUrl(link) ? "קישור אישי לכרטיסים — נשמר רק אצלך ואינו מועבר בשיתוף" : undefined,
      }
    : { state: "missing" };
  status.seats = statusOf(ev.seats);
  status.ticketsCount = statusOf(ev.ticketsCount);

  if (ev.performances.length > 1) {
    // Never guess which performance was bought: date/time stay empty until chosen.
    form.date = "";
    form.time = "";
    status.date = { state: "verify", hint: "נמצאו מספר מועדים לאירוע" };
    status.time = { state: "verify" };
    messages.push("נמצאו מספר מועדים לאירוע");
  } else {
    status.date = ev.date ? statusOf(ev.date) : { state: "missing", hint: "לא נמצא תאריך מדויק" };
    status.time = statusOf(ev.time);
    if (!ev.date) messages.push("לא נמצא תאריך מדויק");
  }

  // Price: only what the user actually paid. Advertised prices are a hint.
  if (ev.pricePerTicket) {
    form.ticketPrice = ev.pricePerTicket.value;
    status.ticketPrice = statusOf(ev.pricePerTicket);
  } else if (ev.totalPaid && ev.ticketsCount && ev.ticketsCount.value > 0) {
    form.ticketPrice = Math.round((ev.totalPaid.value / ev.ticketsCount.value) * 100) / 100;
    status.ticketPrice = {
      state: "verify",
      source: ev.totalPaid.source,
      hint: `חושב מתוך סכום כולל של ${money(ev.totalPaid.value)} ל-${ev.ticketsCount.value} כרטיסים`,
    };
  } else {
    status.ticketPrice = {
      state: "missing",
      hint: ev.advertisedPrice
        ? `מחיר מפורסם באתר: ${ev.advertisedPrice.value} — אינו בהכרח המחיר ששילמתם`
        : undefined,
    };
  }
  if (ev.totalPaid) notesLines.push(`סה״כ שולם: ${money(ev.totalPaid.value)}`);
  if (ev.bookingReference) notesLines.push(`מספר הזמנה: ${ev.bookingReference.value}`);
  if (ev.address) notesLines.push(`כתובת: ${ev.address.value}`);
  if (ev.description && origin === "url") {
    const d = ev.description.value.replace(/\s+/g, " ");
    notesLines.push(d.length > 280 ? `${d.slice(0, 279)}…` : d);
  }
  form.notes = notesLines.join("\n");
  status.notes = notesLines.length ? { state: "verify", hint: "נוסף מתוך פרטי הייבוא — אפשר לערוך או למחוק" } : undefined;

  if (!ev.posters.length && origin === "url") messages.push("לא נמצאה כרזה מתאימה");

  return {
    origin,
    form,
    status,
    performances: ev.performances,
    posters: ev.posters,
    notes: messages,
    enrichUrl: origin === "text" ? ev.url?.value : undefined,
  };
}

/** Apply the performance the user chose (keeps its exact time). */
export function applyPerformance(form: NewEventInput, p: Performance): NewEventInput {
  return {
    ...form,
    title: p.title ?? form.title,
    date: p.date,
    time: p.time ?? "",
    venue: p.venue ?? form.venue,
    city: p.city ?? form.city,
  };
}

/**
 * Merge a booking-text extraction (primary: what the user actually bought)
 * with a page extraction from the URL found in that text (secondary: fills
 * gaps such as poster, category, venue).
 */
export function mergeExtracted(primary: ExtractedEvent, secondary: ExtractedEvent): ExtractedEvent {
  const out: ExtractedEvent = { ...secondary, ...stripUndefined(primary) };
  // Booking text wins on date/time; page performances only matter if the
  // text had no date at all.
  if (primary.date) out.performances = [];
  else if (primary.performances.length) out.performances = primary.performances;
  else out.performances = secondary.performances;
  out.posters = [...primary.posters, ...secondary.posters];
  // Page URL is the canonical event link.
  out.url = secondary.url ?? primary.url;
  return out;
}

function stripUndefined(e: ExtractedEvent): Partial<ExtractedEvent> {
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e)) if (v !== undefined) o[k] = v;
  delete o.performances;
  delete o.posters;
  return o as Partial<ExtractedEvent>;
}

/** Overall banner for the review screen. */
export function overallMessage(d: ImportDraft): { ok: boolean; text: string } {
  const important: FieldKey[] = ["title", "date", "venue"];
  const allGood = important.every((k) => d.status[k]?.state === "detected");
  return allGood
    ? { ok: true, text: "הפרטים זוהו בהצלחה" }
    : { ok: false, text: "יש לוודא את הפרטים לפני השמירה" };
}
