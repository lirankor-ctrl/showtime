// Israeli cinema chains: recognising the cinema (chain + branch) on a ticket.
// Pure and dependency-free (shared by the browser and the Edge Function).

import { findCity } from "./textParse.ts";

export interface CinemaChain {
  id: string;
  /** How the chain is written on tickets. */
  re: RegExp;
  /** Ambiguous words ("Planet", "Lev") count only when followed by a known city/branch. */
  needsBranch?: boolean;
  /** Official website hosts. */
  hosts: string[];
}

export const CINEMA_CHAINS: CinemaChain[] = [
  { id: "planet", re: /(?:יס\s+)?פלאנט|yes\s*planet|planet\s+cinemas?/i, hosts: ["planetcinema.co.il", "yesplanet.co.il"] },
  { id: "planet", re: /(?<![A-Za-z])planet(?![A-Za-z])/i, needsBranch: true, hosts: ["planetcinema.co.il", "yesplanet.co.il"] },
  { id: "cinema-city", re: /סינמה\s+סיטי|cinema\s*city/i, hosts: ["cinema-city.co.il"] },
  { id: "hot-cinema", re: /הוט\s+סינמה|hot\s+cinema/i, hosts: ["hotcinema.co.il"] },
  { id: "lev", re: /(?:קולנוע|סינמה)\s+לב(?![א-ת])|lev\s+cinemas?|cinema\s+lev/i, hosts: ["lev.co.il"] },
  { id: "lev", re: /(?<![א-ת])לב\s+(?=סמדר|דיזנגוף|תל\s+אביב|רמת\s+השרון|גבעתיים|אריאל|כפר\s+סבא)|(?<![A-Za-z])lev\s+(?=smadar|dizengoff)/i, hosts: ["lev.co.il"] },
  { id: "rav-hen", re: /רב[\s-]?חן|rav[\s-]?hen/i, hosts: ["rav-hen.co.il"] },
  { id: "movieland", re: /מובילנד|movieland/i, hosts: ["movieland.co.il"] },
  { id: "globus-max", re: /גלובוס\s+מקס|globus\s+max/i, hosts: [] },
  { id: "cinematheque", re: /סינמטק|cinematheque/i, hosts: [] },
];

export interface CinemaMatch {
  chain: string;
  /** Chain + branch exactly as written, e.g. "פלאנט ראשון לציון". */
  venue: string;
  city?: string;
}

const STOP = /[\t,|•·;()[\]{}]|\s[-–—]\s|\s{3,}/;
// Words that end a branch name (the next field starts).
const BRANCH_END =
  /(?<![א-ת])(?:אולם|שורה|כיסא|כסא|מושב|מקום|תאריך|שעה|יום|בשעה|ביום|hall|row|seat|date|time|screen|auditorium)(?![א-ת])/i;

/** The cinema named in `text` (ignores links and e-mail addresses). */
export function findCinema(lines: string[]): CinemaMatch | null {
  for (const raw of lines) {
    const line = raw.replace(/\S*(?:https?:\/\/|www\.|@)\S*/gi, " ");
    for (const c of CINEMA_CHAINS) {
      const m = c.re.exec(line);
      if (!m) continue;
      let rest = line.slice(m.index + m[0].length).replace(/^\s*[:\-–]?\s*/, "");
      rest = rest.split(STOP)[0];
      const end = BRANCH_END.exec(rest);
      if (end) rest = rest.slice(0, end.index);
      const words: string[] = [];
      for (const w of rest.split(/\s+/).filter(Boolean)) {
        if (/\d/.test(w) || words.length === 4) break;
        words.push(w);
      }
      const branch = words.join(" ").replace(/[\s:.\-–]+$/, "");
      const city = findCity(branch) ?? undefined;
      if (c.needsBranch && !city) continue;
      const chainText = m[0].trim().replace(/\s+/g, " ");
      return { chain: c.id, venue: branch ? `${chainText} ${branch}` : chainText, city };
    }
  }
  return null;
}

/** The chain id whose official site is `host` (e.g. "www.yesplanet.co.il" → "planet"). */
export function chainForHost(host: string): string | null {
  const h = host.toLowerCase();
  return CINEMA_CHAINS.find((c) => c.hosts.some((d) => h === d || h.endsWith(`.${d}`)))?.id ?? null;
}
