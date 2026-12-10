// SSRF protection: URL + IP validation for every outbound request made by
// Smart Import. Pure functions — no network access — so they're unit-tested.
//
// Strategy: an allow-list of *public unicast* address space. Anything that is
// not clearly a public Internet address (loopback, private, link-local, cloud
// metadata, CGNAT, multicast, reserved, IPv6 transition ranges, …) is refused.
// The caller resolves DNS itself, validates EVERY address, then connects to the
// validated IP directly (see httpClient.ts) — so DNS rebinding can't swap in an
// internal address between the check and the connection.

export const MAX_URL_LENGTH = 2048;
const ALLOWED_PORTS = new Set(["", "80", "443"]);

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".intranet",
  ".lan",
  ".home",
  ".home.arpa",
  ".corp",
  ".localdomain",
];
const BLOCKED_HOSTS = new Set(["localhost", "metadata", "metadata.google.internal", "instance-data"]);

export class UrlRejectedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
    this.name = "UrlRejectedError";
  }
}

/** Parse a dotted-quad IPv4 string → 32-bit number, or null. */
export function parseIPv4(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

const v4 = (a: number, b: number, c: number, d: number) => ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;

/** [network, prefixLength] ranges that are NOT public Internet space. */
const BLOCKED_V4: Array<[number, number]> = [
  [v4(0, 0, 0, 0), 8], // "this" network
  [v4(10, 0, 0, 0), 8], // private
  [v4(100, 64, 0, 0), 10], // CGNAT
  [v4(127, 0, 0, 0), 8], // loopback
  [v4(169, 254, 0, 0), 16], // link-local incl. 169.254.169.254 metadata
  [v4(172, 16, 0, 0), 12], // private
  [v4(192, 0, 0, 0), 24], // IETF protocol assignments
  [v4(192, 0, 2, 0), 24], // TEST-NET-1
  [v4(192, 88, 99, 0), 24], // 6to4 relay anycast
  [v4(192, 168, 0, 0), 16], // private
  [v4(198, 18, 0, 0), 15], // benchmarking
  [v4(198, 51, 100, 0), 24], // TEST-NET-2
  [v4(203, 0, 113, 0), 24], // TEST-NET-3
  [v4(224, 0, 0, 0), 4], // multicast
  [v4(240, 0, 0, 0), 4], // reserved + broadcast
];

export function isPublicIPv4(ip: string): boolean {
  const n = parseIPv4(ip);
  if (n === null) return false;
  return !BLOCKED_V4.some(([net, len]) => {
    const mask = len === 0 ? 0 : (~0 << (32 - len)) >>> 0;
    return ((n & mask) >>> 0) === net;
  });
}

/** Expand an IPv6 string to 8 hextets, or null if malformed. */
export function parseIPv6(input: string): number[] | null {
  let ip = input.replace(/^\[|\]$/g, "");
  const zone = ip.indexOf("%");
  if (zone !== -1) return null; // zone ids → link-local scope; refuse outright
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4)
  const lastColon = ip.lastIndexOf(":");
  const tail = ip.slice(lastColon + 1);
  if (tail.includes(".")) {
    const n = parseIPv4(tail);
    if (n === null) return null;
    ip = `${ip.slice(0, lastColon + 1)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const parse = (s: string) => (s === "" ? [] : s.split(":"));
  const head = parse(halves[0]);
  const rest = halves.length === 2 ? parse(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (groups.length !== 8) return null;
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

/**
 * Public IPv6 = global unicast 2000::/3, minus documentation (2001:db8::/32),
 * the IETF special block 2001::/23 (Teredo etc.) and 6to4 (2002::/16), which
 * can tunnel to arbitrary IPv4 destinations. Everything else (::1, ::ffff:…
 * mapped, fc00::/7 incl. fd00:ec2::254 metadata, fe80::/10, ff00::/8, …) is
 * refused.
 */
export function isPublicIPv6(ip: string): boolean {
  const g = parseIPv6(ip);
  if (!g) return false;
  if ((g[0] & 0xe000) !== 0x2000) return false; // not 2000::/3
  if (g[0] === 0x2001 && g[1] < 0x0200) return false; // 2001::/23
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2002) return false; // 6to4
  if (g[0] === 0x3fff && g[1] < 0x1000) return false; // 3fff::/20 documentation
  return true;
}

export function ipVersion(ip: string): 4 | 6 | 0 {
  if (parseIPv4(ip) !== null) return 4;
  if (parseIPv6(ip) !== null) return 6;
  return 0;
}

export function isPublicIp(ip: string): boolean {
  const v = ipVersion(ip);
  if (v === 4) return isPublicIPv4(ip);
  if (v === 6) return isPublicIPv6(ip);
  return false;
}

/**
 * Validate a user-supplied (or redirect) URL. Returns the parsed URL or throws
 * UrlRejectedError. Only http/https on default ports, no credentials, and no
 * internal-looking hostnames. IP-literal hosts must be public.
 */
export function validateUrl(raw: string, base?: string): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URL_LENGTH) {
    throw new UrlRejectedError("invalid_url");
  }
  let url: URL;
  try {
    url = base ? new URL(raw, base) : new URL(raw);
  } catch {
    throw new UrlRejectedError("invalid_url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlRejectedError("invalid_url");
  }
  if (url.username || url.password) throw new UrlRejectedError("blocked_destination");
  if (!ALLOWED_PORTS.has(url.port)) throw new UrlRejectedError("blocked_destination");

  const host = hostOf(url);
  if (!host) throw new UrlRejectedError("invalid_url");
  if (ipVersion(host) !== 0) {
    if (!isPublicIp(host)) throw new UrlRejectedError("blocked_destination");
    return url;
  }
  const lower = host.toLowerCase().replace(/\.$/, "");
  if (BLOCKED_HOSTS.has(lower) || BLOCKED_HOST_SUFFIXES.some((s) => lower.endsWith(s))) {
    throw new UrlRejectedError("blocked_destination");
  }
  // Single-label names resolve via search domains to internal hosts.
  if (!lower.includes(".")) throw new UrlRejectedError("blocked_destination");
  return url;
}

/** Hostname without IPv6 brackets. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "");
}

/** Validate every resolved address; returns the first one to connect to. */
export function pickSafeAddress(addresses: string[]): string {
  if (addresses.length === 0) throw new UrlRejectedError("fetch_failed");
  // ALL must be public: a mixed answer is a rebinding/poisoning red flag.
  if (!addresses.every(isPublicIp)) throw new UrlRejectedError("blocked_destination");
  return addresses[0];
}
