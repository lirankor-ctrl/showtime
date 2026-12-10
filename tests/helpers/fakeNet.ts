// In-memory network for handler tests: every hostname resolves to a public IP
// (unless overridden) and responses are looked up by "host/path?query".
import type { NetConn, NetDeps } from "../../supabase/functions/_shared/smart-import/httpClient";

export type Route = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array } | "hang";

const enc = new TextEncoder();
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82]);

/** In-memory network: hostnames resolve to a public IP; responses by host+path. */
export function fakeNet(routes: Record<string, Route>, dns: Record<string, string[]> = {}): NetDeps & { requests: string[] } {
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

