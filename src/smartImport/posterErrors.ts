// Poster save errors: the failing stage + a Hebrew explanation for the user.

/** Where saving a poster failed — decides the message and what a retry needs. */
export type PosterStage = "download" | "process" | "upload";

export class PosterSaveError extends Error {
  readonly stage: PosterStage;
  /** Proxy error code (download stage), e.g. "too_large", "rate_limited". */
  readonly code?: string;
  constructor(stage: PosterStage, message: string, code?: string) {
    super(message);
    this.name = "PosterSaveError";
    this.stage = stage;
    this.code = code;
  }
}

/** Proxy codes that a different poster can't fix (quota, sign-in, server off). */
export const STOP_CODES = new Set(["rate_limited", "unauthorized", "not_configured"]);

export function downloadMessage(code: string): string {
  switch (code) {
    case "rate_limited":
      return "הגעתם למגבלת הורדת הכרזות לפרק הזמן הנוכחי. אפשר לנסות שוב מאוחר יותר או להעלות תמונה מהמכשיר.";
    case "too_large":
      return "קובץ הכרזה באתר גדול מהמותר להורדה (עד 1MB). אפשר לבחור כרזה אחרת או להעלות תמונה מהמכשיר.";
    case "blocked_by_site":
    case "robots_disallowed":
      return "האתר שבו נמצאת הכרזה אינו מאפשר להוריד אותה אוטומטית. אפשר לבחור כרזה אחרת או להעלות תמונה.";
    case "invalid_image":
    case "not_image":
      return "הקובץ שבקישור הכרזה אינו תמונה נתמכת (JPG, PNG, WEBP). אפשר לבחור כרזה אחרת.";
    case "timeout":
      return "האתר של הכרזה לא הגיב בזמן. אפשר לנסות שוב.";
    case "unauthorized":
      return "יש להתחבר מחדש כדי להוריד את הכרזה.";
    case "not_configured":
      return "הורדת כרזות אינה זמינה כרגע בשרת. אפשר להעלות תמונה מהמכשיר.";
    case "network":
      return "אין חיבור לשרת. בדקו את החיבור לאינטרנט ונסו שוב.";
    default:
      return "לא ניתן היה להוריד את הכרזה מהאתר. אפשר לנסות שוב, לבחור כרזה אחרת או להעלות תמונה.";
  }
}
