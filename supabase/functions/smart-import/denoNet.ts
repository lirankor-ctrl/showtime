// Deno socket layer for Smart Import (production). Resolves DNS itself and
// dials the already-validated IP; TLS verifies the certificate against the
// real hostname (SNI). See ../_shared/smart-import/httpClient.ts.

import type { NetConn, NetDeps } from "../_shared/smart-import/httpClient.ts";

async function resolveDns(host: string): Promise<string[]> {
  try {
    const [a, aaaa] = await Promise.allSettled([
      Deno.resolveDns(host, "A"),
      Deno.resolveDns(host, "AAAA"),
    ]);
    const out = [
      ...(a.status === "fulfilled" ? a.value : []),
      ...(aaaa.status === "fulfilled" ? aaaa.value : []),
    ];
    if (out.length || a.status === "fulfilled" || aaaa.status === "fulfilled") return out;
    throw a.reason;
  } catch (e) {
    // Fallback if the runtime doesn't expose Deno.resolveDns: public
    // DNS-over-HTTPS (free, no account). Only the public hostname is sent.
    if (e instanceof Deno.errors.NotFound) return [];
    return await resolveViaDoh(host);
  }
}

async function resolveViaDoh(host: string): Promise<string[]> {
  const out: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const res = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,
      { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(3000) },
    );
    if (!res.ok) continue;
    const body = (await res.json()) as { Answer?: Array<{ type: number; data: string }> };
    for (const ans of body.Answer ?? []) if (ans.type === 1 || ans.type === 28) out.push(ans.data);
  }
  return out;
}

export const denoNet: NetDeps = {
  resolve: resolveDns,
  async connect({ ip, port, tls, servername }): Promise<NetConn> {
    const tcp = await Deno.connect({ hostname: ip, port, transport: "tcp" });
    // Connect to the validated IP; TLS verifies the cert for the real hostname.
    const conn = tls ? await Deno.startTls(tcp, { hostname: servername, alpnProtocols: ["http/1.1"] }) : tcp;
    const buf = new Uint8Array(32 * 1024);
    return {
      async write(d) {
        let off = 0;
        while (off < d.length) off += await conn.write(d.subarray(off));
      },
      async read() {
        const n = await conn.read(buf);
        return n === null ? null : buf.slice(0, n);
      },
      close() {
        try {
          conn.close();
        } catch {
          /* already closed */
        }
      },
    };
  },
};
