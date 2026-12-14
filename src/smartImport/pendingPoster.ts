// A poster the user chose that could not be saved yet. Kept per event so the
// event page can offer retry / another poster / upload — without re-importing
// or recreating the event, and without silently dropping the user's choice.
//
// Remote choices (public image URLs) persist in localStorage across reloads;
// a picked or already-downloaded file lives in memory for this session only
// (it is the user's own image — never written to localStorage).

import type { PosterChoice } from "../components/import/ImportPosterField";

export interface PendingPoster {
  /** The poster the user chose ("file" = their own image, kept in memory). */
  choice: { kind: "remote"; url: string } | { kind: "file" };
  /** Other suggested posters (public URLs) to choose from instead. */
  candidates: string[];
  /** Why it failed (Hebrew, shown as-is). */
  message: string;
  stage: string;
  at: number;
}

const PREFIX = "show-time:pending-poster:";
const MAX_AGE_MS = 14 * 86_400_000;
const files = new Map<string, File>();

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function rememberPending(
  eventId: string,
  p: { choice: PosterChoice; candidates: string[]; message: string; stage: string; file?: File },
): void {
  const file = p.file ?? (p.choice.kind === "file" ? p.choice.file : undefined);
  if (file) files.set(eventId, file);
  const record: PendingPoster = {
    choice: p.choice.kind === "remote" ? { kind: "remote", url: p.choice.url } : { kind: "file" },
    candidates: p.candidates.filter((u) => /^https?:\/\//i.test(u)).slice(0, 8),
    message: p.message,
    stage: p.stage,
    at: Date.now(),
  };
  try {
    storage()?.setItem(PREFIX + eventId, JSON.stringify(record));
  } catch {
    /* storage full / private mode: the in-memory file (if any) still works */
  }
}

export function readPending(eventId: string): (PendingPoster & { file?: File }) | null {
  const raw = storage()?.getItem(PREFIX + eventId);
  const file = files.get(eventId);
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PendingPoster;
    if (!p || typeof p.message !== "string" || Date.now() - p.at > MAX_AGE_MS) {
      clearPending(eventId);
      return null;
    }
    return { ...p, candidates: Array.isArray(p.candidates) ? p.candidates : [], file };
  } catch {
    clearPending(eventId);
    return null;
  }
}

export function clearPending(eventId: string): void {
  files.delete(eventId);
  try {
    storage()?.removeItem(PREFIX + eventId);
  } catch {
    /* ignore */
  }
}
