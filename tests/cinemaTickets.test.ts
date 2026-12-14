// Cinema tickets: the movie title must come from the labelled field — never the
// customer's name — across the layouts PDF text extraction produces for RTL
// documents. Regression for the Planet ticket that imported the customer's
// name as the title. All fixtures are SYNTHETIC: the customer name is invented
// and no booking number, barcode/QR or other private identifier is included.
import { describe, expect, it } from "vitest";
import { parseEventText } from "../supabase/functions/_shared/smart-import/textParse";
import { findCinema } from "../supabase/functions/_shared/smart-import/cinemas";
import { customerNames, isCustomerName } from "../supabase/functions/_shared/smart-import/ticketFields";
import { itemsToLines } from "../src/smartImport/pdfText";
import { MISSING_TITLE, buildDraft } from "../src/smartImport/draft";

const today = new Date(2026, 11, 1);
const CUSTOMER = "ישראל ישראלי"; // invented

const PLANET_EXPECTED = {
  title: "אני רוקי",
  category: "movie",
  venue: "פלאנט ראשון לציון",
  city: "ראשון לציון",
  date: "2026-12-12",
  time: "15:45",
  seats: "אולם 14, שורה 5, מקום 6",
};

function fields(text: string) {
  const e = parseEventText(text, { today });
  return {
    title: e.title?.value,
    category: e.category?.value,
    venue: e.venue?.value,
    city: e.city?.value,
    date: e.date?.value,
    time: e.time?.value,
    seats: e.seats?.value,
  };
}

describe("Planet ticket (regression: customer name imported as the title)", () => {
  it("logical order: label then value", () => {
    const text = `פלאנט ראשון לציון
שלום ${CUSTOMER},
שם הסרט: אני רוקי
תאריך: 12/12/2026
שעה: 15:45
אולם: 14
שורה: 5
כיסא: 6
תאריך הזמנה: 01/12/2026 10:02`;
    expect(fields(text)).toEqual(PLANET_EXPECTED);
    expect(parseEventText(text, { today }).title?.confidence).toBe("detected");
  });

  it("mirrored RTL order from a PDF: value then label", () => {
    const text = `פלאנט ראשון לציון
${CUSTOMER} :שם הלקוח
אני רוקי :שם הסרט
12/12/2026 :תאריך
15:45 :שעה
14 :אולם
5 :שורה
6 :כיסא`;
    expect(fields(text)).toEqual(PLANET_EXPECTED);
  });

  it("several label/value pairs on one line (wide PDF gaps become tabs)", () => {
    const text = `שם הסרט: אני רוקי\tאולם: 14\tשורה: 5\tכיסא: 6
פלאנט ראשון לציון\t12/12/2026\t15:45
שם הלקוח: ${CUSTOMER}\tתאריך הזמנה: 01/12/2026 10:02`;
    expect(fields(text)).toEqual(PLANET_EXPECTED);
  });

  it("label on one line, value on the next", () => {
    const text = `פלאנט ראשון לציון
שם הסרט:
אני רוקי
שם הלקוח: ${CUSTOMER}
יום שבת 12.12.2026 שעה 15:45
אולם 14  שורה 5  כיסא 6`;
    expect(fields(text)).toEqual(PLANET_EXPECTED);
  });

  it("customer name in the other column next to the title label is never the title", () => {
    // The customer block sits beside the movie block; their values were displaced.
    const text = `פלאנט ראשון לציון
שם הסרט:\t${CUSTOMER}
אני רוקי
שם:
12/12/2026 15:45`;
    const e = parseEventText(text, { today });
    expect(e.title?.value).toBe("אני רוקי");
    expect(e.title?.confidence).toBe("verify"); // displaced layout → the user confirms
  });

  it("table layout: a header row of labels over a row of values", () => {
    const text = `פלאנט ראשון לציון
שם הסרט:\tשם:
אני רוקי\t${CUSTOMER}
12/12/2026 15:45`;
    expect(parseEventText(text, { today }).title?.value).toBe("אני רוקי");
  });

  it("from positioned PDF runs (visual-order Hebrew, two columns)", () => {
    const rev = (s: string) => [...s].reverse().join("");
    const item = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y], width: str.length * 6 });
    // Right column: movie details; left column (x≈60): the customer block.
    const lines = itemsToLines([
      item(rev("פלאנט ראשון לציון"), 440, 800),
      item(rev("שם הסרט:"), 520, 770),
      item(rev(CUSTOMER), 60, 770),
      item(rev("אני רוקי"), 470, 752),
      item(rev("שם:"), 120, 752),
      item(rev("תאריך:"), 520, 730),
      item("12/12/2026", 440, 730),
      item(rev("שעה:"), 520, 710),
      item("15:45", 470, 710),
      item(rev("אולם: 14"), 520, 690),
      item(rev("שורה: 5"), 440, 690),
      item(rev("כיסא: 6"), 380, 690),
    ]);
    expect(lines[1]).toBe(`שם הסרט:\t${CUSTOMER}`);
    const f = fields(lines.join("\n"));
    expect(f.title).toBe("אני רוקי");
    expect(f).toMatchObject({ venue: "פלאנט ראשון לציון", date: "2026-12-12", time: "15:45", seats: "אולם 14, שורה 5, מקום 6" });
  });
});

describe("customer name is never the title", () => {
  it.each([
    [`שם הלקוח: ${CUSTOMER}\nסינמה סיטי גלילות 20/12/2026 21:30`],
    [`שלום ${CUSTOMER},\nההזמנה שלך לסינמה סיטי גלילות אושרה\n20/12/2026 21:30`],
    [`Dear John Smith,\nCinema City Glilot\n20/12/2026 21:30`],
    [`Customer: John Smith\nYes Planet Rishon LeZion 20/12/2026 21:30`],
  ])("no title label → no title (%#)", (text) => {
    const e = parseEventText(text, { today });
    expect(e.title).toBeUndefined();
    expect(e.category?.value).toBe("movie");
  });

  it("a title value equal to the greeted customer is rejected", () => {
    const e = parseEventText(`שלום ${CUSTOMER}\nסרט: ${CUSTOMER}\nפלאנט חיפה 12/12/2026 18:00`, { today });
    expect(e.title).toBeUndefined();
  });

  it("customer names come from labels and greetings", () => {
    const names = customerNames([`שם המזמין: ${CUSTOMER}`, "Hello Dana Levi,", "Name: Avi Cohen"]);
    expect(names).toEqual(expect.arrayContaining(["ישראל ישראלי", "dana levi", "avi cohen"]));
    expect(isCustomerName("ישראל", names)).toBe(true);
    expect(isCustomerName("אני רוקי", names)).toBe(false);
  });

  it("missing title → the review screen asks for it", () => {
    const draft = buildDraft(parseEventText(`שלום ${CUSTOMER}\nפלאנט חיפה 12/12/2026 18:00`, { today }), "text");
    expect(draft.form.title).toBe("");
    expect(draft.notes).toContain(MISSING_TITLE);
  });
});

describe("other cinema chains and English tickets", () => {
  it("Cinema City (English)", () => {
    const f = fields(`Dear John Smith,
Your tickets are confirmed
Cinema City Rishon LeZion
Movie title: Dune: Part Three
Date: 20/12/2026  Time: 21:30
Hall 7 Row 9 Seat 12`);
    expect(f).toMatchObject({
      title: "Dune: Part Three",
      category: "movie",
      venue: "Cinema City Rishon LeZion",
      city: "ראשון לציון",
      date: "2026-12-20",
      time: "21:30",
      seats: "אולם 7, שורה 9, מקום 12",
    });
  });

  it("HOT Cinema (Hebrew, mirrored)", () => {
    const f = fields(`הוט סינמה כפר סבא
חולית: חלק שלישי :שם הסרט
20/12/2026 21:30
3 :אולם 8 :שורה 10 :כיסא`);
    expect(f).toMatchObject({ title: "חולית: חלק שלישי", venue: "הוט סינמה כפר סבא", city: "כפר סבא", seats: "אולם 3, שורה 8, מקום 10" });
  });

  it("Lev cinema and Yes Planet", () => {
    expect(findCinema(["קולנוע לב סמדר, ירושלים"])).toMatchObject({ chain: "lev", venue: "קולנוע לב סמדר" });
    expect(findCinema(["Yes Planet Rishon LeZion"])).toMatchObject({ chain: "planet", city: "ראשון לציון" });
    expect(findCinema(["רב חן גבעתיים"])).toMatchObject({ chain: "rav-hen", city: "גבעתיים" });
  });

  it("'Planet' alone (e.g. in a movie title) is not a cinema; links are ignored", () => {
    expect(findCinema(["Movie: Planet of the Apes"])).toBeNull();
    expect(findCinema(["https://www.planetcinema.co.il/films/x"])).toBeNull();
  });

  it("'Subtitles:' is not a title label", () => {
    expect(parseEventText("Subtitles: Hebrew\nCinema City Glilot 12/12/2026 21:00", { today }).title).toBeUndefined();
  });
});
