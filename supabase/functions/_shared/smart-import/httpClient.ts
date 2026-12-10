// Minimal, hardened HTTP/1.1 GET client for Smart Import.
//
// Why not fetch()? fetch resolves DNS itself, so a hostname could resolve to a
// public IP during our check and to 127.0.0.1 a millisecond later (DNS
// rebinding). Here WE resolve, validate every address, and open the TCP/TLS
// connection to the validated IP ourselves (TLS still verifies the certificate
// against the real hostname via SNI). Every redirect hop goes through the same
// validation. The socket layer is injected (Deno in production, Node in dev and
// tests) so this exact code path is what the tests exercise.

import { UrlRejectedError, hostOf, ipVersion, pickSafeAddress, validateUrl } from "./netguard.ts";
import type { ImportErrorCode } from "./types.ts";

export interface NetConn {
  write(data: Uint8Array): Promise<void>;
  /** Next chunk, or null at EOF. */
  read(): Promise<Uint8Array | null>;
  close(): void;
}

export interface NetDeps {
  /** All A/AAAA addresses for a hostname. */
  resolve(host: string): Promise<string[]>;
  connect(opts: { ip: string; port: number; tls: boolean; servername: string }): Promise<NetConn>;
}

export interface FetchOptions {
  deps: NetDeps;
  /** Max decoded body bytes. */
  maxBytes: number;
  /** Overall deadline for the whole request incl. redirects. */
  timeoutMs: number;
  maxRedirects: number;
  accept: string;
  userAgent: string;
  /**
   * Pages: keep the first maxBytes and stop reading instead of failing (the
   * metadata we need lives near the top). Images must never be truncated.
   */
  truncate?: boolean;
}

export interface FetchResult {
  status: number;
  headers: Record<string, string>;
  body: Uint8Array;
  finalUrl: string;
  redirects: number;
  truncated: boolean;
}

export class FetchError extends Error {
  readonly code: ImportErrorCode;
  constructor(code: ImportErrorCode, detail?: string) {
    super(detail ?? code);
    this.code = code;
    this.name = "FetchError";
  }
}

const MAX_HEADER_BYTES = 32 * 1024;
const enc = new TextEncoder();

export async function safeFetch(rawUrl: string, opts: FetchOptions): Promise<FetchResult> {
  const deadline = Date.now() + opts.timeoutMs;
  let current = rawUrl;
  for (let hop = 0; ; hop++) {
    let url: URL;
    try {
      url = validateUrl(current);
    } catch (e) {
      throw toFetchError(e);
    }
    const res = await fetchOnce(url, opts, deadline);
    const location = res.headers["location"];
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop >= opts.maxRedirects) throw new FetchError("fetch_failed", "too many redirects");
      // Re-validated at the top of the loop (scheme, port, host, then DNS).
      current = resolveRedirect(location, url);
      continue;
    }
    return { ...res, finalUrl: url.href, redirects: hop };
  }
}

function resolveRedirect(location: string, base: URL): string {
  try {
    return new URL(location, base).href;
  } catch {
    throw new FetchError("fetch_failed", "bad redirect");
  }
}

function toFetchError(e: unknown): FetchError {
  if (e instanceof FetchError) return e;
  if (e instanceof UrlRejectedError) {
    return new FetchError(e.reason as ImportErrorCode);
  }
  return new FetchError("fetch_failed", e instanceof Error ? e.message : String(e));
}

/** Race a promise against the overall deadline. */
function withDeadline<T>(p: Promise<T>, deadline: number, onTimeout: () => void): Promise<T> {
  const ms = deadline - Date.now();
  if (ms <= 0) {
    onTimeout();
    return Promise.reject(new FetchError("timeout"));
  }
  let timer: ReturnType<typeof setTimeout>;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new FetchError("timeout"));
    }, ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}

async function fetchOnce(
  url: URL,
  opts: FetchOptions,
  deadline: number,
): Promise<Omit<FetchResult, "finalUrl" | "redirects">> {
  const host = hostOf(url);
  const truncate = Boolean(opts.truncate);
  const tls = url.protocol === "https:";
  const port = url.port ? Number(url.port) : tls ? 443 : 80;

  let conn: NetConn | null = null;
  const abort = () => conn?.close();
  try {
    const addresses =
      ipVersion(host) !== 0 ? [host] : await withDeadline(opts.deps.resolve(host), deadline, abort);
    const ip = pickSafeAddress(addresses);
    conn = await withDeadline(
      opts.deps.connect({ ip, port, tls, servername: host }),
      deadline,
      abort,
    );

    const path = `${url.pathname || "/"}${url.search}`;
    const request =
      `GET ${path} HTTP/1.1\r\n` +
      `Host: ${url.host}\r\n` +
      `User-Agent: ${opts.userAgent}\r\n` +
      `Accept: ${opts.accept}\r\n` +
      `Accept-Language: he-IL,he;q=0.9,en;q=0.8\r\n` +
      `Accept-Encoding: gzip, deflate\r\n` +
      `Connection: close\r\n\r\n`;
    await withDeadline(conn.write(enc.encode(request)), deadline, abort);

    const c = conn;
    return await withDeadline(readResponse(c, opts.maxBytes, truncate), deadline, abort);
  } catch (e) {
    throw toFetchError(e);
  } finally {
    conn?.close();
  }
}

async function readResponse(
  conn: NetConn,
  maxBytes: number,
  truncate: boolean,
): Promise<Omit<FetchResult, "finalUrl" | "redirects">> {
  // Raw (possibly compressed + chunked) bytes we accept off the wire.
  const rawCap = maxBytes + MAX_HEADER_BYTES + 64 * 1024;
  let buf: Uint8Array = new Uint8Array(0);
  let headerEnd = -1;

  while (headerEnd === -1) {
    const chunk = await conn.read();
    if (!chunk) throw new FetchError("fetch_failed", "connection closed before headers");
    buf = concat(buf, chunk);
    headerEnd = indexOfCRLFCRLF(buf);
    if (headerEnd === -1 && buf.length > MAX_HEADER_BYTES) {
      throw new FetchError("fetch_failed", "headers too large");
    }
  }

  const head = new TextDecoder("latin1").decode(buf.subarray(0, headerEnd));
  const [statusLine, ...lines] = head.split("\r\n");
  const m = /^HTTP\/1\.[01] (\d{3})/.exec(statusLine);
  if (!m) throw new FetchError("fetch_failed", "bad status line");
  const status = Number(m[1]);
  const headers: Record<string, string> = {};
  for (const line of lines) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    headers[k] = headers[k] ? `${headers[k]}, ${v}` : v;
  }

  // Redirects: no need to read the body.
  if (status >= 300 && status < 400 && headers["location"]) {
    return { status, headers, body: new Uint8Array(0), truncated: false };
  }

  const declared = headers["content-length"] ? Number(headers["content-length"]) : NaN;
  if (!truncate && Number.isFinite(declared) && declared > maxBytes) throw new FetchError("too_large");

  const chunked = /chunked/i.test(headers["transfer-encoding"] ?? "");
  let body: Uint8Array = buf.subarray(headerEnd + 4);
  let truncated = false;
  for (;;) {
    if (!chunked && Number.isFinite(declared) && body.length >= declared) break;
    if (chunked && endsWithCRLFCRLF(body) && decodeChunked(body).done) break;
    const chunk = await conn.read();
    if (!chunk) break;
    body = concat(body, chunk);
    if (body.length > rawCap) {
      if (!truncate) throw new FetchError("too_large");
      truncated = true;
      break;
    }
  }

  let payload = chunked ? decodeChunked(body).body : body;
  if (!chunked && Number.isFinite(declared)) payload = payload.subarray(0, declared);
  const encoding = (headers["content-encoding"] ?? "").toLowerCase().trim();
  if (encoding === "gzip" || encoding === "x-gzip" || encoding === "deflate") {
    const out = await decompress(payload, encoding === "deflate" ? "deflate" : "gzip", maxBytes, truncate || truncated);
    payload = out.data;
    truncated ||= out.truncated;
  } else if (encoding && encoding !== "identity") {
    throw new FetchError("fetch_failed", `unsupported encoding ${encoding}`);
  }
  if (payload.length > maxBytes) {
    if (!truncate) throw new FetchError("too_large");
    payload = payload.subarray(0, maxBytes);
    truncated = true;
  }
  return { status, headers, body: payload, truncated };
}

/** Streamed decompression with a hard output cap (zip-bomb safe). */
async function decompress(
  data: Uint8Array,
  format: "gzip" | "deflate",
  maxBytes: number,
  allowPartial: boolean,
): Promise<{ data: Uint8Array; truncated: boolean }> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      parts.push(value);
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        if (!allowPartial) throw new FetchError("too_large");
        return { data: join(parts).subarray(0, maxBytes), truncated: true };
      }
    }
  } catch (e) {
    if (e instanceof FetchError) throw e;
    // A cut-off stream fails at the end; keep what decoded if partial is OK.
    if (allowPartial && total > 0) return { data: join(parts), truncated: true };
    throw new FetchError("fetch_failed", "decompression failed");
  }
  return { data: join(parts), truncated: false };
}

/** Decode a chunked body. done=true once the terminating 0-chunk is seen. */
export function decodeChunked(data: Uint8Array): { done: boolean; body: Uint8Array } {
  const parts: Uint8Array[] = [];
  let pos = 0;
  for (;;) {
    const lineEnd = indexOfCRLF(data, pos);
    if (lineEnd === -1) return { done: false, body: join(parts) };
    const sizeHex = new TextDecoder("latin1").decode(data.subarray(pos, lineEnd)).split(";")[0].trim();
    const size = parseInt(sizeHex, 16);
    if (!Number.isFinite(size) || size < 0) throw new FetchError("fetch_failed", "bad chunk");
    if (size === 0) return { done: true, body: join(parts) };
    const start = lineEnd + 2;
    if (start + size + 2 > data.length) return { done: false, body: join(parts) };
    parts.push(data.subarray(start, start + size));
    pos = start + size + 2;
  }
}

function join(parts: Uint8Array[]): Uint8Array {
  return parts.reduce((acc, p) => concat(acc, p), new Uint8Array(0));
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function indexOfCRLF(d: Uint8Array, from: number): number {
  for (let i = from; i < d.length - 1; i++) if (d[i] === 13 && d[i + 1] === 10) return i;
  return -1;
}

function indexOfCRLFCRLF(d: Uint8Array): number {
  for (let i = 0; i < d.length - 3; i++) {
    if (d[i] === 13 && d[i + 1] === 10 && d[i + 2] === 13 && d[i + 3] === 10) return i;
  }
  return -1;
}

function endsWithCRLFCRLF(d: Uint8Array): boolean {
  const n = d.length;
  return n >= 5 && d[n - 4] === 13 && d[n - 3] === 10 && d[n - 2] === 13 && d[n - 1] === 10;
}

/** Decode HTML bytes honoring the declared charset (Israeli sites may use windows-1255). */
export function decodeHtml(body: Uint8Array, contentType: string | undefined): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1];
  const sniff = new TextDecoder("latin1").decode(body.subarray(0, 4096));
  const fromMeta =
    /<meta[^>]+charset=["']?([\w-]+)/i.exec(sniff)?.[1];
  const label = (fromHeader || fromMeta || "utf-8").toLowerCase();
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}
