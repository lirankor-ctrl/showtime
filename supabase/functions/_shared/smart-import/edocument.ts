// Electronic ticket documents ("edocument" pages used by several Israeli
// theatre box offices, e.g. tickets.habima.co.il). The page itself is an empty
// JavaScript shell; it loads the booking from a same-origin JSON endpoint.
//
// Privacy: only an explicit allow-list of event fields is read. Barcodes,
// reservation identifiers, customer details and rotating-barcode settings are
// never copied into the result.

import { cleanText, cleanUrl } from "./sanitize.ts";
import { normalizeCity } from "./textParse.ts";
import type { ExtractedEvent, Performance, PosterCandidate } from "./types.ts";

export type EDocumentParse =
  | { ok: true; event: ExtractedEvent; notes: string[] }
  | { ok: false; reason: "cancelled" | "unavailable" };

const MAX_TICKETS = 50;
const DETECTED = { source: "ticket", confidence: "detected" } as const;

interface TicketFields {
  title: string;
  date: string;
  time: string;
  venue: string;
  hall: string;
  section: string;
  city: string;
  address: string;
  row: string;
  seat: string;
  amount: number | null;
  ticketType: string;
  image: string;
}

const str = (v: unknown, max = 200) => (typeof v === "string" || typeof v === "number" ? cleanText(String(v), max) : "");

function readTicket(t: Record<string, unknown>, origin: string): TicketFields | null {
  const dt = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(str(t.presentationDateTime, 40));
  const title = str(t.featureName);
  if (!dt || !title) return null;
  const hidePrice = Boolean(t.hideTicketPrice);
  const amount = typeof t.amount === "number" && Number.isFinite(t.amount) && t.amount >= 0 && !hidePrice ? t.amount : null;
  return {
    title,
    date: dt[1],
    time: `${dt[2]}:${dt[3]}`,
    venue: str(t.locationHeader1),
    hall: str(t.venueName),
    section: str(t.sectionName),
    city: str(t.locationSubheader2, 60),
    address: str(t.locationSubheader1),
    row: str(t.row, 10),
    seat: str(t.seat, 10),
    amount,
    ticketType: str(t.ticketName ?? t.displayName, 60),
    image: cleanUrl(t.featureImageUrl, origin) || cleanUrl(t.featureCoverImageUrl, origin),
  };
}

const GENERIC_SECTIONS = new Set(["אולם", "כללי", "general", "hall", ""]);

/** "אולם מסקין · שורה 6 · מושבים 4, 5" */
export function describeSeats(tickets: TicketFields[]): string {
  const parts: string[] = [];
  const hall = tickets[0].hall;
  if (hall) parts.push(hall);
  const section = tickets[0].section;
  if (!GENERIC_SECTIONS.has(section.toLowerCase()) && !hall.includes(section)) parts.push(`אזור ${section}`);
  const byRow = new Map<string, string[]>();
  for (const t of tickets) if (t.seat) byRow.set(t.row, [...(byRow.get(t.row) ?? []), t.seat]);
  const numeric = (a: string, b: string) => Number(a) - Number(b) || a.localeCompare(b);
  const rows = [...byRow.entries()].map(([row, seats]) => {
    const s = seats.sort(numeric);
    const seatText = s.length === 1 ? `מושב ${s[0]}` : `מושבים ${s.join(", ")}`;
    return row ? `שורה ${row} · ${seatText}` : seatText;
  });
  parts.push(...rows);
  return parts.join(" · ");
}

export function parseEDocument(json: unknown, origin: string): EDocumentParse {
  const root = json as { isCustomerRequired?: unknown; document?: Record<string, unknown> } | null;
  const doc = root?.document;
  if (!doc || typeof doc !== "object") return { ok: false, reason: "unavailable" };
  if (doc.reservationIsCancelled === true) return { ok: false, reason: "cancelled" };
  if (root?.isCustomerRequired === true) return { ok: false, reason: "unavailable" };

  const raw = Array.isArray(doc.tickets) ? doc.tickets.slice(0, MAX_TICKETS) : [];
  const tickets = raw
    .filter((t): t is Record<string, unknown> => Boolean(t) && typeof t === "object")
    .map((t) => readTicket(t, origin))
    .filter((t): t is TicketFields => t !== null);
  if (!tickets.length) return { ok: false, reason: "unavailable" };

  const ev: ExtractedEvent = { performances: [], posters: [] };
  const notes: string[] = ["זוהה כרטיס אלקטרוני — הפרטים נלקחו מהכרטיס עצמו."];

  // One document can, rarely, hold tickets for different shows/dates.
  const groups = new Map<string, TicketFields[]>();
  for (const t of tickets) {
    const key = `${t.title}|${t.date}|${t.time}`;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  if (groups.size > 1) {
    ev.performances = [...groups.values()].map(
      ([t]): Performance => ({ title: t.title, date: t.date, time: t.time, venue: t.venue || undefined, city: t.city ? normalizeCity(t.city) : undefined }),
    );
    notes.push("הכרטיס כולל כמה הצגות או מועדים — בחרו את האירוע לשמירה.");
    return { ok: true, event: ev, notes };
  }

  const first = tickets[0];
  ev.title = { value: first.title, ...DETECTED };
  ev.date = { value: first.date, ...DETECTED };
  ev.time = { value: first.time, ...DETECTED };
  if (first.venue) ev.venue = { value: first.venue, ...DETECTED };
  if (first.city) ev.city = { value: normalizeCity(first.city), ...DETECTED };
  if (first.address) ev.address = { value: first.address, ...DETECTED };
  ev.ticketsCount = { value: tickets.length, ...DETECTED };
  const seats = describeSeats(tickets);
  if (seats) ev.seats = { value: seats, ...DETECTED };

  // Actual price only when the document states it for every ticket.
  const amounts = tickets.map((t) => t.amount);
  if (amounts.every((a): a is number => a !== null)) {
    const total = amounts.reduce((s, a) => s + a, 0);
    if (total > 0) {
      ev.totalPaid = { value: Math.round(total * 100) / 100, ...DETECTED };
      if (amounts.every((a) => a === amounts[0])) ev.pricePerTicket = { value: amounts[0], ...DETECTED };
    } else if (tickets.some((t) => /מנוי|subscri/i.test(t.ticketType))) {
      notes.push("הכרטיסים מומשו במסגרת מנוי (ללא חיוב נפרד) — אפשר לשייך את האירוע למנוי בטופס.");
    }
  }

  const posters: PosterCandidate[] = [];
  if (first.image) posters.push({ url: first.image, source: "ticket" });
  ev.posters = posters;
  return { ok: true, event: ev, notes };
}
