import type { PosterChoice } from "../components/import/ImportPosterField";
import { fetchRemotePoster } from "./api";
import { optimizePoster } from "./imageOptimize";

/**
 * Turn the approved poster choice into an optimized File for the existing
 * upload path. A remote poster is downloaded (once, through the secure
 * proxy) only now — after the user approved and the event was created.
 */
export async function resolvePosterFile(choice: PosterChoice): Promise<File> {
  const blob = choice.kind === "remote" ? await fetchRemotePoster(choice.url) : choice.file;
  return optimizePoster(blob, "poster");
}
