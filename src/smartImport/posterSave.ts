// Saving the poster of a just-created (or existing) event, end to end:
// download (via the secure proxy) → validate + resize in the browser →
// upload to Storage + link to the event (AppStore.setEventPoster).
//
// - A failure never loses the user's choice: it is kept as a "pending poster"
//   (pendingPoster.ts) for retry / another poster / upload on the event page.
// - Other suggested posters are tried automatically ONLY when the user kept
//   the default suggestion; a poster the user explicitly picked is never
//   silently swapped for another one.

import type { PosterChoice } from "../components/import/ImportPosterField";
import type { PosterCandidate } from "../../supabase/functions/_shared/smart-import/types";
import { PosterSaveError, STOP_CODES } from "./posterErrors";
import { resolvePosterFile } from "./posterFile";
import { clearPending, rememberPending } from "./pendingPoster";

export type PosterSaveResult =
  | { ok: true; usedUrl?: string; fellBack: boolean }
  | { ok: false; message: string; stage: string };

export interface PosterSaveOptions {
  candidates?: PosterCandidate[];
  /** Try the other candidates when the chosen one can't be downloaded. */
  allowFallback?: boolean;
  /** Already-downloaded file for this choice (retry after an upload failure). */
  file?: File;
  setEventPoster: (eventId: string, file: File) => Promise<void>;
}

const HEBREW = /[֐-׿]/;

function asPosterError(e: unknown): PosterSaveError {
  if (e instanceof PosterSaveError) return e;
  return new PosterSaveError("download", "לא ניתן היה להוריד את הכרזה. אפשר לנסות שוב, לבחור כרזה אחרת או להעלות תמונה.");
}

function uploadMessage(e: unknown): string {
  const detail = e instanceof Error && HEBREW.test(e.message) ? ` (${e.message})` : "";
  return `שמירת הכרזה באחסון נכשלה${detail}. הכרזה שבחרתם נשמרה — אפשר לנסות שוב.`;
}

export async function savePosterForEvent(
  eventId: string,
  choice: PosterChoice,
  opts: PosterSaveOptions,
): Promise<PosterSaveResult> {
  const candidates = (opts.candidates ?? []).map((c) => c.url);
  const attempts: PosterChoice[] = [choice];
  if (opts.allowFallback && choice.kind === "remote") {
    for (const url of candidates) if (url !== choice.url) attempts.push({ kind: "remote", url });
  }

  let file: File | null = opts.file ?? null;
  let used: PosterChoice = choice;
  let lastError: PosterSaveError | null = null;
  if (!file) {
    for (const a of attempts) {
      try {
        file = await resolvePosterFile(a);
        used = a;
        break;
      } catch (e) {
        lastError = asPosterError(e);
        if (lastError.code && STOP_CODES.has(lastError.code)) break;
      }
    }
  }
  const others = candidates.filter((u) => !(choice.kind === "remote" && u === choice.url));

  if (!file) {
    const err = lastError ?? asPosterError(null);
    rememberPending(eventId, { choice, candidates: others, message: err.message, stage: err.stage });
    return { ok: false, message: err.message, stage: err.stage };
  }

  try {
    await opts.setEventPoster(eventId, file);
  } catch (e) {
    const message = uploadMessage(e);
    // Keep the downloaded file in memory so a retry doesn't download it again.
    rememberPending(eventId, { choice: used, candidates: others, message, stage: "upload", file });
    return { ok: false, message, stage: "upload" };
  }
  clearPending(eventId);
  return { ok: true, usedUrl: used.kind === "remote" ? used.url : undefined, fellBack: used !== choice };
}
