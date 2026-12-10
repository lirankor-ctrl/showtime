// Website-specific adapters. The generic extractor (extractHtml.ts) runs first;
// an adapter only fills gaps or fixes known quirks of one site. Adding a site
// = adding one entry here. Adapters never fetch anything themselves.

import type { CheerioAPI } from "cheerio/slim";
import type { ExtractedEvent, ImportCategory, PosterCandidate } from "./types.ts";

export interface AdapterContext {
  base: string;
  posters: PosterCandidate[];
  today?: Date;
}

interface Adapter {
  /** Hostname without "www." */
  match: (host: string) => boolean;
  /** Venue / city / category the whole site implies (weak → "verify"). */
  defaults?: { venue?: string; city?: string; category?: ImportCategory };
  apply?: ($: CheerioAPI, ev: ExtractedEvent, ctx: AdapterContext) => void;
}

const on = (...domains: string[]) => (host: string) =>
  domains.some((d) => host === d || host.endsWith(`.${d}`));

export const ADAPTERS: Adapter[] = [
  // Repertory theatres: the site itself is the venue.
  { match: on("habima.co.il"), defaults: { venue: "תיאטרון הבימה", city: "תל אביב", category: "play" } },
  { match: on("cameri.co.il"), defaults: { venue: "תיאטרון הקאמרי", city: "תל אביב", category: "play" } },
  { match: on("lessin.co.il"), defaults: { venue: "תיאטרון בית ליסין", city: "תל אביב", category: "play" } },
  { match: on("gesher-theatre.co.il"), defaults: { venue: "תיאטרון גשר", city: "תל אביב", category: "play" } },
  { match: on("ht1.co.il"), defaults: { venue: "תיאטרון חיפה", city: "חיפה", category: "play" } },
  { match: on("b7t.co.il"), defaults: { venue: "תיאטרון באר שבע", city: "באר שבע", category: "play" } },
  // Cinemas: the category is certain, the branch is not.
  { match: on("cinema-city.co.il", "cinemacity.co.il"), defaults: { category: "movie" } },
  { match: on("yesplanet.co.il", "planetcinema.co.il"), defaults: { category: "movie" } },
  { match: on("lev.co.il"), defaults: { category: "movie" } },
  { match: on("cinematheque.co.il", "jer-cin.org.il"), defaults: { category: "movie" } },
  // Music venues / promoters.
  { match: on("zappa-club.co.il"), defaults: { category: "concert" } },
  { match: on("barby.co.il"), defaults: { venue: "בארבי", city: "תל אביב", category: "concert" } },
  { match: on("ipo.co.il"), defaults: { category: "classical" } },
];

export function applyAdapters(
  host: string,
  $: CheerioAPI,
  ev: ExtractedEvent,
  ctx: AdapterContext,
): void {
  for (const a of ADAPTERS) {
    if (!a.match(host)) continue;
    const d = a.defaults;
    if (d?.venue && !ev.venue) ev.venue = { value: d.venue, source: "adapter", confidence: "verify" };
    if (d?.city && !ev.city) ev.city = { value: d.city, source: "adapter", confidence: "verify" };
    if (d?.category && !ev.category) ev.category = { value: d.category, source: "adapter", confidence: "verify" };
    a.apply?.($, ev, ctx);
  }
}
