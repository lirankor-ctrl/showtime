// @vitest-environment jsdom
// Event page after "saved, but the poster wasn't": retry, pick another
// suggested poster, or upload — on the existing event (no re-import).
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const app = { setEventPoster: vi.fn() };
vi.mock("../../src/store/AppStore", () => ({ useApp: () => app }));
vi.mock("../../src/smartImport/posterFile", () => ({ resolvePosterFile: vi.fn() }));

import PosterRecovery from "../../src/components/PosterRecovery";
import { resolvePosterFile } from "../../src/smartImport/posterFile";
import { PosterSaveError } from "../../src/smartImport/posterErrors";
import { clearPending, readPending, rememberPending } from "../../src/smartImport/pendingPoster";

const resolve = vi.mocked(resolvePosterFile);
const A = "https://www.planetcinema.co.il/posters/a.jpg";
const B = "https://www.planetcinema.co.il/posters/b.jpg";
const file = (n = "p") => new File([n], "poster.jpg", { type: "image/jpeg" });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  localStorage.clear();
  clearPending("ev1");
  app.setEventPoster.mockReset().mockResolvedValue(undefined);
  resolve.mockReset().mockResolvedValue(file());
  rememberPending("ev1", {
    choice: { kind: "remote", url: A },
    candidates: [B],
    message: "האתר שבו נמצאת הכרזה אינו מאפשר להוריד אותה אוטומטית.",
    stage: "download",
  });
});
afterEach(cleanup);

describe("PosterRecovery", () => {
  it("explains the failure and shows the chosen poster and alternatives", () => {
    render(<PosterRecovery eventId="ev1" />);
    expect(screen.getByRole("alert").textContent).toContain("האירוע נשמר, אך הכרזה לא נשמרה.");
    expect(screen.getByRole("alert").textContent).toContain("אינו מאפשר להוריד");
    expect(screen.getByAltText("הכרזה שנבחרה").getAttribute("src")).toBe(A);
    expect(screen.getAllByRole("button", { name: "שמירת הכרזה החלופית" })).toHaveLength(1);
  });

  it("retry saves the same poster to the existing event", async () => {
    render(<PosterRecovery eventId="ev1" />);
    fireEvent.click(screen.getByRole("button", { name: "ניסיון חוזר" }));
    await flush();
    expect(resolve).toHaveBeenCalledWith({ kind: "remote", url: A });
    expect(app.setEventPoster).toHaveBeenCalledWith("ev1", expect.any(File));
    expect(readPending("ev1")).toBeNull();
    expect(screen.queryByRole("region", { name: "שמירת הכרזה" })).toBeNull();
  });

  it("selecting an alternative poster saves that one", async () => {
    render(<PosterRecovery eventId="ev1" />);
    fireEvent.click(screen.getByRole("button", { name: "שמירת הכרזה החלופית" }));
    await flush();
    expect(resolve).toHaveBeenCalledWith({ kind: "remote", url: B });
    expect(app.setEventPoster).toHaveBeenCalledTimes(1);
  });

  it("uploading an image from the device works too", async () => {
    const { container } = render(<PosterRecovery eventId="ev1" />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const mine = file("mine");
    fireEvent.change(input, { target: { files: [mine] } });
    await flush();
    expect(resolve).toHaveBeenCalledWith({ kind: "file", file: mine });
    expect(app.setEventPoster).toHaveBeenCalled();
  });

  it("a failed retry keeps the panel with the new reason", async () => {
    resolve.mockRejectedValue(new PosterSaveError("download", "האתר של הכרזה לא הגיב בזמן. אפשר לנסות שוב.", "timeout"));
    render(<PosterRecovery eventId="ev1" />);
    fireEvent.click(screen.getByRole("button", { name: "ניסיון חוזר" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("לא הגיב בזמן");
    expect(readPending("ev1")?.choice).toEqual({ kind: "remote", url: A });
  });

  it("'no poster' dismisses and forgets it", () => {
    render(<PosterRecovery eventId="ev1" justFailed />);
    fireEvent.click(screen.getByRole("button", { name: "ללא כרזה" }));
    expect(readPending("ev1")).toBeNull();
    expect(screen.queryByRole("region", { name: "שמירת הכרזה" })).toBeNull();
  });

  it("renders nothing when there is no pending poster", () => {
    clearPending("ev1");
    const { container } = render(<PosterRecovery eventId="ev1" />);
    expect(container.innerHTML).toBe("");
  });
});
