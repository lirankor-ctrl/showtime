# Smart Event Import

Import an event from a **ticket/event page URL** or from **pasted booking text**
(email, WhatsApp, SMS). The user always reviews, edits and explicitly approves
(“אישור ושמירת האירוע”) before anything is saved.

**Zero additional cost:** no AI/LLM, scraping, OCR, search or image APIs; only
open-source libraries (cheerio) and the existing Supabase project (one Edge
Function + one tiny table).

## Flow

```
Add Event (/events/new) → NewEventChooser
  ├─ הוספה ידנית        → /events/new/manual            (unchanged EventForm)
  ├─ ייבוא חכם מקישור   → /events/new/import/url
  │     URL ──POST──▶ smart-import Edge Function ──▶ extraction JSON
  └─ ייבוא חכם מטקסט    → /events/new/import/text
        text parsed IN THE BROWSER (never sent); optional: only a URL found in
        the text is sent to enrich (poster, venue, category)
                         ▼
        EventForm in review mode ("בדיקה ואישור פרטי האירוע")
        per-field status (זוהה / יש לוודא / לא נמצא / ערכים שונים + source),
        performance picker, poster picker, duplicate check
                         ▼
        AppStore.saveEvent (existing path: subscription accounting intact)
        → chosen poster downloaded once via the proxy, optimized in-browser,
          uploaded via the existing setEventPoster
```

## Files

| Area | Path |
|---|---|
| Shared server core (Deno + Node) | `supabase/functions/_shared/smart-import/` — `netguard.ts` (SSRF rules), `httpClient.ts` (pinned-IP HTTP/1.1 client), `extractHtml.ts`, `adapters.ts`, `textParse.ts`, `ticketFields.ts`, `cinemas.ts`, `officialFilms.ts`, `sanitize.ts`, `robots.ts`, `imageCheck.ts`, `handler.ts`, `types.ts` |
| Edge Function (production) | `supabase/functions/smart-import/index.ts`, `denoNet.ts`, `deno.json` |
| Local dev endpoint | `server/devSmartImport.ts` (Vite plugin, `npm run dev` only), `server/nodeNet.ts` |
| Client | `src/smartImport/` (`api.ts`, `draft.ts`, `duplicates.ts`, `imageOptimize.ts`, `posterFile.ts`, `posterSave.ts`, `posterErrors.ts`, `pendingPoster.ts`), `src/components/PosterRecovery.tsx`, `src/pages/NewEventChooser.tsx`, `src/pages/SmartImport.tsx`, `src/components/import/*` |
| DB | `supabase/migrations/20261210_smart_import_quota.sql` (also mirrored in `schema.sql`) |
| Tests | `tests/**` (`npm test`), real sites: `npm run test:sites -- <url…>` |

## Extraction priority

1. Schema.org Event (JSON-LD, incl. `@graph`, arrays, `subEvent`) and Movie/TheaterPlay works
2. Schema.org microdata (`itemtype=…/Event`)
3. Open Graph (`og:title`, `og:image`, `event:start_time`, …)
4. HTML meta (`<title>`, description, canonical, `twitter:image`, `image_src`)
5. Semantic HTML (`<time datetime>`, `.date`/`.time` pairs, `<address>`, `<picture>`/`srcset`)
6. Site adapters (`adapters.ts`) — currently domain defaults (venue/city/category) for Habima, Cameri, Beit Lessin, Gesher, Haifa, Be'er Sheva theatres, cinemas, Zappa, Barby, IPO
7. Hebrew/English text parsing of the main content (noise containers — menus, carousels, “more shows”, footers — are stripped first)

Never invented: price paid (advertised price is only shown as a hint), ticket
count, seats, or which performance was bought (2+ performances ⇒ picker, date
left empty until chosen). Off-quarter-hour times (e.g. 19:10) are kept as-is.

## Electronic tickets (e.g. tickets.habima.co.il/edocument/…)

E-ticket pages are empty JavaScript shells: the browser loads the booking afterwards from a
same-origin JSON endpoint (`/api/edocument/<key>?id=<id>`). `privateLinks.ts` recognises the
link; `handler.importTicket` reads that endpoint (robots.txt honoured, via `safeFetch`) and
`edocument.ts` copies an **allow-list** of fields: show name, date/time, venue, city, address,
ticket count, hall/row/seats, and the price when the document states it (a ₪0 subscription
redemption is reported as such, never as a price). Barcodes, reservation identifiers, customer
data and rotating-barcode settings are never read into the result.

**Poster:** e-tickets usually have none, so `officialSites.ts` looks the show up on the venue's
**official** site: only the show *name* is used, only the venue's public sitemap is read (no
search engines), the slug must equal the name exactly and the page title must confirm it;
portrait images are preferred over banners. No exact match → no poster (never a guess).

**The event link is always the exact link the user pasted** (query string included; for text
import, the link found in the text), so a saved e-ticket event opens the user's actual tickets.
The public show page is only used behind the scenes for the poster. Private ticket links live
only in the owner's `events` row (RLS: `auth.uid() = user_id` for every operation), are
**removed from share payloads** (`data/shares.ts#shareableTicketUrl`, also applied when a share
is accepted), travel to the Edge Function only in the POST body, and are never logged.
Currently configured: Habima.

Requests per e-ticket import: ticket robots.txt + document + official robots.txt + sitemap +
show page = 5, still counted as one page import.

**No headless browser:** Playwright/Chromium can't run on Supabase Edge Functions; it would need a
separate paid server, and a browser executing page scripts makes its own network requests outside
the pinned-IP SSRF guard. Not needed here, since the data endpoint the page itself uses is enough.

## Ticket PDFs (on-device)

Text import has “העלאת כרטיס PDF”: pdf.js (Apache-2.0, legacy build for older iPhones) extracts
the text **in the browser** — the file is never uploaded — into the text box for the user to
review, then the usual local parser runs. Hebrew stored in visual order (which pdf.js returns
reversed) is detected via final letters (ם ן ץ ף ך) and restored. Scanned/image-only PDFs have no
text: there is no OCR (it would need a large model or a paid service) — the user is told to type
the details. pdf.js (~1.8 MB) is lazy-loaded and excluded from the PWA precache.
Runs separated by a wide gap (> ~12 characters: a column break) are joined with a **tab**, so
one column's value is never glued to the other column's label.

## Cinema tickets & labelled fields

`ticketFields.ts` reads labelled fields ("שם הסרט:", "Movie title:", "אולם", "שורה", "כיסא",
"שם הלקוח:", …) in the layouts PDF extraction produces for RTL documents: label→value,
mirrored value→label (`אני רוקי :שם הסרט`), label alone with the value on the next line or in
the same column of the next row, several pairs per line, and label rows over value rows (tables).

**The title is never the customer's name:** names under customer labels and in greetings
("שלום …", "Dear …") are collected and any title candidate equal to / contained in them is
rejected, as are codes, dates, prices, contact details, cinema/venue names and boilerplate. If a
customer label has lost its value (displaced layout), a title from across a column gap is
skipped and any title is marked "יש לוודא". No reliable title → the field stays empty and the
review screen asks for it. `cinemas.ts` recognises Planet / Yes Planet, Cinema City, HOT
Cinema, Lev, Rav-Hen, Movieland, Globus Max and cinematheques (chain + branch as written → venue,
branch → city); a movie label or a cinema ⇒ category "סרט".

### Official movie posters (Planet)

`officialFilms.ts`: for a cinema whose chain publishes a film list (currently **Planet** —
`planetcinema.co.il`'s public `/il/data-api-service/…/films` JSON, the data its own homepage
uses; robots.txt honoured), the app requests `{ mode: "films", chain }` — **only the chain id,
nothing from the ticket** — and matches the ticket's title against the list **on the device**
(exact name; version words like מדובב/3D/IMAX ignored; release year breaks ties; ambiguous →
no match). A match confirms the title and puts the cinema's official poster first; if the parsed
title doesn't match but exactly one film's name appears on the ticket, that name is offered (the
parsed value stays as a one-tap alternative). Counted as one page import. Site-wide images
(logos, `cinema_card`, share cards, placeholders) are never offered as posters.

## Saving the poster (after approval)

`posterSave.ts#savePosterForEvent`: download through the proxy → validate + resize/re-encode in
the browser (≤ 1200 px, JPEG) → upload to Storage → link the path to the event
(`AppStore.setEventPoster`: upload **then** link **then** delete old files — a failure never
leaves the event pointing at a deleted image, and an unlinked upload is removed).

- The default suggestion failing → the other suggestions are tried in order and the event page
  says a different poster was saved. A poster the **user picked** is never swapped.
- Any failure keeps the event and the choice (`pendingPoster.ts`; public URL in localStorage,
  a downloaded/own file in memory). The event page shows `PosterRecovery`: the exact reason
  (too large, site refuses, quota, timeout, invalid image, Storage upload…), **ניסיון חוזר**
  (an upload failure retries without downloading again), the other suggestions, upload from
  the device, or "ללא כרזה". Nothing is re-imported or recreated.
- The proxy now prefers WebP/JPEG/PNG over AVIF (older iPhones can't re-encode AVIF).

## Security

- **Auth:** Supabase gateway JWT check + `auth.getUser()` in the function. No service-role key anywhere.
- **SSRF:** http/https only; ports 80/443 only; no credentials in URLs; internal hostnames (`localhost`, `*.local`, `*.internal`, single-label…) refused; **every DNS answer must be public** (allow-list: public IPv4, IPv6 `2000::/3` minus special ranges) — blocks loopback, RFC1918, CGNAT, link-local / `169.254.169.254` / `fd00:ec2::254` metadata, multicast, IPv4-mapped/6to4/Teredo/NAT64.
- **DNS rebinding:** we resolve, validate, then **connect to the validated IP** ourselves; TLS still verifies the certificate against the real hostname (SNI). Redirects are re-validated hop by hop (max 4).
- **Limits:** page 1.5 MB (truncated, not parsed further), 9 s; robots.txt 64 KB, 4 s (no answer ⇒ stop, don’t fetch the page); image 1 MB (configurable, hard ceiling 5 MB), 10 s, rejected not truncated; gzip/deflate output capped (zip-bomb safe); request body ≤ 4 KB.
- **No script execution:** HTML parsed as inert markup; all values cleaned (tags, entities, control & bidi-override chars stripped, lengths capped); URLs must be http(s). React renders text only.
- **Images:** validated by magic bytes (JPEG/PNG/GIF/WEBP/AVIF; SVG refused), served with `nosniff` + `default-src 'none'`.
- **Politeness:** honest User-Agent (`showtime-eventimport`), robots.txt honored, anti-bot pages (Cloudflare/Imperva/CAPTCHA) detected and **not bypassed** — the user gets “לא ניתן לקרוא את האתר באופן אוטומטי” with fallbacks to text/manual.
- **Privacy:** pasted booking text is parsed on-device only; logs contain only error code + hostname.

## Rate limits & cost protection

All defaults live in `supabase/functions/_shared/smart-import/config.ts`.

| Limit | Default | Enforced | How to change |
|---|---|---|---|
| Page imports per user | 5 / hour, 10 / day | Postgres (server) | `update public.smart_import_limits set per_hour=…, per_day=… where kind='page'` |
| Poster downloads per user | 5 / hour, 15 / day | Postgres (server) | same, `kind='image'` |
| Page imports, all users | 100 / day | Postgres (server) | `global_per_day` |
| Poster downloads, all users | 60 / day | Postgres (server) | `global_per_day` |
| Remote poster size | 1 MB | Edge Function (server) | secret `SMART_IMPORT_IMAGE_MAX_BYTES` (clamped 100 KB – 5 MB) |
| Stored poster size | 1200 px longest edge, JPEG 0.85 | Browser, before upload | `POSTER_MAX_EDGE` in config.ts |

**Why the quotas can't be bypassed:** the function runs `consume_smart_import_quota()` before
any outbound request, as the signed-in user. Both tables have RLS on with no policies, so a
user can't read, insert, delete or update usage rows or limits (even with the anon key and
their own JWT); the function counts per user **and** globally under an advisory lock (no race
past the limit); unknown kinds, anonymous calls and a missing limits row all return false;
any RPC error makes the Edge Function refuse (fail closed). Setting a limit to 0 switches that
part of the feature off instantly. Proven against real Postgres in `tests/quotaSql.test.ts`.

**Poster resolution is a cost control, not a security boundary:** uploads go from the browser
straight to Storage (existing `setEventPoster` path, RLS-protected), so a modified client
could upload a larger image of its *own* poster. It only affects that user's own storage.

### Monthly cost under these limits (Supabase Free plan)

| Resource | Worst case (every cap hit every day) | Realistic | Free plan includes |
|---|---|---|---|
| Edge Function invocations | 200/day ≈ 6,000/month | far less | 500,000/month |
| Function egress (poster bytes back to browser) | 60 × 1 MB × 30 ≈ **1.8 GB** | posters are ~0.2–0.5 MB → ~0.4–0.9 GB | 5 GB/month (shared with the whole app) |
| Function egress (page JSON) | 100 × ~10 KB × 30 ≈ 30 MB | — | (same) |
| Inbound page/image downloads | ≤ 3,000 × 1.5 MB (+ ≤ 4 lookup requests each) + 1,800 × 1 MB | — | ingress isn't billed |
| Database | 2 tiny tables, rows deleted after 2 days (< 1 MB) | — | 500 MB |
| Storage | 1 optimized poster per saved event (~100–300 KB) | — | 1 GB |

Worst case (every cap hit every single day) the feature adds ≈ 1.8 GB/month of egress — within
the Free plan's 5 GB, but that quota is shared with the rest of the app (photos, posters, API).
On the Free plan, going over quota doesn't bill (usage warnings / restrictions). On a paid plan
egress beyond the included amount is billed per GB, so check the plan; lower
`global_per_day` or `SMART_IMPORT_IMAGE_MAX_BYTES` to tighten further.

## Deploying (requires approval — NOT done)

1. Run `supabase/migrations/20261210_smart_import_quota.sql` in the Supabase SQL editor.
2. `supabase functions deploy smart-import` (Supabase CLI; JWT verification stays on by default). `SUPABASE_URL` / `SUPABASE_ANON_KEY` are provided to functions automatically.
3. Merge the branch and deploy the frontend as usual. Optional override: `VITE_SMART_IMPORT_URL`.

Until steps 1–2 are done, production users would see “הייבוא החכם עדיין לא הופעל בשרת” — manual entry is unaffected.

## Local testing

```bash
npm run dev           # /api/smart-import runs locally (same handler, Node sockets)
npm test              # unit + integration + UI tests
npm run test:sites -- https://www.habima.co.il/shows/...   # real pages, no images
```

The dev endpoint uses the quota RPC if present, otherwise an in-memory dev-only limiter with the same limits.
