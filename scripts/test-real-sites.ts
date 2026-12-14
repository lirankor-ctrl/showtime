// Manual check against real public event pages, using the exact production
// handler (Node sockets instead of Deno). Run:  npm run test:sites [url ...]
// One page request (+ robots.txt) per URL; no images are downloaded.

import { handleSmartImport } from "../supabase/functions/_shared/smart-import/handler.ts";
import { nodeNetDeps } from "../server/nodeNet.ts";

const urls = process.argv.slice(2);
if (!urls.length) {
  console.error("usage: npm run test:sites -- <url> [url ...]");
  process.exit(1);
}

for (const url of urls) {
  const started = Date.now();
  const r = await handleSmartImport({ mode: "page", url }, { net: nodeNetDeps, consumeQuota: async () => true });
  const ms = Date.now() - started;
  if (!("json" in r)) continue;
  const j = r.json;
  if (!j.ok) {
    console.log(`\n✗ ${url}\n  ${r.status} ${j.code} (${ms}ms)`);
    continue;
  }
  const e = j.event;
  const f = (x?: { value: unknown; source: string; confidence: string; alternatives?: unknown[] }) =>
    x ? `${String(x.value).slice(0, 70)}  [${x.source}/${x.confidence}]${x.alternatives ? ` alt=${JSON.stringify(x.alternatives).slice(0, 80)}` : ""}` : "—";
  console.log(`\n✓ ${url}  (${ms}ms)`);
  console.log(`  title:    ${f(e.title)}`);
  console.log(`  category: ${f(e.category)}`);
  console.log(`  date:     ${f(e.date)}   time: ${f(e.time)}`);
  console.log(`  venue:    ${f(e.venue)}   city: ${f(e.city)}`);
  console.log(`  address:  ${f(e.address)}`);
  console.log(`  price:    ${f(e.advertisedPrice)}`);
  console.log(`  desc:     ${e.description ? e.description.value.slice(0, 60).replace(/\n/g, " ") + "…" : "—"}`);
  console.log(`  performances: ${e.performances.length}${e.performances.length ? " e.g. " + JSON.stringify(e.performances.slice(0, 3)) : ""}`);
  console.log(`  posters: ${e.posters.length}${e.posters.length ? " " + e.posters.slice(0, 2).map((p) => `${p.source}:${p.url.slice(0, 90)}`).join(" | ") : ""}`);
  if (j.notes.length) console.log(`  notes: ${j.notes.join(" / ")}`);
}
