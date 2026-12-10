import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cleanTitle, extractFromHtml, splitIsoDateTime } from "../supabase/functions/_shared/smart-import/extractHtml";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const today = new Date(2026, 11, 10);
const run = (name: string, url = "https://www.example.com/event") => extractFromHtml(fixture(name), url, { today });

describe("JSON-LD (Hebrew page)", () => {
  const { event: e } = run("jsonld-hebrew.html", "https://www.habima.co.il/shows/anna/");
  it("extracts the core fields as detected", () => {
    expect(e.title).toMatchObject({ value: "אנה קרנינה", source: "jsonld", confidence: "detected" });
    expect(e.date).toMatchObject({ value: "2027-03-14", source: "jsonld" });
    expect(e.time?.value).toBe("20:30");
    expect(e.venue?.value).toBe("תיאטרון הבימה");
    expect(e.city?.value).toBe("תל אביב"); // normalized from "תל אביב-יפו"
    expect(e.address?.value).toContain("כיכר הבימה 2");
    expect(e.category?.value).toBe("play");
    expect(e.description?.value).toContain("טולסטוי");
  });
  it("keeps advertised price separate (never as paid price)", () => {
    expect(e.advertisedPrice?.value).toBe("129–249₪");
    expect(e.pricePerTicket).toBeUndefined();
    expect(e.totalPaid).toBeUndefined();
  });
  it("orders poster candidates JSON-LD first, then Open Graph", () => {
    expect(e.posters.map((p) => p.source)).toEqual(["jsonld", "opengraph"]);
    expect(e.posters[1].url).toBe("https://www.habima.co.il/wp-content/uploads/anna-og.jpg");
  });
  it("has a single performance → no picker", () => expect(e.performances).toEqual([]));
});

describe("Open Graph + text (English page)", () => {
  const { event: e } = run("og-english.html");
  it("cleans the site suffix from the title", () => expect(e.title?.value).toBe("Jazz Night with The Trio"));
  it("uses canonical URL and OG image", () => {
    expect(e.url?.value).toBe("https://www.example.com/events/jazz-night?utm_source=x");
    expect(e.posters[0]).toMatchObject({ url: "https://cdn.example.com/jazz-night.jpg", width: 1200, height: 630 });
  });
  it("parses the date/time from main text only (ignores footer)", () => {
    expect(e.date).toMatchObject({ value: "2027-02-04", source: "text", confidence: "verify" });
    expect(e.time?.value).toBe("21:30");
  });
  it("infers category and adapter venue", () => {
    expect(e.category?.value).toBe("concert");
  });
});

describe("multiple performances", () => {
  const { event: e } = run("multi-performance.html", "https://www.leaan.co.il/x");
  it("lists every performance with venue + exact time, chooses none", () => {
    expect(e.performances).toHaveLength(3);
    expect(e.performances[2]).toEqual({ date: "2027-02-17", time: "19:10", venue: "אולם תמוז", city: "באר שבע" });
    expect(e.date).toBeUndefined();
    expect(e.time).toBeUndefined();
  });
  it("flags differing venues as alternatives", () => {
    expect(e.venue?.alternatives).toEqual(["יד לבנים", "אולם תמוז"]);
  });
});

describe("listing page (different events)", () => {
  const { event: e, notes } = run("listing.html");
  it("labels each performance with its own title and notes the listing", () => {
    expect(e.performances.map((p) => p.title)).toEqual(["שלום חנוך", "ריטה"]);
    expect(e.performances.map((p) => p.city)).toEqual(["תל אביב", "ירושלים"]);
    expect(notes.join(" ")).toContain("כמה אירועים שונים");
  });
  it("does not pre-fill the first event's details", () => {
    expect(e.title).toBeUndefined();
    expect(e.venue).toBeUndefined();
  });
});

describe("missing data", () => {
  const { event: e } = run("no-date-no-poster.html", "https://www.gesher-theatre.co.il/he/x");
  it("does not invent a date, time or poster", () => {
    expect(e.title?.value).toBe("הדיבוק");
    expect(e.date).toBeUndefined();
    expect(e.time).toBeUndefined();
    expect(e.performances).toEqual([]);
    expect(e.posters).toEqual([]);
  });
  it("uses the site adapter for venue (to verify)", () => {
    expect(e.venue).toMatchObject({ value: "תיאטרון גשר", source: "adapter", confidence: "verify" });
  });
});

describe("semantic HTML", () => {
  it("reads <time datetime> performances and <picture> sources", () => {
    const { event: e } = run("time-elements.html", "https://www.habima.co.il/shows/x/");
    expect(e.title?.value).toBe("בית בובות");
    expect(e.performances).toEqual([
      { date: "2027-01-01", time: "12:30" },
      { date: "2027-01-02", time: "20:00" },
    ]);
    expect(e.posters.map((p) => p.url)).toEqual([
      "https://www.habima.co.il/up/1920_700.png",
      "https://www.habima.co.il/up/496_818.png",
    ]);
  });

  it("pairs .date/.time elements and ignores other shows' badges", () => {
    const { event: e } = run("class-pairs.html", "https://www.cameri.co.il/x/");
    expect(e.performances).toEqual([
      { date: "2027-12-14", time: "18:00" },
      { date: "2027-12-14", time: "21:00" },
    ]);
  });

  it("reads schema.org microdata", () => {
    const { event: e } = run("microdata.html");
    expect(e.title?.value).toBe("ערב סטנדאפ עם שחר חסון");
    expect(e.date?.value).toBe("2027-04-20");
    expect(e.time?.value).toBe("21:30");
    expect(e.venue?.value).toBe("היכל התרבות רעננה");
    expect(e.category?.value).toBe("standup");
    expect(e.posters[0].url).toBe("https://img.example.com/standup.jpg");
  });
});

describe("untrusted content", () => {
  const { event: e } = run("malicious.html");
  it("strips markup and bidi overrides from text", () => {
    expect(e.title?.value).toBe("Real Name");
    expect(e.venue?.value).toBe("Hall");
    expect(JSON.stringify(e)).not.toMatch(/<script|onerror|<img|‮/i);
  });
  it("drops javascript:/data: image URLs", () => {
    expect(e.posters.map((p) => p.url)).toEqual(["https://img.example.com/real.jpg"]);
  });
  it("converts explicit UTC to Israel time", () => {
    // 21:00Z on 5 May = 00:00 Israel summer time (UTC+3) on 6 May
    expect(e.date?.value).toBe("2027-05-06");
    expect(e.time?.value).toBe("00:00");
  });
});

describe("JS-rendered page", () => {
  it("returns a graceful note instead of fake data", () => {
    const { event: e, notes } = run("js-rendered.html", "https://lessin.pres.global/eWeb/event/1");
    expect(e.title).toBeUndefined(); // the bare site name is not an event title
    expect(notes[0]).toContain("JavaScript");
  });
});

describe("helpers", () => {
  it("splitIsoDateTime keeps wall-clock time for offsets and converts Z", () => {
    expect(splitIsoDateTime("2027-03-14T20:30:00+02:00")).toEqual({ date: "2027-03-14", time: "20:30" });
    expect(splitIsoDateTime("2027-03-14")).toEqual({ date: "2027-03-14", time: undefined });
    expect(splitIsoDateTime("2027-03-14T00:00:00")).toEqual({ date: "2027-03-14", time: undefined });
    expect(splitIsoDateTime("2027-01-10T18:30:00Z")).toEqual({ date: "2027-01-10", time: "20:30" }); // IST +2
    expect(splitIsoDateTime("2027-07-10T18:30:00Z")).toEqual({ date: "2027-07-10", time: "21:30" }); // IDT +3
    expect(splitIsoDateTime("garbage")).toBeNull();
  });
  it("cleanTitle removes site-name segments", () => {
    expect(cleanTitle("בית בובות - הבימה", "הבימה", "habima.co.il")).toBe("בית בובות");
    expect(cleanTitle("Show | Tickets | Eventim", "", "eventim.co.il")).toBe("Show");
    expect(cleanTitle("רק כותרת", "", "x.co.il")).toBe("רק כותרת");
  });
});

describe("weak text dates are not guessed", () => {
  const today = new Date(2026, 11, 10);
  it("ignores a past premiere date in body text", () => {
    const html = `<html><head><title>הצגה</title><meta property="og:title" content="חנאל ומכבית"></head>
      <body><main><p>בכורה: 27/03/2026</p></main></body></html>`;
    expect(extractFromHtml(html, "https://theatre.example.co.il/show", { today }).event.date).toBeUndefined();
  });

  it("ignores a time-less release date on a movie page, keeps a real showtime", () => {
    const movie = (body: string) => `<html><head>
      <script type="application/ld+json">{"@type":"Movie","name":"שטח אש"}</script></head>
      <body><main>${body}</main></body></html>`;
    const release = extractFromHtml(movie("<p>בקולנוע מ-17/12/2026</p>"), "https://cinema.example.co.il/movie/1", { today });
    expect(release.event.date).toBeUndefined();
    const show = extractFromHtml(movie("<p>הקרנה: 17/12/2026 בשעה 21:30</p>"), "https://cinema.example.co.il/movie/1", { today });
    expect(show.event.date?.value).toBe("2026-12-17");
    expect(show.event.time?.value).toBe("21:30");
  });
});
