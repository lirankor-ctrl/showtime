// Deterministic Hebrew + English text parsing for Smart Import.
//
// Used in two places:
//  - in the BROWSER for "import from text" — booking confirmations never leave
//    the device;
//  - on the server as the last-resort fallback for web pages.
// No dependencies, no network. Every function is pure and unit-tested.

import type { Extracted, ExtractedEvent, FieldConfidence, ImportCategory, Performance } from "./types.ts";
import { findCinema } from "./cinemas.ts";
import {
  customerNames,
  hasOrphanLabel,
  isCustomerName,
  labelledCandidates,
  plausibleTitle,
  seatToken,
} from "./ticketFields.ts";

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const HE_MONTHS: Record<string, number> = {
  ינואר: 1, פברואר: 2, מרץ: 3, מרס: 3, אפריל: 4, מאי: 5, יוני: 6, יולי: 7,
  אוגוסט: 8, ספטמבר: 9, אוקטובר: 10, נובמבר: 11, דצמבר: 12,
};
const EN_MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9,
  oct: 10, nov: 11, dec: 12,
};
const HE_MONTH_RE = Object.keys(HE_MONTHS).join("|");
const EN_MONTH_RE =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

export interface FoundDate {
  date: string; // YYYY-MM-DD
  /** Year was missing and inferred. */
  inferredYear: boolean;
  index: number;
  end: number;
}

const pad = (n: number) => String(n).padStart(2, "0");

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function localToday(today?: Date): Date {
  const t = today ?? new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}

/**
 * For a day+month without a year: the upcoming occurrence (events are planned
 * ahead), allowing ~2 months back so a recent past event isn't pushed a year.
 */
function inferYear(m: number, d: number, today?: Date): number {
  const t = localToday(today);
  const y = t.getFullYear();
  const candidate = new Date(y, m - 1, d);
  const diffDays = (candidate.getTime() - t.getTime()) / 86_400_000;
  return diffDays < -60 ? y + 1 : y;
}

function expandYear(y: number): number {
  return y < 100 ? 2000 + y : y;
}

/** Find every date in free text (Hebrew + English + numeric, day-first). */
export function findDates(text: string, today?: Date): FoundDate[] {
  const out: FoundDate[] = [];
  const taken: Array<[number, number]> = [];
  const overlaps = (s: number, e: number) => taken.some(([a, b]) => s < b && e > a);
  const add = (y: number | null, m: number, d: number, index: number, end: number) => {
    if (overlaps(index, end)) return;
    const year = y ?? inferYear(m, d, today);
    const date = validYmd(year, m, d);
    if (!date) return;
    taken.push([index, end]);
    out.push({ date, inferredYear: y === null, index, end });
  };
  let m: RegExpExecArray | null;

  // ISO: 2026-12-25 (optionally followed by T20:30)
  const iso = /\b(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/g;
  while ((m = iso.exec(text))) add(+m[1], +m[2], +m[3], m.index, m.index + m[0].length);

  // Hebrew month names: "25 בדצמבר 2026", "25 דצמבר", "25 לדצמבר"
  const he = new RegExp(`(?<!\\d)(\\d{1,2})\\s*(?:ב|ל|-)?\\s*(${HE_MONTH_RE})(?:[,\\s]+(\\d{4}))?`, "g");
  while ((m = he.exec(text))) {
    add(m[3] ? +m[3] : null, HE_MONTHS[m[2]], +m[1], m.index, m.index + m[0].length);
  }

  // English: "December 25, 2026", "Dec 25"
  const en1 = new RegExp(`\\b(${EN_MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?!\\d)`, "gi");
  while ((m = en1.exec(text))) {
    add(m[3] ? +m[3] : null, EN_MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2], m.index, m.index + m[0].length);
  }
  // English: "25 December 2026", "25 Dec"
  const en2 = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s+(${EN_MONTH_RE})\\.?(?:,?\\s+(\\d{4}))?\\b`, "gi");
  while ((m = en2.exec(text))) {
    add(m[3] ? +m[3] : null, EN_MONTHS[m[2].slice(0, 3).toLowerCase()], +m[1], m.index, m.index + m[0].length);
  }

  // Numeric day-first: 25/12/2026, 25.12.26, 25-12-2026
  const num = /(?<![\d.:/])(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?![\d:]|\.\d)/g;
  while ((m = num.exec(text))) {
    add(expandYear(+m[4]), +m[3], +m[1], m.index, m.index + m[0].length);
  }
  // Day-first without year: 25/12, 25.12 — only with "/" or a date-ish
  // prefix, because "20.30" is far more often a time or a price.
  const short = /(?<![\d.:/₪$])(\d{1,2})\/(\d{1,2})(?![\d/.:])/g;
  while ((m = short.exec(text))) add(null, +m[2], +m[1], m.index, m.index + m[0].length);
  const shortDot = /(?:תאריך|ביום|יום\s+[א-ו]['׳]?|date)[:\s,]*(\d{1,2})\.(\d{1,2})(?![\d.])/gi;
  while ((m = shortDot.exec(text))) {
    const start = m.index + m[0].indexOf(m[1]);
    add(null, +m[2], +m[1], start, m.index + m[0].length);
  }

  return out.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

export interface FoundTime {
  time: string; // HH:mm
  index: number;
}

/** Find clock times. Exact minutes are preserved (never rounded). */
export function findTimes(text: string): FoundTime[] {
  const out: FoundTime[] = [];
  let m: RegExpExecArray | null;
  // 12h: 8:30 PM / 8 pm
  const ampm = /(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?(?![a-z])/gi;
  const taken: number[] = [];
  while ((m = ampm.exec(text))) {
    let h = +m[1];
    const min = m[2] ? +m[2] : 0;
    if (h < 1 || h > 12 || min > 59) continue;
    const pm = m[3].toLowerCase() === "p";
    if (pm && h !== 12) h += 12;
    if (!pm && h === 12) h = 0;
    out.push({ time: `${pad(h)}:${pad(min)}`, index: m.index });
    taken.push(m.index);
  }
  // 24h: 20:30 (not part of a longer number like 2026-12-25T20:30:00Z is fine)
  const h24 = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?!\d)(?!\s*[ap]\.?m)/gi;
  while ((m = h24.exec(text))) {
    if (taken.includes(m.index)) continue;
    out.push({ time: `${pad(+m[1])}:${m[2]}`, index: m.index });
  }
  // Hebrew "בשעה 20.30" / "בשעה 20"
  const heb = /(?:בשעה|שעה|שעת\s+התחלה|פתיחת\s+דלתות)[:\s]+([01]?\d|2[0-3])(?:[.:]([0-5]\d))?(?![\d:])/g;
  while ((m = heb.exec(text))) {
    const idx = m.index + m[0].indexOf(m[1]);
    if (out.some((t) => Math.abs(t.index - idx) < 3)) continue;
    out.push({ time: `${pad(+m[1])}:${m[2] ?? "00"}`, index: idx });
  }
  return out.sort((a, b) => a.index - b.index);
}

// ---------------------------------------------------------------------------
// Money, quantities, seats, references
// ---------------------------------------------------------------------------

const CURRENCY = String.raw`(?:₪|ש["״']?ח|שקלים|שקל|nis|ils)`;
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)`;

function toAmount(s: string): number {
  return Number(s.replace(/,/g, ""));
}

/** Amount following (or preceding) a currency marker within `segment`. */
function amountIn(segment: string): number | null {
  const after = new RegExp(`${CURRENCY}\\s*${AMOUNT}`, "i").exec(segment);
  if (after) return toAmount(after[1]);
  const before = new RegExp(`${AMOUNT}\\s*${CURRENCY}`, "i").exec(segment);
  if (before) return toAmount(before[1]);
  const plain = new RegExp(`[:\\s]${AMOUNT}\\s*$`).exec(segment.trim() ? ` ${segment.trim()}` : "");
  return plain ? toAmount(plain[1]) : null;
}

const TOTAL_LABELS = /(?:סה["״']?כ(?:\s+(?:לתשלום|שולם|ששולם))?|סך\s+הכל|סך\s+הכול|סכום(?:\s+(?:ששולם|העסקה|כולל|לתשלום))?|שולם|לתשלום|total(?:\s+(?:paid|amount|price))?|amount\s+paid|grand\s+total)/i;
const PER_TICKET_LABELS = /(?:מחיר\s+(?:ל|ה)?כרטיס|מחיר\s+כרטיס|price\s+per\s+ticket|ticket\s+price|unit\s+price)/i;

export function findTotalPaid(lines: string[]): number | null {
  for (const line of lines) {
    const m = TOTAL_LABELS.exec(line);
    if (!m) continue;
    const v = amountIn(line.slice(m.index + m[0].length));
    if (v !== null && v > 0) return v;
  }
  return null;
}

export function findPricePerTicket(lines: string[]): number | null {
  for (const line of lines) {
    const m = PER_TICKET_LABELS.exec(line);
    if (!m) continue;
    const v = amountIn(line.slice(m.index + m[0].length));
    if (v !== null && v > 0) return v;
  }
  return null;
}

/** Any explicit price mention (used for web pages as "advertised price"). */
export function findPrices(text: string): number[] {
  const out = new Set<number>();
  let m: RegExpExecArray | null;
  const a = new RegExp(`${CURRENCY}\\s*${AMOUNT}|${AMOUNT}\\s*${CURRENCY}`, "gi");
  while ((m = a.exec(text))) {
    const v = toAmount(m[1] ?? m[2]);
    if (v > 0 && v < 100_000) out.add(v);
  }
  return [...out];
}

export function findTicketCount(text: string): number | null {
  const patterns = [
    /(?:כמות(?:\s+כרטיסים)?|מספר\s+(?:ה)?כרטיסים|מס['׳]\s*כרטיסים|qty|quantity|number\s+of\s+tickets|tickets?)\s*[:\-]?\s*(\d{1,2})(?!\d)/i,
    /(?<![\d.])(\d{1,2})\s*(?:x\s*)?(?:כרטיסים|כרטיס|tickets?)(?![a-z])/i,
    /(?:^|\s)x\s*(\d{1,2})(?!\d)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 50) return n;
    }
  }
  if (/(?:^|\s)(?:כרטיס\s+(?:אחד|יחיד)|one\s+ticket|1\s+ticket)(?:\s|$|[.,])/i.test(text)) return 1;
  if (/(?:^|\s)(?:שני|זוג)\s+כרטיסים/.test(text)) return 2;
  return null;
}

const SEAT_LIST = String.raw`(\d{1,4}(?:\s*(?:[-–,/]|ו-?|and|&)\s*\d{1,4})*)`;

/** Hall / row / seats read from labels (robust to mirrored RTL layouts); see ticketFields.ts. */
export interface LabelledSeating {
  hall?: string;
  row?: string;
  seats?: string;
}

const SEAT_LIST_RE = /^\d{1,4}(?:\s*(?:[-–,/]|ו-?|and|&)\s*\d{1,4})*$/i;

export function labelledSeating(lines: string[]): LabelledSeating {
  const first = (kind: "hall" | "row" | "seat", ok: (v: string) => string | null) => {
    for (const c of labelledCandidates(lines, kind)) {
      if (c.position !== "same") continue;
      const v = ok(c.value);
      if (v) return v;
    }
    return undefined;
  };
  return {
    hall: first("hall", (v) => (/^\d{1,3}$/.test(v.trim()) ? v.trim() : null)),
    row: first("row", seatToken),
    seats: first("seat", (v) => (SEAT_LIST_RE.test(v.trim()) ? v.trim().replace(/\s+/g, " ") : null)),
  };
}

export function findSeating(text: string, labels: LabelledSeating = {}): string | null {
  const parts: string[] = [];
  const section =
    /(?:אזור|גוש|יציע|מתחם|section|sector|block|area)\s*[:\-]?\s*([A-Za-zא-ת0-9]{1,12}(?:\s+(?!row\b|seats?\b|שורה|כיסא|כסא|מקום|מקומות|מושב)[A-Za-zא-ת0-9]{1,12})?)/i.exec(text);
  const row = /(?:שורה|row)\s*[:\-]?\s*([A-Za-zא-ת]?\d{1,3}|[A-Za-z]{1,2})(?![\d])/i.exec(text);
  const seats = new RegExp(
    String.raw`(?:כיסאות|כסאות|כיסא|כסא|מושבים|מושב|מקומות|מקום|seats?)\s*(?:מס['׳]?|no\.?|numbers?|#)?\s*[:\-]?\s*` + SEAT_LIST,
    "i",
  ).exec(text);
  // Labels win over free-text patterns: in mirrored layouts ("6 :כיסא 5 :שורה")
  // a pattern would pair a label with its neighbour's value.
  const rowValue = labels.row ?? row?.[1];
  const seatValue = labels.seats ?? seats?.[1].trim().replace(/\s+/g, " ");
  if (labels.hall) parts.push(`אולם ${labels.hall}`);
  if (section) parts.push(`אזור ${section[1].trim()}`);
  if (rowValue) parts.push(`שורה ${rowValue}`);
  if (seatValue) parts.push(`${/[-–,/ו&]|and/.test(seatValue) ? "מקומות" : "מקום"} ${seatValue}`);
  return parts.length ? parts.join(", ") : null;
}

export function findBookingReference(text: string): string | null {
  const m =
    /(?:מספר\s+(?:ה)?הזמנה|מס['׳]\s*(?:ה)?הזמנה|קוד\s+(?:ה)?הזמנה|אסמכתא|מספר\s+אישור|booking\s+(?:ref(?:erence)?|number|id|code)|order\s+(?:number|no\.?|id|#)|confirmation\s+(?:number|code|#)|reference(?:\s+number)?)\s*[:#\-]?\s*([A-Za-z0-9][A-Za-z0-9\-]{3,24})/i.exec(
      text,
    );
  return m ? m[1] : null;
}

export function findUrls(text: string): string[] {
  const out: string[] = [];
  const re = /https?:\/\/[^\s<>"'״“”)\]]+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const u = m[0].replace(/[.,;:!?]+$/, "");
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

export const CITIES: Array<[string, string[]]> = [
  ["תל אביב", ["תל אביב-יפו", "תל אביב יפו", "תל-אביב", "ת\"א", "ת״א", "tel aviv", "tel-aviv"]],
  ["ירושלים", ["jerusalem"]],
  ["חיפה", ["haifa"]],
  ["באר שבע", ["באר-שבע", "beer sheva", "be'er sheva", "beersheba"]],
  ["ראשון לציון", ["ראשל\"צ", "ראשל״צ", "rishon lezion", "rishon le zion"]],
  ["פתח תקווה", ["פתח תקוה", "פ\"ת", "petah tikva", "petach tikva"]],
  ["רמת גן", ["ramat gan"]],
  ["גבעתיים", ["givatayim"]],
  ["הרצליה", ["herzliya"]],
  ["רעננה", ["raanana", "ra'anana"]],
  ["כפר סבא", ["kfar saba"]],
  ["הוד השרון", ["hod hasharon"]],
  ["נתניה", ["netanya"]],
  ["חולון", ["holon"]],
  ["בת ים", ["bat yam"]],
  ["אשדוד", ["ashdod"]],
  ["אשקלון", ["ashkelon"]],
  ["רחובות", ["rehovot"]],
  ["מודיעין", ["modiin", "modi'in"]],
  ["קיסריה", ["caesarea"]],
  ["אילת", ["eilat"]],
  ["נצרת", ["nazareth"]],
  ["עכו", ["acre", "akko"]],
  ["טבריה", ["tiberias"]],
  ["זכרון יעקב", ["zichron yaakov"]],
  ["רמת השרון", ["ramat hasharon"]],
  ["כרמיאל", ["karmiel"]],
  ["עפולה", ["afula"]],
  ["נהריה", ["nahariya"]],
  ["קריית שמונה", ["קרית שמונה", "kiryat shmona"]],
  ["יבנה", ["yavne"]],
  ["לוד", ["lod"]],
  ["רמלה", ["ramla"]],
  ["אור יהודה", ["or yehuda"]],
  ["שוהם", ["shoham"]],
  ["אריאל", ["ariel"]],
];

/** Known venues → [display name, city]. Matched as substrings. */
export const VENUES: Array<[RegExp, string, string | undefined]> = [
  // Hebrew-letter boundaries: "הקאמרית" (chamber) must not match "הקאמרי".
  [/הבימה(?![֐-׿])|habima/i, "תיאטרון הבימה", "תל אביב"],
  [/(?<![֐-׿])[בלמ]?ה?קאמרי(?![֐-׿])|cameri/i, "תיאטרון הקאמרי", "תל אביב"],
  [/בית ליסין|beit lessin|lessin/i, "תיאטרון בית ליסין", "תל אביב"],
  [/תיאטרון גשר|gesher theat/i, "תיאטרון גשר", "תל אביב"],
  [/תיאטרון חיפה|haifa theat/i, "תיאטרון חיפה", "חיפה"],
  [/תיאטרון באר שבע|beer sheva theat/i, "תיאטרון באר שבע", "באר שבע"],
  [/היכל התרבות תל אביב|charles bronfman|צ'ארלס ברונפמן|צ׳ארלס ברונפמן/i, "היכל התרבות תל אביב", "תל אביב"],
  [/זאפה\s+(?:תל אביב|תל-אביב)|zappa\s+tel\s*aviv/i, "זאפה תל אביב", "תל אביב"],
  [/זאפה\s+(?:ירושלים)|zappa\s+jerusalem/i, "זאפה ירושלים", "ירושלים"],
  [/זאפה\s+(?:הרצליה)|zappa\s+herzliya/i, "זאפה הרצליה", "הרצליה"],
  [/זאפה\s+(?:חיפה)|zappa\s+haifa/i, "זאפה חיפה", "חיפה"],
  [/בארבי|barby/i, "בארבי", "תל אביב"],
  [/מנורה מבטחים|menora mivtachim/i, "היכל מנורה מבטחים", "תל אביב"],
  [/פארק הירקון|yarkon park/i, "פארק הירקון", "תל אביב"],
  [/מוזיאון תל אביב|tel aviv museum/i, "מוזיאון תל אביב לאמנות", "תל אביב"],
  [/סינמטק תל אביב|tel aviv cinematheque/i, "סינמטק תל אביב", "תל אביב"],
  [/סינמטק ירושלים|jerusalem cinematheque/i, "סינמטק ירושלים", "ירושלים"],
  [/תיאטרון ירושלים|jerusalem theat/i, "תיאטרון ירושלים", "ירושלים"],
  [/הצוללת הצהובה|yellow submarine/i, "הצוללת הצהובה", "ירושלים"],
  [/האנגר 11|hangar 11/i, "האנגר 11", "תל אביב"],
];

/** Canonical Hebrew city name for a free-form city string ("Tel Aviv-Yafo" → "תל אביב"). */
export function normalizeCity(value: string): string {
  return findCity(value) ?? value;
}

export function findCity(text: string): string | null {
  const lower = text.toLowerCase();
  let best: { name: string; index: number } | null = null;
  for (const [name, aliases] of CITIES) {
    for (const alias of [name, ...aliases]) {
      const i = lower.indexOf(alias.toLowerCase());
      if (i !== -1 && (!best || i < best.index)) best = { name, index: i };
    }
  }
  return best?.name ?? null;
}

export function findKnownVenue(text: string): { venue: string; city?: string } | null {
  for (const [re, venue, city] of VENUES) if (re.test(text)) return { venue, city };
  return null;
}

/** "מקום: X" / "Venue: X" style labelled values on a single line. */
export function labelled(lines: string[], labels: RegExp): string | null {
  for (const line of lines) {
    const m = labels.exec(line);
    if (!m) continue;
    const v = line.slice(m.index + m[0].length).replace(/^\s*[:\-–]\s*/, "").trim();
    // A leading digit means "מקום: 12" (a seat), not a place name.
    if (v.length >= 2 && v.length <= 120 && !/^\d/.test(v)) return cleanValue(v);
  }
  return null;
}

function cleanValue(v: string): string {
  return v.replace(/^["“”״'׳]+|["“”״'׳]+$/g, "").replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Category
// ---------------------------------------------------------------------------

const CATEGORY_RULES: Array<[ImportCategory, RegExp]> = [
  ["standup", /סטנד[- ]?אפ|stand[- ]?up|קומדיה\s+סטנד|comedy\s+(?:show|night)/i],
  ["festival", /פסטיבל|festival/i],
  ["lecture", /הרצאה|הרצאות|lecture|\btalk\b|(?:^|\s)כנס(?:\s|$)/i],
  ["movie", /(?:^|[\s"(])סרט(?:[\s":)]|$)|שם\s+הסרט|קולנוע|הקרנה|cinema|movie|film\b|screening|סינמה סיטי|פלאנט|רב[- ]?חן|מובילנד|הוט סינמה|lev cinema|cinema city|yes planet|planet cinema|rav[- ]?hen|movieland/i],
  ["classical", /קונצרט|פילהרמונית|תזמורת|סימפוני|אופרה|קאמרית|רסיטל|philharmonic|symphony|orchestra|opera|recital|concerto/i],
  ["play", /הצגה|הצגות|תיאטרון|מחזה|מחזמר|theat(?:re|er)|\bplay\b|musical/i],
  ["concert", /הופעה|הופעות|מופע|הופעת|להקה|זמר|ג['׳]אז|concert|live\s+show|\bgig\b|\btour\b|\bjazz\b|\bband\b|doors\s+open|פתיחת\s+דלתות/i],
];

export function inferCategory(text: string): ImportCategory | null {
  for (const [cat, re] of CATEGORY_RULES) if (re.test(text)) return cat;
  return null;
}

// ---------------------------------------------------------------------------
// Title
// ---------------------------------------------------------------------------

export interface TitleResult {
  value: string;
  confidence: FieldConfidence;
  /** Came from a movie-specific label ("שם הסרט", "Movie") or "לסרט …". */
  movie: boolean;
}

/**
 * The event / movie title. Labelled values win ("שם הסרט: …", also mirrored or
 * on the next line), then "כרטיסים להצגה "X"" phrasing. A value is rejected if
 * it is the customer's name (labelled or greeted), a cinema/venue, a code,
 * date, price or boilerplate: no title is better than a wrong one.
 */
export function findTitleDetailed(lines: string[], text: string): TitleResult | null {
  const customers = customerNames(lines);
  const acceptable = (v: string) =>
    plausibleTitle(v) && !isCustomerName(v, customers) && !findCinema([v]) && !findKnownVenue(v);

  // A customer label whose value isn't beside it ("שם:" alone) means the PDF
  // layout displaced values — the name may sit next to another label.
  const displacedName = hasOrphanLabel(lines, "customer");
  for (const c of labelledCandidates(lines, "title")) {
    const v = cleanValue(c.value);
    if (!acceptable(v)) continue;
    if (displacedName && c.crossCell) continue;
    const reliable = c.position === "same" && c.strong && !c.crossCell && !displacedName;
    return { value: v, confidence: reliable ? "detected" : "verify", movie: c.movie };
  }
  const phrased = [
    /(?:להצגה|למופע|להופעה|להופעת|לסרט|לאירוע|לקונצרט|להרצאה|לפסטיבל|tickets?\s+(?:for|to))\s*[:\-]?\s*["“”״']([^"“”״'\n]{2,80})["“”״']/i,
    /(?:להצגה|למופע|להופעה|להופעת|לסרט|לקונצרט|tickets?\s+for)\s+([^\n,.!]{2,60}?)(?=\s+(?:ב-?\d|בתאריך|ביום|בשעה|באולם|בתיאטרון|בהיכל|on\b|at\b)|[,.!\n]|$)/i,
  ];
  for (const re of phrased) {
    const m = re.exec(text);
    if (m && acceptable(cleanValue(m[1]))) return { value: cleanValue(m[1]), confidence: "verify", movie: /לסרט/.test(m[0]) };
  }
  return null;
}

export function findTitle(lines: string[], text: string): string | null {
  return findTitleDetailed(lines, text)?.value ?? null;
}

/** The text carries a movie-title label (even if its value was unusable). */
function hasMovieLabel(lines: string[]): boolean {
  return /שם\s+ה?סרט|movie\s+(?:title|name)|film\s+(?:title|name)/i.test(lines.join("\n"));
}

// ---------------------------------------------------------------------------
// Whole-text extraction
// ---------------------------------------------------------------------------

/** Lines that describe the purchase itself, not the event. */
const NON_EVENT_DATE_LINE =
  /תאריך\s+(?:ה)?(?:הזמנה|רכישה|עסקה|תשלום|הנפקה|הפקה|הדפסה)|הודפס|הופק|printed|הוזמן\s+ב|נרכש|order\s+date|purchase(?:d)?\s+(?:on|date)|booked\s+on|issued|transaction\s+date|payment\s+date|valid\s+until|בתוקף\s+עד/i;

const VENUE_LABELS =
  /(?:^|\s)(?:מקום(?:\s+(?:ה)?(?:אירוע|מופע|הופעה))?|אולם|מיקום|היכל|venue|location|place|hall|theat(?:re|er)\s*name)\s*:/i;
const CITY_LABELS = /(?:^|\s)(?:עיר|city)\s*:/i;
const ADDRESS_LABELS = /(?:^|\s)(?:כתובת|address)\s*:/i;

function ex<T>(value: T, confidence: Extracted<T>["confidence"] = "detected"): Extracted<T> {
  return { value, source: "text", confidence };
}

export interface TextParseOptions {
  today?: Date;
}

/**
 * Parse pasted booking text (email, WhatsApp, SMS) into an ExtractedEvent.
 * Only fields supported by explicit text are filled.
 */
export function parseEventText(input: string, opts: TextParseOptions = {}): ExtractedEvent {
  const text = input.replace(/\r\n?/g, "\n").replace(/[‎‏‪-‮]/g, "").slice(0, 20_000);
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const result: ExtractedEvent = { performances: [], posters: [] };

  const titleFound = findTitleDetailed(lines, text);
  if (titleFound) result.title = ex(titleFound.value, titleFound.confidence);

  // Event dates: ignore lines about the purchase itself.
  const eventLines = lines.filter((l) => !NON_EVENT_DATE_LINE.test(l));
  const eventText = eventLines.join("\n");
  const dates = findDates(eventText, opts.today);
  const times = findTimes(eventText);
  const uniqueDates = [...new Set(dates.map((d) => d.date))];

  if (uniqueDates.length === 1) {
    const d = dates[0];
    result.date = ex(d.date, d.inferredYear ? "verify" : "detected");
    const uniqueTimes = [...new Set(times.map((t) => t.time))];
    if (uniqueTimes.length === 1) result.time = ex(uniqueTimes[0]);
    else if (uniqueTimes.length > 1) {
      // Prefer the time nearest after the date; door-opening times exist too.
      result.time = { ...ex(nearestTime(times, d.index) ?? uniqueTimes[0], "verify"), alternatives: uniqueTimes };
    }
  } else if (uniqueDates.length > 1) {
    result.performances = pairPerformances(dates, times);
  } else if (times.length) {
    result.time = ex(times[0].time, "verify");
  }

  const venueLabel = labelled(lines, VENUE_LABELS);
  const cinema = findCinema(lines);
  const known = findKnownVenue(text);
  if (venueLabel) result.venue = ex(venueLabel);
  else if (cinema) result.venue = ex(cinema.venue, cinema.city ? "detected" : "verify");
  else if (known) result.venue = ex(known.venue, "verify");

  const cityLabel = labelled(lines, CITY_LABELS);
  const venueCity = findCity(result.venue?.value ?? "");
  const city = cityLabel ?? venueCity ?? cinema?.city ?? known?.city ?? findCity(text);
  if (city) result.city = ex(city, cityLabel || (cinema && city === venueCity) ? "detected" : "verify");

  const address = labelled(lines, ADDRESS_LABELS);
  if (address) result.address = ex(address);

  const count = findTicketCount(text);
  if (count) result.ticketsCount = ex(count);
  const total = findTotalPaid(lines);
  if (total) result.totalPaid = ex(total);
  const per = findPricePerTicket(lines);
  if (per) result.pricePerTicket = ex(per);

  const seats = findSeating(text, labelledSeating(lines));
  if (seats) result.seats = ex(seats);
  const ref = findBookingReference(text);
  if (ref) result.bookingReference = ex(ref);

  const urls = findUrls(text);
  if (urls.length) result.url = ex(urls[0], "verify");

  // A movie-title label or a cinema chain is explicit; keywords are a guess.
  if (titleFound?.movie || cinema || hasMovieLabel(lines)) result.category = ex("movie");
  else {
    const cat = inferCategory(`${titleFound?.value ?? ""}\n${text}`);
    if (cat) result.category = ex(cat, "verify");
  }

  return result;
}

function nearestTime(times: FoundTime[], after: number): string | null {
  const next = times.find((t) => t.index >= after);
  return next?.time ?? null;
}

/** Pair each date with the closest following time on the same stretch of text. */
export function pairPerformances(dates: FoundDate[], times: FoundTime[]): Performance[] {
  const out: Performance[] = [];
  dates.forEach((d, i) => {
    const nextDateIdx = dates[i + 1]?.index ?? Infinity;
    const own = times.filter((t) => t.index >= d.end - 1 && t.index < nextDateIdx);
    if (own.length === 0) out.push({ date: d.date });
    for (const t of own) out.push({ date: d.date, time: t.time });
  });
  return dedupePerformances(out);
}

export function dedupePerformances(list: Performance[]): Performance[] {
  const seen = new Set<string>();
  const out: Performance[] = [];
  for (const p of list) {
    const k = `${p.title ?? ""}|${p.date}|${p.time ?? ""}|${p.venue ?? ""}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out.sort((a, b) => `${a.date} ${a.time ?? ""}`.localeCompare(`${b.date} ${b.time ?? ""}`));
}
