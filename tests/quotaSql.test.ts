// Runs the REAL migration SQL in an in-process Postgres (PGlite) with a
// minimal stand-in for Supabase's auth schema and roles, then verifies the
// limits are enforced server-side and can't be bypassed by a signed-in user.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QUOTA_DEFAULTS } from "../supabase/functions/_shared/smart-import/config";

const MIGRATION = fs.readFileSync(
  path.join(__dirname, "../supabase/migrations/20261210_smart_import_quota.sql"),
  "utf8",
);
const U1 = "11111111-1111-1111-1111-111111111111";
const U2 = "22222222-2222-2222-2222-222222222222";
const USERS = Array.from({ length: 30 }, (_, i) => `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`);

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  // Supabase stand-ins: auth.users, auth.uid() from the JWT "sub" claim,
  // and the anon/authenticated roles with Supabase's default table grants.
  await db.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon nologin;
    create role authenticated nologin;
    grant usage on schema public, auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
  `);
  await db.query(`insert into auth.users (id) select unnest($1::uuid[])`, [[U1, U2, ...USERS]]);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION); // idempotent: re-running must not fail
});

beforeEach(async () => {
  await db.exec(`reset role; truncate public.smart_import_usage;
    update public.smart_import_limits set per_hour = 5, per_day = 10, global_per_day = 100 where kind = 'page';
    update public.smart_import_limits set per_hour = 5, per_day = 15, global_per_day = 100 where kind = 'image';`);
});

/** Call the RPC exactly as the Edge Function does: as `authenticated` with a JWT sub. */
async function consume(uid: string | null, kind: string): Promise<boolean> {
  await db.exec(`reset role`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? ""]);
  await db.exec(`set role authenticated`);
  const r = await db.query<{ ok: boolean }>(`select public.consume_smart_import_quota($1) as ok`, [kind]);
  await db.exec(`reset role`);
  return r.rows[0].ok;
}

async function times(n: number, uid: string, kind: string) {
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) out.push(await consume(uid, kind));
  return out;
}

describe("seeded limits", () => {
  it("match config.ts defaults", async () => {
    const r = await db.query<{ kind: string; per_hour: number; per_day: number; global_per_day: number }>(
      `select * from public.smart_import_limits order by kind`,
    );
    const byKind = Object.fromEntries(r.rows.map((x) => [x.kind, x]));
    for (const kind of ["page", "image"] as const) {
      expect(byKind[kind]).toMatchObject({
        per_hour: QUOTA_DEFAULTS[kind].perHour,
        per_day: QUOTA_DEFAULTS[kind].perDay,
        global_per_day: QUOTA_DEFAULTS[kind].globalPerDay,
      });
    }
  });
});

describe("enforcement", () => {
  it("page imports: 5 per hour", async () => {
    expect(await times(6, U1, "page")).toEqual([true, true, true, true, true, false]);
    expect(await consume(U2, "page")).toBe(true); // per-user, not shared
  });

  it("page imports: 10 per day (older uses still count)", async () => {
    await db.query(
      `insert into public.smart_import_usage (user_id, kind, created_at)
       select $1, 'page', now() - interval '3 hours' from generate_series(1, 9)`,
      [U1],
    );
    expect(await times(2, U1, "page")).toEqual([true, false]);
  });

  it("poster downloads: 5 per hour and 15 per day", async () => {
    expect(await times(6, U1, "image")).toEqual([true, true, true, true, true, false]);
    await db.exec(`truncate public.smart_import_usage`);
    await db.query(
      `insert into public.smart_import_usage (user_id, kind, created_at)
       select $1, 'image', now() - interval '5 hours' from generate_series(1, 14)`,
      [U1],
    );
    expect(await times(2, U1, "image")).toEqual([true, false]);
  });

  it("uses older than a day no longer count (and are cleaned up)", async () => {
    await db.query(
      `insert into public.smart_import_usage (user_id, kind, created_at)
       select $1, 'page', now() - interval '3 days' from generate_series(1, 50)`,
      [U1],
    );
    expect(await consume(U1, "page")).toBe(true);
    const r = await db.query<{ n: number }>(`select count(*)::int as n from public.smart_import_usage`);
    expect(r.rows[0].n).toBe(1);
  });

  it("global daily cap of 100 across all users", async () => {
    await db.query(
      `insert into public.smart_import_usage (user_id, kind, created_at)
       select u, 'page', now() - interval '2 hours'
       from unnest($1::uuid[]) u, generate_series(1, 3)`,
      [USERS.slice(0, 30)],
    ); // 90 uses by 30 users
    await db.query(
      `insert into public.smart_import_usage (user_id, kind) select $1, 'page' from generate_series(1, 9)`,
      [U2],
    ); // 99
    expect(await consume(U1, "page")).toBe(true); // #100
    expect(await consume(U1, "page")).toBe(false); // global cap reached even for a fresh user
    expect(await consume(U1, "image")).toBe(true); // separate cap per kind
  });

  it("limits are configurable without code changes", async () => {
    await db.exec(`update public.smart_import_limits set per_hour = 2 where kind = 'page'`);
    expect(await times(3, U1, "page")).toEqual([true, true, false]);
    await db.exec(`update public.smart_import_limits set per_hour = 0 where kind = 'page'`);
    expect(await consume(U2, "page")).toBe(false); // 0 = feature switched off
  });
});

describe("cannot be bypassed by a signed-in user", () => {
  async function asUser<T>(uid: string, sql: string): Promise<T | Error> {
    await db.exec(`reset role`);
    await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    await db.exec(`set role authenticated`);
    try {
      return (await db.query(sql)) as T;
    } catch (e) {
      return e as Error;
    } finally {
      await db.exec(`reset role`);
    }
  }

  it("can't read, delete or forge usage rows", async () => {
    await times(5, U1, "page");
    const read = (await asUser<{ rows: unknown[] }>(U1, `select * from public.smart_import_usage`)) as { rows: unknown[] };
    expect(read.rows).toEqual([]); // RLS hides everything
    await asUser(U1, `delete from public.smart_import_usage`);
    const forged = await asUser(U1, `insert into public.smart_import_usage (user_id, kind) values ('${U2}', 'page')`);
    expect(forged).toBeInstanceOf(Error); // RLS: no insert policy
    const n = await db.query<{ n: number }>(`select count(*)::int as n from public.smart_import_usage`);
    expect(n.rows[0].n).toBe(5); // delete affected nothing
    expect(await consume(U1, "page")).toBe(false); // still over the limit
  });

  it("can't raise its own limits", async () => {
    await asUser(U1, `update public.smart_import_limits set per_hour = 9999`);
    const r = await db.query<{ per_hour: number }>(`select per_hour from public.smart_import_limits where kind = 'page'`);
    expect(r.rows[0].per_hour).toBe(5);
  });

  it("anonymous / unknown kinds get nothing", async () => {
    expect(await consume(null, "page")).toBe(false);
    expect(await consume(U1, "everything")).toBe(false);
    await db.exec(`set role anon`);
    await expect(db.query(`select public.consume_smart_import_quota('page')`)).rejects.toThrow(/permission denied/);
    await db.exec(`reset role`);
  });

  it("missing limits config fails closed", async () => {
    await db.exec(`delete from public.smart_import_limits where kind = 'image'`);
    expect(await consume(U1, "image")).toBe(false);
    await db.exec(`insert into public.smart_import_limits (kind, per_hour, per_day, global_per_day) values ('image', 5, 15, 100)`);
  });
});
