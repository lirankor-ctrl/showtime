// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShowEvent } from "../../src/types";
import type { ImportDraft } from "../../src/smartImport/draft";

// ---- mocks: the store (all writes) and the poster download ----------------
const app = {
  events: [] as ShowEvent[],
  subscriptions: [],
  saveEvent: vi.fn(),
  setEventPoster: vi.fn(),
};
vi.mock("../../src/store/AppStore", () => ({ useApp: () => app }));
vi.mock("../../src/smartImport/posterFile", () => ({ resolvePosterFile: vi.fn() }));
vi.mock("../../src/components/PosterField", () => ({ default: () => <div>poster-field</div> }));
vi.mock("../../src/components/PhotoGallery", () => ({ default: () => <div>gallery</div> }));

import EventForm from "../../src/pages/EventForm";
import { resolvePosterFile } from "../../src/smartImport/posterFile";
const resolvePoster = vi.mocked(resolvePosterFile);

function Landing() {
  const loc = useLocation();
  return <div data-testid="landing">{`${loc.pathname}|${JSON.stringify(loc.state ?? null)}`}</div>;
}

function renderAt(path: string, element: React.ReactElement, routePath = path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={routePath} element={element} />
        <Route path="/events/:id" element={<Landing />} />
      </Routes>
    </MemoryRouter>,
  );
}

const draft = (over: Partial<ImportDraft> = {}): ImportDraft => ({
  origin: "url",
  form: {
    title: "אנה קרנינה",
    category: "play",
    date: "2027-03-14",
    time: "19:10",
    venue: "תיאטרון הבימה",
    city: "תל אביב",
    seats: "",
    notes: "",
    ticketUrl: "https://www.habima.co.il/shows/anna/",
  },
  status: {
    title: { state: "detected", source: "jsonld" },
    date: { state: "detected", source: "jsonld" },
    venue: { state: "verify", source: "adapter" },
  },
  performances: [],
  posters: [{ url: "https://img.example.com/anna.jpg", source: "jsonld" }],
  notes: [],
  ...over,
});

const submit = () => fireEvent.click(screen.getByRole("button", { name: /אישור ושמירת האירוע|הוספת האירוע|שמירת שינויים/ }));
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  app.events = [];
  app.saveEvent.mockReset().mockResolvedValue("new-id");
  app.setEventPoster.mockReset().mockResolvedValue(undefined);
  resolvePoster.mockReset().mockResolvedValue(new File(["x"], "poster.jpg", { type: "image/jpeg" }));
});
afterEach(cleanup);

describe("existing flows (unchanged)", () => {
  it("manual creation saves through the store and navigates to the event", async () => {
    renderAt("/events/new/manual", <EventForm />);
    expect(screen.getByText("אירוע חדש")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("לדוגמה: אנה קרנינה"), { target: { value: "  המלט  " } });
    submit();
    await flush();
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
    expect(app.saveEvent.mock.calls[0][0]).toMatchObject({ title: "המלט", category: "play" });
    expect(app.setEventPoster).not.toHaveBeenCalled();
    expect(screen.getByTestId("landing").textContent).toBe("/events/new-id|null");
  });

  it("manual creation requires a title", async () => {
    renderAt("/events/new/manual", <EventForm />);
    submit();
    await flush();
    expect(screen.getByText("יש להזין שם לאירוע")).toBeTruthy();
    expect(app.saveEvent).not.toHaveBeenCalled();
  });

  it("editing an existing event loads and saves it with its id", async () => {
    app.events = [{ id: "e1", title: "ישן", category: "concert", date: "2027-01-01", createdAt: 0, updatedAt: 0 }];
    app.saveEvent.mockResolvedValue("e1");
    renderAt("/events/e1/edit", <EventForm />, "/events/:id/edit");
    expect(screen.getByText("עריכת אירוע")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("ישן"), { target: { value: "חדש" } });
    submit();
    await flush();
    expect(app.saveEvent.mock.calls[0][0]).toMatchObject({ id: "e1", title: "חדש", category: "concert" });
  });
});

describe("Smart Import review screen", () => {
  it("shows the review heading, status notes and approve button", () => {
    renderAt("/x", <EventForm importDraft={draft()} />);
    expect(screen.getByText("בדיקה ואישור פרטי האירוע")).toBeTruthy();
    expect(screen.getByText("יש לוודא את הפרטים לפני השמירה")).toBeTruthy(); // venue needs verification
    expect(screen.getByText(/יש לוודא · זיהוי לפי האתר/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "אישור ושמירת האירוע" })).toBeTruthy();
    expect(screen.getByAltText("תצוגה מקדימה של הכרזה").getAttribute("src")).toBe("https://img.example.com/anna.jpg");
  });

  it("saves edited values + exact imported time, then uploads the approved poster", async () => {
    renderAt("/x", <EventForm importDraft={draft()} />);
    fireEvent.change(screen.getByDisplayValue("אנה קרנינה"), { target: { value: "אנה קרנינה (גרסה חדשה)" } });
    submit();
    await flush();
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
    expect(app.saveEvent.mock.calls[0][0]).toMatchObject({ title: "אנה קרנינה (גרסה חדשה)", time: "19:10", date: "2027-03-14" });
    expect(resolvePoster).toHaveBeenCalledWith({ kind: "remote", url: "https://img.example.com/anna.jpg" });
    expect(app.setEventPoster).toHaveBeenCalledWith("new-id", expect.any(File));
    expect(screen.getByTestId("landing").textContent).toBe("/events/new-id|null");
  });

  it("saves the exact original e-ticket link (query string included); it stays editable", async () => {
    const ticket = "https://tickets.habima.co.il/edocument/00000000-1111-4222-8333-444444444444/?id=123456789012345";
    const d = draft();
    renderAt("/x", <EventForm importDraft={{ ...d, form: { ...d.form, ticketUrl: ticket } }} />);
    const input = screen.getByDisplayValue(ticket);
    submit();
    await flush();
    expect(app.saveEvent.mock.calls[0][0].ticketUrl).toBe(ticket);
    cleanup();
    renderAt("/x", <EventForm importDraft={{ ...d, form: { ...d.form, ticketUrl: ticket } }} />);
    fireEvent.change(screen.getByDisplayValue(ticket), { target: { value: "https://www.habima.co.il/shows/x/" } });
    submit();
    await flush();
    expect(app.saveEvent.mock.calls.at(-1)?.[0].ticketUrl).toBe("https://www.habima.co.il/shows/x/");
    expect(input).toBeTruthy();
  });

  it("saves without a poster when the user removes it", async () => {
    renderAt("/x", <EventForm importDraft={draft()} />);
    fireEvent.click(screen.getByRole("button", { name: "הסרה" }));
    submit();
    await flush();
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
    expect(resolvePoster).not.toHaveBeenCalled();
    expect(app.setEventPoster).not.toHaveBeenCalled();
  });

  it("a poster failure keeps the saved event and reports it", async () => {
    resolvePoster.mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderAt("/x", <EventForm importDraft={draft()} />);
    submit();
    await flush();
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("landing").textContent).toBe('/events/new-id|{"posterFailed":true}');
  });

  const two = [
    { url: "https://img.example.com/a.jpg", source: "official" as const },
    { url: "https://img.example.com/b.jpg", source: "jsonld" as const },
  ];

  it("default suggestion can't be downloaded → the next suggestion is saved and the user is told", async () => {
    resolvePoster.mockImplementation(async (c) => {
      if (c.kind === "remote" && c.url.endsWith("a.jpg")) throw new Error("blocked");
      return new File(["b"], "poster.jpg", { type: "image/jpeg" });
    });
    renderAt("/x", <EventForm importDraft={draft({ posters: two })} />);
    submit();
    await flush();
    expect(resolvePoster.mock.calls.map(([c]) => (c.kind === "remote" ? c.url : "file"))).toEqual([two[0].url, two[1].url]);
    expect(app.setEventPoster).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("landing").textContent).toBe('/events/new-id|{"posterSubstituted":true}');
  });

  it("a poster the user picked is never swapped for another one", async () => {
    resolvePoster.mockRejectedValue(new Error("blocked"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderAt("/x", <EventForm importDraft={draft({ posters: two })} />);
    fireEvent.click(screen.getAllByRole("button", { name: "בחירת כרזה מוצעת" })[1]);
    submit();
    await flush();
    expect(resolvePoster).toHaveBeenCalledTimes(1);
    expect(resolvePoster).toHaveBeenCalledWith({ kind: "remote", url: two[1].url });
    expect(screen.getByTestId("landing").textContent).toBe('/events/new-id|{"posterFailed":true}');
  });

  it("cancelling never saves", async () => {
    const onCancel = vi.fn();
    renderAt("/x", <EventForm importDraft={draft()} onCancelImport={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: "ביטול" }));
    expect(onCancel).toHaveBeenCalled();
    expect(app.saveEvent).not.toHaveBeenCalled();
  });

  it("multiple performances: requires an explicit choice", async () => {
    const d = draft({
      form: { ...draft().form, date: "", time: "" },
      status: { date: { state: "verify", hint: "נמצאו מספר מועדים לאירוע" } },
      performances: [
        { date: "2027-02-15", time: "20:00", venue: "אולם מופת", city: "ראשון לציון" },
        { date: "2027-02-17", time: "19:10", venue: "אולם תמוז", city: "באר שבע" },
      ],
    });
    renderAt("/x", <EventForm importDraft={d} />);
    expect(screen.getByText("נמצאו מספר מועדים לאירוע")).toBeTruthy();
    submit();
    await flush();
    expect(screen.getByText("יש לבחור את המועד שלכם מתוך רשימת המועדים")).toBeTruthy();
    expect(app.saveEvent).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: /אולם תמוז/ }));
    submit();
    await flush();
    expect(app.saveEvent.mock.calls[0][0]).toMatchObject({ date: "2027-02-17", time: "19:10", venue: "אולם תמוז", city: "באר שבע" });
  });

  it("warns about a possible duplicate and only saves after explicit confirmation", async () => {
    app.events = [{ id: "old", title: "אנה קרנינה", category: "play", date: "2027-03-14", createdAt: 0, updatedAt: 0 }];
    renderAt("/x", <EventForm importDraft={draft()} />);
    submit();
    await flush();
    expect(screen.getByText("ייתכן שהאירוע הזה כבר קיים אצלך")).toBeTruthy();
    expect(app.saveEvent).not.toHaveBeenCalled();

    // cancel the warning → still nothing saved
    fireEvent.click(screen.getAllByRole("button", { name: "ביטול" })[0]);
    expect(screen.queryByText("ייתכן שהאירוע הזה כבר קיים אצלך")).toBeNull();

    submit();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "שמירה בכל זאת" }));
    await flush();
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
  });

  it("ignores repeated clicks while saving", async () => {
    let resolve!: (id: string) => void;
    app.saveEvent.mockImplementation(() => new Promise<string>((r) => (resolve = r)));
    const { container } = renderAt("/x", <EventForm importDraft={draft({ posters: [] })} />);
    const button = screen.getByRole("button", { name: "אישור ושמירת האירוע" });
    fireEvent.click(button);
    fireEvent.click(button);
    // Raw submits bypass the disabled button (Enter key, retries): the code guard must hold.
    fireEvent.submit(container.querySelector("form")!);
    fireEvent.submit(container.querySelector("form")!);
    await flush();
    expect(button.textContent).toBe("שומר…");
    expect(app.saveEvent).toHaveBeenCalledTimes(1);
    await act(async () => resolve("new-id"));
  });

  it("a failed save keeps the form for retry", async () => {
    app.saveEvent.mockRejectedValueOnce(new Error("אין מספיק כרטיסים"));
    renderAt("/x", <EventForm importDraft={draft({ posters: [] })} />);
    submit();
    await flush();
    expect(screen.getByText("אין מספיק כרטיסים")).toBeTruthy();
    expect(screen.getByDisplayValue("אנה קרנינה")).toBeTruthy();
  });
});
