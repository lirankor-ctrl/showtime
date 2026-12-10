// Regression checks for existing behaviour the feature must not change:
// sharing, archive (memory) status and chronological ordering.
import { describe, expect, it } from "vitest";
import { buildSharePayload, sharedPayloadToEvent } from "../src/data/shares";
import { buildShareText } from "../src/utils/share";
import { compareByStart, isMemory, isUpcoming } from "../src/utils/eventStatus";
import type { ShowEvent } from "../src/types";

const e = (o: Partial<ShowEvent>): ShowEvent => ({ id: "x", title: "t", category: "play", date: "2099-01-01", createdAt: 0, updatedAt: 0, ...o });

describe("sharing (existing)", () => {
  const event = e({ title: "אנה קרנינה", date: "2099-03-14", time: "19:10", venue: "הבימה", city: "תל אביב", seats: "שורה 7", notes: "חניה" });
  it("builds the Hebrew share text incl. an imported off-grid time", () => {
    const t = buildShareText(event);
    expect(t).toContain("🎟️ אנה קרנינה");
    expect(t).toContain("19:10");
    expect(t).toContain("📍 הבימה, תל אביב");
  });
  it("round-trips the in-app share payload", () => {
    const back = sharedPayloadToEvent(buildSharePayload(event, "Liran"));
    expect(back).toMatchObject({ title: "אנה קרנינה", date: "2099-03-14", time: "19:10", seats: "שורה 7" });
  });
});

describe("archive / memories (existing)", () => {
  it("future event is upcoming; archived or past is a memory", () => {
    expect(isUpcoming(e({}))).toBe(true);
    expect(isMemory(e({ archived: true }))).toBe(true);
    expect(isMemory(e({ date: "2000-01-01" }))).toBe(true);
  });
});

describe("chronological order across categories (existing)", () => {
  it("sorts by date then start time, incl. imported exact times", () => {
    const list = [
      e({ id: "c", category: "movie", date: "2099-01-02", time: "10:00" }),
      e({ id: "b", category: "concert", date: "2099-01-01", time: "19:10" }),
      e({ id: "a", category: "play", date: "2099-01-01", time: "19:00" }),
    ].sort(compareByStart);
    expect(list.map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});
