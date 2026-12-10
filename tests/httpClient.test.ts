// End-to-end tests of the hardened HTTP client over REAL sockets: a local test
// server stands in for "the Internet", and a fake resolver decides what each
// hostname resolves to — so redirects, DNS rebinding, timeouts and size limits
// are exercised through the exact production code path.
import http from "node:http";
import net from "node:net";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FetchError, safeFetch, type NetDeps } from "../supabase/functions/_shared/smart-import/httpClient";
import { wrapSocket } from "../server/nodeNet";

let server: http.Server;
let port = 0;
const connectedIps: string[] = [];

const DNS: Record<string, string[]> = {
  "public.test.com": ["93.184.216.34"],
  "evil.test.com": ["10.0.0.5"],
  "rebind.test.com": ["93.184.216.34", "127.0.0.1"],
  "meta.test.com": ["169.254.169.254"],
};

const deps: NetDeps = {
  async resolve(host) {
    return DNS[host] ?? [];
  },
  connect({ ip }) {
    connectedIps.push(ip);
    // Every "public" IP is served by the local test server.
    return new Promise((resolve, reject) => {
      const s = net.connect({ host: "127.0.0.1", port }, () => resolve(wrapSocket(s)));
      s.once("error", reject);
    });
  },
};

const opts = (o: Partial<Parameters<typeof safeFetch>[1]> = {}) => ({
  deps,
  maxBytes: 100_000,
  timeoutMs: 3000,
  maxRedirects: 3,
  accept: "*/*",
  userAgent: "test",
  ...o,
});

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const u = req.url ?? "/";
    if (u === "/ok") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>שלום</h1>");
    } else if (u === "/chunked") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.write("part1-");
      res.write("part2");
      res.end();
    } else if (u === "/gzip") {
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Type": "text/html" });
      res.end(zlib.gzipSync("<p>compressed</p>"));
    } else if (u === "/gzip-bomb") {
      res.writeHead(200, { "Content-Encoding": "gzip", "Content-Type": "text/html" });
      res.end(zlib.gzipSync(Buffer.alloc(5_000_000)));
    } else if (u === "/big-declared") {
      res.writeHead(200, { "Content-Length": "999999999", "Content-Type": "text/html" });
      res.write("x");
      setTimeout(() => res.destroy(), 50);
    } else if (u === "/big-stream") {
      res.writeHead(200, { "Content-Type": "text/html" });
      const chunk = Buffer.alloc(50_000, 97);
      let n = 0;
      const t = setInterval(() => {
        if (n++ > 20 || res.destroyed) {
          clearInterval(t);
          res.end();
        } else res.write(chunk);
      }, 1);
    } else if (u === "/hang") {
      // never responds
    } else if (u.startsWith("/redirect-to/")) {
      res.writeHead(302, { Location: decodeURIComponent(u.slice("/redirect-to/".length)) });
      res.end();
    } else if (u === "/loop") {
      res.writeHead(301, { Location: "/loop" });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  port = (server.address() as net.AddressInfo).port;
});

afterAll(() => {
  server.closeAllConnections?.();
  server.close();
});

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof FetchError ? e.code : `unexpected:${(e as Error).message}`;
  }
};

describe("safeFetch", () => {
  it("fetches a page and connects to the VALIDATED ip", async () => {
    connectedIps.length = 0;
    const r = await safeFetch("http://public.test.com/ok", opts());
    expect(r.status).toBe(200);
    expect(new TextDecoder().decode(r.body)).toBe("<h1>שלום</h1>");
    expect(connectedIps).toEqual(["93.184.216.34"]);
  });

  it("decodes chunked and gzip bodies", async () => {
    expect(new TextDecoder().decode((await safeFetch("http://public.test.com/chunked", opts())).body)).toBe("part1-part2");
    expect(new TextDecoder().decode((await safeFetch("http://public.test.com/gzip", opts())).body)).toBe("<p>compressed</p>");
  });

  it("blocks hostnames resolving to private / metadata IPs (never connects)", async () => {
    connectedIps.length = 0;
    expect(await code(safeFetch("http://evil.test.com/ok", opts()))).toBe("blocked_destination");
    expect(await code(safeFetch("http://meta.test.com/ok", opts()))).toBe("blocked_destination");
    expect(connectedIps).toEqual([]);
  });

  it("blocks DNS-rebinding style mixed answers", async () => {
    expect(await code(safeFetch("http://rebind.test.com/ok", opts()))).toBe("blocked_destination");
  });

  it("re-validates every redirect hop", async () => {
    const to = (t: string) => `http://public.test.com/redirect-to/${encodeURIComponent(t)}`;
    expect(await code(safeFetch(to("http://127.0.0.1/ok"), opts()))).toBe("blocked_destination");
    expect(await code(safeFetch(to("http://169.254.169.254/latest/meta-data/"), opts()))).toBe("blocked_destination");
    expect(await code(safeFetch(to("http://evil.test.com/ok"), opts()))).toBe("blocked_destination");
    expect(await code(safeFetch(to("file:///etc/passwd"), opts()))).toBe("invalid_url");
    expect(await code(safeFetch(to("http://public.test.com:8080/ok"), opts()))).toBe("blocked_destination");
    const ok = await safeFetch(to("/ok"), opts());
    expect(ok.status).toBe(200);
    expect(ok.redirects).toBe(1);
  });

  it("limits redirect count", async () => {
    expect(await code(safeFetch("http://public.test.com/loop", opts()))).toBe("fetch_failed");
  });

  it("times out on a hanging server", async () => {
    const start = Date.now();
    expect(await code(safeFetch("http://public.test.com/hang", opts({ timeoutMs: 400 })))).toBe("timeout");
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it("rejects oversized responses (declared and streamed)", async () => {
    expect(await code(safeFetch("http://public.test.com/big-declared", opts()))).toBe("too_large");
    expect(await code(safeFetch("http://public.test.com/big-stream", opts()))).toBe("too_large");
  });

  it("stops a decompression bomb", async () => {
    expect(await code(safeFetch("http://public.test.com/gzip-bomb", opts()))).toBe("too_large");
  });

  it("truncates (instead of failing) in page mode", async () => {
    const r = await safeFetch("http://public.test.com/big-stream", opts({ truncate: true }));
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBeLessThanOrEqual(100_000);
    const bomb = await safeFetch("http://public.test.com/gzip-bomb", opts({ truncate: true }));
    expect(bomb.body.length).toBeLessThanOrEqual(100_000);
  });
});
