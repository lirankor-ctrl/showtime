import { describe, expect, it, vi } from "vitest";
import { handleSmartImport, isBotChallenge, type HandlerDeps } from "../supabase/functions/_shared/smart-import/handler";
import type { NetConn, NetDeps } from "../supabase/functions/_shared/smart-import/httpClient";
import { sniffImage } from "../supabase/functions/_shared/smart-import/imageCheck";
import { robotsAllows } from "../supabase/functions/_shared/smart-import/robots";

type Route = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array } | "hang";

const enc = new TextEncoder();
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

/** In-memory network: hostnames resolve to a public IP; responses by host+path. */
function fakeNet(routes: Record<string, Route>, dns: Record<string, string[]> = {}): NetDeps & { requests: string[] } {
  const requests: string[] = [];
  return {
    requests,
    async resolve(host) {
      return dns[host] ?? ["93.184.216.34"];
    },
    async connect({ servername }): Promise<NetConn> {
      let sent = false;
      let route: Route | undefined;
      return {
        async write(d) {
          const head = new TextDecoder().decode(d);
          const path = head.split(" ")[1];
          requests.push(`${servername}${path}`);
          route = routes[`${servername}${path}`] ?? { status: 404, body: "" };
        },
        async read() {
          if (route === "hang") return new Promise<null>(() => {});
          if (sent || !route) return null;
          sent = true;
          const body = typeof route.body === "string" ? enc.encode(route.body) : (route.body ?? new Uint8Array());
          const headers = { "Content-Length": String(body.length), ...(route.headers ?? {}) };
          const head = `HTTP/1.1 ${route.status ?? 200} X\r\n${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\n\r\n`;
          const out = new Uint8Array(enc.encode(head).length + body.length);
          out.set(enc.encode(head));
          out.set(body, enc.encode(head).length);
          return out;
        },
        close() {},
      };
    },
  };
}

const html = (title: string) => ({
  headers: { "Content-Type": "text/html; charset=utf-8" },
  body: `<html><head><meta property="og:title" content="${title}"></head><body><p>x</p></body></html>`,
});

function deps(net: NetDeps, quota = true): HandlerDeps {
  return { net, consumeQuota: vi.fn(async () => quota) };
}

describe("handleSmartImport — requests", () => {
  it("rejects invalid / malicious URLs before using quota", async () => {
    const d = deps(fakeNet({}));
    for (const url of ["notaurl", "file:///etc/passwd", "http://127.0.0.1/", "http://169.254.169.254/", "http://localhost:3000/"]) {
      const r = await handleSmartImport({ mode: "page", url }, d);
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect("json" in r && !r.json.ok).toBe(true);
    }
    expect(d.consumeQuota).not.toHaveBeenCalled();
    expect((await handleSmartImport({ mode: "nope", url: "https://a.com" }, d)).status).toBe(400);
    expect((await handleSmartImport(null, d)).status).toBe(400);
  });

  it("enforces the rate limit", async () => {
    const r = await handleSmartImport({ mode: "page", url: "https://site.co.il/e" }, deps(fakeNet({}), false));
    expect(r).toMatchObject({ status: 429, json: { ok: false, code: "rate_limited" } });
  });

  it("fails closed when the quota store is unavailable", async () => {
    const d: HandlerDeps = { net: fakeNet({}), consumeQuota: async () => { throw new Error("rpc missing"); } };
    const r = await handleSmartImport({ mode: "page", url: "https://site.co.il/e" }, d);
    expect(r).toMatchObject({ status: 503, json: { code: "not_configured" } });
  });
});

describe("handleSmartImport — pages", () => {
  it("imports a page (robots.txt + page = 2 requests)", async () => {
    const net = fakeNet({ "site.co.il/robots.txt": { status: 404 }, "site.co.il/e": html("הצגה טובה") });
    const r = await handleSmartImport({ mode: "page", url: "https://site.co.il/e" }, deps(net));
    expect(r.status).toBe(200);
    expect("json" in r && r.json.ok && r.json.event.title?.value).toBe("הצגה טובה");
    expect(net.requests).toEqual(["site.co.il/robots.txt", "site.co.il/e"]);
  });

  it("respects robots.txt", async () => {
    const net = fakeNet({
      "site.co.il/robots.txt": { headers: { "Content-Type": "text/plain" }, body: "User-agent: *\nDisallow: /private/" },
      "site.co.il/private/e": html("x"),
    });
    const r = await handleSmartImport({ mode: "page", url: "https://site.co.il/private/e" }, deps(net));
    expect(r).toMatchObject({ status: 403, json: { code: "robots_disallowed" } });
    expect(net.requests).toEqual(["site.co.il/robots.txt"]);
  });

  it("reports blocked websites gracefully (403 / bot challenge)", async () => {
    const forbidden = fakeNet({ "a.co.il/e": { status: 403, body: "no" } });
    expect(await handleSmartImport({ mode: "page", url: "https://a.co.il/e" }, deps(forbidden))).toMatchObject({
      json: { code: "blocked_by_site", message: expect.stringContaining("לא ניתן לקרוא את האתר באופן אוטומטי") },
    });
    const cf = fakeNet({ "b.co.il/e": { headers: { "Content-Type": "text/html" }, body: "<html><head><title>Just a moment...</title></head></html>" } });
    expect(await handleSmartImport({ mode: "page", url: "https://b.co.il/e" }, deps(cf))).toMatchObject({ json: { code: "blocked_by_site" } });
  });

  it("stops early when the site doesn't answer (timeout)", async () => {
    const net = fakeNet({ "slow.co.il/robots.txt": "hang" });
    const start = Date.now();
    const r = await handleSmartImport({ mode: "page", url: "https://slow.co.il/e" }, deps(net));
    expect(r).toMatchObject({ json: { code: "blocked_by_site" } });
    expect(net.requests).toEqual(["slow.co.il/robots.txt"]); // page never requested
    expect(Date.now() - start).toBeLessThan(6000);
  }, 10_000);

  it("rejects non-HTML content and unsafe redirects", async () => {
    const pdf = fakeNet({ "c.co.il/e": { headers: { "Content-Type": "application/pdf" }, body: "%PDF" } });
    expect(await handleSmartImport({ mode: "page", url: "https://c.co.il/e" }, deps(pdf))).toMatchObject({ json: { code: "not_html" } });
    const redir = fakeNet({ "d.co.il/e": { status: 302, headers: { Location: "http://169.254.169.254/latest" } } });
    expect(await handleSmartImport({ mode: "page", url: "https://d.co.il/e" }, deps(redir))).toMatchObject({ json: { code: "blocked_destination" } });
  });

  it("blocks hosts that resolve to internal addresses", async () => {
    const net = fakeNet({}, { "internal.example.com": ["10.1.1.1"] });
    expect(await handleSmartImport({ mode: "page", url: "https://internal.example.com/" }, deps(net))).toMatchObject({
      json: { code: "blocked_destination" },
    });
    expect(net.requests).toEqual([]);
  });
});

describe("handleSmartImport — images", () => {
  it("returns validated image bytes with a sniffed type", async () => {
    const net = fakeNet({ "img.co.il/p.png": { headers: { "Content-Type": "application/octet-stream" }, body: PNG } });
    const r = await handleSmartImport({ mode: "image", url: "https://img.co.il/p.png" }, deps(net));
    expect(r).toMatchObject({ status: 200, contentType: "image/png" });
  });

  it("rejects invalid image files (HTML, SVG)", async () => {
    const net = fakeNet({
      "img.co.il/a.jpg": { headers: { "Content-Type": "image/jpeg" }, body: "<html>not an image</html>" },
      "img.co.il/b.svg": { headers: { "Content-Type": "image/svg+xml" }, body: "<svg onload=alert(1)></svg>" },
    });
    for (const p of ["a.jpg", "b.svg"]) {
      expect(await handleSmartImport({ mode: "image", url: `https://img.co.il/${p}` }, deps(net))).toMatchObject({
        status: 415,
        json: { code: "invalid_image" },
      });
    }
  });

  it("rejects oversized images", async () => {
    const net = fakeNet({ "img.co.il/huge.jpg": { headers: { "Content-Length": String(50 * 1024 * 1024) }, body: PNG } });
    expect(await handleSmartImport({ mode: "image", url: "https://img.co.il/huge.jpg" }, deps(net))).toMatchObject({
      json: { code: "too_large" },
    });
  });
});

describe("helpers", () => {
  it("sniffImage", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe("image/jpeg");
    expect(sniffImage(enc.encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(enc.encode("<svg></svg>   "))).toBeNull();
  });
  it("robotsAllows", () => {
    const txt = "User-agent: *\nDisallow: /search\nAllow: /search/events\n\nUser-agent: BadBot\nDisallow: /";
    expect(robotsAllows(txt, "/shows/x")).toBe(true);
    expect(robotsAllows(txt, "/search?q=1")).toBe(false);
    expect(robotsAllows(txt, "/search/events/1")).toBe(true);
    expect(robotsAllows("User-agent: *\nDisallow: /", "/anything")).toBe(false);
    expect(robotsAllows("User-agent: *\nDisallow:", "/anything")).toBe(true);
  });
  it("isBotChallenge doesn't flag normal pages with a contact-form reCAPTCHA", () => {
    expect(isBotChallenge(`<html><head><title>Show</title></head><body>${"x".repeat(9000)}<div class="g-recaptcha"></div></body></html>`)).toBe(false);
    expect(isBotChallenge("<html><body><div class='g-recaptcha'></div></body></html>")).toBe(true);
  });
});

describe("configurable poster size limit", () => {
  it("defaults to 2 MB, server-side", async () => {
    const big = { headers: { "Content-Length": String(3 * 1024 * 1024) }, body: PNG };
    const ok = { headers: { "Content-Length": String(1900 * 1024) }, body: PNG };
    const net = fakeNet({ "img.co.il/3mb.jpg": big, "img.co.il/1.9mb.jpg": ok });
    expect(await handleSmartImport({ mode: "image", url: "https://img.co.il/3mb.jpg" }, deps(net))).toMatchObject({
      json: { code: "too_large" },
    });
    // Declared 1.9 MB passes the size gate (the fake body is shorter, which is fine).
    const r = await handleSmartImport({ mode: "image", url: "https://img.co.il/1.9mb.jpg" }, deps(net));
    expect("json" in r && r.json.ok === false && r.json.code).not.toBe("too_large");
  });

  it("override is clamped to a hard ceiling", async () => {
    const { resolveImageMaxBytes, IMAGE_MAX_BYTES_CEILING } = await import("../supabase/functions/_shared/smart-import/config");
    expect(resolveImageMaxBytes(undefined)).toBe(2 * 1024 * 1024);
    expect(resolveImageMaxBytes("abc")).toBe(2 * 1024 * 1024);
    expect(resolveImageMaxBytes("1048576")).toBe(1048576);
    expect(resolveImageMaxBytes("999999999")).toBe(IMAGE_MAX_BYTES_CEILING);
    expect(resolveImageMaxBytes("10")).toBe(100 * 1024);
  });
});
