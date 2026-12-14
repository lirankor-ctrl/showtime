// Browser client for the smart-import endpoint. In development it talks to the
// local Vite middleware (/api/smart-import); in production to the Supabase
// Edge Function. Only a public URL is ever sent — pasted booking text is parsed
// on the device and never leaves it.

import type {
  FilmsResponse,
  ImportErrorResponse,
  PageImportResponse,
} from "../../supabase/functions/_shared/smart-import/types";
import { supabase } from "../lib/supabase";

const SUPABASE_URL = import.meta.env.NEXT_PUBLIC_SUPABASE_URL as string | undefined;
const ANON_KEY = import.meta.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string | undefined;

function endpoint(): string {
  const override = import.meta.env.VITE_SMART_IMPORT_URL as string | undefined;
  if (override) return override;
  if (import.meta.env.DEV) return "/api/smart-import";
  return `${SUPABASE_URL}/functions/v1/smart-import`;
}

export class ImportError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ImportError";
  }
}

const GENERIC = "לא ניתן לקרוא את האתר באופן אוטומטי";

type CallBody = { mode: "page" | "image"; url: string } | { mode: "films"; chain: string };

async function call(body: CallBody, signal?: AbortSignal): Promise<Response> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new ImportError("unauthorized", "יש להתחבר מחדש כדי להשתמש בייבוא החכם.");
  let res: Response;
  try {
    res = await fetch(endpoint(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        ...(ANON_KEY ? { apikey: ANON_KEY } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ImportError("network", "אין חיבור לשרת הייבוא. בדקו את החיבור לאינטרנט ונסו שוב.");
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as ImportErrorResponse | null;
    if (res.status === 404 && !err) {
      throw new ImportError("not_configured", "הייבוא החכם עדיין לא הופעל בשרת.");
    }
    throw new ImportError(err?.code ?? "server_error", err?.message ?? GENERIC);
  }
  return res;
}

export async function importFromUrl(url: string, signal?: AbortSignal): Promise<PageImportResponse> {
  const res = await call({ mode: "page", url }, signal);
  const json = (await res.json()) as PageImportResponse | ImportErrorResponse;
  if (!json.ok) throw new ImportError(json.code, json.message);
  return json;
}

/** Download a chosen remote poster through the secure proxy (at save time only). */
export async function fetchRemotePoster(url: string, signal?: AbortSignal): Promise<Blob> {
  const res = await call({ mode: "image", url }, signal);
  return await res.blob();
}

/**
 * A cinema chain's official film list (names, years, poster links). Only the
 * chain id is sent — the ticket's title is matched on this device.
 */
export async function fetchCinemaFilms(chain: string, signal?: AbortSignal): Promise<FilmsResponse["films"]> {
  const res = await call({ mode: "films", chain }, signal);
  const json = (await res.json()) as FilmsResponse | ImportErrorResponse;
  if (!json.ok) throw new ImportError(json.code, json.message);
  return json.films;
}
