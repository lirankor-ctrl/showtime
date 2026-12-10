// Ticket PDF → text, on-device. Uses the real pdf.js (legacy build, as in the
// browser) on a PDF built here, plus Hebrew reading-order cases that mirror how
// pdf.js returns right-to-left text stored in visual order.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { PdfTextError, extractPdfText, itemsToLines, looksReversedHebrew, type PdfLib } from "../src/smartImport/pdfText";
import { parseEventText } from "../supabase/functions/_shared/smart-import/textParse";

const lib = pdfjs as unknown as PdfLib;

/** A minimal valid PDF with one line of Helvetica text per entry. */
function buildPdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const content = lines.map((l, i) => `BT /F1 12 Tf 50 ${780 - i * 20} Td (${esc(l)}) Tj ET`).join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const item = (str: string, x: number, y: number) => ({ str, transform: [1, 0, 0, 1, x, y], width: str.length * 6 });
const rev = (s: string) => [...s].reverse().join("");

describe("extractPdfText (real pdf.js)", () => {
  it("reads an English booking confirmation and feeds the text parser", async () => {
    const pdf = buildPdf([
      "Booking confirmation",
      "Event: Hamlet",
      "Date: 14 January 2027, 8:30 PM",
      "Venue: Cameri Theatre, Tel Aviv",
      "2 tickets - Row 7, Seats 12-13",
      "Total paid: 380 ILS",
    ]);
    const text = await extractPdfText(pdf, lib);
    expect(text.split("\n")[0]).toBe("Booking confirmation");
    const ev = parseEventText(text, { today: new Date(2026, 11, 10) });
    expect(ev.date?.value).toBe("2027-01-14");
    expect(ev.time?.value).toBe("20:30");
    expect(ev.ticketsCount?.value).toBe(2);
    expect(ev.totalPaid?.value).toBe(380);
    expect(ev.seats?.value).toContain("7");
  });

  it("rejects non-PDF files, empty PDFs and oversized files", async () => {
    await expect(extractPdfText(new TextEncoder().encode("<html>"), lib)).rejects.toBeInstanceOf(PdfTextError);
    await expect(extractPdfText(buildPdf([]), lib)).rejects.toThrow(/לא נמצא טקסט/);
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set([0x25, 0x50, 0x44, 0x46]);
    await expect(extractPdfText(big, lib)).rejects.toThrow(/גדול מדי/);
  });
});

describe("Hebrew reading order", () => {
  it("logical Hebrew: right-to-left item order, text untouched", () => {
    const lines = itemsToLines([
      item("הצגה:", 520, 700),
      item("החבורה", 440, 700),
      item("תאריך:", 520, 680),
      item("28/12/2026", 400, 680),
    ]);
    expect(lines).toEqual(["הצגה: החבורה", "תאריך: 28/12/2026"]);
  });

  it("visual-order Hebrew (returned reversed by pdf.js) is restored", () => {
    // pdf.js output for a visual-order PDF = each run's logical text reversed.
    const lines = itemsToLines([
      item(rev("אישור הזמנה"), 470, 800),
      item(rev("הצגה:"), 520, 770),
      item(rev("החבורה"), 440, 770),
      item(rev("שורה 6 מושבים 4-5"), 400, 745),
      item(rev('2 כרטיסים | סה"כ שולם: 380 ₪ (כולל עמלה)'), 300, 720),
    ]);
    expect(lines).toEqual(["אישור הזמנה", "הצגה: החבורה", "שורה 6 מושבים 4-5", '2 כרטיסים | סה"כ שולם: 380 ₪ (כולל עמלה)']);
  });

  it("detects reversal from Hebrew final letters", () => {
    expect(looksReversedHebrew(["שלום עולם", "מושבים"])).toBe(false);
    expect(looksReversedHebrew([rev("שלום עולם"), rev("מושבים")])).toBe(true);
    expect(looksReversedHebrew(["Hamlet 20:30"])).toBe(false);
  });

  it("English lines keep left-to-right order", () => {
    expect(itemsToLines([item("Hamlet", 120, 500), item("Event:", 50, 500)])).toEqual(["Event: Hamlet"]);
  });
});
