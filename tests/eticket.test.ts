// Electronic tickets ("edocument" box-office pages) — synthetic data with the
// same structure as a real Habima e-ticket; all identifiers are fake.
import { describe, expect, it, vi } from "vitest";
import { describeSeats, parseEDocument } from "../supabase/functions/_shared/smart-import/edocument";
import { handleSmartImport, type HandlerDeps } from "../supabase/functions/_shared/smart-import/handler";
import {
  matchShowInSitemap,
  officialSiteFor,
  pageConfirmsShow,
  portraitFirst,
} from "../supabase/functions/_shared/smart-import/officialSites";
import { eDocumentRef, isPrivateTicketUrl } from "../supabase/functions/_shared/smart-import/privateLinks";
import { buildDraft } from "../src/smartImport/draft";
import { buildSharePayload, shareableTicketUrl, sharedPayloadToEvent } from "../src/data/shares";
import type { ShowEvent } from "../src/types";
import { fakeNet } from "./helpers/fakeNet";

const KEY = "00000000-1111-4222-8333-444444444444";
const ID = "123456789012345";
const TICKET_URL = `https://tickets.habima.co.il/edocument/${KEY}/?id=${ID}`;
const BARCODE = "FAKEBARCODE0000000000000000001";
const RESERVATION = "998877665544332";

function ticket(over: Record<string, unknown> = {}) {
  return {
    reservationIdentifier: RESERVATION,
    reservationIdentifierFormatted: "99-887766-5544332",
    featureName: "החבורה",
    ticketName: "מימוש מנוי",
    displayName: "מימוש מנוי",
    amount: 0,
    hideTicketPrice: 0,
    venueName: "אולם מסקין",
    sectionName: "אולם",
    locationHeader1: "תיאטרון הבימה",
    locationSubheader1: 'שדרות תרס"ט 2',
    locationSubheader2: "תל אביב",
    row: "6",
    seat: "4",
    rowLabel: "",
    seatLabel: "",
    presentationDateTime: "2026-12-28 20:00:00",
    barcode: BARCODE,
    featureImageUrl: "",
    featureCoverImageUrl: "",
    ...over,
  };
}
const doc = (tickets: unknown[], extra: Record<string, unknown> = {}) => ({
  document: { typeId: 2, reservationIsCancelled: false, tickets, rotatingBarcodeSettings: { timeoutInSeconds: 30 }, ...extra },
});

describe("private ticket links", () => {
  it("recognises edocument links and builds the same-origin document endpoint", () => {
    const ref = eDocumentRef(new URL(TICKET_URL));
    expect(ref?.apiUrl.href).toBe(`https://tickets.habima.co.il/api/edocument/${KEY}?id=${ID}`);
    expect(eDocumentRef(new URL(`https://tickets.habima.co.il/edocument/${KEY}/`))).toBeNull(); // no id
    expect(eDocumentRef(new URL(`https://tickets.habima.co.il/edocument/${KEY}/?id=1;drop`))).toBeNull();
    expect(eDocumentRef(new URL("https://www.habima.co.il/shows/x/"))).toBeNull();
  });

  it("classifies personal links as private, public event pages as public", () => {
    expect(isPrivateTicketUrl(TICKET_URL)).toBe(true);
    expect(isPrivateTicketUrl("https://box.example.co.il/order/abc?token=1")).toBe(true);
    expect(isPrivateTicketUrl("https://www.habima.co.il/shows/החבורה/")).toBe(false);
    expect(isPrivateTicketUrl("https://www.cinema-city.co.il/movie/6626")).toBe(false);
  });
});

describe("parseEDocument", () => {
  it("extracts the booking and nothing private", () => {
    const r = parseEDocument(doc([ticket(), ticket({ seat: "5" })]), "https://tickets.habima.co.il");
    if (!r.ok) throw new Error("expected ok");
    const e = r.event;
    expect(e.title).toMatchObject({ value: "החבורה", source: "ticket", confidence: "detected" });
    expect(e.date?.value).toBe("2026-12-28");
    expect(e.time?.value).toBe("20:00");
    expect(e.venue?.value).toBe("תיאטרון הבימה");
    expect(e.city?.value).toBe("תל אביב");
    expect(e.address?.value).toBe('שדרות תרס"ט 2');
    expect(e.ticketsCount?.value).toBe(2);
    expect(e.seats?.value).toBe("אולם מסקין · שורה 6 · מושבים 4, 5");
    expect(e.totalPaid).toBeUndefined(); // ₪0 subscription redemption ≠ a price
    expect(r.notes.join(" ")).toContain("מנוי");
    const out = JSON.stringify(r);
    for (const secret of [BARCODE, RESERVATION, "99-887766-5544332", ID, "rotatingBarcode"]) expect(out).not.toContain(secret);
  });

  it("uses the actual paid price when stated, and respects hidden prices", () => {
    const paid = parseEDocument(doc([ticket({ amount: 189 }), ticket({ amount: 189, seat: "5" })]), "https://t.co.il");
    expect(paid.ok && paid.event.totalPaid?.value).toBe(378);
    expect(paid.ok && paid.event.pricePerTicket?.value).toBe(189);
    const mixed = parseEDocument(doc([ticket({ amount: 189 }), ticket({ amount: 120, seat: "5" })]), "https://t.co.il");
    expect(mixed.ok && mixed.event.totalPaid?.value).toBe(309);
    expect(mixed.ok && mixed.event.pricePerTicket).toBeUndefined();
    const hidden = parseEDocument(doc([ticket({ amount: 189, hideTicketPrice: 1 })]), "https://t.co.il");
    expect(hidden.ok && hidden.event.totalPaid).toBeUndefined();
  });

  it("several rows and a single seat", () => {
    const t = (row: string, seat: string) => ({ ...base, row, seat });
    const base = { title: "x", date: "", time: "", venue: "", hall: "", section: "יציע", city: "", address: "", amount: null, ticketType: "", image: "" };
    expect(describeSeats([t("3", "7")])).toBe("אזור יציע · שורה 3 · מושב 7");
    expect(describeSeats([t("3", "10"), t("3", "9"), t("4", "1")])).toBe("אזור יציע · שורה 3 · מושבים 9, 10 · שורה 4 · מושב 1");
  });

  it("cancelled, login-required, empty and malformed documents", () => {
    expect(parseEDocument(doc([ticket()], { reservationIsCancelled: true }), "https://t")).toEqual({ ok: false, reason: "cancelled" });
    expect(parseEDocument({ isCustomerRequired: true, document: { tickets: [ticket()] } }, "https://t")).toMatchObject({ ok: false });
    expect(parseEDocument(doc([]), "https://t")).toMatchObject({ ok: false, reason: "unavailable" });
    expect(parseEDocument(doc([{ featureName: "x" }]), "https://t")).toMatchObject({ ok: false });
    expect(parseEDocument("<html>", "https://t")).toMatchObject({ ok: false });
  });

  it("tickets for different shows become a choice, not a guess", () => {
    const r = parseEDocument(doc([ticket(), ticket({ featureName: "אחר", presentationDateTime: "2027-01-05 21:00:00" })]), "https://t");
    expect(r.ok && r.event.performances).toHaveLength(2);
    expect(r.ok && r.event.date).toBeUndefined();
  });

  it("sanitizes hostile strings", () => {
    const r = parseEDocument(doc([ticket({ featureName: '<img src=x onerror=alert(1)>החבורה‮' })]), "https://t");
    expect(r.ok && r.event.title?.value).toBe("החבורה");
  });
});

describe("official-site poster lookup", () => {
  const site = officialSiteFor("tickets.habima.co.il")!;
  const sitemap = `<?xml version="1.0"?><urlset>
    <url><loc>https://www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94/</loc></url>
    <url><loc>https://www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94-%d7%94%d7%a6%d7%a2%d7%99%d7%a8%d7%94/</loc></url>
    <url><loc>https://evil.example/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94/</loc></url>
  </urlset>`;

  it("matches the exact show name only", () => {
    expect(site.origin).toBe("https://www.habima.co.il");
    expect(officialSiteFor("www.cameri.co.il")).toBeNull();
    expect(decodeURI(matchShowInSitemap(sitemap, "החבורה", site) ?? "")).toBe("https://www.habima.co.il/shows/החבורה/");
    expect(decodeURI(matchShowInSitemap(sitemap, "״החבורה הצעירה״", site) ?? "")).toContain("החבורה-הצעירה");
    expect(matchShowInSitemap(sitemap, "חבורה", site)).toBeNull();
    expect(matchShowInSitemap(sitemap, "המלט", site)).toBeNull();
    const dup = sitemap.replace("</urlset>", "<url><loc>https://www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94-2/</loc></url></urlset>");
    expect(matchShowInSitemap(dup, "החבורה", site)).not.toBeNull(); // "-2" slug ≠ name; still unique
  });

  it("requires the page title to confirm the show", () => {
    expect(pageConfirmsShow("החבורה", "החבורה")).toBe(true);
    expect(pageConfirmsShow("החבורה – הבימה", "החבורה")).toBe(true);
    expect(pageConfirmsShow("החבורה הצעירה", "החבורה")).toBe(true);
    expect(pageConfirmsShow("עמוד ראשי", "החבורה")).toBe(false);
    expect(pageConfirmsShow(undefined, "החבורה")).toBe(false);
  });

  it("puts portrait posters before wide banners", () => {
    const list = portraitFirst([
      { url: "https://x/1920X700-show.jpg" },
      { url: "https://x/plain.jpg" },
      { url: "https://x/496X818-show.jpg" },
    ]);
    expect(list.map((p) => p.url.split("/").pop())).toEqual(["496X818-show.jpg", "plain.jpg", "1920X700-show.jpg"]);
  });
});

describe("handler: electronic ticket end-to-end (fake network)", () => {
  const SHOW = "https://www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94/";
  const json = (body: unknown) => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const routes = () => ({
    "tickets.habima.co.il/robots.txt": { headers: { "Content-Type": "text/plain" }, body: "User-agent: *\nDisallow:" },
    [`tickets.habima.co.il/api/edocument/${KEY}?id=${ID}`]: json(doc([ticket(), ticket({ seat: "5" })])),
    "www.habima.co.il/robots.txt": { headers: { "Content-Type": "text/plain" }, body: "User-agent: *\nDisallow:" },
    "www.habima.co.il/shows-sitemap.xml": {
      headers: { "Content-Type": "application/xml" },
      body: `<urlset><url><loc>${SHOW}</loc></url></urlset>`,
    },
    "www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94/": {
      headers: { "Content-Type": "text/html; charset=utf-8" },
      body: `<html><head><meta property="og:title" content="החבורה">
        <meta property="og:image" content="https://www.habima.co.il/wp-content/uploads/1920X700-x.jpg"></head>
        <body><img src="/wp-content/uploads/496X818-x.jpg" alt="החבורה"></body></html>`,
    },
  });

  function depsWith(net: ReturnType<typeof fakeNet>) {
    const log = vi.fn();
    const d: HandlerDeps = { net, consumeQuota: vi.fn(async () => true), log };
    return { d, log };
  }

  it("imports the booking, finds the official poster, never returns or logs the private link", async () => {
    const net = fakeNet(routes());
    const { d, log } = depsWith(net);
    const r = await handleSmartImport({ mode: "page", url: TICKET_URL }, d);
    if (!("json" in r) || !r.json.ok) throw new Error(JSON.stringify(r));
    expect(r.json.kind).toBe("ticket");
    expect(r.json.event.title?.value).toBe("החבורה");
    expect(r.json.event.seats?.value).toContain("שורה 6");
    expect(r.json.event.url).toMatchObject({ value: SHOW, source: "official" });
    expect(r.json.finalUrl).toBe(SHOW);
    expect(r.json.event.posters[0].url).toContain("496X818");
    expect(r.json.event.posters.every((p) => p.source === "official")).toBe(true);
    expect(d.consumeQuota).toHaveBeenCalledTimes(1);
    // Only the box office saw the ticket id; the official site got the show name only.
    expect(net.requests.filter((u) => u.includes(ID))).toEqual([`tickets.habima.co.il/api/edocument/${KEY}?id=${ID}`]);
    expect(net.requests.length).toBeLessThanOrEqual(5);
    const out = JSON.stringify(r.json) + JSON.stringify(log.mock.calls);
    for (const secret of [ID, KEY, BARCODE, RESERVATION]) expect(out).not.toContain(secret);
  });

  it("no exact official match → no poster (never an unrelated one)", async () => {
    const rt = routes();
    rt["www.habima.co.il/shows-sitemap.xml"].body = `<urlset><url><loc>https://www.habima.co.il/shows/%d7%90/</loc></url></urlset>`;
    const r = await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(rt)).d);
    expect("json" in r && r.json.ok && r.json.event.posters).toEqual([]);
    expect("json" in r && r.json.ok && r.json.event.url).toBeUndefined();
    expect("json" in r && r.json.ok && r.json.notes.join(" ")).toContain("לא נמצאה כרזה");
  });

  it("official page that doesn't confirm the show is rejected", async () => {
    const rt = routes();
    rt["www.habima.co.il/shows/%d7%94%d7%97%d7%91%d7%95%d7%a8%d7%94/"].body = `<html><head><meta property="og:title" content="עמוד ראשי"><meta property="og:image" content="https://www.habima.co.il/a.jpg"></head></html>`;
    const r = await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(rt)).d);
    expect("json" in r && r.json.ok && r.json.event.posters).toEqual([]);
  });

  it("official-site failures don't break the import", async () => {
    const rt: Record<string, unknown> = routes();
    rt["www.habima.co.il/shows-sitemap.xml"] = "hang";
    const r = await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(rt as never)).d);
    expect("json" in r && r.json.ok && r.json.event.title?.value).toBe("החבורה");
  }, 20_000);

  it("respects robots.txt and reports unavailable / cancelled tickets", async () => {
    const blocked = routes();
    blocked["tickets.habima.co.il/robots.txt"].body = "User-agent: *\nDisallow: /api/";
    expect(await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(blocked)).d)).toMatchObject({
      json: { code: "robots_disallowed" },
    });
    const missing = routes();
    delete (missing as Record<string, unknown>)[`tickets.habima.co.il/api/edocument/${KEY}?id=${ID}`];
    expect(await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(missing)).d)).toMatchObject({
      json: { code: "ticket_unavailable" },
    });
    const cancelled = routes();
    cancelled[`tickets.habima.co.il/api/edocument/${KEY}?id=${ID}`] = json(doc([ticket()], { reservationIsCancelled: true }));
    expect(await handleSmartImport({ mode: "page", url: TICKET_URL }, depsWith(fakeNet(cancelled)).d)).toMatchObject({
      json: { code: "ticket_cancelled" },
    });
  });
});

describe("the original link is kept; sharing never copies a private one", () => {
  const official = { value: "https://www.habima.co.il/shows/x/", source: "official", confidence: "detected" } as const;

  it("an e-ticket import keeps the exact pasted link, not the public page", () => {
    const d = buildDraft({ performances: [], posters: [], url: official }, "url", TICKET_URL);
    expect(d.form.ticketUrl).toBe(TICKET_URL);
    expect(d.status.ticketUrl).toMatchObject({ state: "detected", source: "url" });
    expect(d.status.ticketUrl?.hint).toContain("נשמר רק אצלך");
  });

  it("any pasted link is kept verbatim (no re-encoding, no added slash)", () => {
    const pasted = "https://www.habima.co.il/shows/החבורה?utm=x&a=1";
    expect(buildDraft({ performances: [], posters: [] }, "url", pasted).form.ticketUrl).toBe(pasted);
    expect(buildDraft({ performances: [], posters: [] }, "url", pasted).status.ticketUrl?.hint).toBeUndefined();
  });

  it("a link found in pasted text is kept too; without one, the page link is used", () => {
    const fromText = buildDraft({ performances: [], posters: [], url: official }, "text", TICKET_URL);
    expect(fromText.form.ticketUrl).toBe(TICKET_URL);
    expect(buildDraft({ performances: [], posters: [], url: official }, "url").form.ticketUrl).toBe(official.value);
  });

  it("sharing leaves out private ticket links (outgoing and on accept), keeps public ones", () => {
    const ev = { id: "1", title: "החבורה", category: "play", date: "2026-12-28", createdAt: 0, updatedAt: 0 } as unknown as ShowEvent;
    expect(buildSharePayload({ ...ev, ticketUrl: TICKET_URL }, "me").ticketUrl).toBeUndefined();
    expect(JSON.stringify(buildSharePayload({ ...ev, ticketUrl: TICKET_URL }, "me"))).not.toContain(ID);
    expect(buildSharePayload({ ...ev, ticketUrl: official.value }, "me").ticketUrl).toBe(official.value);
    const legacy = { ...buildSharePayload(ev, "me"), ticketUrl: TICKET_URL };
    expect(sharedPayloadToEvent(legacy).ticketUrl).toBeUndefined();
    expect(shareableTicketUrl(undefined)).toBeUndefined();
  });
});
