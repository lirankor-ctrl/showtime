// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/store/AppStore", () => ({
  useApp: () => ({ events: [], subscriptions: [], saveEvent: vi.fn(), setEventPoster: vi.fn() }),
}));
vi.mock("../../src/components/PosterField", () => ({ default: () => null }));
vi.mock("../../src/components/PhotoGallery", () => ({ default: () => null }));
// A plain function (not a vi.fn spy) performs the call, so a rejected
// promise is observed only by the app code under test.
const calls = vi.hoisted(() => ({ args: [] as unknown[][], impl: (..._a: unknown[]): Promise<unknown> => new Promise(() => {}) }));
vi.mock("../../src/smartImport/api", async () => {
  class ImportError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  }
  return {
    ImportError,
    importFromUrl: (...a: unknown[]) => {
      calls.args.push(a);
      return calls.impl(...a);
    },
    fetchRemotePoster: vi.fn(),
  };
});

import SmartImport from "../../src/pages/SmartImport";
import NewEventChooser from "../../src/pages/NewEventChooser";
import { ImportError } from "../../src/smartImport/api";

/** Minimal stand-in for the parts of a vi.fn API these tests use. */
const importMock = {
  mockReset() {
    calls.args = [];
    calls.impl = () => new Promise(() => {});
  },
  mockResolvedValue(v: unknown) {
    calls.impl = async () => v;
  },
  mockImplementation(f: (...a: any[]) => Promise<unknown>) {
    calls.impl = f;
  },
  get mock() {
    return { calls: calls.args };
  },
};

function renderPage(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/events/new" element={<NewEventChooser />} />
        <Route path="/events/new/import/:mode" element={<SmartImport />} />
        <Route path="/events/new/manual" element={<div>manual-form</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => importMock.mockReset());
afterEach(cleanup);

describe("New event chooser", () => {
  it("offers manual, URL and text import", () => {
    renderPage("/events/new");
    expect(screen.getByText("הוספה ידנית").closest("a")?.getAttribute("href")).toBe("/events/new/manual");
    expect(screen.getByText("ייבוא חכם מקישור")).toBeTruthy();
    expect(screen.getByText("ייבוא חכם מטקסט")).toBeTruthy();
    expect(screen.getByText("הדבקת אישור הזמנה, מייל או הודעת WhatsApp")).toBeTruthy();
  });
});

describe("Import from URL", () => {
  it("imports and opens the review screen", async () => {
    importMock.mockResolvedValue({
      ok: true,
      finalUrl: "https://a.co.il/e",
      notes: [],
      event: {
        title: { value: "הצגה", source: "jsonld", confidence: "detected" },
        date: { value: "2027-01-01", source: "jsonld", confidence: "detected" },
        venue: { value: "אולם", source: "jsonld", confidence: "detected" },
        performances: [],
        posters: [],
      },
    });
    renderPage("/events/new/import/url");
    fireEvent.change(screen.getByLabelText("קישור לאירוע"), { target: { value: "a.co.il/e" } });
    fireEvent.click(screen.getByRole("button", { name: "ייבוא פרטי האירוע" }));
    expect(screen.getByText("מחפש את פרטי האירוע...")).toBeTruthy();
    await flush();
    expect(importMock.mock.calls[0]).toEqual(["https://a.co.il/e", expect.any(AbortSignal)]);
    expect(screen.getByText("בדיקה ואישור פרטי האירוע")).toBeTruthy();
    expect(screen.getByText("הפרטים זוהו בהצלחה")).toBeTruthy();
    expect(screen.getByText("לא נמצאה כרזה מתאימה", { selector: ".warn" })).toBeTruthy();
  });

  it("shows a graceful error with fallbacks for blocked sites", async () => {
    importMock.mockImplementation(async () => {
      throw new ImportError("blocked_by_site", "לא ניתן לקרוא את האתר באופן אוטומטי — האתר חוסם גישה אוטומטית.");
    });
    renderPage("/events/new/import/url");
    fireEvent.change(screen.getByLabelText("קישור לאירוע"), { target: { value: "https://blocked.co.il/e" } });
    fireEvent.click(screen.getByRole("button", { name: "ייבוא פרטי האירוע" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("לא ניתן לקרוא את האתר באופן אוטומטי");
    expect(screen.getByRole("link", { name: "הוספה ידנית" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "ייבוא מטקסט" })).toBeTruthy();
  });

  it("rejects an invalid URL without calling the server", () => {
    renderPage("/events/new/import/url");
    fireEvent.change(screen.getByLabelText("קישור לאירוע"), { target: { value: "not a url" } });
    fireEvent.click(screen.getByRole("button", { name: "ייבוא פרטי האירוע" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(importMock.mock.calls).toHaveLength(0);
  });

  it("can be cancelled while loading", async () => {
    let signal: AbortSignal | undefined;
    importMock.mockImplementation((_u, s) => {
      signal = s;
      return new Promise((_, reject) => s?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    });
    renderPage("/events/new/import/url");
    fireEvent.change(screen.getByLabelText("קישור לאירוע"), { target: { value: "https://slow.co.il/e" } });
    fireEvent.click(screen.getByRole("button", { name: "ייבוא פרטי האירוע" }));
    fireEvent.click(screen.getByRole("button", { name: "ביטול" }));
    await flush();
    expect(signal?.aborted).toBe(true);
    expect(screen.getByLabelText("קישור לאירוע")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Import from text", () => {
  const booking = 'אישור הזמנה להצגה "אמא" 25/12/2027 בשעה 20:30 בתיאטרון הבימה, 2 כרטיסים. https://www.habima.co.il/shows/ima/';

  it("parses locally and offers (but doesn't force) URL enrichment", async () => {
    renderPage("/events/new/import/text");
    fireEvent.change(screen.getByLabelText("טקסט ההזמנה"), { target: { value: booking } });
    fireEvent.click(screen.getByRole("button", { name: "ניתוח הטקסט" }));
    expect(screen.getByText(/נמצא בטקסט קישור לאירוע/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "המשך בלי" }));
    await flush();
    expect(importMock.mock.calls).toHaveLength(0); // private text never sent
    expect(screen.getByText("בדיקה ואישור פרטי האירוע")).toBeTruthy();
    expect(screen.getByDisplayValue("אמא")).toBeTruthy();
    expect(screen.getByDisplayValue("2027-12-25")).toBeTruthy();
  });

  it("enrichment sends only the URL", async () => {
    importMock.mockResolvedValue({ ok: true, finalUrl: "", notes: [], event: { performances: [], posters: [{ url: "https://img/p.jpg", source: "opengraph" }] } });
    renderPage("/events/new/import/text");
    fireEvent.change(screen.getByLabelText("טקסט ההזמנה"), { target: { value: booking } });
    fireEvent.click(screen.getByRole("button", { name: "ניתוח הטקסט" }));
    fireEvent.click(screen.getByRole("button", { name: "השלמה מהקישור" }));
    await flush();
    expect(importMock.mock.calls[0]).toEqual(["https://www.habima.co.il/shows/ima/", expect.any(AbortSignal)]);
    expect(JSON.stringify(importMock.mock.calls)).not.toContain("אישור הזמנה");
    expect(screen.getByAltText("תצוגה מקדימה של הכרזה")).toBeTruthy();
  });

  it("tells the user when nothing was recognized", () => {
    renderPage("/events/new/import/text");
    fireEvent.change(screen.getByLabelText("טקסט ההזמנה"), { target: { value: "מה נשמע?" } });
    fireEvent.click(screen.getByRole("button", { name: "ניתוח הטקסט" }));
    expect(screen.getByRole("alert").textContent).toContain("לא זוהו פרטי אירוע בטקסט");
  });
});
