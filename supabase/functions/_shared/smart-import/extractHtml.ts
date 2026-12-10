// Deterministic event extraction from an HTML page. No scripts are executed:
// the page is parsed as inert markup (cheerio/htmlparser2), and every value is
// sanitized as plain text.
//
// Priority: Schema.org JSON-LD → microdata → Open Graph → HTML meta →
// semantic HTML → site adapters → Hebrew/English text parsing.

import { load, type CheerioAPI } from "cheerio/slim";
import { applyAdapters } from "./adapters.ts";
import { cleanMultiline, cleanText, cleanUrl } from "./sanitize.ts";
import {
  dedupePerformances,
  findCity,
  findDates,
  findKnownVenue,
  findTimes,
  normalizeCity,
  inferCategory,
  pairPerformances,
} from "./textParse.ts";
import type {
  Extracted,
  ExtractedEvent,
  FieldSource,
  ImportCategory,
  Performance,
  PosterCandidate,
} from "./types.ts";

export interface HtmlExtraction {
  event: ExtractedEvent;
  notes: string[];
}

const MAX_POSTERS = 6;
const MAX_PERFORMANCES = 40;

const EVENT_TYPES: Record<string, ImportCategory | null> = {
  event: null,
  theaterevent: "play",
  musicevent: "concert",
  screeningevent: "movie",
  comedyevent: "standup",
  festival: "festival",
  educationevent: "lecture",
  danceevent: "play",
  childrensevent: null,
  literaryevent: "lecture",
  socialevent: null,
  exhibitionevent: "other",
  visualartsevent: "other",
  businessevent: "lecture",
  performingartsevent: "play",
};
const WORK_TYPES: Record<string, ImportCategory> = {
  movie: "movie",
  theaterplay: "play",
  play: "play",
  musicgroup: "concert",
};

type Json = Record<string, unknown>;

// ---------------------------------------------------------------------------

export function extractFromHtml(html: string, pageUrl: string, opts: { today?: Date } = {}): HtmlExtraction {
  const $ = load(html.slice(0, 3_000_000));
  const notes: string[] = [];
  const ev: ExtractedEvent = { performances: [], posters: [] };
  const posters: PosterCandidate[] = [];
  const base = cleanUrl($("base[href]").attr("href"), pageUrl) || pageUrl;
  const host = new URL(pageUrl).hostname.replace(/^www\./, "");

  // 1+2. JSON-LD Schema.org
  const nodes = collectJsonLd($);
  const events = nodes.filter((n) => typeIs(n, EVENT_TYPES));
  const works = nodes.filter((n) => typeIs(n, WORK_TYPES));
  let listing = false;
  if (events.length) {
    listing = applySchemaEvents(ev, events, "jsonld", base, posters);
    if (listing) {
      notes.push("נראה שזהו דף שמציג כמה אירועים שונים — בחרו את האירוע שלכם מהרשימה, או הדביקו קישור לדף האירוע עצמו.");
    }
  }
  else if (works.length) applySchemaWork(ev, works[0], "jsonld", base, posters);

  // 3. Microdata (itemtype=…schema.org/…Event)
  if (!events.length) applyMicrodata($, ev, base, posters);

  // 4. Open Graph + HTML meta
  const og = (p: string) => $(`meta[property="${p}"], meta[name="${p}"]`).first().attr("content");
  const siteName = cleanText(og("og:site_name"), 80);
  const ogTitle = cleanTitle(cleanText(og("og:title"), 200), siteName, host);
  const metaTitle = cleanTitle(cleanText($("title").first().text(), 200), siteName, host);
  const h1 = cleanText($("h1").first().text(), 200);
  const notSite = (t: string) => (t && !isSiteName(t, siteName, host) ? t : "");
  if (!listing) {
    setOr(ev, "title", notSite(ogTitle), "opengraph", "detected");
    setOr(ev, "title", notSite(h1), "html", "verify");
    setOr(ev, "title", notSite(metaTitle), "meta", "verify");
  }
  addConflict(ev.title, [ogTitle, h1].filter((t) => t && !sameText(t, ev.title?.value)));

  const rawDesc = cleanMultiline(og("og:description") || og("description") || og("twitter:description"), 1000);
  const desc = rawDesc.length >= 20 ? rawDesc : "";
  if (!listing) setOr(ev, "description", desc, og("og:description") ? "opengraph" : "meta", "detected");

  const canonical = cleanUrl($('link[rel="canonical"]').attr("href"), base) || cleanUrl(og("og:url"), base);
  ev.url = { value: canonical || pageUrl, source: canonical ? "meta" : "url", confidence: "detected" };

  const ogStart = cleanText(og("event:start_time") || og("og:event:start_time"), 40);
  if (ogStart && !ev.date) {
    const dt = splitIsoDateTime(ogStart);
    if (dt) {
      ev.date = { value: dt.date, source: "opengraph", confidence: "detected" };
      if (dt.time) ev.time = { value: dt.time, source: "opengraph", confidence: "detected" };
    }
  }

  for (const p of ["og:image:secure_url", "og:image", "og:image:url"]) {
    addPoster(posters, og(p), "opengraph", base, numAttr(og("og:image:width")), numAttr(og("og:image:height")));
  }
  addPoster(posters, og("twitter:image") || og("twitter:image:src"), "meta", base);
  addPoster(posters, $('link[rel="image_src"]').attr("href"), "meta", base);

  // 5. Semantic HTML: <time datetime>, <address>
  if (!ev.date && !ev.performances.length) {
    const fromTime: Performance[] = [];
    $("time[datetime]").each((_, el) => {
      const dt = splitIsoDateTime(cleanText($(el).attr("datetime"), 40));
      if (dt) fromTime.push({ date: dt.date, time: dt.time });
    });
    applyPerformances(ev, dedupePerformances(fromTime), "html");
  }
  if (!ev.date && !ev.performances.length) {
    applyPerformances(ev, classDateTimePairs($, opts.today), "html", "verify");
  }
  if (!ev.address) {
    const addr = cleanText($("address").first().text(), 200);
    if (addr) ev.address = { value: addr, source: "html", confidence: "verify" };
  }

  // 6. Website-specific adapters (may override / add fields).
  applyAdapters(host, $, ev, { base, posters, today: opts.today });

  // Embedded images as last-resort poster candidates.
  if (posters.length < 2) addEmbeddedImages($, posters, base, ev.title?.value);

  // 7. Text parsing fallback for dates/times/places.
  const bodyText = visibleText($);
  if (!ev.date && !ev.performances.length) {
    const scope = mainText($) || bodyText;
    const dates = findDates(scope, opts.today);
    const times = findTimes(scope);
    const isMovie = ev.category?.value === "movie";
    const todayStr = localDateStr(opts.today ?? new Date());
    // Loose body text is weak evidence: a past date is a premiere/article
    // date, and a time-less date on a movie page is its release date —
    // neither is the show the user booked. Leaving it empty beats a wrong date.
    const perfs = pairPerformances(dates, times)
      .filter((p) => p.date >= todayStr && !(isMovie && !p.time))
      .slice(0, MAX_PERFORMANCES);
    if (perfs.length === 1) {
      ev.date = { value: perfs[0].date, source: "text", confidence: "verify" };
      if (perfs[0].time) ev.time = { value: perfs[0].time, source: "text", confidence: "verify" };
    } else if (perfs.length > 1) {
      ev.performances = perfs;
    }
  }
  if (!ev.venue) {
    // Title/description only: body text mentions other venues too often
    // (sponsors, other series), and a missing venue beats a wrong one.
    const known = findKnownVenue(`${ev.title?.value ?? ""} ${ev.description?.value ?? ""}`);
    if (known) {
      ev.venue = { value: known.venue, source: "text", confidence: "verify" };
      if (!ev.city && known.city) ev.city = { value: known.city, source: "text", confidence: "verify" };
    }
  }
  if (!ev.city && ev.address) {
    const c = findCity(ev.address.value);
    if (c) ev.city = { value: c, source: ev.address.source, confidence: "verify" };
  }
  if (!ev.category) {
    const cat = inferCategory(
      [ev.title?.value, siteName, host, breadcrumbs($), ev.description?.value?.slice(0, 400)].join("\n"),
    );
    if (cat) ev.category = { value: cat, source: "text", confidence: "verify" };
  }

  ev.posters = dedupePosters(posters).slice(0, MAX_POSTERS);
  ev.performances = ev.performances.slice(0, MAX_PERFORMANCES);

  if (looksJsRendered($, bodyText) && !ev.date && !ev.performances.length) {
    notes.push("האתר טוען את רוב התוכן באמצעות JavaScript, ולכן ייתכן שחלק מהפרטים לא נקראו.");
  }
  return { event: ev, notes };
}

// ---------------------------------------------------------------------------
// JSON-LD
// ---------------------------------------------------------------------------

function collectJsonLd($: CheerioAPI): Json[] {
  const out: Json[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).text().trim();
    if (!raw || raw.length > 500_000) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      try {
        // Common breakage: raw newlines inside strings / trailing commas.
        parsed = JSON.parse(raw.replace(/[\n\r\t]+/g, " ").replace(/,\s*([}\]])/g, "$1"));
      } catch {
        return;
      }
    }
    walk(parsed, out, 0);
  });
  return out;
}

function walk(node: unknown, out: Json[], depth: number): void {
  if (depth > 6 || out.length > 200 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, out, depth + 1);
    return;
  }
  const obj = node as Json;
  if (obj["@type"]) out.push(obj);
  if (obj["@graph"]) walk(obj["@graph"], out, depth + 1);
  for (const key of ["subEvent", "subEvents", "event", "events", "itemListElement", "item", "mainEntity"]) {
    if (obj[key]) walk(obj[key], out, depth + 1);
  }
}

function types(n: Json): string[] {
  const t = n["@type"];
  const list = Array.isArray(t) ? t : [t];
  return list.filter((x): x is string => typeof x === "string").map((x) => x.replace(/^.*[/#]/, "").toLowerCase());
}

function typeIs(n: Json, table: Record<string, unknown>): boolean {
  return types(n).some((t) => t in table);
}

function categoryFromTypes(n: Json): ImportCategory | null {
  for (const t of types(n)) {
    const c = EVENT_TYPES[t] ?? WORK_TYPES[t];
    if (c) return c;
  }
  return null;
}

function str(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return str(v[0]);
  if (v && typeof v === "object" && "@value" in (v as Json)) return str((v as Json)["@value"]);
  return "";
}

function placeOf(loc: unknown): { venue: string; city: string; address: string } {
  const l = (Array.isArray(loc) ? loc[0] : loc) as Json | string | undefined;
  if (!l) return { venue: "", city: "", address: "" };
  if (typeof l === "string") return { venue: cleanText(l, 120), city: "", address: "" };
  const addr = l.address as Json | string | undefined;
  let city = "";
  let address = "";
  if (typeof addr === "string") address = cleanText(addr, 200);
  else if (addr && typeof addr === "object") {
    city = cleanText(str(addr.addressLocality), 60);
    address = cleanText([str(addr.streetAddress), str(addr.addressLocality)].filter(Boolean).join(", "), 200);
  }
  return { venue: cleanText(str(l.name), 120), city, address };
}

function imagesOf(v: unknown): string[] {
  if (!v) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(imagesOf);
  if (typeof v === "object") {
    const o = v as Json;
    return [str(o.url) || str(o.contentUrl)].filter(Boolean);
  }
  return [];
}

function priceOf(offers: unknown): string {
  const list = (Array.isArray(offers) ? offers : [offers]).filter(Boolean) as Json[];
  const nums: number[] = [];
  let currency = "";
  for (const o of list) {
    for (const k of ["price", "lowPrice", "highPrice"]) {
      const n = Number(String(str(o[k])).replace(/[^\d.]/g, ""));
      if (Number.isFinite(n) && n > 0 && n < 100_000) nums.push(n);
    }
    currency ||= str(o.priceCurrency).toUpperCase();
  }
  if (!nums.length) return "";
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  const cur = !currency || currency === "ILS" || currency === "NIS" ? "₪" : ` ${cleanText(currency, 5)}`;
  return lo === hi ? `${lo}${cur}` : `${lo}–${hi}${cur}`;
}

function applySchemaEvents(
  ev: ExtractedEvent,
  events: Json[],
  source: FieldSource,
  base: string,
  posters: PosterCandidate[],
): boolean {
  const primary = events[0];
  const names = [...new Set(events.map((e) => cleanText(str(e.name), 200)).filter(Boolean))];
  // A listing page (several DIFFERENT events): don't pre-fill the first one's
  // details — each performance carries its own title/venue for the user to pick.
  const listing = names.length > 1;
  if (names[0] && !listing) ev.title = { value: names[0], source, confidence: "detected" };

  const cat = events.map(categoryFromTypes).find(Boolean);
  if (cat) ev.category = { value: cat, source, confidence: "verify" };

  const desc = listing ? "" : cleanMultiline(str(primary.description), 1000);
  if (desc) ev.description = { value: desc, source, confidence: "detected" };

  const perfs: Performance[] = [];
  for (const e of events) {
    const dt = splitIsoDateTime(cleanText(str(e.startDate), 40));
    if (!dt) continue;
    const p = placeOf(e.location);
    perfs.push({
      title: listing ? cleanText(str(e.name), 200) || undefined : undefined,
      date: dt.date,
      time: dt.time,
      venue: p.venue || undefined,
      city: p.city ? normalizeCity(p.city) : undefined,
    });
  }
  applyPerformances(ev, dedupePerformances(perfs), source);
  if (listing) return true;

  const place = placeOf(primary.location);
  const venues = [...new Set(events.map((e) => placeOf(e.location).venue).filter(Boolean))];
  if (place.venue) ev.venue = { value: place.venue, source, confidence: "detected", alternatives: venues.length > 1 ? venues.filter((v) => v !== place.venue) : undefined };
  if (place.city) ev.city = { value: normalizeCity(place.city), source, confidence: "detected" };
  if (place.address) ev.address = { value: place.address, source, confidence: "detected" };

  const price = priceOf(primary.offers);
  if (price) ev.advertisedPrice = { value: price, source, confidence: "verify" };

  for (const e of events) for (const img of imagesOf(e.image)) addPoster(posters, img, source, base);
  return false;
}

function applySchemaWork(ev: ExtractedEvent, w: Json, source: FieldSource, base: string, posters: PosterCandidate[]): void {
  const name = cleanText(str(w.name), 200);
  if (name) ev.title = { value: name, source, confidence: "detected" };
  const cat = categoryFromTypes(w);
  if (cat) ev.category = { value: cat, source, confidence: "verify" };
  const desc = cleanMultiline(str(w.description), 1000);
  if (desc) ev.description = { value: desc, source, confidence: "detected" };
  for (const img of imagesOf(w.image)) addPoster(posters, img, source, base);
}

function applyMicrodata($: CheerioAPI, ev: ExtractedEvent, base: string, posters: PosterCandidate[]): void {
  const scopes = $('[itemtype*="schema.org/"]').filter((_, el) => {
    const t = ($(el).attr("itemtype") ?? "").replace(/^.*\//, "").toLowerCase();
    return t in EVENT_TYPES;
  });
  if (!scopes.length) return;
  const perfs: Performance[] = [];
  let first: { name: string; venue: string; image: string; type: string } | null = null;
  scopes.each((_, el) => {
    const s = $(el);
    const prop = (p: string) => {
      const n = s.find(`[itemprop="${p}"]`).first();
      return n.attr("content") || n.attr("datetime") || n.attr("src") || n.attr("href") || n.text();
    };
    const dt = splitIsoDateTime(cleanText(prop("startDate"), 40));
    const venue = cleanText(s.find('[itemprop="location"] [itemprop="name"]').first().text() || "", 120);
    if (dt) perfs.push({ date: dt.date, time: dt.time, venue: venue || undefined });
    first ??= { name: cleanText(prop("name"), 200), venue, image: prop("image") ?? "", type: s.attr("itemtype") ?? "" };
  });
  const f = first as { name: string; venue: string; image: string; type: string } | null;
  if (f?.name) ev.title = { value: f.name, source: "microdata", confidence: "detected" };
  if (f?.venue) ev.venue = { value: f.venue, source: "microdata", confidence: "detected" };
  if (f?.image) addPoster(posters, f.image, "microdata", base);
  const cat = f ? EVENT_TYPES[f.type.replace(/^.*\//, "").toLowerCase()] : null;
  if (cat) ev.category = { value: cat, source: "microdata", confidence: "verify" };
  applyPerformances(ev, dedupePerformances(perfs), "microdata");
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** One performance → date/time fields; several → the user must choose. */
export function applyPerformances(
  ev: ExtractedEvent,
  perfs: Performance[],
  source: FieldSource,
  confidence: "detected" | "verify" = "detected",
): void {
  if (perfs.length === 0) return;
  const todayStr = localDateStr(new Date());
  // Hide performances already in the past when there are future ones.
  const future = perfs.filter((p) => p.date >= todayStr);
  const list = future.length ? future : perfs;
  if (list.length === 1) {
    if (list[0].title) ev.title = { value: list[0].title, source, confidence };
    if (list[0].venue && !ev.venue) ev.venue = { value: list[0].venue, source, confidence };
    if (list[0].city && !ev.city) ev.city = { value: list[0].city, source, confidence };
    ev.date = { value: list[0].date, source, confidence };
    if (list[0].time) ev.time = { value: list[0].time, source, confidence };
    ev.performances = [];
  } else {
    ev.performances = list.slice(0, MAX_PERFORMANCES);
  }
}

const TZ_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * ISO 8601 → local date/time as published. Offsets are respected as wall-clock
 * (the site's local time); explicit UTC ("Z") is converted to Israel time.
 * Midnight-without-time sentinel ("T00:00:00") is treated as "no time".
 */
export function splitIsoDateTime(s: string): { date: string; time?: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim());
  if (!m) return null;
  if (m[6] === "Z" && m[4]) {
    const d = new Date(s.trim());
    if (Number.isNaN(d.getTime())) return null;
    const parts = Object.fromEntries(TZ_FMT.formatToParts(d).map((p) => [p.type, p.value]));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  }
  const date = `${m[1]}-${m[2]}-${m[3]}`;
  if (Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) return null;
  const time = m[4] && !(m[4] === "00" && m[5] === "00") ? `${m[4]}:${m[5]}` : undefined;
  return { date, time };
}

type StrKey = "title" | "description" | "venue" | "city" | "address";

function setOr(ev: ExtractedEvent, key: StrKey, value: string, source: FieldSource, confidence: "detected" | "verify"): void {
  if (!value || ev[key]) return;
  ev[key] = { value, source, confidence };
}

function addConflict(field: Extracted<string> | undefined, others: string[]): void {
  if (!field) return;
  const distinct = others.filter((o) => !sameText(o, field.value) && !looseContains(o, field.value));
  if (distinct.length) field.alternatives = [...new Set([...(field.alternatives ?? []), ...distinct])].slice(0, 3);
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
function sameText(a: string, b?: string): boolean {
  return Boolean(b) && norm(a) === norm(b!);
}
function looseContains(a: string, b: string): boolean {
  const x = norm(a);
  const y = norm(b);
  return x.length > 2 && y.length > 2 && (x.includes(y) || y.includes(x));
}

/** "Show name | Habima" → "Show name" (drops the site-name segment). */
export function cleanTitle(title: string, siteName: string, host: string): string {
  if (!title) return "";
  const parts = title.split(/\s+[|·•—–-]\s+|\s*\|\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return title;
  const hostWord = host.split(".")[0];
  const isSite = (p: string) =>
    (siteName && (sameText(p, siteName) || looseContains(p, siteName))) ||
    norm(p).includes(norm(hostWord)) ||
    /כרטיסים|tickets|הזמנת|אתר\s+רשמי|official/i.test(p);
  const kept = parts.filter((p) => !isSite(p));
  return kept.length ? kept.join(" - ") : parts[0];
}

function numAttr(v: string | undefined): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

const NOT_POSTER = /logo|icon|favicon|sprite|avatar|placeholder|blank|pixel|spacer|loader|\.svg(?:$|\?)|facebook\.com\/tr|google-analytics|doubleclick/i;

export function addPoster(
  posters: PosterCandidate[],
  raw: string | undefined,
  source: FieldSource,
  base: string,
  width?: number,
  height?: number,
): void {
  const url = cleanUrl(raw, base);
  if (!url || NOT_POSTER.test(url)) return;
  if (posters.some((p) => p.url === url)) return;
  posters.push({ url, source, width, height });
}

function dedupePosters(list: PosterCandidate[]): PosterCandidate[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    // Same image at different sizes/query strings → keep the first.
    const key = p.url.replace(/[?#].*$/, "").replace(/[-_]\d{2,4}x\d{2,4}(?=\.\w+$)/, "");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function addEmbeddedImages($: CheerioAPI, posters: PosterCandidate[], base: string, title?: string): void {
  const titleWords = (title ?? "").split(/\s+/).filter((w) => w.length > 2).map((w) => w.toLowerCase());
  const scored: Array<{ url: string; score: number }> = [];
  $("main img, article img, img").slice(0, 80).each((_, el) => {
    const img = $(el);
    const src = bestImageSource($, el) || img.attr("src") || img.attr("data-src") || img.attr("data-lazy-src") || "";
    const w = numAttr(img.attr("width"));
    const h = numAttr(img.attr("height"));
    if ((w && w < 150) || (h && h < 150)) return;
    // <picture> often holds a portrait poster crop in another <source>.
    const alt = pictureSources($, el).filter((u) => u !== src);
    const hint = `${img.attr("alt") ?? ""} ${img.attr("class") ?? ""} ${src}`.toLowerCase();
    let score = 0;
    if (/poster|כרזה|cover|hero|banner|main|show|event|featured/.test(hint)) score += 2;
    if (titleWords.some((w2) => hint.includes(w2))) score += 3;
    if (score > 0) {
      scored.push({ url: src, score });
      for (const a of alt.slice(-1)) scored.push({ url: a, score: score - 1 });
    }
  });
  scored
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .forEach((c) => addPoster(posters, c.url, "html", base));
}

type El = Parameters<CheerioAPI>[0];

/** Largest candidate from srcset / <picture><source>. */
function bestImageSource($: CheerioAPI, el: El): string {
  const fromSrcset = largestFromSrcset($(el).attr("srcset") || $(el).attr("data-srcset") || "");
  const sources = pictureSources($, el);
  return sources[0] || fromSrcset;
}

function pictureSources($: CheerioAPI, el: El): string[] {
  const pic = $(el).parent("picture");
  if (!pic.length) return [];
  return pic
    .find("source")
    .map((_, s) => largestFromSrcset($(s).attr("srcset") || $(s).attr("data-srcset") || ""))
    .get()
    .filter(Boolean);
}

function largestFromSrcset(srcset: string): string {
  let best = "";
  let bestW = -1;
  for (const part of srcset.split(/,\s+/)) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = d && /\d/.test(d) ? parseFloat(d) * (d.endsWith("x") ? 1000 : 1) : 0;
    if (w > bestW) {
      best = u;
      bestW = w;
    }
  }
  return best;
}

function isSiteName(t: string, siteName: string, host: string): boolean {
  const hostWord = host.split(".")[0];
  const n = norm(t);
  if ((Boolean(siteName) && sameText(t, siteName)) || n === norm(hostWord)) return true;
  if (/^(?:home|homepage|דף הבית|ראשי)$/i.test(t.trim())) return true;
  // A bare venue name ("Beit Lessin Theatre") is the site, not the event.
  return findKnownVenue(t) !== null && t.split(/\s+/).length <= 4 && /theat|תיאטרון|cinema|קולנוע|club|מועדון/i.test(t);
}

function visibleText($: CheerioAPI): string {
  const body = $("body").clone();
  body.find("script, style, noscript, template, svg, iframe").remove();
  return cleanText(spacedText(body), 60_000);
}

/** Main-content text only (avoids footer/nav dates of unrelated shows). */
function mainText($: CheerioAPI): string {
  let main = $("main, article, [role=main], #main, .main-content").first().clone();
  if (!main.length) main = $("body").clone();
  main.find("script, style, noscript, template, nav, footer, aside, header, form").remove();
  // Lists of OTHER events (carousels, "more shows", badges, menus) would
  // otherwise contribute their dates as if they belonged to this event.
  main.find("*").filter((_, el) => NOISE_CLASS.test(`${$(el).attr("class") ?? ""} ${$(el).attr("id") ?? ""}`)).remove();
  return cleanText(spacedText(main), 30_000);
}

/** .text() glues adjacent elements ("9:30 PM</p><p>Venue" → "PMVenue"). */
function spacedText(node: ReturnType<CheerioAPI>): string {
  node.find("*").append(" ");
  return node.text();
}

const NOISE_CLASS = /(?:^|[\s_-])(?:related|recommend\w*|more|other|similar|carousel|slider|swiper|slick|badge|menu|navbar|nav|footer|header|sidebar|cookie\w*|newsletter|breadcrumbs?|share|social|banner-list|upcoming)(?:$|[\s_-])/i;

const DATE_CLASS = /(?:^|[\s_-])(?:date|day|event-date|show-date|performance-date)(?:$|[\s_-])/i;
const TIME_CLASS = /(?:^|[\s_-])(?:time|hour|start-time|event-time|show-time)(?:$|[\s_-])/i;

/** Pair leaf elements classed "date" with a nearby "time" element. */
function classDateTimePairs($: CheerioAPI, today?: Date): Performance[] {
  const out: Performance[] = [];
  $("[class]").each((_, el) => {
    if (out.length >= MAX_PERFORMANCES) return false;
    const $el = $(el);
    if (!DATE_CLASS.test($el.attr("class") ?? "") || $el.children().length > 3) return;
    if ($el.parents().filter((_, p) => NOISE_CLASS.test(`${$(p).attr("class") ?? ""} ${$(p).attr("id") ?? ""}`)).length) return;
    const text = cleanText($el.text(), 60);
    const date = parseLooseDate(text, today);
    if (!date) return;
    let time = findTimes(text)[0]?.time;
    if (!time) {
      for (const scope of [$el.parent(), $el.parent().parent()]) {
        const t = scope.find("[class]").filter((_, x) => TIME_CLASS.test($(x).attr("class") ?? "")).first();
        const tt = cleanText(t.text(), 30);
        time = findTimes(tt)[0]?.time ?? looseTime(tt);
        if (time) break;
      }
    }
    out.push({ date, time });
  });
  return dedupePerformances(out);
}

function looseTime(s: string): string | undefined {
  const m = /^([01]?\d|2[0-3])[.:]([0-5]\d)$/.exec(s.trim());
  return m ? `${m[1].padStart(2, "0")}:${m[2]}` : undefined;
}

/** A short string that is just a date, incl. bare "14.12" (day-first). */
function parseLooseDate(text: string, today?: Date): string | null {
  if (!text || text.length > 40) return null;
  const found = findDates(text, today);
  if (found.length === 1) return found[0].date;
  const m = /(?:^|\D)(\d{1,2})[./](\d{1,2})(?:[./](\d{2}|\d{4}))?(?:\D|$)/.exec(text);
  if (!m) return null;
  const year = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : "";
  return findDates(year ? `${m[1]}/${m[2]}/${year}` : `${m[1]}/${m[2]}`, today)[0]?.date ?? null;
}

function breadcrumbs($: CheerioAPI): string {
  return cleanText($('[class*="breadcrumb"], nav[aria-label*="breadcrumb" i]').first().text(), 300);
}

function looksJsRendered($: CheerioAPI, text: string): boolean {
  return (
    text.length < 400 ||
    /enable javascript|javascript is (?:required|disabled)|יש לאפשר javascript/i.test(text) ||
    ($("#root, #app, #__next, [ng-app], app-root").length > 0 && text.length < 1500)
  );
}

/** Local YYYY-MM-DD (never toISOString — it shifts to UTC). */
function localDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
