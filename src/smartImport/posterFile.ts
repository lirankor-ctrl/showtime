import type { PosterChoice } from "../components/import/ImportPosterField";
import { ImportError, fetchRemotePoster } from "./api";
import { ImageValidationError, optimizePoster } from "./imageOptimize";
import { PosterSaveError, downloadMessage } from "./posterErrors";

/**
 * Turn the approved poster choice into an optimized File for the existing
 * upload path. A remote poster is downloaded (once, through the secure
 * proxy) only now — after the user approved and the event was created.
 * Failures carry the stage and a Hebrew explanation.
 */
export async function resolvePosterFile(choice: PosterChoice): Promise<File> {
  let blob: Blob;
  if (choice.kind === "remote") {
    try {
      blob = await fetchRemotePoster(choice.url);
    } catch (e) {
      const code = e instanceof ImportError ? e.code : "network";
      throw new PosterSaveError("download", downloadMessage(code), code);
    }
  } else blob = choice.file;
  try {
    return await optimizePoster(blob, "poster");
  } catch (e) {
    throw new PosterSaveError(
      "process",
      e instanceof ImageValidationError ? `${e.message} אפשר לבחור כרזה אחרת או להעלות תמונה.` : "לא ניתן היה לעבד את התמונה במכשיר.",
    );
  }
}
