import { describe, expect, it } from "vitest";
import {
  findDates,
  findSeating,
  findTicketCount,
  findTimes,
  parseEventText,
} from "../supabase/functions/_shared/smart-import/textParse";

const today = new Date(2026, 11, 10); // 10 Dec 2026

describe("dates & times", () => {
  it("parses Israeli and international formats", () => {
    const d = (s: string) => findDates(s, today).map((x) => x.date);
    expect(d("25/12/2026")).toEqual(["2026-12-25"]);
    expect(d("25.12.26")).toEqual(["2026-12-25"]);
    expect(d("2027-01-05")).toEqual(["2027-01-05"]);
    expect(d("יום ה׳, 25 בדצמבר 2026")).toEqual(["2026-12-25"]);
    expect(d("ב-3 לינואר")).toEqual(["2027-01-03"]); // year inferred: upcoming
    expect(d("December 25, 2026")).toEqual(["2026-12-25"]);
    expect(d("Thu 4 Feb 2027")).toEqual(["2027-02-04"]);
    expect(d("31/02/2027")).toEqual([]); // invalid date
  });
  it("does not mistake prices or times for dates", () => {
    expect(findDates("מחיר 20.30 ₪, בשעה 20:30", today)).toEqual([]);
  });
  it("finds times without rounding", () => {
    expect(findTimes("בשעה 19:10").map((t) => t.time)).toEqual(["19:10"]);
    expect(findTimes("at 8:30 PM").map((t) => t.time)).toEqual(["20:30"]);
    expect(findTimes("בשעה 21.15").map((t) => t.time)).toEqual(["21:15"]);
  });
});

describe("quantities & seating", () => {
  it("ticket counts", () => {
    expect(findTicketCount("2 כרטיסים")).toBe(2);
    expect(findTicketCount("כמות: 3")).toBe(3);
    expect(findTicketCount("Tickets: 4")).toBe(4);
    expect(findTicketCount("שני כרטיסים")).toBe(2);
    expect(findTicketCount("ללא מידע")).toBeNull();
  });
  it("seating", () => {
    expect(findSeating("אזור: יציע, שורה 7, כיסאות 12-13")).toBe("אזור יציע, שורה 7, מקומות 12-13");
    expect(findSeating("Section B Row 12 Seats 5, 6")).toBe("אזור B, שורה 12, מקומות 5, 6");
    expect(findSeating("מקום 14")).toBe("מקום 14");
  });
});

describe("Hebrew booking confirmation", () => {
  const text = `שלום ליאור,
תודה על הזמנתך!
אישור הזמנה להצגה "אנה קרנינה"
תאריך ההזמנה: 01/12/2026
מועד: יום ה׳ 25.12.2026 בשעה 20:30
מקום: תיאטרון הבימה, תל אביב
אזור: אולם רובינא | שורה 7 | כיסאות 12-13
כמות כרטיסים: 2
סה"כ לתשלום: 398.00 ₪
מספר הזמנה: HB-482913
לפרטים: https://www.habima.co.il/shows/anna-karenina/`;
  const e = parseEventText(text, { today });

  it("extracts every supported field", () => {
    expect(e.title?.value).toBe("אנה קרנינה");
    expect(e.date).toMatchObject({ value: "2026-12-25", confidence: "detected" });
    expect(e.time?.value).toBe("20:30");
    expect(e.venue?.value).toBe("תיאטרון הבימה, תל אביב");
    expect(e.city?.value).toBe("תל אביב");
    expect(e.ticketsCount?.value).toBe(2);
    expect(e.totalPaid?.value).toBe(398);
    expect(e.seats?.value).toBe("אזור אולם רובינא, שורה 7, מקומות 12-13");
    expect(e.bookingReference?.value).toBe("HB-482913");
    expect(e.url?.value).toBe("https://www.habima.co.il/shows/anna-karenina/");
    expect(e.category?.value).toBe("play");
  });
  it("ignores the purchase date", () => {
    expect(e.performances).toEqual([]);
  });
});

describe("English booking confirmation", () => {
  const text = `Your order is confirmed!
Order number: EV-77120
Event: Coldplay - Music of the Spheres
Date: Saturday, June 12, 2027
Doors open 18:00, show starts at 8:30 PM
Venue: Yarkon Park, Tel Aviv
Section B, Row 12, Seats 5-6
Quantity: 2
Ticket price: ₪450
Total paid: ₪900`;
  const e = parseEventText(text, { today });
  it("extracts fields and flags the ambiguous time", () => {
    expect(e.title?.value).toBe("Coldplay - Music of the Spheres");
    expect(e.date?.value).toBe("2027-06-12");
    expect(e.time?.alternatives).toEqual(["18:00", "20:30"]);
    expect(e.time?.confidence).toBe("verify");
    expect(e.venue?.value).toBe("Yarkon Park, Tel Aviv");
    expect(e.city?.value).toBe("תל אביב");
    expect(e.seats?.value).toBe("אזור B, שורה 12, מקומות 5-6");
    expect(e.ticketsCount?.value).toBe(2);
    expect(e.pricePerTicket?.value).toBe(450);
    expect(e.totalPaid?.value).toBe(900);
    expect(e.bookingReference?.value).toBe("EV-77120");
    expect(e.category?.value).toBe("concert");
  });
});

describe("known venues", () => {
  it("matches whole names only (הקאמרית ≠ הקאמרי)", () => {
    expect(parseEventText("הסדרה הקאמרית במכון ויצמן, 12/01/2027").venue).toBeUndefined();
    expect(parseEventText("הצגה בקאמרי ב-12/01/2027").venue?.value).toBe("תיאטרון הקאמרי");
  });
});

describe("short WhatsApp message", () => {
  it("only fills what the text supports", () => {
    const e = parseEventText("קניתי לנו 2 כרטיסים לסטנדאפ של שחר חסון ב-14/1 בזאפה הרצליה 🎉", { today });
    expect(e.date).toMatchObject({ value: "2027-01-14", confidence: "verify" }); // year inferred
    expect(e.time).toBeUndefined();
    expect(e.ticketsCount?.value).toBe(2);
    expect(e.venue?.value).toBe("זאפה הרצליה");
    expect(e.city?.value).toBe("הרצליה");
    expect(e.category?.value).toBe("standup");
    expect(e.totalPaid).toBeUndefined();
    expect(e.seats).toBeUndefined();
  });

  it("several dates → performances to choose from", () => {
    const e = parseEventText("מופעים: 10/01/2027 בשעה 20:00, 11/01/2027 בשעה 21:30", { today });
    expect(e.date).toBeUndefined();
    expect(e.performances).toEqual([
      { date: "2027-01-10", time: "20:00" },
      { date: "2027-01-11", time: "21:30" },
    ]);
  });

  it("returns nothing for unrelated text", () => {
    const e = parseEventText("מה שלומך? נדבר מחר", { today });
    expect(e.title).toBeUndefined();
    expect(e.date).toBeUndefined();
    expect(e.venue).toBeUndefined();
  });
});
