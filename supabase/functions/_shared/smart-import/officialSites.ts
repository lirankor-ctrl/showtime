// Finding a show's public page on the venue's OFFICIAL website, e.g. to get the
// poster for an electronic ticket that has none. Only the show name is used
// (never the private ticket link or booking data), only the venue's own public
// sitemap is read (no search engines), and a page is accepted only on an exact
// name match — a missing poster is better than a wrong one.

export interface OfficialSite {
  /** Ticket / box-office hosts this site belongs to. */
  hosts: string[];
  origin: string;
  /** Public sitemaps listing the show pages. */
  sitemaps: string[];
  /** Show pages live under this path. */
  pathPrefix: string;
}

export const OFFICIAL_SITES: OfficialSite[] = [
  {
    hosts: ["habima.co.il"],
    origin: "https://www.habima.co.il",
    sitemaps: ["/shows-sitemap.xml"],
    pathPrefix: "/shows/",
  },
];

export function officialSiteFor(host: string): OfficialSite | null {
  const h = host.toLowerCase();
  return OFFICIAL_SITES.find((s) => s.hosts.some((d) => h === d || h.endsWith(`.${d}`))) ?? null;
}

/** Comparable form of a show name or URL slug. */
export function normalizeShowName(s: string): string {
  return s
    .toLowerCase()
    .replace(/[-_–—]+/g, " ")
    .replace(/["'״׳`’‘“”.,:;!?()[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const lastSegment = (path: string) => safeDecode(path.replace(/\/+$/, "").split("/").pop() ?? "");

/** The single sitemap URL whose slug equals the show name; null if none or ambiguous. */
export function matchShowInSitemap(xml: string, title: string, site: OfficialSite): string | null {
  const wanted = normalizeShowName(title);
  if (wanted.length < 2) return null;
  const matches = new Set<string>();
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    let u: URL;
    try {
      u = new URL(m[1].replace(/&amp;/g, "&"));
    } catch {
      continue;
    }
    if (u.origin !== site.origin) continue;
    if (!safeDecode(u.pathname).startsWith(site.pathPrefix)) continue;
    if (normalizeShowName(lastSegment(u.pathname)) === wanted) matches.add(u.href);
  }
  return matches.size === 1 ? [...matches][0] : null;
}

/** The fetched page must itself be titled with the show name. */
export function pageConfirmsShow(pageTitle: string | undefined, title: string): boolean {
  if (!pageTitle) return false;
  const want = normalizeShowName(title);
  const got = normalizeShowName(pageTitle);
  return got === want || got.startsWith(`${want} `) || got.endsWith(` ${want}`) || got.includes(` ${want} `);
}

/** Width × height from known sizes or a "496X818" / "-300x450" hint in the file name. */
function dimensions(p: { url: string; width?: number; height?: number }): [number, number] | null {
  if (p.width && p.height) return [p.width, p.height];
  const file = safeDecode(p.url.split("?")[0].split("/").pop() ?? "");
  const m = /(?:^|[^\d])(\d{2,4})\s*[xX×]\s*(\d{2,4})(?!\d)/.exec(file);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Posters are portrait: put portrait images before wide banners (stable otherwise). */
export function portraitFirst<T extends { url: string; width?: number; height?: number }>(posters: T[]): T[] {
  const rank = (p: T) => {
    const d = dimensions(p);
    return d ? (d[1] > d[0] ? 0 : 2) : 1;
  };
  return posters
    .map((p, i) => ({ p, i, r: rank(p) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}
