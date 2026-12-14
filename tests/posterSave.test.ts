// @vitest-environment jsdom
// Poster lifecycle after "approve & save": download (proxy) → optimize →
// upload + link. A failure must never silently drop the user's poster.
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetchRemotePoster: vi.fn() }));
vi.mock("../src/smartImport/api", async () => {
  const actual = await vi.importActual<typeof import("../src/smartImport/api")>("../src/smartImport/api");
  return { ...actual, fetchRemotePoster: api.fetchRemotePoster };
});
const optimize = vi.hoisted(() => vi.fn());
vi.mock("../src/smartImport/imageOptimize", async () => {
  const actual = await vi.importActual<typeof import("../src/smartImport/imageOptimize")>("../src/smartImport/imageOptimize");
  return { ...actual, optimizePoster: optimize };
});

import { ImportError } from "../src/smartImport/api";
import { savePosterForEvent } from "../src/smartImport/posterSave";
import { clearPending, readPending } from "../src/smartImport/pendingPoster";
import { resolvePosterFile } from "../src/smartImport/posterFile";
import { PosterSaveError } from "../src/smartImport/posterErrors";

const A = "https://www.planetcinema.co.il/posters/a.jpg";
const B = "https://www.planetcinema.co.il/posters/b.jpg";
const candidates = [
  { url: A, source: "official" as const },
  { url: B, source: "jsonld" as const },
];
const blob = (name: string) => new Blob([name], { type: "image/webp" });
const jpeg = (name: string) => new File([name], "poster.jpg", { type: "image/jpeg" });

let setEventPoster: ReturnType<typeof vi.fn>;
beforeEach(() => {
  localStorage.clear();
  clearPending("ev1");
  api.fetchRemotePoster.mockReset();
  optimize.mockReset().mockImplementation(async () => jpeg("optimized"));
  setEventPoster = vi.fn(async () => {});
});

describe("download stage", () => {
  it("preview worked but the download fails → event kept, poster remembered with the reason", async () => {
    api.fetchRemotePoster.mockRejectedValue(new ImportError("blocked_by_site", "x"));
    const r = await savePosterForEvent("ev1", { kind: "remote", url: A }, { candidates, allowFallback: false, setEventPoster });
    expect(r).toMatchObject({ ok: false, stage: "download" });
    expect(setEventPoster).not.toHaveBeenCalled();
    const p = readPending("ev1");
    expect(p).toMatchObject({ choice: { kind: "remote", url: A }, candidates: [B], stage: "download" });
    expect(p?.message).toMatch(/אינו מאפשר להוריד/);
  });

  it("oversized remote poster (over the 1 MB limit) → clear explanation, no upload", async () => {
    api.fetchRemotePoster.mockRejectedValue(new ImportError("too_large", "x"));
    const err = await resolvePosterFile({ kind: "remote", url: A }).catch((e) => e);
    expect(err).toBeInstanceOf(PosterSaveError);
    expect(err).toMatchObject({ stage: "download", code: "too_large" });
    expect(err.message).toContain("1MB");
  });

  it("default suggestion fails → the next suggestion is saved (and reported)", async () => {
    api.fetchRemotePoster.mockImplementation(async (url: string) => {
      if (url === A) throw new ImportError("fetch_failed", "x");
      return blob("b");
    });
    const r = await savePosterForEvent("ev1", { kind: "remote", url: A }, { candidates, allowFallback: true, setEventPoster });
    expect(r).toEqual({ ok: true, usedUrl: B, fellBack: true });
    expect(setEventPoster).toHaveBeenCalledWith("ev1", expect.any(File));
    expect(readPending("ev1")).toBeNull();
  });

  it("a poster the user picked is never swapped silently", async () => {
    api.fetchRemotePoster.mockImplementation(async (url: string) => {
      if (url === B) throw new ImportError("fetch_failed", "x");
      return blob("a");
    });
    const r = await savePosterForEvent("ev1", { kind: "remote", url: B }, { candidates, allowFallback: false, setEventPoster });
    expect(r.ok).toBe(false);
    expect(api.fetchRemotePoster).toHaveBeenCalledTimes(1);
    expect(readPending("ev1")?.choice).toEqual({ kind: "remote", url: B });
  });

  it("quota reached → no further downloads are attempted", async () => {
    api.fetchRemotePoster.mockRejectedValue(new ImportError("rate_limited", "x"));
    const r = await savePosterForEvent("ev1", { kind: "remote", url: A }, { candidates, allowFallback: true, setEventPoster });
    expect(r.ok).toBe(false);
    expect(api.fetchRemotePoster).toHaveBeenCalledTimes(1);
    expect(readPending("ev1")?.message).toMatch(/מגבלת/);
  });

  it("an image the device can't decode is reported at the processing stage", async () => {
    api.fetchRemotePoster.mockResolvedValue(blob("a"));
    const { ImageValidationError } = await import("../src/smartImport/imageOptimize");
    optimize.mockRejectedValue(new ImageValidationError("הקובץ אינו תמונה תקינה."));
    const r = await savePosterForEvent("ev1", { kind: "remote", url: A }, { setEventPoster });
    expect(r).toMatchObject({ ok: false, stage: "process" });
  });
});

describe("upload stage", () => {
  it("download succeeds but Storage upload fails → file kept; retry uploads without downloading again", async () => {
    api.fetchRemotePoster.mockResolvedValue(blob("a"));
    setEventPoster.mockRejectedValueOnce(new Error("העלאת הכרזה נכשלה"));
    const r = await savePosterForEvent("ev1", { kind: "remote", url: A }, { candidates, setEventPoster });
    expect(r).toMatchObject({ ok: false, stage: "upload" });
    const p = readPending("ev1");
    expect(p?.stage).toBe("upload");
    expect(p?.message).toContain("העלאת הכרזה נכשלה");
    expect(p?.file).toBeInstanceOf(File);

    const retry = await savePosterForEvent("ev1", p!.choice as { kind: "remote"; url: string }, { file: p!.file, setEventPoster });
    expect(retry.ok).toBe(true);
    expect(api.fetchRemotePoster).toHaveBeenCalledTimes(1);
    expect(setEventPoster).toHaveBeenCalledTimes(2);
    expect(readPending("ev1")).toBeNull();
  });

  it("the remembered choice survives an app reload (the in-memory file does not)", async () => {
    api.fetchRemotePoster.mockRejectedValue(new ImportError("timeout", "x"));
    await savePosterForEvent("ev1", { kind: "remote", url: A }, { candidates, setEventPoster });
    vi.resetModules();
    const fresh = await import("../src/smartImport/pendingPoster");
    expect(fresh.readPending("ev1")).toMatchObject({ choice: { kind: "remote", url: A }, candidates: [B] });
  });
});
