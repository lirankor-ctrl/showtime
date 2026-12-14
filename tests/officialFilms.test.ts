// Official movie posters from the cinema's own film list (no paid APIs):
// parsing, exact-title matching on the device, and the "films" handler mode.
import { describe, expect, it, vi } from "vitest";
import { handleSmartImport, type HandlerDeps } from "../supabase/functions/_shared/smart-import/handler";
import {
  FILM_LISTS,
  findFilmInLines,
  matchFilm,
  parseQuickbookFilms,
  type CinemaFilm,
} from "../supabase/functions/_shared/smart-import/officialFilms";
import { applyOfficialFilm, mergeExtracted, usablePosters } from "../src/smartImport/draft";
import type { ExtractedEvent } from "../supabase/functions/_shared/smart-import/types";
import { fakeNet } from "./helpers/fakeNet";

const POSTER = "https://www.planetcinema.co.il/xmedia-cw/repo/feats/posters/8531S2R.jpg";
const LIST = {
  body: {
    films: [
      { id: "a", name: "אני רוקי", releaseYear: "2026", posterLink: POSTER, link: "https://www.planetcinema.co.il/films/i-play-rocky/8531s2r" },
      { id: "b", name: "חולית: חלק שלישי", releaseYear: "2026", posterLink: "https://www.planetcinema.co.il/p/dune.jpg" },
      { id: "c", name: "פו הדב (מדובב)", releaseYear: "2026", posterLink: "https://www.planetcinema.co.il/p/pooh.jpg" },
      { id: "d", name: "פו הדב", releaseYear: "2026", posterLink: "https://www.planetcinema.co.il/p/pooh.jpg" },
      { id: "e", name: "המלט", releaseYear: "1996", posterLink: "https://www.planetcinema.co.il/p/h1.jpg" },
      { id: "f", name: "המלט", releaseYear: "2026", posterLink: "https://www.planetcinema.co.il/p/h2.jpg" },
      { id: "g", name: "סרט זר", posterLink: "https://evil.example.com/x.jpg", link: "javascript:alert(1)" },
    ],
  },
};
const films: CinemaFilm[] = parseQuickbookFilms(LIST, ["planetcinema.co.il"]);

describe("official film list", () => {
  it("keeps only https links on the chain's own hosts", () => {
    expect(films).toHaveLength(7);
    expect(films.find((f) => f.name === "סרט זר")).toEqual({ name: "סרט זר", year: undefined, poster: undefined, url: undefined });
    expect(parseQuickbookFilms({ nope: 1 }, ["planetcinema.co.il"])).toEqual([]);
  });

  it("matches exact titles only (version words ignored, year breaks ties)", () => {
    expect(matchFilm(films, "אני רוקי")?.poster).toBe(POSTER);
    expect(matchFilm(films, "אני רוקי - מדובב")?.poster).toBe(POSTER);
    expect(matchFilm(films, "פו הדב")?.poster).toContain("pooh"); // dubbed + original share the poster
    expect(matchFilm(films, "המלט")).toBeNull(); // two different films, no year
    expect(matchFilm(films, "המלט", "1996")?.poster).toContain("h1");
    expect(matchFilm(films, "רוקי")).toBeNull(); // partial → no guess
    expect(matchFilm(films, "ישראל ישראלי")).toBeNull();
  });

  it("finds the film named on a ticket line", () => {
    expect(findFilmInLines(films, ["שם הסרט:\tישראל ישראלי", "אני רוקי\tשם:"])?.name).toBe("אני רוקי");
    expect(findFilmInLines(films, ["אני רוקי", "חולית: חלק שלישי"])).toBeNull(); // ambiguous
  });

  it("confirms the parsed title and puts the official poster first", () => {
    const ev: ExtractedEvent = {
      title: { value: "אני רוקי", source: "text", confidence: "verify" },
      performances: [],
      posters: [{ url: "https://x.example/other.jpg", source: "html" }],
    };
    const out = applyOfficialFilm(ev, films, ["שם הסרט:", "אני רוקי"]);
    expect(out.title).toMatchObject({ value: "אני רוקי", confidence: "detected" });
    expect(out.posters.map((p) => p.url)).toEqual([POSTER, "https://x.example/other.jpg"]);
  });

  it("replaces a wrong (customer-name) title with the film on the ticket, keeping it as an alternative", () => {
    const ev: ExtractedEvent = {
      title: { value: "ישראל ישראלי", source: "text", confidence: "verify" },
      performances: [],
      posters: [],
    };
    const out = applyOfficialFilm(ev, films, ["שם הסרט: ישראל ישראלי", "אני רוקי", "שם:"]);
    expect(out.title).toEqual({ value: "אני רוקי", source: "official", confidence: "verify", alternatives: ["ישראל ישראלי"] });
    expect(out.posters[0]).toEqual({ url: POSTER, source: "official" });
  });

  it("no match → no poster and the title is left alone", () => {
    const ev: ExtractedEvent = { title: { value: "סרט אחר", source: "text", confidence: "detected" }, performances: [], posters: [] };
    expect(applyOfficialFilm(ev, films, ["סרט אחר"])).toEqual(ev);
  });
});

describe("handler: films mode", () => {
  const today = new Date(2026, 11, 14);
  const path = FILM_LISTS.planet.path(today);
  const deps = (net: ReturnType<typeof fakeNet>, consumeQuota = vi.fn(async () => true)): HandlerDeps => ({
    net,
    consumeQuota,
    today,
  });

  it("returns the parsed list; only the chain id is sent", async () => {
    const net = fakeNet({
      "www.planetcinema.co.il/robots.txt": { headers: { "Content-Type": "text/plain" }, body: "User-agent: *\nDisallow: /booking\n" },
      [`www.planetcinema.co.il${path}`]: { headers: { "Content-Type": "application/json" }, body: JSON.stringify(LIST) },
    });
    const quota = vi.fn(async () => true);
    const r = await handleSmartImport({ mode: "films", chain: "planet", title: "ignored" }, deps(net, quota));
    if (!("films" in r)) throw new Error(JSON.stringify(r));
    expect(r.films.films.find((f) => f.name === "אני רוקי")?.poster).toBe(POSTER);
    expect(quota).toHaveBeenCalledWith("page");
    expect(net.requests).toEqual(["www.planetcinema.co.il/robots.txt", `www.planetcinema.co.il${path}`]);
    expect(net.requests.join()).not.toContain("ignored");
  });

  it("rejects unknown chains before using quota; honours robots.txt and the quota", async () => {
    const quota = vi.fn(async () => true);
    expect(await handleSmartImport({ mode: "films", chain: "evil.example" }, deps(fakeNet({}), quota))).toMatchObject({ status: 400 });
    expect(await handleSmartImport({ mode: "films", chain: "__proto__" }, deps(fakeNet({}), quota))).toMatchObject({ status: 400 });
    expect(quota).not.toHaveBeenCalled();

    const blocked = fakeNet({
      "www.planetcinema.co.il/robots.txt": { headers: { "Content-Type": "text/plain" }, body: "User-agent: *\nDisallow: /il/\n" },
    });
    expect(await handleSmartImport({ mode: "films", chain: "planet" }, deps(blocked))).toMatchObject({ json: { code: "robots_disallowed" } });
    expect(blocked.requests).toEqual(["www.planetcinema.co.il/robots.txt"]);

    expect(await handleSmartImport({ mode: "films", chain: "planet" }, deps(fakeNet({}), vi.fn(async () => false)))).toMatchObject({
      json: { code: "rate_limited" },
    });
  });
});

describe("merging booking text with the event page", () => {
  const page: ExtractedEvent = {
    title: { value: "אני רוקי", source: "jsonld", confidence: "detected" },
    performances: [],
    posters: [{ url: POSTER, source: "jsonld" }],
  };
  it("a weak text title yields to the page's structured title (kept as an alternative)", () => {
    const text: ExtractedEvent = { title: { value: "ישראל ישראלי", source: "text", confidence: "verify" }, performances: [], posters: [] };
    expect(mergeExtracted(text, page).title).toMatchObject({ value: "אני רוקי", alternatives: ["ישראל ישראלי"] });
  });
  it("a labelled text title wins, the page title is offered", () => {
    const text: ExtractedEvent = { title: { value: "אני רוקי 2", source: "text", confidence: "detected" }, performances: [], posters: [] };
    expect(mergeExtracted(text, page).title).toMatchObject({ value: "אני רוקי 2", confidence: "verify", alternatives: ["אני רוקי"] });
  });
  it("agreement → detected", () => {
    const text: ExtractedEvent = { title: { value: "אני רוקי", source: "text", confidence: "verify" }, performances: [], posters: [] };
    expect(mergeExtracted(text, page).title?.confidence).toBe("detected");
  });
});

describe("poster candidates", () => {
  it("drops site-wide logos and share cards", () => {
    const kept = usablePosters([
      { url: "https://www.planetcinema.co.il/xmedia/img/10100/cinema_card.jpg", source: "opengraph" },
      { url: "https://example.com/static/logo.png", source: "html" },
      { url: "https://example.com/logos/main.png", source: "html" },
      { url: "https://example.com/images/og-default.jpg", source: "opengraph" },
      { url: POSTER, source: "official" },
      // A show that merely has "logo" in its name is kept.
      { url: "https://example.com/shows/logos-the-musical/poster.jpg", source: "jsonld" },
    ]);
    expect(kept.map((p) => p.url)).toEqual([POSTER, "https://example.com/shows/logos-the-musical/poster.jpg"]);
  });
});
