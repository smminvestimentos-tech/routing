// «Nº móvel (GPS) → matrícula» — reading an import workbook. Pure, no DB.
//
// The Plano de Cargas da TFS writes the truck's GPS number (6546, 1181, …) in
// its MATRICULA column. This reads a workbook that maps those numbers to
// plates, in either shape:
//   • the Plano Mestre (.xlsm): sheets «BANCO DE DADOS» (VPN, …, Matricula,
//     Galera, GPS) and «CÉREBRO» (…, Matricula, …, 2º Matricula, …, GPS,
//     2º GPS) — the i-th GPS column pairs with the i-th Matricula column;
//   • any simple table: a «Nº Móvel» / «GPS» column + a «Matrícula» column.
// When a sheet has a GPS column, a «Móvel» column is NOT used: in the Plano
// Mestre «Móvel» is the driver's phone (71444), not the truck's GPS (checked
// against the 07-11 and 29-09 plans: the GPS column matches 102/125 and
// 108/132 sheet plates).
//
// Checked against: Plano_Mestre.xlsm (BANCO DE DADOS + CÉREBRO).

import * as XLSX from "xlsx";

export type GpsEntry = { gps_number: string; plate: string };

export type GpsImport = {
  entries: GpsEntry[];
  /** numbers that point at more than one plate in the file — skipped */
  conflicts: { gps_number: string; plates: string[] }[];
  /** sheets that contributed, with how many valid pairs each */
  sheets: { name: string; pairs: number }[];
};

const norm = (s: unknown) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** "6546", 6546, "6546.0" -> "6546"; anything that isn't a 3–6 digit number -> null */
export function normalizeGpsNumber(v: unknown): string | null {
  if (v == null) return null;
  const s = typeof v === "number" ? String(Math.trunc(v)) : String(v).trim().replace(/\.0+$/, "");
  return /^\d{3,6}$/.test(s) ? String(Number(s)) : null;
}

/** "41-xr 50" -> "41-XR-50"; null unless it is 6 letters/digits (PT plate) */
export function normalizeGpsPlate(v: unknown): string | null {
  const n = String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{6}$/.test(n) || !/[A-Z]/.test(n) || !/\d/.test(n)) return null;
  return `${n.slice(0, 2)}-${n.slice(2, 4)}-${n.slice(4)}`;
}

const isGpsHeader = (h: string) => /(^| )gps( |$)/.test(h);
const isMovelHeader = (h: string) => /(^| )movel( |$)/.test(h);
const isPlateHeader = (h: string) => /^(\d+ )?(o |a )?matricula$/.test(h) || h === "matricula";

export function parseGpsWorkbook(wb: XLSX.WorkBook): GpsImport | { error: string } {
  const byNumber = new Map<string, Set<string>>();
  const sheets: GpsImport["sheets"] = [];

  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: false });
    // header = first of the first 5 rows that has a plate column + a number column
    let hRow = -1;
    let numCols: number[] = [];
    let plateCols: number[] = [];
    for (let r = 0; r < Math.min(5, grid.length); r++) {
      const hs = (grid[r] ?? []).map(norm);
      const plates = hs.flatMap((h, i) => (isPlateHeader(h) ? [i] : []));
      const gps = hs.flatMap((h, i) => (isGpsHeader(h) ? [i] : []));
      const movel = hs.flatMap((h, i) => (isMovelHeader(h) ? [i] : []));
      const nums = gps.length > 0 ? gps : movel;
      if (plates.length > 0 && nums.length > 0) {
        hRow = r;
        numCols = nums;
        plateCols = plates;
        break;
      }
    }
    if (hRow < 0) continue;

    const pairs = Math.min(numCols.length, plateCols.length);
    let n = 0;
    for (let r = hRow + 1; r < grid.length; r++) {
      const row = grid[r] ?? [];
      for (let k = 0; k < pairs; k++) {
        const num = normalizeGpsNumber(row[numCols[k]]);
        const plate = normalizeGpsPlate(row[plateCols[k]]);
        if (!num || !plate) continue;
        (byNumber.get(num) ?? byNumber.set(num, new Set()).get(num)!).add(plate);
        n++;
      }
    }
    if (n > 0) sheets.push({ name, pairs: n });
  }

  if (sheets.length === 0) {
    return {
      error:
        "Não encontrei nenhuma folha com uma coluna de nº móvel/GPS e uma coluna de matrícula " +
        "(cabeçalho nas primeiras 5 linhas).",
    };
  }

  const entries: GpsEntry[] = [];
  const conflicts: GpsImport["conflicts"] = [];
  for (const [gps_number, plates] of byNumber) {
    if (plates.size === 1) entries.push({ gps_number, plate: [...plates][0] });
    else conflicts.push({ gps_number, plates: [...plates].sort() });
  }
  entries.sort((a, b) => Number(a.gps_number) - Number(b.gps_number));
  conflicts.sort((a, b) => Number(a.gps_number) - Number(b.gps_number));
  return { entries, conflicts, sheets };
}
