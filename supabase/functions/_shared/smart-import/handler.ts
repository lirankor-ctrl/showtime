// Platform-agnostic request logic for Smart Import. The Deno Edge Function and
// the Node dev middleware both authenticate the user, then call
// handleSmartImport() with injected network + quota functions.

import { extractFromHtml } from "./extractHtml.ts";
import { FetchError, decodeHtml, safeFetch, type NetDeps } from "./httpClient.ts";
import { IMAGE_MAX_BYTES_DEFAULT, type QuotaKind } from "./config.ts";
import { sniffImage } from "./imageCheck.ts";
import { UrlRejectedError, validateUrl } from "./netguard.ts";
import { ROBOTS_TOKEN, robotsAllows } from "./robots.ts";
import type { ImportErrorCode, ImportErrorResponse, PageImportResponse } from "./types.ts";

/** Documented limits (see docs/SMART_IMPORT.md). */
export const LIMITS = {
  /** Larger pages are truncated (not rejected): metadata lives near the top. */
  pageMaxBytes: 1_500_000,
  pageTimeoutMs: 9_000,
  robotsMaxBytes: 64 * 1024,
  robotsTimeoutMs: 4_000,
  /** Default only — HandlerDeps.imageMaxBytes (from config/env) wins. */
  imageMaxBytes: IMAGE_MAX_BYTES_DEFAULT,
  imageTimeoutMs: 10_000,
  maxRedirects: 4,
  maxRequestBodyBytes: 4096,
} as const;

export const USER_AGENT = `Mozilla/5.0 (compatible; ${ROBOTS_TOKEN}/1.0; user-initiated link preview)`;

export const MESSAGES: Record<ImportErrorCode, string> = {
  invalid_url: "הקישור אינו תקין. יש להדביק קישור מלא שמתחיל ב-https://",
  blocked_destination: "לא ניתן לייבא מכתובת זו מטעמי אבטחה.",
  unauthorized: "יש להתחבר מחדש כדי להשתמש בייבוא החכם.",
  rate_limited: "הגעתם למגבלת הייבוא לפרק הזמן הנוכחי. אפשר לנסות שוב מאוחר יותר או להזין את הפרטים ידנית.",
  fetch_failed: "לא ניתן לקרוא את האתר באופן אוטומטי",
  timeout: "האתר לא הגיב בזמן. אפשר לנסות שוב או להזין את הפרטים ידנית.",
  too_large: "הדף או התמונה גדולים מדי לייבוא אוטומטי.",
  blocked_by_site: "לא ניתן לקרוא את האתר באופן אוטומטי — האתר חוסם גישה אוטומטית.",
  not_html: "הקישור אינו מוביל לדף אינטרנט של אירוע.",
  not_image: "הקובץ אינו תמונה נתמכת.",
  invalid_image: "הקובץ אינו תמונה תקינה (נתמכים JPG, PNG, WEBP, GIF, AVIF).",
  robots_disallowed: "לא ניתן לקרוא את האתר באופן אוטומטי — האתר אינו מאפשר זאת.",
  server_error: "אירעה שגיאה בייבוא. אפשר לנסות שוב או להזין את הפרטים ידנית.",
  not_configured: "הייבוא החכם עדיין לא הופעל בשרת.",
};

const STATUS: Record<ImportErrorCode, number> = {
  invalid_url: 400,
  blocked_destination: 400,
  unauthorized: 401,
  rate_limited: 429,
  fetch_failed: 502,
  timeout: 504,
  too_large: 413,
  blocked_by_site: 502,
  not_html: 415,
  not_image: 415,
  invalid_image: 415,
  robots_disallowed: 403,
  server_error: 500,
  not_configured: 503,
};

export type { QuotaKind };

export interface HandlerDeps {
  net: NetDeps;
  /** Atomically consume one unit of the user's quota; false = over limit. */
  consumeQuota: (kind: QuotaKind) => Promise<boolean>;
  /** Max remote poster size (bytes); see config.ts resolveImageMaxBytes. */
  imageMaxBytes?: number;
  /** Minimal operational log — never receives page content or full URLs. */
  log?: (event: string, meta: Record<string, string | number>) => void;
  today?: Date;
}

export type HandlerResult =
  | { status: number; json: PageImportResponse | ImportErrorResponse }
  | { status: 200; binary: Uint8Array; contentType: string };

export function errorResult(code: ImportErrorCode): HandlerResult {
  return { status: STATUS[code], json: { ok: false, code, message: MESSAGES[code] } };
}

export async function handleSmartImport(body: unknown, deps: HandlerDeps): Promise<HandlerResult> {
  const req = body as { mode?: unknown; url?: unknown } | null;
  const mode = req?.mode;
  if ((mode !== "page" && mode !== "image") || typeof req?.url !== "string") {
    return errorResult("invalid_url");
  }
  let url: URL;
  try {
    url = validateUrl(req.url.trim());
  } catch (e) {
    return errorResult(e instanceof UrlRejectedError ? (e.reason as ImportErrorCode) : "invalid_url");
  }

  // Quota is consumed only for well-formed, allowed requests.
  let allowed: boolean;
  try {
    allowed = await deps.consumeQuota(mode);
  } catch {
    return errorResult("not_configured");
  }
  if (!allowed) return errorResult("rate_limited");

  try {
    return mode === "page" ? await importPage(url, deps) : await fetchImage(url, deps);
  } catch (e) {
    const code: ImportErrorCode = e instanceof FetchError ? e.code : "server_error";
    deps.log?.("smart_import_error", { code, host: url.hostname });
    return errorResult(code);
  }
}

async function importPage(url: URL, deps: HandlerDeps): Promise<HandlerResult> {
  const robots = await robotsPermit(url, deps);
  if (robots === "disallowed") return errorResult("robots_disallowed");
  // The host didn't even answer robots.txt in time: it's blocking or down —
  // don't spend another 9 seconds (and request) on the page itself.
  if (robots === "unreachable") return errorResult("blocked_by_site");

  const res = await safeFetch(url.href, {
    deps: deps.net,
    maxBytes: LIMITS.pageMaxBytes,
    timeoutMs: LIMITS.pageTimeoutMs,
    maxRedirects: LIMITS.maxRedirects,
    accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
    userAgent: USER_AGENT,
    truncate: true,
  });
  if ([401, 403, 407, 429, 503].includes(res.status)) return errorResult("blocked_by_site");
  if (res.status < 200 || res.status >= 300) return errorResult("fetch_failed");

  const ct = (res.headers["content-type"] ?? "").toLowerCase();
  if (ct && !/text\/html|application\/xhtml\+xml/.test(ct)) return errorResult("not_html");

  const html = decodeHtml(res.body, res.headers["content-type"]);
  if (isBotChallenge(html)) return errorResult("blocked_by_site");

  const { event, notes } = extractFromHtml(html, res.finalUrl, { today: deps.today });
  deps.log?.("smart_import_page", { host: url.hostname, redirects: res.redirects });
  return { status: 200, json: { ok: true, finalUrl: res.finalUrl, notes, event } };
}

async function robotsPermit(url: URL, deps: HandlerDeps): Promise<"allowed" | "disallowed" | "unreachable"> {
  try {
    const res = await safeFetch(`${url.origin}/robots.txt`, {
      deps: deps.net,
      maxBytes: LIMITS.robotsMaxBytes,
      timeoutMs: LIMITS.robotsTimeoutMs,
      maxRedirects: 2,
      accept: "text/plain",
      userAgent: USER_AGENT,
    });
    if (res.status !== 200) return "allowed"; // no robots.txt → no restrictions
    const ct = res.headers["content-type"] ?? "";
    if (ct && !/text\/plain/i.test(ct)) return "allowed"; // HTML error page served as 200
    const ok = robotsAllows(new TextDecoder().decode(res.body), `${url.pathname}${url.search}`);
    return ok ? "allowed" : "disallowed";
  } catch (e) {
    if (e instanceof FetchError) {
      if (e.code === "blocked_destination") throw e;
      if (e.code === "timeout") return "unreachable";
    }
    // Oversized / malformed robots.txt → allow-all (RFC 9309 §2.5).
    return "allowed";
  }
}

async function fetchImage(url: URL, deps: HandlerDeps): Promise<HandlerResult> {
  const res = await safeFetch(url.href, {
    deps: deps.net,
    maxBytes: deps.imageMaxBytes ?? LIMITS.imageMaxBytes,
    timeoutMs: LIMITS.imageTimeoutMs,
    maxRedirects: LIMITS.maxRedirects,
    accept: "image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9",
    userAgent: USER_AGENT,
  });
  if ([401, 403, 407, 429, 503].includes(res.status)) return errorResult("blocked_by_site");
  if (res.status < 200 || res.status >= 300) return errorResult("fetch_failed");
  const mime = sniffImage(res.body);
  if (!mime) return errorResult("invalid_image");
  deps.log?.("smart_import_image", { host: url.hostname, bytes: res.body.length });
  return { status: 200, binary: res.body, contentType: mime };
}

/** Anti-bot interstitials (Cloudflare, Imperva, CAPTCHA) — we never bypass these. */
export function isBotChallenge(html: string): boolean {
  const head = html.slice(0, 20_000);
  if (/<title>\s*(?:just a moment|attention required|access denied|security check|are you a robot|please wait)/i.test(head)) return true;
  if (/cf-browser-verification|cf_chl_opt|_Incapsula_Resource|px-captcha|captcha-delivery\.com/i.test(head)) return true;
  // A tiny page whose main content is a CAPTCHA widget (normal pages may embed
  // reCAPTCHA in a contact form, so only flag near-empty pages).
  return html.length < 8000 && /g-recaptcha|hcaptcha\.com|turnstile/i.test(head);
}
