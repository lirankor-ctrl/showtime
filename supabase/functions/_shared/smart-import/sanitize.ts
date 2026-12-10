// Untrusted-content hygiene. Everything extracted from a web page is treated as
// plain text: tags stripped, entities decoded, control/bidi-override characters
// removed, whitespace collapsed, length-capped. The client renders these values
// as React text nodes only (never as HTML).

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", shy: "",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function cleanText(input: unknown, maxLen = 300): string {
  if (typeof input !== "string") return "";
  let s = input.replace(/<[^>]*>/g, " ");
  s = decodeEntities(s);
  // control chars + bidi overrides/isolates (can spoof RTL text)
  s = s.replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, "");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > maxLen) s = `${s.slice(0, maxLen - 1).trimEnd()}…`;
  return s;
}

/** Multi-line variant for descriptions: keeps paragraph breaks. */
export function cleanMultiline(input: unknown, maxLen = 1000): string {
  if (typeof input !== "string") return "";
  const s = input
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .split("\n")
    .map((l) => cleanText(l, maxLen))
    .filter(Boolean)
    .join("\n");
  return s.length > maxLen ? `${s.slice(0, maxLen - 1).trimEnd()}…` : s;
}

/** Absolute http(s) URL or "" (no javascript:, data:, etc.). */
export function cleanUrl(input: unknown, base?: string): string {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) return "";
  try {
    const u = new URL(decodeEntities(input.trim()), base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.username || u.password) return "";
    return u.href;
  } catch {
    return "";
  }
}
