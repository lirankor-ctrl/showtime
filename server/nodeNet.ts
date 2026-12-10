// Node implementation of the Smart Import socket layer — used by the local
// Vite dev middleware and the tests. Production uses the Deno equivalent in
// supabase/functions/smart-import/index.ts. Same contract: connect to the
// already-validated IP, verify TLS against the real hostname.

import dns from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import type { NetConn, NetDeps } from "../supabase/functions/_shared/smart-import/httpClient.ts";

export function wrapSocket(sock: net.Socket): NetConn {
  const chunks: Uint8Array[] = [];
  let ended = false;
  let failure: Error | null = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  sock.on("data", (c: Buffer) => {
    chunks.push(new Uint8Array(c));
    notify();
  });
  sock.on("end", () => {
    ended = true;
    notify();
  });
  sock.on("close", () => {
    ended = true;
    notify();
  });
  sock.on("error", (e) => {
    failure = e;
    notify();
  });
  return {
    write: (d) =>
      new Promise<void>((resolve, reject) => sock.write(d, (e) => (e ? reject(e) : resolve()))),
    async read() {
      for (;;) {
        if (chunks.length) return chunks.shift()!;
        if (failure) throw failure;
        if (ended) return null;
        await new Promise<void>((r) => (wake = r));
      }
    },
    close: () => sock.destroy(),
  };
}

export const nodeNetDeps: NetDeps = {
  async resolve(host) {
    const res = await dns.lookup(host, { all: true, verbatim: false });
    return res.map((r) => r.address);
  },
  connect({ ip, port, tls: useTls, servername }) {
    return new Promise((resolve, reject) => {
      const sock = useTls
        ? tls.connect({
            host: ip,
            port,
            servername: net.isIP(servername) ? undefined : servername,
            ALPNProtocols: ["http/1.1"],
            // Verify the certificate against the hostname, not the IP we dialed.
            checkServerIdentity: (_h, cert) => tls.checkServerIdentity(servername, cert),
          })
        : net.connect({ host: ip, port });
      sock.once(useTls ? "secureConnect" : "connect", () => resolve(wrapSocket(sock)));
      sock.once("error", reject);
    });
  },
};
