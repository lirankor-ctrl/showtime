// Official cinema film lists: a movie's poster from the CINEMA'S OWN website,
// matched by exact title — the free alternative to paid movie-database APIs.
//
// The server fetches the chain's public film list (the same JSON its own
// homepage uses; robots.txt honoured, via safeFetch) and returns names, years
// and official poster links. Matching happens ON THE DEVICE, so nothing from
// the user's ticket is ever sent: the request carries only the chain id.
// Pure and dependency-free (shared by the browser and the Edge Function).

import { normalizeShowName } from "./officialSites.ts";

export interface CinemaFilm {
  name: string;
  /** Release year, when the list states it. */
  year?: string;
  /** Official poster image (https, on the chain's own host). */
  poster?: string;
  /** The film's public page on the chain's site. */
  url?: string;
}

export interface FilmListSource {
  origin: string;
  /** Hosts posters/pages must live on. */
  hosts: string[];
  /** Path of the public film list (films screening up to a year ahead). */
  path: (today: Date) => string;
  parse: (json: unknown) => CinemaFilm[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const MAX_FILMS = 400;

/** Same-host https URL or undefined. */
function officialUrl(v: unknown, hosts: string[]): string | undefined {
  if (typeof v !== "string" || v.length > 500) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:") return undefined;
    const h = u.hostname.toLowerCase();
    return hosts.some((d) => h === d || h.endsWith(`.${d}`)) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/** Vista "quickbook" film list (Planet): { body: { films: [{ name, releaseYear, posterLink, link }] } }. */
export function parseQuickbookFilms(json: unknown, hosts: string[]): CinemaFilm[] {
  const films = (json as { body?: { films?: unknown } } | null)?.body?.films;
  if (!Array.isArray(films)) return [];
  const out: CinemaFilm[] = [];
  for (const f of films.slice(0, MAX_FILMS)) {
    const r = f as Record<string, unknown>;
    if (typeof r.name !== "string") continue;
    const name = r.name.replace(/[\u0000-\u001f‪-‮⁦-⁩]/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!name) continue;
    const year = typeof r.releaseYear === "string" && /^\d{4}$/.test(r.releaseYear) ? r.releaseYear : undefined;
    out.push({ name, year, poster: officialUrl(r.posterLink, hosts), url: officialUrl(r.link, hosts) });
  }
  return out;
}

const PLANET_HOSTS = ["planetcinema.co.il", "yesplanet.co.il"];

export const FILM_LISTS: Record<string, FilmListSource> = {
  planet: {
    origin: "https://www.planetcinema.co.il",
    hosts: PLANET_HOSTS,
    path: (today) =>
      `/il/data-api-service/v1/quickbook/10100/films/until/${today.getFullYear() + 1}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}?attr=&lang=he_IL`,
    parse: (json) => parseQuickbookFilms(json, PLANET_HOSTS),
  },
};

export const hasFilmList = (chain: string | null | undefined): chain is string =>
  Boolean(chain && Object.prototype.hasOwnProperty.call(FILM_LISTS, chain));

// ---------------------------------------------------------------------------
// Matching (on the device)
// ---------------------------------------------------------------------------

/** Screening-format words that don't change which film it is. */
const VERSION_WORDS =
  /(?<![א-תA-Za-z])(?:מדובב(?:ת)?|בעברית|באנגלית|עם\s+כתוביות|כתוביות|dubbed|subtitled|hebrew|english|2d|3d|4dx|imax|vip|screenx|dolby(?:\s+atmos)?|atmos|רגיל)(?![א-תA-Za-z])/gi;

export function filmKey(name: string): string {
  return normalizeShowName(name.replace(/\([^)]*\)|\[[^\]]*\]/g, " ").replace(VERSION_WORDS, " "));
}

/** The one film whose name equals `title` (year breaks ties); null if none or ambiguous. */
export function matchFilm(films: CinemaFilm[], title: string, year?: string): CinemaFilm | null {
  const want = filmKey(title);
  if (want.length < 2) return null;
  let hits = films.filter((f) => filmKey(f.name) === want);
  if (hits.length > 1 && year) hits = hits.filter((f) => f.year === year);
  // Versions of one film (dubbed / subtitled) share the poster: fine if they agree.
  const posters = new Set(hits.map((f) => f.poster ?? ""));
  if (hits.length === 1 || (hits.length > 1 && posters.size === 1)) return hits[0];
  return null;
}

/** A film named verbatim on one of the ticket's lines (or cells); null if none or several. */
export function findFilmInLines(films: CinemaFilm[], lines: string[]): CinemaFilm | null {
  const found = new Map<string, CinemaFilm>();
  for (const line of lines) {
    for (const cell of line.split(/\t+|\s{3,}| \| /)) {
      const c = cell.replace(/^[^:]{1,20}:\s*/, "").trim(); // "שם הסרט: X" → "X"
      for (const s of new Set([cell.trim(), c])) {
        if (s.length < 2 || s.length > 80) continue;
        const f = matchFilm(films, s);
        if (f) found.set(filmKey(f.name), f);
      }
    }
  }
  return found.size === 1 ? [...found.values()][0] : null;
}
