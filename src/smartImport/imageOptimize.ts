// Lightweight in-browser poster optimization before upload: validates that the
// bytes decode as an image, downsizes to a sensible poster size and re-encodes
// as JPEG. Free, no dependencies; keeps Storage usage and bandwidth low.

import { POSTER_MAX_EDGE } from "../../supabase/functions/_shared/smart-import/config";

export const MAX_INPUT_BYTES = 15 * 1024 * 1024;
// Stored posters are capped at 1200px on the longest edge (config.ts).
const MAX_EDGE = POSTER_MAX_EDGE;
const QUALITY = 0.85;
const ACCEPTED = /^image\/(jpeg|png|webp|gif|avif|heic|heif)$/i;

export class ImageValidationError extends Error {}

function decode(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ImageValidationError("הקובץ אינו תמונה תקינה."));
    };
    img.src = url;
  });
}

/** Validate + optimize; returns a File ready for the existing poster upload. */
export async function optimizePoster(input: Blob, name = "poster"): Promise<File> {
  if (input.size === 0) throw new ImageValidationError("הקובץ ריק.");
  if (input.size > MAX_INPUT_BYTES) throw new ImageValidationError("התמונה גדולה מדי (עד 15MB).");
  if (input.type && !ACCEPTED.test(input.type)) {
    throw new ImageValidationError("סוג הקובץ אינו נתמך. יש לבחור תמונה (JPG, PNG, WEBP).");
  }
  const img = await decode(input);
  const scale = Math.min(1, MAX_EDGE / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return asFile(input, name);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h); // flatten transparency for JPEG
  ctx.drawImage(img, 0, 0, w, h);
  const out = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", QUALITY));
  // Keep the original if re-encoding didn't help (already small JPEG).
  const best = out && (out.size < input.size || scale < 1) ? out : input;
  return asFile(best, name);
}

function asFile(blob: Blob, name: string): File {
  const type = blob.type || "image/jpeg";
  const ext = type.split("/")[1]?.replace("jpeg", "jpg") || "jpg";
  return new File([blob], `${name}.${ext}`, { type });
}
