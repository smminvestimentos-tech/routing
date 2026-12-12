// «Exportar para envio» — turns a REVIEWED sheet (the file our tool generated,
// after the admin checked it and fixed things by hand in Excel) into the clean
// file that goes out by email.
//
// Until now the admin did this by hand every day: delete the Confiança / Real
// columns, clear the colours, sort by ROTA. That left behind (seen in
// Ficheiro Horários TFS 08-12 and 09-12-2026):
//   • the hidden technical columns ZZ/YY/XX/WW/VV — GPS snapshots, the planned
//     plate, our plate suggestions — one "Unhide" away for the recipient;
//   • 9 conditional-format rules pointing at #REF! (their Confiança/Real
//     columns were deleted).
//
// So this builds a NEW workbook from the reviewed file's values only — never
// edits the uploaded one in place, so no conditional format, data validation,
// stray fill or hidden column can survive:
//   • drops our own columns: Confiança, Real, Dia Serviço, Armazém + every
//     technical column (TECH_COLS);
//   • keeps every other column, in the same order, with the reviewed values
//     (hand-typed times stay real dates, with their number format);
//   • every value that is a number or a date/time written as text goes out as
//     a real number / real date (no green "número armazenado como texto"
//     triangles, no "Converter em número" by hand);
//   • keeps the widths the admin set; hides the same columns the admin hid by
//     hand before sending (HIDDEN_ON_SEND), and only those;
//   • sorts the rows by ROTA (stable — order within a route is kept);
//   • same look as the transporter's file: FFC000 bold header, thin borders,
//     centred, Aptos Narrow, frozen header, autofilter over the data.

import ExcelJS from "exceljs";
import { CONFIANCA_COL, REAL_COL } from "@/lib/sheet-match/common";
import {
  FILL_HEADER,
  FONT_NAME,
  TECH_COLS,
  TIME_CELL_NUMFMT,
} from "@/lib/sheet-match/xlsx-out";

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

// Columns our tool adds that never go to the client. "Dia Serviço" is matched
// loosely (the matcher keeps the input's own spelling when it has one).
const DROP_EXACT: ReadonlySet<string> = new Set(
  [CONFIANCA_COL, REAL_COL, "Armazém", ...TECH_COLS].map(norm),
);
export function isDroppedColumn(header: string): boolean {
  const n = norm(header);
  return DROP_EXACT.has(n) || /^dia\s*servi/.test(n);
}

// Columns the admin hid by hand before every email (F N O P Q W X of the sent
// file). Matched by header, so it keeps working if a column moves.
export const HIDDEN_ON_SEND: readonly string[] = [
  "Hora Executar",
  "RV",
  "CICLO",
  "TIPO",
  "BRINQ. (1 PAL)",
  "BCK (1 PAL)",
  "BRINQ. (1/2 PAL)",
];
const HIDDEN_SET: ReadonlySet<string> = new Set(HIDDEN_ON_SEND.map(norm));

type Plain = string | number | boolean | Date | null;

const DATE_TEXT = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const NUM_TEXT = /^-?(?:0|[1-9]\d{0,14})(?:[.,]\d+)?$/;

/**
 * Text that is really a number or a date ("186563525", "7001", "2",
 * "08-12-2026 21:23:35") → the real value. Other text stays text. Leading-zero
 * codes ("0123") stay text so no digit is lost. Dates are built in UTC, which is
 * how exceljs turns a Date into an Excel serial (Excel has no time zone), so
 * the clock time shown is the one typed.
 */
export function toRealValue(v: Plain): Plain {
  if (typeof v !== "string") return v;
  const s = v.trim();
  if (s === "") return v;
  if (NUM_TEXT.test(s)) return Number(s.replace(",", "."));
  const m = DATE_TEXT.exec(s);
  if (m) {
    const [d, mo, y, h = "0", mi = "0", se = "0"] = m.slice(1);
    const dt = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +se));
    if (dt.getUTCDate() === +d && dt.getUTCMonth() === +mo - 1 && +h < 24) return dt;
  }
  return v;
}

// Flatten an exceljs cell value to something we can write back as-is.
function plainValue(v: ExcelJS.CellValue): Plain {
  if (v == null) return null;
  if (
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "boolean" ||
    v instanceof Date
  ) {
    return v;
  }
  if (typeof v === "object") {
    if ("richText" in v && Array.isArray(v.richText)) {
      return v.richText.map((t) => t.text).join("");
    }
    if ("formula" in v || "sharedFormula" in v) {
      // a formula in a kept column: send its last computed result
      const r = (v as { result?: unknown }).result;
      if (r == null || typeof r === "object") {
        return r instanceof Date ? r : null;
      }
      return r as string | number | boolean;
    }
    if ("text" in v) return String((v as { text: unknown }).text ?? "");
    if ("error" in v) return null;
  }
  return String(v);
}

const isBlank = (v: Plain) => v == null || (typeof v === "string" && v.trim() === "");

function rotaKey(v: Plain): { n: number | null; s: string } {
  const s = v instanceof Date ? v.toISOString() : String(v ?? "").trim();
  const n = /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  return { n, s };
}

export type CleanSummary = {
  rows: number;
  routes: number;
  removedColumns: string[];
  keptColumns: number;
  hiddenColumns: string[];
};

export class CleanSheetError extends Error {}

/**
 * Name for the outgoing file, in the transporter's own convention
 * ("Ficheiro Horários TFS DD-MM-AAAA.xlsx"). The day comes from the sheet name
 * ("route-806-YYYYMMDDhhmmss-1"), else from a DD-MM-YYYY / YYYY-MM-DD in the
 * uploaded file's name; failing both, the uploaded name + " (envio)".
 */
export function cleanFilename(sheetName: string, uploadedName: string): string {
  const fmt = (y: string, m: string, d: string) => `Ficheiro Horários TFS ${d}-${m}-${y}.xlsx`;
  const s = /route-\d+-(\d{4})(\d{2})(\d{2})/.exec(sheetName);
  if (s) return fmt(s[1], s[2], s[3]);
  const dmy = /(\d{2})-(\d{2})-(\d{4})/.exec(uploadedName);
  if (dmy) return fmt(dmy[3], dmy[2], dmy[1]);
  const ymd = /(\d{4})-(\d{2})-(\d{2})/.exec(uploadedName);
  if (ymd) return fmt(ymd[1], ymd[2], ymd[3]);
  return uploadedName.replace(/\.xlsx?$/i, "") + " (envio).xlsx";
}

export async function buildCleanWorkbook(
  input: ArrayBuffer | Buffer,
): Promise<{ fileBase64: string; sheetName: string; summary: CleanSummary }> {
  const src = new ExcelJS.Workbook();
  try {
    // exceljs' typing wants its own Buffer flavour; both shapes load fine.
    await src.xlsx.load(input as unknown as ExcelJS.Buffer);
  } catch {
    throw new CleanSheetError("Não foi possível ler o ficheiro .xlsx.");
  }
  const ws = src.worksheets.find((w) => w.state === "visible") ?? src.worksheets[0];
  if (!ws) throw new CleanSheetError("O ficheiro não tem folhas.");

  // Header row (row 1, same as our own output and the transporter's file).
  const headerRow = ws.getRow(1);
  const lastCol = Math.max(ws.columnCount, headerRow.cellCount);
  const headers: string[] = [];
  for (let c = 1; c <= lastCol; c++) {
    const v = plainValue(headerRow.getCell(c).value);
    headers.push(v == null ? "" : String(v).trim());
  }
  while (headers.length && headers[headers.length - 1] === "") headers.pop();

  const hasCol = (name: string) => headers.some((h) => norm(h) === norm(name));
  if (!hasCol("ROTA") || !hasCol("MATRICULA")) {
    throw new CleanSheetError(
      "Não parece a folha da Azambuja (faltam as colunas ROTA / MATRICULA na primeira linha).",
    );
  }

  const keep: number[] = []; // 1-indexed source columns
  const removed: string[] = [];
  headers.forEach((h, i) => {
    if (h === "") {
      // nameless column — keep only if it carries any data
      keep.push(i + 1);
      return;
    }
    if (isDroppedColumn(h)) removed.push(h);
    else keep.push(i + 1);
  });
  // drop nameless columns that turned out to be empty
  const hasData = (c: number) => {
    for (let r = 2; r <= ws.rowCount; r++) {
      if (!isBlank(plainValue(ws.getRow(r).getCell(c).value))) return true;
    }
    return false;
  };
  const keptCols = keep.filter((c) => headers[c - 1] !== "" || hasData(c));

  type Cell = { v: Plain; numFmt?: string };
  const rows: Cell[][] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const cells: Cell[] = keptCols.map((c) => {
      const cell = row.getCell(c);
      const v = toRealValue(plainValue(cell.value));
      const nf = cell.numFmt && cell.numFmt !== "General" ? cell.numFmt : undefined;
      return { v, numFmt: nf };
    });
    if (cells.every((x) => isBlank(x.v))) continue; // trailing / spacer rows
    rows.push(cells);
  }

  const rotaIdx = keptCols.findIndex((c) => norm(headers[c - 1]) === "rota");
  rows.sort((a, b) => {
    const ka = rotaKey(a[rotaIdx].v);
    const kb = rotaKey(b[rotaIdx].v);
    if (ka.n != null && kb.n != null) return ka.n - kb.n;
    if (ka.n != null) return -1;
    if (kb.n != null) return 1;
    return ka.s.localeCompare(kb.s, "pt");
  });

  // ---- write the clean workbook -------------------------------------------
  const out = new ExcelJS.Workbook();
  out.creator = "routing/sheet-match";
  out.created = new Date();
  const sheetName = ws.name || "Folha";
  const ows = out.addWorksheet(sheetName);

  ows.addRow(keptCols.map((c) => headers[c - 1]));
  // blanks go out as truly empty cells, not "" strings
  for (const r of rows) ows.addRow(r.map((x) => (isBlank(x.v) ? null : x.v)));

  const lastRow = rows.length + 1;
  const nCols = keptCols.length;
  const THIN = { style: "thin" as const, color: { argb: "FF000000" } };
  for (let r = 1; r <= lastRow; r++) {
    const row = ows.getRow(r);
    for (let c = 1; c <= nCols; c++) {
      const cell = row.getCell(c);
      cell.border = { top: THIN, left: THIN, bottom: THIN, right: THIN };
      cell.alignment = { horizontal: "center" };
      if (r === 1) {
        cell.font = { name: FONT_NAME, bold: true };
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: FILL_HEADER } };
      } else {
        cell.font = { name: FONT_NAME };
        const src = rows[r - 2][c - 1];
        // Any date format (and any date value) goes out as OUR literal
        // "dd\-mm\-yyyy hh:mm:ss": exceljs drops the "\" escapes when it reads
        // a format back, and an unescaped "-" lets Excel swap in the locale's
        // date separator (see TIME_CELL_NUMFMT in xlsx-out.ts).
        if (src.v instanceof Date || (src.numFmt && /d.*m.*y/i.test(src.numFmt))) {
          cell.numFmt = TIME_CELL_NUMFMT;
        } else if (src.numFmt) {
          cell.numFmt = src.numFmt;
        }
      }
    }
  }

  // Widths the admin left; hidden = exactly the columns hidden on every send.
  const hiddenCols: string[] = [];
  keptCols.forEach((c, i) => {
    const sc = ws.getColumn(c);
    const oc = ows.getColumn(i + 1);
    if (sc.width) oc.width = sc.width;
    if (HIDDEN_SET.has(norm(headers[c - 1]))) {
      oc.hidden = true;
      hiddenCols.push(headers[c - 1]);
    }
  });

  ows.views = [{ state: "frozen", ySplit: 1 }];
  ows.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: lastRow, column: nCols },
  };

  const routes = new Set(rows.map((r) => rotaKey(r[rotaIdx].v).s)).size;
  const fileBase64 = Buffer.from(await out.xlsx.writeBuffer()).toString("base64");
  return {
    fileBase64,
    sheetName,
    summary: { rows: rows.length, routes, removedColumns: removed, keptColumns: nCols, hiddenColumns: hiddenCols },
  };
}
