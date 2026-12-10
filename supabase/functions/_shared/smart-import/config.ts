// Smart Import limits — the single source of truth for defaults.
//
// Where each limit is ENFORCED:
//  - Quotas: in Postgres (public.smart_import_limits + consume_smart_import_quota),
//    seeded with QUOTA_DEFAULTS by the migration. Change them in SQL, no deploy:
//      update public.smart_import_limits set per_day = 20 where kind = 'page';
//  - Remote poster download size: in the Edge Function (server-side). Override
//    with the SMART_IMPORT_IMAGE_MAX_BYTES function secret; clamped to the
//    hard ceiling below so a typo can never open it up.
//  - Stored poster resolution: in the browser before upload (see
//    src/smartImport/imageOptimize.ts) — a cost-saving step, not a security
//    boundary (see docs/SMART_IMPORT.md).

export type QuotaKind = "page" | "image";

export interface QuotaLimits {
  perHour: number;
  perDay: number;
  globalPerDay: number;
}

export const QUOTA_DEFAULTS: Record<QuotaKind, QuotaLimits> = {
  page: { perHour: 5, perDay: 10, globalPerDay: 100 },
  image: { perHour: 5, perDay: 15, globalPerDay: 100 },
};

export const IMAGE_MAX_BYTES_DEFAULT = 2 * 1024 * 1024;
export const IMAGE_MAX_BYTES_MIN = 100 * 1024;
export const IMAGE_MAX_BYTES_CEILING = 5 * 1024 * 1024;

/** Longest edge (px) of a stored poster. */
export const POSTER_MAX_EDGE = 1200;

/** Parse an override (e.g. an env var); invalid → default, always clamped. */
export function resolveImageMaxBytes(raw?: string | null): number {
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) return IMAGE_MAX_BYTES_DEFAULT;
  return Math.min(IMAGE_MAX_BYTES_CEILING, Math.max(IMAGE_MAX_BYTES_MIN, Math.floor(n)));
}
