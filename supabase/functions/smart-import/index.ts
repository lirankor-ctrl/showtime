// Supabase Edge Function: smart-import
//
// POST { mode: "page" | "image", url } with the user's Supabase access token.
//  - page  → JSON with the extracted event details (nothing is stored)
//  - image → the validated poster image bytes (proxied once, at save time)
//
// Security: the gateway verifies the JWT (verify_jwt = true, the default) and
// we re-check the user here; quota is enforced in Postgres by the
// consume_smart_import_quota() RPC, called AS THE USER (anon key + user JWT),
// so no service-role key is needed or used. All outbound traffic goes through
// the SSRF-hardened client in ../_shared/smart-import.
//
// Deploy (only after approval):  supabase functions deploy smart-import

import { createClient } from "@supabase/supabase-js";
import { errorResult, handleSmartImport, LIMITS, type HandlerResult } from "../_shared/smart-import/handler.ts";
import { denoNet } from "./denoNet.ts";
import { resolveImageMaxBytes } from "../_shared/smart-import/config.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

function toResponse(r: HandlerResult): Response {
  if ("binary" in r) {
    return new Response(new Uint8Array(r.binary), {
      status: 200,
      headers: {
        ...CORS,
        "Content-Type": r.contentType,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'",
      },
    });
  }
  return new Response(JSON.stringify("films" in r ? r.films : r.json), {
    status: r.status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return new Response(null, { status: 405, headers: CORS });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return toResponse(errorResult("not_configured"));

  const auth = req.headers.get("Authorization") ?? "";
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token) return toResponse(errorResult("unauthorized"));

  const sb = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userErr } = await sb.auth.getUser(token);
  if (userErr || !userData.user) return toResponse(errorResult("unauthorized"));

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > LIMITS.maxRequestBodyBytes) return toResponse(errorResult("invalid_url"));
  const raw = await req.text();
  if (raw.length > LIMITS.maxRequestBodyBytes) return toResponse(errorResult("invalid_url"));
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return toResponse(errorResult("invalid_url"));
  }

  const result = await handleSmartImport(body, {
    net: denoNet,
    // Optional secret override, clamped to a hard ceiling (config.ts).
    imageMaxBytes: resolveImageMaxBytes(Deno.env.get("SMART_IMPORT_IMAGE_MAX_BYTES")),
    consumeQuota: async (kind) => {
      const { data, error } = await sb.rpc("consume_smart_import_quota", { p_kind: kind });
      if (error) throw error; // → not_configured (migration not applied): fail closed
      return data === true;
    },
    log: (event, meta) => console.log(JSON.stringify({ event, ...meta })),
  });
  return toResponse(result);
});
