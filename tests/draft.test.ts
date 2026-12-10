import { describe, expect, it } from "vitest";
import { applyPerformance, buildDraft, mergeExtracted, overallMessage } from "../src/smartImport/draft";
import { findPossibleDuplicates, normalizeTicketUrl, titleSimilarity } from "../src/smartImport/duplicates";
import { parseEventText } from "../supabase/functions/_shared/smart-import/textParse";
import type { ExtractedEvent } from "../supabase/functions/_shared/smart-import/types";
import type { ShowEvent } from "../src/types";

const det = <T,>(value: T, source = "jsonld" as const) => ({ value, source, confidence: "detected" as const });

const pageEvent: ExtractedEvent = {
  title: det("אנה קרנינה"),
  category: { value: "play", source: "jsonld", confidence: "verify" },
  date: det("2027-03-14"),
  time: det("19:10"),
  venue: det("תיאטרון הבימה"),
  city: det("תל אביב"),
  advertisedPrice: { value: "129–249₪", source: "jsonld", confidence: "verify" },
  url: det("https://www.habima.co.il/shows/anna/"),
  performances: [],
  posters: [{ url: "https://x.co.il/p.jpg", source: "jsonld" }],
};

describe("buildDraft", () => {
  it("maps detected fields into the event form", () => {
    const d = buildDraft(pageEvent, "url");
    expect(d.form).toMatchObject({
      title: "אנה קרנינה",
      category: "play",
      date: "2027-03-14",
      time: "19:10", // exact, off the quarter-hour grid — preserved
      venue: "תיאטרון הבימה",
      city: "תל אביב",
      ticketUrl: "https://www.habima.co.il/shows/anna/",
    });
    expect(d.status.title).toEqual({ state: "detected", source: "jsonld" });
    expect(d.status.category?.state).toBe("verify");
    expect(overallMessage(d)).toEqual({ ok: true, text: "הפרטים זוהו בהצלחה" });
  });

  it("never uses the advertised price as the paid price", () => {
    const d = buildDraft(pageEvent, "url");
    expect(d.form.ticketPrice).toBeUndefined();
    expect(d.status.ticketPrice?.state).toBe("missing");
    expect(d.status.ticketPrice?.hint).toContain("אינו בהכרח המחיר ששילמתם");
  });

  it("missing date/poster → clear messages, nothing invented", () => {
    const d = buildDraft({ title: det("הדיבוק"), performances: [], posters: [] }, "url");
    expect(d.form.date).toBe("");
    expect(d.status.date).toEqual({ state: "missing", hint: "לא נמצא תאריך מדויק" });
    expect(d.notes).toEqual(["לא נמצא תאריך מדויק", "לא נמצאה כרזה מתאימה"]);
    expect(overallMessage(d).text).toBe("יש לוודא את הפרטים לפני השמירה");
  });

  it("multiple performances → no date assumed until the user picks", () => {
    const d = buildDraft(
      { ...pageEvent, date: undefined, time: undefined, performances: [{ date: "2027-02-15", time: "20:00", venue: "אולם מופת", city: "ראשון לציון" }, { date: "2027-02-17", time: "19:10" }] },
      "url",
    );
    expect(d.form.date).toBe("");
    expect(d.form.time).toBe("");
    expect(d.notes).toContain("נמצאו מספר מועדים לאירוע");
    const picked = applyPerformance(d.form, d.performances[0]);
    expect(picked).toMatchObject({ date: "2027-02-15", time: "20:00", venue: "אולם מופת", city: "ראשון לציון" });
    expect(applyPerformance(d.form, d.performances[1])).toMatchObject({ date: "2027-02-17", time: "19:10" });
  });

  it("conflicting values are surfaced with alternatives", () => {
    const d = buildDraft({ ...pageEvent, venue: { ...det("אולם א"), alternatives: ["אולם ב"] } }, "url");
    expect(d.status.venue).toEqual({ state: "conflict", source: "jsonld", alternatives: ["אולם ב"] });
  });

  it("text import: computes per-ticket price from total, keeps booking details in notes", () => {
    const e = parseEventText("להצגה \"אמא\" 25/12/2026 בשעה 20:30, 2 כרטיסים, סה\"כ 300 ₪, מספר הזמנה: AB1234");
    const d = buildDraft(e, "text");
    expect(d.form.ticketsCount).toBe(2);
    expect(d.form.ticketPrice).toBe(150);
    expect(d.status.ticketPrice?.state).toBe("verify");
    expect(d.form.notes).toContain("סה״כ שולם: 300 ₪");
    expect(d.form.notes).toContain("מספר הזמנה: AB1234");
  });
});

describe("mergeExtracted (text + URL enrichment)", () => {
  it("booking text wins on date/time/seats; page fills title gaps & posters", () => {
    const text: ExtractedEvent = {
      date: { value: "2027-03-15", source: "text", confidence: "detected" },
      time: { value: "21:00", source: "text", confidence: "detected" },
      seats: { value: "שורה 3", source: "text", confidence: "detected" },
      url: { value: "https://www.habima.co.il/shows/anna/?ref=mail", source: "text", confidence: "verify" },
      performances: [],
      posters: [],
    };
    const page = { ...pageEvent, performances: [{ date: "2027-03-14" }, { date: "2027-03-15" }] };
    const m = mergeExtracted(text, page);
    expect(m.date?.value).toBe("2027-03-15");
    expect(m.time?.value).toBe("21:00");
    expect(m.seats?.value).toBe("שורה 3");
    expect(m.title?.value).toBe("אנה קרנינה");
    expect(m.posters).toHaveLength(1);
    expect(m.performances).toEqual([]);
    expect(m.url?.value).toBe("https://www.habima.co.il/shows/anna/");
  });
});

const ev = (o: Partial<ShowEvent>): ShowEvent => ({
  id: "1",
  title: "",
  category: "play",
  date: "2027-03-14",
  createdAt: 0,
  updatedAt: 0,
  ...o,
});

describe("duplicate detection", () => {
  const existing = [
    ev({ id: "a", title: "אנה קרנינה", date: "2027-03-14", time: "20:30", venue: "תיאטרון הבימה" }),
    ev({ id: "b", title: "Coldplay", date: "2027-06-12", ticketUrl: "https://www.tix.com/coldplay/?utm_source=mail" }),
    ev({ id: "c", title: "אנה קרנינה", date: "2027-04-01" }),
  ];

  it("same title + date", () => {
    expect(findPossibleDuplicates(existing, { title: "אנה קרנינה - הבימה", date: "2027-03-14" }).map((e) => e.id)).toEqual(["a"]);
  });
  it("same ticket URL on the same date", () => {
    expect(findPossibleDuplicates(existing, { title: "Other", date: "2027-06-12", ticketUrl: "https://tix.com/coldplay" }).map((e) => e.id)).toEqual(["b"]);
  });
  it("same show on another date is NOT a duplicate", () => {
    expect(findPossibleDuplicates(existing, { title: "אנה קרנינה", date: "2027-05-01" })).toEqual([]);
  });
  it("same date + time + venue with a differently-worded title", () => {
    expect(findPossibleDuplicates(existing, { title: "Anna Karenina", date: "2027-03-14", time: "20:30", venue: "הבימה" }).map((e) => e.id)).toEqual(["a"]);
  });
  it("helpers", () => {
    expect(titleSimilarity("אנה קרנינה", "אנה קרנינה")).toBe(1);
    expect(titleSimilarity("abc", "xyz")).toBe(0);
    expect(normalizeTicketUrl("https://www.a.com/x/?utm_medium=y#top")).toBe("a.com/x");
  });
});
