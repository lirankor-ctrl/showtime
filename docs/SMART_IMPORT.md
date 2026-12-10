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
| Shared server core (Deno + Node) | `supabase/functions/_shared/smart-import/` — `netguard.ts` (SSRF rules), `httpClient.ts` (pinned-IP HTTP/1.1 client), `extractHtml.ts`, `adapters.ts`, `textParse.ts`, `sanitize.ts`, `robots.ts`, `imageCheck.ts`, `handler.ts`, `types.ts` |
| Edge Function (production) | `supabase/functions/smart-import/index.ts`, `denoNet.ts`, `deno.json` |
| Local dev endpoint | `server/devSmartImport.ts` (Vite plugin, `npm run dev` only), `server/nodeNet.ts` |
| Client | `src/smartImport/` (`api.ts`, `draft.ts`, `duplicates.ts`, `imageOptimize.ts`, `posterFile.ts`), `src/pages/NewEventChooser.tsx`, `src/pages/SmartImport.tsx`, `src/components/import/*` |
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

## Security

- **Auth:** Supabase gateway JWT check + `auth.getUser()` in the function. No service-role key anywhere.
- **SSRF:** http/https only; ports 80/443 only; no credentials in URLs; internal hostnames (`localhost`, `*.local`, `*.internal`, single-label…) refused; **every DNS answer must be public** (allow-list: public IPv4, IPv6 `2000::/3` minus special ranges) — blocks loopback, RFC1918, CGNAT, link-local / `169.254.169.254` / `fd00:ec2::254` metadata, multicast, IPv4-mapped/6to4/Teredo/NAT64.
- **DNS rebinding:** we resolve, validate, then **connect to the validated IP** ourselves; TLS still verifies the certificate against the real hostname (SNI). Redirects are re-validated hop by hop (max 4).
- **Limits:** page 1.5 MB (truncated, not parsed further), 9 s; robots.txt 64 KB, 4 s (no answer ⇒ stop, don’t fetch the page); image 5 MB, 10 s, rejected not truncated; gzip/deflate output capped (zip-bomb safe); request body ≤ 4 KB.
- **No script execution:** HTML parsed as inert markup; all values cleaned (tags, entities, control & bidi-override chars stripped, lengths capped); URLs must be http(s). React renders text only.
- **Images:** validated by magic bytes (JPEG/PNG/GIF/WEBP/AVIF; SVG refused), served with `nosniff` + `default-src 'none'`.
- **Politeness:** honest User-Agent (`showtime-eventimport`), robots.txt honored, anti-bot pages (Cloudflare/Imperva/CAPTCHA) detected and **not bypassed** — the user gets “לא ניתן לקרוא את האתר באופן אוטומטי” with fallbacks to text/manual.
- **Privacy:** pasted booking text is parsed on-device only; logs contain only error code + hostname.

## Rate limits & cost protection

Enforced in Postgres by `consume_smart_import_quota()` (fails closed if the migration isn’t applied):

| | per user / hour | per user / day | all users / day |
|---|---|---|---|
| Page import | 10 | 30 | 500 |
| Poster download | 20 | 60 | 1000 |

- Requests happen only on an explicit user action; ≤ 2 outbound requests per page import (robots.txt + page, plus redirects), 1 per poster.
- Suggested posters are previewed directly from their public URL (no server cost); only the **chosen** poster is downloaded — once, at save time, after the event exists. Nothing is stored before approval, so cancelling leaves no files.
- Posters are downscaled (≤1600px) and re-encoded as JPEG in the browser before upload → small Storage/bandwidth footprint; the existing upload path removes any previous poster (no orphans).
- Usage rows older than 2 days are deleted on each call (table stays tiny).
- Worst case with the global caps: 500 page fetches (≤1.5 MB) + 1000 poster downloads (≤5 MB) per day ≈ well under ~6 GB/day theoretical max; realistic usage is a few MB/day. Supabase Free plan includes 500K Edge Function invocations/month and 5 GB egress/month — **watch egress** if many users import many large posters; lower the `image` caps in the SQL function if needed.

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
