// Shared types for Smart Event Import. Imported by the Supabase Edge Function
// (Deno), the local Vite dev middleware (Node), the tests and the browser app,
// so this file must stay dependency-free.

/** Where a value came from — shown to the user on the review screen. */
export type FieldSource =
  | "jsonld" // Schema.org Event in JSON-LD
  | "microdata" // Schema.org via itemprop attributes
  | "opengraph"
  | "meta" // <title>, <meta name=description>, …
  | "html" // semantic HTML (h1, <time>, address…)
  | "adapter" // website-specific adapter
  | "text" // rule-based text parsing
  | "url" // derived from the URL itself (e.g. known venue domain)
  | "ticket" // the user's own electronic ticket document
  | "official"; // the venue's official show page (found by exact name match)

/** "detected" = explicit + reliable; "verify" = inferred or weak signal. */
export type FieldConfidence = "detected" | "verify";

export interface Extracted<T> {
  value: T;
  source: FieldSource;
  confidence: FieldConfidence;
  /** Other distinct values seen for the same field → a conflict to resolve. */
  alternatives?: T[];
}

export interface Performance {
  /** Set only on listing pages where performances belong to different events. */
  title?: string;
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm (exact, never rounded) */
  time?: string;
  venue?: string;
  city?: string;
}

export interface PosterCandidate {
  url: string;
  source: FieldSource;
  width?: number;
  height?: number;
}

export type ImportCategory =
  | "play"
  | "concert"
  | "movie"
  | "classical"
  | "standup"
  | "lecture"
  | "festival"
  | "other";

export interface ExtractedEvent {
  title?: Extracted<string>;
  category?: Extracted<ImportCategory>;
  date?: Extracted<string>;
  time?: Extracted<string>;
  venue?: Extracted<string>;
  city?: Extracted<string>;
  address?: Extracted<string>;
  description?: Extracted<string>;
  /** Advertised price(s) — NEVER assumed to be the price the user paid. */
  advertisedPrice?: Extracted<string>;
  ticketsCount?: Extracted<number>;
  /** Total amount paid (text import only). */
  totalPaid?: Extracted<number>;
  /** Explicit per-ticket price (text import only). */
  pricePerTicket?: Extracted<number>;
  seats?: Extracted<string>;
  bookingReference?: Extracted<string>;
  /** Canonical / original page URL. */
  url?: Extracted<string>;
  /** All distinct performances found (2+ ⇒ the user must choose). */
  performances: Performance[];
  posters: PosterCandidate[];
}

export type ImportErrorCode =
  | "invalid_url"
  | "blocked_destination"
  | "unauthorized"
  | "rate_limited"
  | "fetch_failed"
  | "timeout"
  | "too_large"
  | "blocked_by_site"
  | "not_html"
  | "not_image"
  | "invalid_image"
  | "robots_disallowed"
  | "ticket_unavailable"
  | "ticket_cancelled"
  | "server_error"
  | "not_configured";

export interface PageImportResponse {
  ok: true;
  /** "ticket" = a private electronic ticket (finalUrl is then the public show page or ""). */
  kind?: "page" | "ticket";
  finalUrl: string;
  /** Short Hebrew notes about the extraction (e.g. JS-rendered page). */
  notes: string[];
  event: ExtractedEvent;
}

/** mode "films": a cinema chain's official film list (matched on the device). */
export interface FilmsResponse {
  ok: true;
  films: Array<{ name: string; year?: string; poster?: string; url?: string }>;
}

export interface ImportErrorResponse {
  ok: false;
  code: ImportErrorCode;
  /** User-facing Hebrew message. */
  message: string;
}
