// @vitest-environment jsdom
// The real AppProvider + EventDetail over an in-memory "database": a saved
// poster is linked to the event, survives an app refresh (a fresh provider
// loading from the DB) and renders; a failed link never loses the old poster.
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShowEvent } from "../../src/types";

const db = vi.hoisted(() => ({
  events: [] as ShowEvent[],
  objects: new Set<string>(),
  calls: [] as string[],
  failLink: false,
}));

vi.mock("../../src/store/AuthStore", () => ({ useAuth: () => ({ user: { id: "u1" }, displayName: "" }) }));
vi.mock("../../src/data/events", () => ({
  fetchEvents: vi.fn(async () => db.events.map((e) => ({ ...e }))),
  insertEvent: vi.fn(async (_uid: string, input: Partial<ShowEvent>) => {
    const ev = { ...input, id: `ev${db.events.length + 1}` } as ShowEvent;
    db.events.push(ev);
    return { ...ev };
  }),
  updateEvent: vi.fn(),
  deleteEventRow: vi.fn(),
  setArchived: vi.fn(),
  setPosterPath: vi.fn(async (id: string, path: string | null) => {
    db.calls.push(`link:${path}`);
    if (db.failLink) throw new Error("שמירת הכרזה נכשלה");
    const ev = db.events.find((e) => e.id === id)!;
    ev.posterImagePath = path ?? undefined;
    return { id, poster_image_path: path };
  }),
}));
vi.mock("../../src/data/subscriptions", () => ({
  fetchSubscriptions: vi.fn(async () => []),
  insertSubscription: vi.fn(),
  updateSubscription: vi.fn(),
  deleteSubscriptionRow: vi.fn(),
  setRemainingTickets: vi.fn(),
}));
vi.mock("../../src/data/photos", () => ({
  uploadEventPoster: vi.fn(async (uid: string, id: string, f: File) => {
    const path = `${uid}/events/${id}/poster/${db.objects.size}-${f.name}`;
    db.calls.push(`upload:${path}`);
    db.objects.add(path);
    return path;
  }),
  removeOtherPosterFiles: vi.fn(async (_uid: string, _id: string, keep: string) => {
    db.calls.push(`cleanup:keep=${keep}`);
    for (const p of [...db.objects]) if (p !== keep) db.objects.delete(p);
  }),
  deleteEventPoster: vi.fn(async (p: string) => {
    db.calls.push(`delete:${p}`);
    db.objects.delete(p);
  }),
  deleteStorageForEvent: vi.fn(),
}));
vi.mock("../../src/lib/images", () => ({
  getSignedImageUrls: vi.fn(async (entries: Array<[string, string]>) =>
    Object.fromEntries(entries.map(([id, path]) => [id, `https://signed.example/${path}`])),
  ),
  getSignedImageUrl: vi.fn(),
}));
vi.mock("../../src/data/shares", () => ({
  fetchSharedWithMe: vi.fn(async () => []),
  buildSharePayload: vi.fn(),
  shareEventWithUser: vi.fn(),
  sharedPayloadToEvent: vi.fn(),
  updateShareStatus: vi.fn(),
}));
vi.mock("../../src/utils/notifications", () => ({ runDailyReminderCheck: vi.fn(async () => {}) }));
vi.mock("../../src/components/PhotoGallery", () => ({ default: () => null }));

import { AppProvider, useApp } from "../../src/store/AppStore";
import EventDetail from "../../src/pages/EventDetail";

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

let api: ReturnType<typeof useApp>;
function Grab() {
  api = useApp();
  return null;
}

function mount(path = "/") {
  return render(
    <AppProvider>
      <Grab />
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/events/:id" element={<EventDetail />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </AppProvider>,
  );
}

beforeEach(() => {
  db.events = [];
  db.objects.clear();
  db.calls = [];
  db.failLink = false;
  localStorage.clear();
});
afterEach(cleanup);

describe("poster persistence", () => {
  it("save event → save poster → refresh the app → the poster renders", async () => {
    const first = mount();
    await flush();
    let id = "";
    await act(async () => {
      id = await api.saveEvent({ title: "אני רוקי", category: "movie", date: "2026-12-12", time: "15:45" });
      await api.setEventPoster(id, new File(["x"], "poster.jpg", { type: "image/jpeg" }));
    });
    await flush();
    expect(db.calls[0]).toMatch(/^upload:/);
    expect(db.calls[1]).toMatch(/^link:/);
    expect(db.calls[2]).toMatch(/^cleanup:/);
    expect(api.events.find((e) => e.id === id)?.posterImagePath).toBe(db.events[0].posterImagePath);
    first.unmount();

    // "Refresh": a brand-new provider that only knows what is in the DB.
    mount(`/events/${id}`);
    await flush();
    const img = screen.getByAltText("כרזה — אני רוקי");
    expect(img.getAttribute("src")).toBe(`https://signed.example/${db.events[0].posterImagePath}`);
    expect(screen.queryByRole("region", { name: "שמירת הכרזה" })).toBeNull();
  });

  it("replacing a poster: a failed link keeps the old poster and removes the new upload", async () => {
    mount();
    await flush();
    let id = "";
    await act(async () => {
      id = await api.saveEvent({ title: "המלט", category: "play", date: "2027-01-10" });
      await api.setEventPoster(id, new File(["old"], "old.jpg", { type: "image/jpeg" }));
    });
    const oldPath = db.events[0].posterImagePath!;
    db.failLink = true;
    db.calls = [];
    await act(async () => {
      await expect(api.setEventPoster(id, new File(["new"], "new.jpg", { type: "image/jpeg" }))).rejects.toThrow();
    });
    expect(db.events[0].posterImagePath).toBe(oldPath);
    expect(db.objects.has(oldPath)).toBe(true); // old image never deleted first
    expect(db.calls.some((c) => c.startsWith("delete:") && c.includes("new.jpg"))).toBe(true); // no orphan
  });
});
