// Vite plugin: serves POST /api/smart-import during `npm run dev` only, running
// the SAME handler as the production Edge Function (with Node sockets), so the
// feature can be tested locally without deploying anything. Not part of the
// production build (configureServer runs only for the dev server).

import type { IncomingMessage, ServerResponse } from "node:http";
import { createClient } from "@supabase/supabase-js";
import type { Plugin } from "vite";
import {
  errorResult,
  handleSmartImport,
  LIMITS,
  type HandlerResult,
  type QuotaKind,
} from "../supabase/functions/_shared/smart-import/handler.ts";
import { nodeNetDeps } from "./nodeNet.ts";
import { QUOTA_DEFAULTS, resolveImageMaxBytes } from "../supabase/functions/_shared/smart-import/config.ts";

/**
 * Dev-only fallback when the quota RPC isn't installed (local testing without
 * touching the database). Same defaults as the SQL migration (config.ts).
 */
const devUsage = new Map<string, number[]>();
function devQuota(userId: string, kind: QuotaKind): boolean {
  const now = Date.now();
  const recent = (key: string) => (devUsage.get(key) ?? []).filter((t) => now - t < 86_400_000);
  const mine = recent(`${userId}:${kind}`);
  const all = recent(`*:${kind}`);
  const lim = QUOTA_DEFAULTS[kind];
  const lastHour = mine.filter((t) => now - t < 3_600_000).length;
  if (lastHour >= lim.perHour || mine.length >= lim.perDay || all.length >= lim.globalPerDay) return false;
  devUsage.set(`${userId}:${kind}`, [...mine, now]);
  devUsage.set(`*:${kind}`, [...all, now]);
  return true;
}

function send(res: ServerResponse, r: HandlerResult): void {
  if ("binary" in r) {
    res.writeHead(200, {
      "Content-Type": r.contentType,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(Buffer.from(r.binary));
    return;
  }
  res.writeHead(r.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify("films" in r ? r.films : r.json));
}

function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > LIMITS.maxRequestBodyBytes) {
        resolve(null);
        req.destroy();
      } else parts.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

export function smartImportDevPlugin(env: Record<string, string>): Plugin {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return {
    name: "show-time-smart-import-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/api/smart-import", async (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end();
          return;
        }
        if (!url || !anonKey || url.startsWith("your_")) return send(res, errorResult("not_configured"));
        const token = String(req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
        if (!token) return send(res, errorResult("unauthorized"));

        const sb = createClient(url, anonKey, {
          global: { headers: { Authorization: `Bearer ${token}` } },
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { data, error } = await sb.auth.getUser(token);
        if (error || !data.user) return send(res, errorResult("unauthorized"));
        const userId = data.user.id;

        const raw = await readBody(req);
        let body: unknown = null;
        try {
          body = raw ? JSON.parse(raw) : null;
        } catch {
          /* handled as invalid */
        }

        const result = await handleSmartImport(body, {
          net: nodeNetDeps,
          imageMaxBytes: resolveImageMaxBytes(env.SMART_IMPORT_IMAGE_MAX_BYTES),
          consumeQuota: async (kind) => {
            const rpc = await sb.rpc("consume_smart_import_quota", { p_kind: kind });
            if (!rpc.error) return rpc.data === true;
            console.warn(
              "[smart-import dev] quota RPC unavailable (migration not applied?) — using in-memory dev limits.",
            );
            return devQuota(userId, kind);
          },
          log: (event, meta) => console.log(`[smart-import dev] ${event}`, meta),
        });
        send(res, result);
      });
    },
  };
}
