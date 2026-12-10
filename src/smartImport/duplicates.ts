// Possible-duplicate detection for imported events, against the current
// user's own events (already loaded in the store and scoped by RLS).

import type { ShowEvent } from "../types";

export interface DuplicateCandidate {
  title: string;
  date: string;
  time?: string;
  venue?: string;
  ticketUrl?: string;
}

const norm = (s: string | undefined) =>
  (s ?? "").toLowerCase().replace(/["'״׳`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function tokens(s: string | undefined): Set<string> {
  return new Set(norm(s).split(" ").filter((t) => t.length > 1));
}

/** 0..1 similarity of two titles (token overlap, or containment). */
export function titleSimilarity(a: string | undefined, b: string | undefined): number {
  const na = norm(a);
  const nb = norm(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length > 3 && nb.length > 3 && (na.includes(nb) || nb.includes(na))) return 0.9;
  const ta = tokens(a);
  const tb = tokens(b);
  const inter = [...ta].filter((t) => tb.has(t)).length;
  const union = new Set([...ta, ...tb]).size;
  return union ? inter / union : 0;
}

/** Comparable form of a ticket URL (no tracking params, hash or trailing slash). */
export function normalizeTicketUrl(u: string | undefined): string {
  if (!u) return "";
  try {
    const url = new URL(u);
    for (const k of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref$|source$)/i.test(k)) url.searchParams.delete(k);
    }
    url.hash = "";
    const path = decodeURI(url.pathname).replace(/\/+$/, "");
    return `${url.hostname.replace(/^www\./, "")}${path}${url.search}`.toLowerCase();
  } catch {
    return u.trim().toLowerCase();
  }
}

export function findPossibleDuplicates(events: ShowEvent[], c: DuplicateCandidate): ShowEvent[] {
  const cUrl = normalizeTicketUrl(c.ticketUrl);
  const scored = events
    .map((e) => {
      const sameDate = Boolean(c.date) && e.date === c.date;
      const sameTime = Boolean(c.time) && e.time === c.time;
      const titleSim = titleSimilarity(e.title, c.title);
      const venueSim = titleSimilarity(e.venue, c.venue);
      const sameUrl = Boolean(cUrl) && normalizeTicketUrl(e.ticketUrl) === cUrl;
      let score = 0;
      // A shared event page is only a duplicate on the same day (one page can
      // list many performances) — or when no date was chosen yet.
      if (sameUrl && (sameDate || !c.date)) score += 3;
      if (sameDate && titleSim >= 0.6) score += 2 + titleSim;
      if (sameDate && sameTime && venueSim >= 0.6) score += 1.5;
      return { e, score };
    })
    .filter((x) => x.score >= 1.5);
  return scored.sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.e);
}
