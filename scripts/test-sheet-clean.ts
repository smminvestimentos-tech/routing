// «Exportar para envio» (xlsx-clean.ts) + the review file's autofilter now
// covering the hidden technical columns (xlsx-out.ts).
//
//   npm run test:sheet-clean                      # synthetic round-trip
//   npm run test:sheet-clean -- a.xlsx b.xlsx     # also clean real reviewed files
//
// Builds a review workbook with buildSheetWorkbook, plays the admin in Excel
// (fixes a time by typing a real date, fixes a plate, scrambles the row order,
// hides a column), runs buildCleanWorkbook and asserts: our columns are gone,
// no conditional format / validation / hidden technical column survives,
// rows sorted by ROTA (stable), the manual corrections are intact, the header
// keeps the transporter's look.

import ExcelJS from "exceljs";
import { readFileSync } from "node:fs";
import { buildSheetWorkbook, TECH_COLS, FILL_HEADER } from "@/lib/sheet-match/xlsx-out";
import { buildCleanWorkbook, cleanFilename, isDroppedColumn, toRealValue, HIDDEN_ON_SEND } from "@/lib/sheet-match/xlsx-clean";
import { CONFIANCA_COL, REAL_COL, REVIEW, SWAP, VV_COL, type SheetRecord } from "@/lib/sheet-match/common";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, extra?: unknown) {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}`, extra ?? "");
  }
}

const load = async (b64: string) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(b64, "base64") as unknown as ExcelJS.Buffer);
  return wb;
};
const headerOf = (ws: ExcelJS.Worksheet) =>
  (ws.getRow(1).values as unknown[]).slice(1).map((v) => String(v ?? ""));
type WsInternals = { conditionalFormattings?: unknown[]; dataValidations?: { model?: object } };

async function synthetic() {
  console.log("synthetic round-trip");
  const header = ["ROTA", "N_LOJA", "NOME", "MATRICULA", "Hora Chegada", "Hora Executar", "Hora Saida", "Centro Custo", "N_Dedicado", "Dia Serviço", CONFIANCA_COL, REAL_COL, "Armazém"];
  const row = (o: Partial<SheetRecord>): SheetRecord => ({
    ROTA: "", N_LOJA: "", NOME: "Loja", MATRICULA: "AA-11-BB", "Hora Chegada": "", "Hora Executar": "", "Hora Saida": "",
    "Centro Custo": "F", N_Dedicado: "6", "Dia Serviço": "2026-12-09", [CONFIANCA_COL]: "OK", [REAL_COL]: "", "Armazém": "", [VV_COL]: "AA-11-BB", ...o,
  });
  const rows = [
    row({ ROTA: "300", N_LOJA: "7001", "Hora Chegada": "09-12-2026 05:00:00", "Hora Saida": "09-12-2026 05:40:00" }),
    row({ ROTA: "100", N_LOJA: "7001", "Hora Chegada": "08-12-2026 21:00:00", "Hora Saida": "08-12-2026 21:30:00" }),
    row({ ROTA: "100", N_LOJA: "12", [CONFIANCA_COL]: REVIEW, [REAL_COL]: "Sem cobertura GPS" }),
    row({ ROTA: "200", N_LOJA: "7005", MATRICULA: "CC-22-DD", [CONFIANCA_COL]: SWAP, "Hora Chegada": "09-12-2026 01:00:00", "Hora Saida": "09-12-2026 01:20:00" }),
    row({ ROTA: "100", N_LOJA: "7002", "Hora Chegada": "08-12-2026 23:00:00", "Hora Saida": "08-12-2026 23:50:00" }),
  ];
  const review64 = await buildSheetWorkbook({
    rows, header, plateColName: "MATRICULA", chegadaColName: "Hora Chegada", saidaColName: "Hora Saida", sheetName: "route-806-20261209204815-1",
  });

  // review file: autofilter must now reach the last technical column
  {
    const ws = (await load(review64)).worksheets[0];
    const h = headerOf(ws);
    const af = ws.autoFilter as { to?: { column?: number } } | string | undefined;
    const lastTech = Math.max(...TECH_COLS.map((c) => h.indexOf(c) + 1));
    const afTo = typeof af === "string" ? af.split(":")[1] : null;
    const afCol = typeof af === "object" && af?.to?.column
      ? af.to.column
      : afTo ? ws.getColumn(afTo.replace(/\d+/g, "")).number : -1;
    ok("review autofilter covers the hidden technical columns", afCol === lastTech && lastTech === h.length, { af, lastTech, len: h.length });
  }

  // play the admin: type a real date into row 3's Chegada/Saída (ROTA 100 / 12),
  // accept the swap plate, hide Hora Executar, delete nothing.
  const wb = await load(review64);
  const ws = wb.worksheets[0];
  const h = headerOf(ws);
  const col = (n: string) => h.indexOf(n) + 1;
  const typed = new Date(Date.UTC(2026, 11, 8, 22, 15, 0));
  const typedOut = new Date(Date.UTC(2026, 11, 8, 22, 45, 0));
  ws.getCell(4, col("Hora Chegada")).value = typed;
  ws.getCell(4, col("Hora Saida")).value = typedOut;
  ws.getCell(5, col("MATRICULA")).value = "EE-33-FF";
  ws.getColumn(col("Centro Custo")).hidden = true;
  const reviewed = Buffer.from(await wb.xlsx.writeBuffer());

  const { fileBase64, sheetName, summary } = await buildCleanWorkbook(reviewed);
  const out = (await load(fileBase64)).worksheets[0];
  const oh = headerOf(out);
  ok("our columns removed", ![CONFIANCA_COL, REAL_COL, "Dia Serviço", "Armazém", ...TECH_COLS].some((c) => oh.includes(c)), oh);
  ok("transporter columns kept in order", oh.join("|") === "ROTA|N_LOJA|NOME|MATRICULA|Hora Chegada|Hora Executar|Hora Saida|Centro Custo|N_Dedicado", oh);
  ok("summary lists removed columns", summary.removedColumns.length === 4 + TECH_COLS.length, summary);
  ok("sheet name kept", out.name === "route-806-20261209204815-1" && sheetName === out.name);
  const internals = out as unknown as WsInternals;
  ok("no conditional formatting", (internals.conditionalFormattings ?? []).length === 0);
  ok("no data validation", Object.keys(internals.dataValidations?.model ?? {}).length === 0);
  const rotas = [2, 3, 4, 5, 6].map((r) => String(out.getCell(r, 1).value));
  const lojas = [2, 3, 4, 5, 6].map((r) => String(out.getCell(r, 2).value));
  ok("sorted by ROTA, stable inside a route", rotas.join() === "100,100,100,200,300" && lojas.join() === "7001,12,7002,7005,7001", { rotas, lojas });
  const ci = oh.indexOf("Hora Chegada") + 1;
  const si = oh.indexOf("Hora Saida") + 1;
  const v = out.getCell(3, ci).value;
  ok("hand-typed date survives as a real date", v instanceof Date && v.getTime() === typed.getTime(), v);
  // exceljs strips the "\" escapes when READING a format back, so compare
  // unescaped here; the bytes on disk carry "dd\-mm\-yyyy" (checked with openpyxl).
  ok("…with the dd-mm-yyyy hh:mm:ss format", String(out.getCell(3, ci).numFmt).replace(/\\/g, "") === "dd-mm-yyyy hh:mm:ss", out.getCell(3, ci).numFmt);
  const t2 = out.getCell(2, ci).value;
  const s2 = out.getCell(2, si).value;
  ok("text times become real dates (same clock time)", t2 instanceof Date && t2.getTime() === Date.UTC(2026, 11, 8, 21, 0, 0) && s2 instanceof Date && s2.getTime() === Date.UTC(2026, 11, 8, 21, 30, 0), { t2, s2 });
  ok("…with the dd-mm-yyyy hh:mm:ss format too", String(out.getCell(2, ci).numFmt).replace(/\\/g, "") === "dd-mm-yyyy hh:mm:ss", out.getCell(2, ci).numFmt);
  const di = oh.indexOf("N_Dedicado") + 1;
  ok("numbers stored as text become numbers", out.getCell(2, 1).value === 100 && out.getCell(2, 2).value === 7001 && out.getCell(2, di).value === 6, [out.getCell(2, 1).value, out.getCell(2, 2).value, out.getCell(2, di).value]);
  ok("real text stays text", out.getCell(2, 4).value === "AA-11-BB" && out.getCell(2, oh.indexOf("Centro Custo") + 1).value === "F");
  ok("manual plate fix kept", out.getCell(5, 4).value === "EE-33-FF", out.getCell(5, 4).value);
  ok("Hora Executar hidden (send list)", out.getColumn(oh.indexOf("Hora Executar") + 1).hidden === true && summary.hiddenColumns.join() === "Hora Executar", summary.hiddenColumns);
  ok("only the send list is hidden (admin's own hide on Centro Custo ignored)", oh.every((n, i) => n === "Hora Executar" || !out.getColumn(i + 1).hidden));
  const hf = out.getCell(1, 1).fill as { fgColor?: { argb?: string } };
  ok("header FFC000 + bold", hf?.fgColor?.argb === FILL_HEADER && out.getCell(1, 1).font?.bold === true);
  ok("no fill on data cells", [2, 3, 4, 5, 6].every((r) => oh.every((_, c) => !(out.getCell(r, c + 1).fill as { fgColor?: unknown } | undefined)?.fgColor)));
  ok("frozen header", out.views[0]?.state === "frozen" && (out.views[0] as { ySplit?: number }).ySplit === 1);
  ok("blank cells are empty, not ''", out.getCell(3, oh.indexOf("Hora Executar") + 1).value == null);

  // idempotent: cleaning the clean file changes nothing structural
  const again = await buildCleanWorkbook(Buffer.from(fileBase64, "base64"));
  const ah = headerOf((await load(again.fileBase64)).worksheets[0]);
  ok("idempotent", ah.join() === oh.join() && again.summary.removedColumns.length === 0 && again.summary.rows === 5);

  // non-Azambuja file is refused
  const other = new ExcelJS.Workbook();
  other.addWorksheet("x").addRow(["foo", "bar"]);
  let refused = false;
  try {
    await buildCleanWorkbook(Buffer.from(await other.xlsx.writeBuffer()));
  } catch {
    refused = true;
  }
  ok("refuses a sheet without ROTA / MATRICULA", refused);

  ok("filename from sheet name", cleanFilename("route-806-20261209204815-1", "x.xlsx") === "Ficheiro Horários TFS 09-12-2026.xlsx");
  ok("filename from upload name", cleanFilename("Folha", "azambuja-2026-12-09-conferido.xlsx") === "Ficheiro Horários TFS 09-12-2026.xlsx");
  ok("filename fallback", cleanFilename("Folha", "revisto.xlsx") === "revisto (envio).xlsx");
  ok("toRealValue cases",
    toRealValue("186563525") === 186563525 && toRealValue("0123") === "0123" && toRealValue("A605") === "A605" &&
    toRealValue("DUP20_6") === "DUP20_6" && toRealValue("20:00-1 | 08:00") === "20:00-1 | 08:00" &&
    toRealValue("31-02-2026 10:00:00") === "31-02-2026 10:00:00" && toRealValue("1,5") === 1.5 &&
    (toRealValue("09/12/2026 05:07") as Date).getTime() === Date.UTC(2026, 11, 9, 5, 7, 0));
  ok("isDroppedColumn spelling-tolerant", isDroppedColumn("Dia Servico") && isDroppedColumn(" confiança ") && !isDroppedColumn("Centro Custo"));
}

async function realFiles(paths: string[]) {
  for (const p of paths) {
    console.log(`real file: ${p}`);
    const { fileBase64, summary } = await buildCleanWorkbook(readFileSync(p));
    const out = (await load(fileBase64)).worksheets[0];
    const oh = headerOf(out);
    ok("no technical columns", !TECH_COLS.some((c) => oh.includes(c)), oh);
    ok("no conditional formatting", ((out as unknown as WsInternals).conditionalFormattings ?? []).length === 0);
    const r = Array.from({ length: summary.rows }, (_, i) => Number(out.getCell(i + 2, 1).value));
    ok("sorted by ROTA", r.every((x, i) => i === 0 || r[i - 1] <= x));
    let numText = 0;
    let dateText = 0;
    out.eachRow((row, rn) => {
      if (rn === 1) return;
      row.eachCell((c) => {
        if (typeof c.value !== "string") return;
        if (/^\d+$/.test(c.value)) numText++;
        if (/^\d{2}-\d{2}-\d{4} \d{2}:\d{2}/.test(c.value)) dateText++;
      });
    });
    ok("no number / date left as text", numText === 0 && dateText === 0, { numText, dateText });
    const hid = oh.filter((_, i) => out.getColumn(i + 1).hidden);
    ok("hidden = F N O P Q W X send list", hid.join("|") === HIDDEN_ON_SEND.filter((h) => oh.includes(h)).join("|"), hid);
    console.log(`       ocultas: ${hid.map((h) => out.getColumn(oh.indexOf(h) + 1).letter + " " + h).join(", ")}`);
    console.log(`       ${summary.rows} linhas, ${summary.routes} rotas, ${summary.keptColumns} colunas, removidas: ${summary.removedColumns.join(", ")}`);
  }
}

(async () => {
  await synthetic();
  await realFiles(process.argv.slice(2));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
