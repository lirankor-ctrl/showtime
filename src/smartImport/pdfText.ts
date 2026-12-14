// Local text extraction from a ticket / booking PDF, entirely in the browser
// (pdf.js, Apache-2.0). The file is never uploaded anywhere: the text is put in
// the text-import box for the user to review, then parsed on-device.
// pdf.js (~1.8 MB with its worker) is loaded only when a PDF is chosen.

export const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 6;
const MAX_CHARS = 20_000;

export class PdfTextError extends Error {}

interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
}

/** The subset of the pdf.js API used here (lets tests inject the Node build). */
export interface PdfLib {
  getDocument(src: {
    data: Uint8Array;
    isEvalSupported?: boolean;
    disableFontFace?: boolean;
    enableXfa?: boolean;
    verbosity?: number;
  }): { promise: Promise<PdfDoc> };
}
interface PdfDoc {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>;
  destroy(): Promise<void>;
}

const HEBREW = /[֐-׿]/g;
const LATIN = /[A-Za-z]/g;

const FINALS = "ךםןףץ";

/**
 * PDFs store right-to-left text in visual order, and pdf.js then returns those
 * runs reversed character by character. Hebrew final letters (ם ן ץ ף ך) only
 * occur at the END of a word, so if they mostly start words, the text is reversed.
 */
export function looksReversedHebrew(strings: string[]): boolean {
  let logical = 0;
  let reversed = 0;
  for (const s of strings) {
    for (const w of s.match(/[א-ת]{2,}/g) ?? []) {
      if (FINALS.includes(w[w.length - 1])) logical++;
      if (FINALS.includes(w[0])) reversed++;
    }
  }
  return reversed > logical;
}

const reverseRun = (s: string) => [...s].reverse().join("");

/** Rebuild reading-order lines from positioned text runs. */
export function itemsToLines(input: TextItemLike[]): string[] {
  const fix = looksReversedHebrew(input.map((i) => i.str));
  const items = fix ? input.map((i) => (/[֐-׿]/.test(i.str) ? { ...i, str: reverseRun(i.str) } : i)) : input;
  const rows: { y: number; items: TextItemLike[] }[] = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const y = it.transform[5];
    const row = rows.find((r) => Math.abs(r.y - y) < 3);
    if (row) row.items.push(it);
    else rows.push({ y, items: [it] });
  }
  rows.sort((a, b) => b.y - a.y); // top of the page first
  return rows.map(({ items: line }) => {
    const text = line.map((i) => i.str).join(" ");
    const rtl = (text.match(HEBREW)?.length ?? 0) > (text.match(LATIN)?.length ?? 0);
    const ordered = [...line].sort((a, b) => (rtl ? b.transform[4] - a.transform[4] : a.transform[4] - b.transform[4]));
    let out = "";
    ordered.forEach((it, i) => {
      const s = it.str.replace(/\s+/g, " ").trim();
      if (!s) return;
      out += i === 0 || !out ? s : `${isColumnGap(ordered[i - 1], it, rtl) ? "\t" : " "}${s}`;
    });
    return out.trim();
  });
}

/**
 * A gap wider than ~12 characters between two runs on one row is a column
 * break (e.g. the customer block beside the movie block), not a word space.
 * It becomes a tab so the parser never glues one column's value to the
 * other column's label.
 */
function isColumnGap(prev: TextItemLike, cur: TextItemLike, rtl: boolean): boolean {
  const left = rtl ? cur : prev;
  const right = rtl ? prev : cur;
  const gap = right.transform[4] - (left.transform[4] + left.width);
  const charW = (prev.width + cur.width) / Math.max(1, prev.str.length + cur.str.length);
  return gap > Math.max(100, charW * 12);
}

export async function extractPdfText(data: Uint8Array, lib: PdfLib): Promise<string> {
  if (data.length > MAX_PDF_BYTES) throw new PdfTextError("הקובץ גדול מדי (עד 10MB).");
  if (!(data[0] === 0x25 && data[1] === 0x50 && data[2] === 0x44 && data[3] === 0x46)) {
    throw new PdfTextError("הקובץ אינו PDF תקין.");
  }
  let doc: PdfDoc;
  try {
    doc = await lib.getDocument({ data, isEvalSupported: false, disableFontFace: true, enableXfa: false, verbosity: 0 }).promise;
  } catch {
    throw new PdfTextError("לא ניתן לפתוח את קובץ ה-PDF (ייתכן שהוא מוגן בסיסמה או פגום).");
  }
  try {
    const pages: string[] = [];
    for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      const items = content.items.filter((i): i is TextItemLike => typeof (i as TextItemLike).str === "string");
      pages.push(itemsToLines(items).join("\n"));
    }
    const text = pages.join("\n\n").trim().slice(0, MAX_CHARS);
    if (!text) throw new PdfTextError("לא נמצא טקסט בקובץ (ייתכן שזו תמונה סרוקה). אפשר להקליד את הפרטים ידנית.");
    return text;
  } finally {
    void doc.destroy();
  }
}

/** Browser entry point: lazy-loads pdf.js and its worker. */
export async function extractPdfTextInBrowser(file: File): Promise<string> {
  if (file.size > MAX_PDF_BYTES) throw new PdfTextError("הקובץ גדול מדי (עד 10MB).");
  const [lib, worker] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  lib.GlobalWorkerOptions.workerSrc = worker.default;
  return extractPdfText(new Uint8Array(await file.arrayBuffer()), lib as unknown as PdfLib);
}
