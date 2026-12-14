// Labelled fields in tickets and booking confirmations ("שם הסרט: …",
// "Movie: …"), robust to the layouts PDF text extraction produces for
// right-to-left documents:
//
//   שם הסרט: אני רוקי        label, then value (logical order)
//   אני רוקי :שם הסרט        value, then label (visual / mirrored order)
//   שם הסרט:                 label alone, value on the next (or previous) line
//   אני רוקי
//   שם הסרט: אני רוקי  אולם: 14   several label/value pairs on one line
//
// It also collects the CUSTOMER's name (labelled, or from a greeting) so it can
// never be mistaken for the event title. Pure and dependency-free (shared by
// the browser and the Edge Function).

export type LabelKind = "title" | "customer" | "venue" | "hall" | "row" | "seat" | "other";

interface LabelDef {
  kind: LabelKind;
  /** Regex source for the label words. */
  re: string;
  /** Unambiguous labels may appear without a colon at the start/end of a cell. */
  strong?: boolean;
  /** A movie-specific title label (implies the event is a movie). */
  movie?: boolean;
}

const LABELS: LabelDef[] = [
  // Event / movie title
  { kind: "title", re: String.raw`שם\s+ה?סרט`, strong: true, movie: true },
  { kind: "title", re: String.raw`(?:movie|film)\s+(?:title|name)`, strong: true, movie: true },
  { kind: "title", re: String.raw`שם\s+ה?(?:אירוע|הצגה|מופע|הופעה|קונצרט|הרצאה)`, strong: true },
  { kind: "title", re: String.raw`(?:event|show|performance)\s+(?:title|name)`, strong: true },
  { kind: "title", re: String.raw`ה?סרט|movie|film|feature`, movie: true },
  { kind: "title", re: String.raw`ה?הצגה|ה?מופע|ה?הופעה|ה?אירוע|קונצרט|הרצאה|event|show|performance|title` },
  // The customer — never the title
  {
    kind: "customer",
    re: String.raw`שם\s+(?:ה?לקוח|ה?מזמין|ה?מזמינה|ה?רוכש|ה?רוכשת|מלא|פרטי|משפחה|בעל\s+הכרטיס)|בעל(?:ת)?\s+הכרטיס|customer(?:\s+name)?|purchaser|buyer|booked\s+by|ordered\s+by|card\s*holder|full\s+name|guest\s+name|ticket\s+holder`,
    strong: true,
  },
  { kind: "customer", re: String.raw`שם|לקוח|ה?מזמין|ה?מזמינה|רוכש|name|guest` },
  // Venue
  { kind: "venue", re: String.raw`בית\s+(?:ה)?קולנוע|קולנוע|סניף|cinema|venue|location|theat(?:re|er)(?:\s+name)?`, strong: true },
  // Seating
  { kind: "hall", re: String.raw`אולם|hall|auditorium|screen`, strong: true },
  { kind: "row", re: String.raw`שורה|row`, strong: true },
  { kind: "seat", re: String.raw`כיסא|כסא|מושב|מקום|כיסאות|כסאות|מושבים|מקומות|seats?`, strong: true },
  // Everything else a value must stop at
  {
    kind: "other",
    re: String.raw`תאריך(?:\s+ה?(?:הקרנה|הזמנה|רכישה|אירוע))?|מועד|שעה|שעת\s+(?:ה?הקרנה|התחלה)|יום|date|time|showtime|מחיר(?:\s+כרטיס)?|סה["״']?כ(?:\s+לתשלום)?|סכום|כמות(?:\s+כרטיסים)?|מספר\s+(?:ה?הזמנה|ה?כרטיסים|אישור)|אסמכתא|ברקוד|קוד\s+(?:ה?הזמנה)?|order(?:\s+(?:number|no\.?|id))?|booking(?:\s+(?:number|ref(?:erence)?|id|code))?|confirmation(?:\s+(?:number|code))?|reference|total|price|qty|quantity|tickets?|כרטיסים|טלפון|נייד|phone|mobile|אימייל|דוא["״']?ל|e-?mail|כתובת|address|עיר|city|שפה|language|כתוביות|subtitles|דיבוב|גרסה|version|פורמט|format|סוג(?:\s+כרטיס)?|type|הערות|notes|אזור|section|גוש|יציע`,
  },
];

const HEB = "א-ת";
/** Label occurrences must be whole words (Hebrew letters have no \b). */
const LABEL_RE = new RegExp(
  LABELS.map((l, i) => `(?<L${i}>(?<![${HEB}A-Za-z])(?:${l.re})(?![${HEB}A-Za-z]))`).join("|"),
  "gi",
);

export interface LabelHit {
  def: LabelDef;
  start: number;
  end: number;
  colonAfter: boolean;
  colonBefore: boolean;
}

const isColon = (c: string | undefined) => c === ":" || c === "：";

/** Real label occurrences in one cell of a line (longest label wins). */
function hitsIn(cell: string): LabelHit[] {
  const out: LabelHit[] = [];
  for (const m of cell.matchAll(LABEL_RE)) {
    const groups = m.groups ?? {};
    const idx = LABELS.findIndex((_, i) => groups[`L${i}`] !== undefined);
    if (idx < 0) continue;
    const def = LABELS[idx];
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const prev = out[out.length - 1];
    const textBefore = cell.slice(prev ? prev.end : 0, start);
    const colonAfter = isColon(cell.slice(end).match(/^\s*(\S)/)?.[1]);
    // ":שם הסרט" is a mirrored label (value on its other side) — unless that
    // colon simply ends the previous label ("שם הלקוח: שם הסרט:").
    const colonOfPrev = Boolean(prev?.colonAfter) && /^\s*:\s*$/.test(textBefore);
    const colonBefore = !colonAfter && !colonOfPrev && isColon(textBefore.match(/(\S)\s*$/)?.[1]);
    const atStart = cell.slice(0, start).trim() === "";
    const atEdge = atStart || cell.slice(end).replace(/^\s*:/, "").trim() === "";
    // "אולם 14 שורה 5 כיסא 6": seating labels directly followed by their number.
    const numbered =
      (def.kind === "hall" || def.kind === "row" || def.kind === "seat") &&
      /^\s*[A-Za-zא-ת]?\d{1,4}(?!\d)(?![./:]\d)/.test(cell.slice(end));
    if (!colonAfter && !colonBefore && !numbered && !(def.strong && atEdge)) continue;
    // A weak label inside a phrase ("פרטי האירוע:", "Your event:") is a heading, not a label.
    if (!def.strong && colonAfter && !atStart && !prev && textBefore.trim()) continue;
    out.push({ def, start, end, colonAfter, colonBefore });
  }
  return out;
}

export interface LineFields {
  cells: Array<{ text: string; hits: LabelHit[] }>;
}

/** Split a line into cells (tabs = wide gaps in a PDF) and find labels in each. */
export function analyzeLine(line: string): LineFields {
  return { cells: line.split(/\t+|\s{3,}| \| /).map((text) => ({ text: text.trim(), hits: hitsIn(text.trim()) })) };
}

const stripColons = (s: string) => s.replace(/^[\s:：\-–,;|•]+|[\s:：\-–,;|•]+$/g, "").trim();

/** Same-line value for a hit: after it (up to the next label), else before it. */
function sameLineValue(cell: { text: string; hits: LabelHit[] }, h: LabelHit): { value: string; mirrored: boolean } | null {
  const i = cell.hits.indexOf(h);
  const next = cell.hits[i + 1];
  const prev = cell.hits[i - 1];
  if (!h.colonBefore || h.colonAfter) {
    const after = stripColons(cell.text.slice(h.end, next ? next.start : undefined));
    if (after) return { value: after, mirrored: false };
  }
  // Mirrored ("אני רוקי :שם הסרט") or label at the end of the cell.
  if (h.colonBefore || !cell.text.slice(h.end).replace(/^\s*:/, "").trim()) {
    const before = stripColons(cell.text.slice(prev ? prev.end : 0, h.start));
    // The text before belongs to the previous label when that one has a colon after it.
    if (before && !(prev && prev.colonAfter)) return { value: before, mirrored: true };
  }
  return null;
}

export interface FieldCandidate {
  value: string;
  /** "same" = on the label's line; "adjacent" = the line below/above. */
  position: "same" | "adjacent";
  /** The value is in the NEXT cell (across a wide gap) — could be another column. */
  crossCell?: boolean;
  /** From an unambiguous label ("שם הסרט", "Movie title"). */
  strong: boolean;
  movie: boolean;
}

const labelOnly = (cell: { text: string; hits: LabelHit[] }) =>
  cell.hits.length === 1 && !sameLineValue(cell, cell.hits[0]);

/** Every candidate value for labels of `kind`, best first. */
export function labelledCandidates(lines: string[], kind: LabelKind): FieldCandidate[] {
  const analyzed = lines.map(analyzeLine);
  const plain = (i: number) =>
    i >= 0 && i < lines.length && analyzed[i].cells.every((c) => c.hits.length === 0) ? lines[i].replace(/\t+/g, " ").trim() : null;
  const same: FieldCandidate[] = [];
  const adjacent: FieldCandidate[] = [];
  analyzed.forEach((a, li) => {
    const next = analyzed[li + 1];
    // A header row of labels over a row of values (a table): pair by column.
    const header =
      a.cells.length >= 2 &&
      a.cells.every(labelOnly) &&
      next?.cells.length === a.cells.length &&
      next.cells.every((c) => c.hits.length === 0);
    a.cells.forEach((cell, ci) => {
      for (const h of cell.hits) {
        if (h.def.kind !== kind) continue;
        const meta = { strong: Boolean(h.def.strong), movie: Boolean(h.def.movie) };
        if (header) {
          same.push({ value: next!.cells[ci].text, position: "same", ...meta });
          continue;
        }
        const v = sameLineValue(cell, h);
        if (v) {
          same.push({ value: v.value, position: "same", ...meta });
          continue;
        }
        if (cell.hits.length !== 1) continue;
        // Label alone in its cell: the value may be in the next cell, or on the
        // next / previous line.
        const nextCell = a.cells[ci + 1];
        if (nextCell && nextCell.hits.length === 0 && nextCell.text) {
          same.push({ value: nextCell.text, position: "same", crossCell: true, ...meta });
        }
        for (const l of [li + 1, li - 1]) {
          // The whole line when it holds no labels, else the same column's cell.
          const sameColumn = analyzed[l]?.cells[ci];
          const n = plain(l) ?? (sameColumn && sameColumn.hits.length === 0 ? sameColumn.text : null);
          if (n) adjacent.push({ value: n, position: "adjacent", ...meta });
        }
      }
    });
  });
  return [...same, ...adjacent];
}

/** Some label of `kind` has no value on its own line (its value was displaced). */
export function hasOrphanLabel(lines: string[], kind: LabelKind): boolean {
  return lines.some((line) =>
    analyzeLine(line).cells.some((c, ci, cells) =>
      c.hits.some(
        (h) => h.def.kind === kind && !sameLineValue(c, h) && !(cells[ci + 1] && cells[ci + 1].hits.length === 0 && cells[ci + 1].text),
      ),
    ),
  );
}

// ---------------------------------------------------------------------------
// The customer's name
// ---------------------------------------------------------------------------

export const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/["'״׳`’‘“”.,:;!?()[\]{}|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const GREETING =
  /^(?:שלום|היי|הי|לכבוד|בוקר טוב|ערב טוב|dear|hello|hi|hey)\s*[,:]?\s+([^\d,!.\n:]{2,40}?)\s*(?:[,!.\n]|$)/i;

/** Names that belong to the customer (labelled or greeted) — never a title. */
export function customerNames(lines: string[]): string[] {
  const out = new Set<string>();
  for (const c of labelledCandidates(lines, "customer")) {
    // Next-line values are too uncertain to block (they may be the title).
    if (c.position === "same" && !/[@\d]/.test(c.value)) out.add(normName(c.value));
  }
  for (const line of lines) {
    const g = GREETING.exec(line.trim());
    if (g && !/תודה|thank|הזמנ|order|ticket|כרטיס/i.test(g[1])) out.add(normName(g[1]));
  }
  out.delete("");
  return [...out];
}

/** True if `candidate` is (part of) the customer's name. */
export function isCustomerName(candidate: string, names: string[]): boolean {
  const c = normName(candidate);
  if (!c) return false;
  const cTokens = c.split(" ");
  return names.some((n) => {
    if (n === c) return true;
    const nTokens = n.split(" ");
    // "ישראל ישראלי" when the greeting said "שלום ישראל", or vice versa.
    if (cTokens.every((t) => nTokens.includes(t))) return true;
    if (nTokens.length >= 1 && cTokens.length <= 3 && c.startsWith(`${n} `)) return true;
    return nTokens.length >= 2 && nTokens.every((t) => cTokens.includes(t));
  });
}

// ---------------------------------------------------------------------------
// Validators
// ---------------------------------------------------------------------------

const GENERIC_TITLES =
  /^(?:כרטיס(?:ים)?(?:\s+(?:אלקטרוני|לסרט|להצגה))?|אישור\s+(?:ה)?הזמנה|הזמנה|הזמנה\s+מספר|תודה(?:\s+רבה)?|קבלה|חשבונית(?:\s+מס)?|e-?tickets?|tickets?|booking(?:\s+confirmation)?|order(?:\s+confirmation)?|confirmation|receipt|invoice|thank\s+you|מדובב|כתוביות|עברית|אנגלית|hebrew|english|dubbed|subtitled|2d|3d|imax|4dx|vip|screenx|רגיל|regular|standard|סרט|movie|film|הצגה|מופע|אירוע|event|show)$/i;

/** Plausible event title (not a code, date, price, contact detail or boilerplate). */
export function plausibleTitle(v: string): boolean {
  const s = v.trim();
  if (s.length < 2 || s.length > 90) return false;
  if (/@|https?:\/\/|www\./i.test(s)) return false;
  if (!/[A-Za-z֐-׿]{2}/.test(s)) return false; // needs real letters
  if (/\d{5,}/.test(s)) return false; // booking codes, phone numbers
  if (/^\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/.test(s) || /^\d{1,2}:\d{2}\b/.test(s)) return false;
  if (/₪|ש["״]ח|\bnis\b|\bils\b/i.test(s)) return false;
  if (GENERIC_TITLES.test(normName(s))) return false;
  // A label-like fragment ("שם הסרט", "Movie title") is not a value.
  const a = analyzeLine(s);
  if (a.cells.some((c) => c.hits.some((h) => h.start === 0 && stripColons(c.text.slice(h.end)) === ""))) return false;
  return true;
}

/** A small seat/row/hall number (or letter + number). */
export const seatToken = (v: string) => /^(?:[A-Za-zא-ת]?\d{1,4}|[A-Za-z]{1,2})$/.test(v.trim()) ? v.trim() : null;
