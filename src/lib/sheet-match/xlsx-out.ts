// Output-workbook builder shared by /dashboard/tfs-sheet and
// /dashboard/azambuja-sheet.
//
// PROTOTYPE — swaps SheetJS for exceljs on the WRITE side only so the returned
// .xlsx can carry real conditional formatting + data validation. The upload is
// still parsed with SheetJS (it copes with the transporter's quirky exports —
// date serials, blank rows, the raw pass collectServiceDay() needs); exceljs is
// used purely to emit the result.
//
// What the produced file does, live in Excel:
//
//   • 🟡 âmbar on «Hora de Chegada» / «Hora de Saída», independently, when the
//     cell is empty AND either (a) the row is "⚠️ Rever manualmente", or
//     (b) we had written a value there and it has since been deleted. Case (b)
//     is the safety net: an already-resolved row (OK / mantida / sugestão
//     confirmada) whose time gets cleared by accident goes amber again even
//     though Confiança still says "OK". Fill the cell back in and only its own
//     fill clears. Only those two cells are painted, never the whole row.
//     Also (c) filled but invalid: the live WW duration is under -60min or
//     over 7 days while the OTHER time cell has a date — a hand-edit that
//     left the date out on an Azambuja row. Lands on the date-less cell only;
//     never on TFS (bare HH:MM on both sides). See the rule itself below.
//
//     Two more hidden technical columns back this: «YY» = the Chegada we wrote,
//     «XX» = the Saída we wrote (blank only for genuine "Rever" rows with no
//     data of ours). The rule compares the live cell against its snapshot.
//
//   • 🔴 vermelho on a suggestion row (troca / troca fora da janela / erro de
//     matrícula) while the plate cell still equals the suggested value AND the
//     Confiança cell isn't "OK". A hidden technical column «ZZ» holds the
//     originally-suggested plate; the Confiança cell gets a dropdown whose only
//     option is "OK". Change the plate, or pick "OK", and the fill clears. Only
//     the Matrícula + Confiança cells are painted, not the whole row.
//
//   • 🔴 vermelho on the Matrícula cell alone when «Real» mentions "cobertura
//     GPS" — i.e. we have NO data of ours to confirm or deny that this truck
//     made these deliveries. It's a "go check by hand (Transpogest)" flag,
//     distinct from the generic amber. No snapshot column is needed: the rule
//     keys off «Real» (which the user doesn't edit), not off the plate cell's
//     own value, so an accidental plate delete doesn't change whether it fires.
//
//   • 🟣 roxo/lilás on «Hora de Chegada» AND «Hora de Saída» (both cells, same
//     row) whenever the stop's duration (Saída - Chegada) reads under 5
//     minutes. Deliberately NOT limited to any location type — armazéns/CDs
//     included on purpose: even though 0035 treats a 0-min warehouse stop as
//     legitimate for matching purposes, a human reviewer should still SEE it,
//     because a real short stop sometimes hides fragmentation (confirmed
//     2026-09). Only fires once both cells hold something Excel can parse as a
//     time (bare "HH:MM…" or the Azambuja "DD-MM-YYYY HH:MM[:SS]" shape) — a row
//     still stuck on "⚠️ Rever manualmente" has blank times and never lights
//     up. A hidden technical column «WW» carries the live duration in minutes
//     (an Excel formula, not a snapshot, so it re-evaluates as the user edits
//     either cell). 🔴 takes priority: while a suggestion is still pending
//     (plate cell == ZZ and Confiança <> "OK", same test as the red rule
//     above) the times shown belong to an UNCONFIRMED candidate stop, so 🟣
//     stays off even if that candidate's duration is short — accepting the
//     suggestion (Confiança -> "OK") lets 🟣 evaluate normally from then on.
//
//   • 🔘 cinzento escuro on «Hora de Chegada» AND «Hora de Saída» (both cells,
//     same row) whenever «Real» flags a physical schedule conflict ("Conflito").
//     Fires when two rows of the same route and vehicle plate have overlapping
//     time windows at different store codes (not co-located/merged). Takes
//     precedence over 🟣 (short stop) AND over 🔵 (implausible speed, below —
//     if a row somehow carries both notes, this is the one that wins the
//     cell). Both times and Confiança values are kept verbatim as
//     calculated/maintained.
//
//   • 🔵 azul (FF9DC3E6) on «Hora de Chegada» AND «Hora de Saída» (both cells,
//     same row) whenever «Real» flags implausible travel speed ("Velocidade
//     implausível"). A DIFFERENT problem from 🔘: not two overlapping windows
//     on one route, but two CONSECUTIVE stops anywhere in the vehicle's whole
//     day (any route/leg) whose Saída->Chegada gap implies a speed no truck
//     can sustain (2026-09-22). Deliberately its own color rather than folding
//     into 🔘 — the two call for different fixes (which store is right, vs.
//     which time is mistyped) and reusing 🔘's already-tested exact formula
//     string would mean rewriting those tests for no functional gain. Yields
//     to 🔘 when a row somehow carries both notes (NOT("Conflito") in its own
//     formula, not just priority number — same defensive style as 🟣 below).
//     Takes precedence over 🟣 (short stop).
//
//   • 🟢 verde/menta (FFB6E3C6) on «Hora de Chegada» AND «Hora de Saída» (both
//     cells, same row) whenever Confiança é TRACKIT_FALLBACK — a linha que a
//     nossa `stops` não resolveu de todo, preenchida a partir do
//     `/vehicleTravels` da TRACKiT como segunda fonte (ver common.ts /
//     trackit-candidates.ts). Cede a 🔘 (conflito) e 🔵 (velocidade
//     implausível) quando a linha acumula essas notas também — mesmo estilo
//     defensivo dos outros. 🟣 (paragem curta) cede a este quando ambos se
//     aplicam: saber que o dado vem de uma fonte não confirmada é mais
//     acionável do que saber que é curto.
//
//   • 🟧 laranja (FFF8CBAD), texto a negrito, em «Nº Camião» + «Matrícula da
//     Viatura» (TFS) / só «Matrícula» (Azambuja — sem coluna de nº de
//     camião) sempre que a matrícula atual difere da PLANEADA (comparação
//     tolerante a hífens/espaços/maiúsculas). A matrícula planeada vive numa
//     coluna técnica oculta nova, «VV» (ver VV_COL, common.ts) — escrita
//     pelos matchers, não por aqui, porque numa linha de troca a matrícula
//     original já foi substituída antes da linha chegar a este módulo. Reage
//     tanto às nossas próprias sugestões (aceites) como a uma edição manual
//     futura, porque é formatação condicional, não uma cor estática. Prioridade
//     mais baixa de todas — cede explicitamente (NOT()) às duas regras
//     vermelhas que também pintam a Matrícula (sugestão pendente, sem
//     cobertura GPS), mesmo estilo defensivo já usado entre 🟢/🔘/🔵/🟣.

import ExcelJS from "exceljs";
import {
  CONFIANCA_COL,
  PLATE_TYPO,
  REAL_COL,
  SWAP,
  SWAP_OUT_OF_WINDOW,
  type SheetRecord,
  VV_COL,
} from "@/lib/sheet-match/common";

// Hidden helper columns, appended after the real data. Frozen at build time so
// the conditional formats can tell "user hasn't touched it" from "user changed
// / deleted it".
//   ZZ — the plate we suggested (suggestion rows only)
//   YY — the "Hora de Chegada" we wrote
//   XX — the "Hora de Saída" we wrote
export const ZZ_COL = "ZZ";
export const YY_COL = "YY";
export const XX_COL = "XX";
// WW — live "Saída minus Chegada" in minutes, an Excel FORMULA (not a
// snapshot like ZZ/YY/XX) referencing the row's own Chegada/Saída cells, so it
// re-evaluates whenever the user edits either one. "" when either cell is
// blank or unparseable. Backs the 🟣 short-stop rule below.
export const WW_COL = "WW";
// VV itself is defined in common.ts (VV_COL), not here — see the file-level
// comment above and common.ts's own comment on VV_COL for why. It's still a
// TECH_COL for every positioning/hiding/width purpose in this file.
export const TECH_COLS = [ZZ_COL, YY_COL, XX_COL, WW_COL, VV_COL] as const;
export const TECH_COL_SET: ReadonlySet<string> = new Set(TECH_COLS);

// Light tints — dark enough to read at a glance, light enough to keep the cell
// text legible. ARGB (leading FF = opaque).
const FILL_AMBER = "FFFFE699";
const FILL_RED = "FFF4B6B0";
const FILL_PURPLE = "FFDCC6F2";
export const FILL_DARK_GRAY = "FFA6A6A6";
// Implausible-speed rule (🔵, 2026-09-22) — distinct blue, confirmed with the
// user, kept apart from the reds/oranges/yellows already in the palette above.
export const FILL_SPEED = "FF9DC3E6";
// TRACKiT-fallback rule (🟢, 2026-09-22) — a row `stops` never resolved,
// filled instead from /vehicleTravels (see TRACKIT_FALLBACK, common.ts /
// trackit-candidates.ts). A distinct mint/teal, apart from every other tint
// above, so "unconfirmed second-source data" reads differently at a glance
// from "short stop" (🟣) or "data problem" (🔘/🔵).
export const FILL_TRACKIT = "FFB6E3C6";
// Vehicle-swap rule (🟧, 2026-09-22) — distinct orange, not used by any other
// rule in this palette.
export const FILL_ORANGE = "FFF8CBAD";
// Header row fill — matches the transporter's own export exactly
// (Ficheiro_Horários_TFS_12-09-2026.xlsx, confirmed FFC000 / ARGB FFFFC000).
export const FILL_HEADER = "FFFFC000";
// Standardized font, per the administrator's request — applied to every
// visible cell (header + data), never to the hidden ZZ/YY/XX technical
// columns, same exception already used for color/border/alignment below.
export const FONT_NAME = "Aptos Narrow";
// Number format for the Chegada/Saída cells — see the style loop below.
export const TIME_CELL_NUMFMT = "dd\\-mm\\-yyyy hh:mm:ss";

const SUGGESTION_CONFS: ReadonlySet<string> = new Set([
  SWAP,
  SWAP_OUT_OF_WINDOW,
  PLATE_TYPO,
]);

export type BuildSheetWorkbookArgs = {
  rows: SheetRecord[];
  /** header order for the output, WITHOUT the ZZ/YY/XX columns (added here) */
  header: string[];
  /** resolved plate column header ("Matrícula da Viatura" / "MATRICULA"), or "" */
  plateColName: string;
  /** resolved arrival column header ("Hora de Chegada" / "Hora Chegada") */
  chegadaColName: string;
  /** resolved departure column header ("Hora de Saída" / "Hora Saida") */
  saidaColName: string;
  /**
   * resolved truck-number column header ("Nº Camião") — TFS only. Undefined
   * on Azambuja (no such column there); the 🟧 swap rule's range then covers
   * just the Matrícula column instead of Nº Camião + Matrícula.
   */
  truckColName?: string;
  sheetName?: string;
};

export async function buildSheetWorkbook(
  args: BuildSheetWorkbookArgs,
): Promise<string> {
  const { rows, header, plateColName, chegadaColName, saidaColName, truckColName } = args;

  const outHeader = [
    ...header,
    ...TECH_COLS.filter((c) => !header.includes(c)),
  ];
  const wb = new ExcelJS.Workbook();
  wb.creator = "routing/sheet-match";
  wb.created = new Date();
  const ws = wb.addWorksheet(args.sheetName || "Folha");

  ws.addRow(outHeader);
  const headerRow = ws.getRow(1);
  outHeader.forEach((h, i) => {
    if (TECH_COL_SET.has(h)) return;
    headerRow.getCell(i + 1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: FILL_HEADER },
    };
  });

  // Freeze the header row so it stays visible while scrolling.
  ws.views = [{ state: "frozen", ySplit: 1 }];

  const isSuggestion = (r: SheetRecord) =>
    SUGGESTION_CONFS.has(String(r[CONFIANCA_COL] ?? ""));

  for (const r of rows) {
    const sugg = isSuggestion(r);
    const values = outHeader.map((h) => {
      // Snapshots of what WE wrote, so a later edit/delete is detectable.
      if (h === ZZ_COL) {
        return sugg && plateColName ? String(r[plateColName] ?? "") : "";
      }
      if (h === YY_COL) {
        return chegadaColName ? String(r[chegadaColName] ?? "") : "";
      }
      if (h === XX_COL) {
        return saidaColName ? String(r[saidaColName] ?? "") : "";
      }
      // WW is a formula, filled in below once every row + column letter exists.
      if (h === WW_COL) return "";
      const v = r[h];
      return v == null ? "" : v;
    });
    ws.addRow(values);
  }

  const lastRow = rows.length + 1; // + header

  // Autofilter over the whole data range (header + every row), INCLUDING the
  // hidden technical columns. Sorting through the filter only reorders the
  // columns inside its range: with the range stopping at the last visible
  // column (the old footprint), the admin's usual "sort by ROTA" moved A:AD
  // and left ZZ/YY/XX/VV behind, so every snapshot/plan comparison pointed at
  // another row (Ficheiro Horários TFS 08-12 / 09-12-2026: ~490 of ~510 rows
  // painted 🟧, ~160 false 🟨). The hidden columns' filter buttons aren't
  // visible, so the file looks the same. The clean "para envio" export
  // (xlsx-clean.ts) drops the technical columns and restores the old footprint.
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: lastRow, column: outHeader.length },
  };

  // Thin grid border ("Contornos" + "Interior") + centered horizontal
  // alignment + standardized font on every cell that carries data — header
  // and rows, every visible column — never the hidden ZZ/YY/XX.
  const THIN_BORDER = { style: "thin" as const, color: { argb: "FF000000" } };
  const visibleCols = outHeader
    .map((h, i) => (TECH_COL_SET.has(h) ? -1 : i + 1))
    .filter((c) => c > 0);
  // Chegada/Saída data cells get an explicit, literal number format. Our own
  // values are text, so it never shows on them — it's for the moment a user
  // types a time by hand and Excel converts it to a real date serial: in a
  // "General" cell Excel then picks its built-in regional date format (pt-PT:
  // "dd/mm/yyyy hh:mm" — slashes, and the GPS seconds gone). Escaped "\-" so
  // Excel never treats the dash as a swappable locale date separator.
  const timeCols = new Set(
    [chegadaColName, saidaColName]
      .filter((n) => !!n)
      .map((n) => outHeader.indexOf(n) + 1)
      .filter((c) => c > 0),
  );
  for (let r = 1; r <= lastRow; r++) {
    const row = ws.getRow(r);
    for (const c of visibleCols) {
      const cell = row.getCell(c);
      cell.border = {
        top: THIN_BORDER,
        left: THIN_BORDER,
        bottom: THIN_BORDER,
        right: THIN_BORDER,
      };
      cell.alignment = { horizontal: "center" };
      cell.font =
        r === 1 ? { name: FONT_NAME, bold: true } : { name: FONT_NAME };
      if (r > 1 && timeCols.has(c)) cell.numFmt = TIME_CELL_NUMFMT;
    }
  }

  if (lastRow < 2) {
    // no data rows — still emit a valid file
    return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
  }

  const letter = (name: string): string | null => {
    const i = outHeader.indexOf(name);
    return i < 0 ? null : ws.getColumn(i + 1).letter;
  };
  const confL = letter(CONFIANCA_COL);
  const chegadaL = letter(chegadaColName);
  const saidaL = saidaColName ? letter(saidaColName) : null;
  const plateL = plateColName ? letter(plateColName) : null;
  const realL = letter(REAL_COL);
  const zzL = letter(ZZ_COL)!;
  const yyL = letter(YY_COL)!;
  const xxL = letter(XX_COL)!;
  const wwL = letter(WW_COL)!;
  const vvL = letter(VV_COL)!;
  const truckL = truckColName ? letter(truckColName) : null;

  // Hide the technical columns.
  for (const c of TECH_COLS) {
    const i = outHeader.indexOf(c);
    if (i >= 0) {
      ws.getColumn(i + 1).hidden = true;
      ws.getColumn(i + 1).width = 14;
    }
  }
  // Chegada/Saída wide enough for a hand-typed "dd-mm-yyyy hh:mm:ss" date:
  // unlike our text values, a number doesn't spill into the next cell, so at
  // the default width Excel showed the corrected cell as "########".
  for (const c of timeCols) ws.getColumn(c).width = 20;
  // Roomier Confiança / Real columns.
  for (const n of [CONFIANCA_COL, REAL_COL]) {
    const i = outHeader.indexOf(n);
    if (i >= 0) ws.getColumn(i + 1).width = n === REAL_COL ? 60 : 26;
  }
  // «Armazém» (relatório diário do armazém, quando vem no upload)
  {
    const i = outHeader.indexOf("Armazém");
    if (i >= 0) ws.getColumn(i + 1).width = 44;
  }

  // Populate WW with a live formula per row: minutes between Chegada and
  // Saída, tolerant of both time shapes this app ever writes into those
  // cells — bare "HH:MM[:SS]" (TFS) or "DD-MM-YYYY HH:MM[:SS]" (Azambuja,
  // whose cycles can cross midnight; "/" also accepted — older exports and
  // transporter pre-fills used that separator before this app switched to
  // "-") — mirroring parseClockMin/minutesBetweenKeptCells (common.ts) in
  // Excel-formula form. "" (via IFERROR) whenever either cell is blank or
  // doesn't parse, so a malformed cell never miscolors the row.
  //
  // ROUND to 2 decimals, not 0: Azambuja cells carry the GPS's real seconds,
  // so the duration is fractional, and 🟣's "<5" must mean under 5 REAL
  // minutes (4m40s = 4.67 is short; rounding to 0 would make it 5 and hide
  // it). 2 decimals, not none, only to drop float noise from the
  // DATEVALUE+TIMEVALUE day-fraction arithmetic (…4.999999999 vs 5).
  // Whole-minute cells (TFS, transporter-typed values) still yield integers.
  //
  // ISNUMBER branch first: once the user edits one of these cells by hand,
  // Excel (pt-PT) auto-converts the typed "09-09-2026 06:26:50" / "06:26"
  // into a real date/time serial — already the value we want, but SEARCH/
  // TIMEVALUE on a number errors, so without this WW went "" and 🟣 switched
  // off at exactly the moment a manual correction most needs re-checking
  // (same "always react to edits" stance as the other rules in this file).
  //
  // KNOWN LIMITATION (accepted 2026-09-29): DATEVALUE on the TEXT cells reads
  // "dd-mm-yyyy" in the viewer's regional date order. Correct in pt-PT (DMY);
  // under an MDY locale "10-09-2026" becomes 9 Oct and a midnight-crossing
  // row's WW blows up (verified in Excel: 30.5 -> 41790.5). If the file is ever
  // opened outside pt-PT, replace DATEVALUE with DATE(MID(…),MID(…),LEFT(…)).
  if (chegadaL && saidaL) {
    const serial = (colL: string, row: number) => {
      const cell = `$${colL}${row}`;
      const timePart = `TRIM(MID(${cell},FIND(" ",${cell})+1,20))`;
      return (
        `IF(ISNUMBER(${cell}),${cell},` +
        `IF(OR(ISNUMBER(SEARCH("/",${cell})),ISNUMBER(SEARCH("-",${cell}))),` +
        `DATEVALUE(LEFT(${cell},FIND(" ",${cell})-1))+TIMEVALUE(${timePart}),` +
        `TIMEVALUE(${cell})))`
      );
    };
    for (let i = 0; i < rows.length; i++) {
      const row = i + 2;
      const cheCell = `$${chegadaL}${row}`;
      const saiCell = `$${saidaL}${row}`;
      const formula =
        `IFERROR(IF(OR(${cheCell}="",${saiCell}=""),"",` +
        `ROUND((${serial(saidaL, row)}-${serial(chegadaL, row)})*1440,2)),"")`;
      ws.getCell(`${wwL}${row}`).value = { formula };
    }
  }

  const solid = (argb: string) => ({
    fill: {
      type: "pattern" as const,
      pattern: "solid" as const,
      bgColor: { argb },
      fgColor: { argb },
    },
  });
  // Same fill, bold text — only the 🟧 swap rule below uses this.
  const solidBold = (argb: string) => ({ ...solid(argb), font: { bold: true } });

  // A `sqref` that lists just the given columns' data rows, e.g. "C2:C8 G2:G8".
  // OOXML allows a space-separated multi-range sqref; exceljs writes it through
  // verbatim. The rule's formula stays anchored to row 2 (the top-left row).
  const colsRef = (...letters: (string | null)[]) =>
    letters
      .filter((l): l is string => !!l)
      .map((l) => `${l}2:${l}${lastRow}`)
      .join(" ");

  // 🟡 One INDEPENDENT rule per time column — each reacts to ITS OWN cell only
  // (a shared rule would clear both once Chegada is typed, hiding that Saída is
  // still missing). The cell goes amber when it is empty AND either:
  //   • the row is "⚠️ Rever manualmente" (keyed off the substring "Rever",
  //     unique to that label, so a mangled ⚠️ doesn't break it), or
  //   • its snapshot column (YY / XX) is non-empty — i.e. we had put a value
  //     there and it has since been deleted. This is the safety net for an
  //     already-resolved row whose time gets wiped by accident.
  // …or, filled but INVALID (2026-09-23): the live WW duration is absurd —
  // under -60min or over 7 days — AND the OTHER time cell carries a date.
  // That's a hand-edit that left out the date on an Azambuja row (typed
  // "06:30" next to "09-09-2026 06:26:14"): WW then reads that bare time as
  // day 0 of 1900, which comes out hugely negative when it's the Saída and
  // hugely positive when it's the Chegada (hence both bounds, not just <-60).
  // "The other cell has a date" is what lands the amber on the culprit only
  // (the date-less cell — its dated partner doesn't pass, because ITS other
  // cell has no date), paints both when both are dated but inverted by over an
  // hour, and never fires on TFS, whose cells are bare "HH:MM" on both sides
  // (so a legitimate midnight-crossing TFS stop, negative WW, stays unmarked).
  // A dated cell is one whose text has "/" or "-", or an Excel serial >= 1
  // (a bare time Excel converted is a day fraction < 1).
  const hasDate = (cell: string) =>
    `IF(ISNUMBER(${cell}),${cell}>=1,OR(ISNUMBER(SEARCH("/",${cell})),ISNUMBER(SEARCH("-",${cell}))))`;
  if (confL) {
    ([
      [chegadaL, yyL, saidaL],
      [saidaL, xxL, chegadaL],
    ] as const).forEach(([cellL, snapL, otherL], i) => {
      if (!cellL) return;
      const invalid = otherL
        ? `,AND($${cellL}2<>"",ISNUMBER($${wwL}2),OR($${wwL}2<-60,$${wwL}2>10080),${hasDate(`$${otherL}2`)})`
        : "";
      ws.addConditionalFormatting({
        ref: `${cellL}2:${cellL}${lastRow}`,
        rules: [
          {
            type: "expression",
            priority: i + 1,
            formulae: [
              `OR(AND(ISNUMBER(SEARCH("Rever",$${confL}2)),$${cellL}2=""),` +
                `AND($${snapL}2<>"",$${cellL}2="")${invalid})`,
            ],
            style: solid(FILL_AMBER),
          },
        ],
      });
    });
  }

  // 🔴 suggestion still pending: plate untouched (== ZZ) and Confiança <> "OK"
  // — painted ONLY on the Matrícula + Confiança cells.
  if (confL && plateL) {
    ws.addConditionalFormatting({
      ref: colsRef(plateL, confL),
      rules: [
        {
          type: "expression",
          priority: 3,
          formulae: [
            `AND($${zzL}2<>"",$${plateL}2=$${zzL}2,$${confL}2<>"OK")`,
          ],
          style: solid(FILL_RED),
        },
      ],
    });
  }

  // 🔴 no GPS of ours to confirm the planned truck — «Real» carries the phrase
  // "cobertura GPS" (both "sem cobertura … no período desta entrega" and
  // "nenhum dado GPS registado"). Painted ONLY on the Matrícula cell: a
  // "confirm by hand (Transpogest)" flag. Keyed off «Real» (not user-edited),
  // so it needs no snapshot column and an accidental plate delete can't hide it.
  if (plateL && realL) {
    ws.addConditionalFormatting({
      ref: `${plateL}2:${plateL}${lastRow}`,
      rules: [
        {
          type: "expression",
          priority: 4,
          formulae: [`ISNUMBER(SEARCH("cobertura GPS",$${realL}2))`],
          style: solid(FILL_RED),
        },
      ],
    });
  }

  // 🔘 conflito de horários sobrepostos: Chegada + Saída pintadas a cinzento
  // escuro quando «Real» menciona "Conflito" (mesma rota + viatura com paragens
  // fisicamente incompatíveis em lojas diferentes). Tem prioridade sobre o
  // azul de velocidade implausível e sobre o roxo de paragem curta.
  if (chegadaL && saidaL && realL) {
    ws.addConditionalFormatting({
      ref: colsRef(chegadaL, saidaL),
      rules: [
        {
          type: "expression",
          priority: 5,
          formulae: [`ISNUMBER(SEARCH("Conflito",$${realL}2))`],
          style: solid(FILL_DARK_GRAY),
        },
      ],
    });
  }

  // 🔵 velocidade implausível entre paragens consecutivas do mesmo veículo
  // (dia inteiro, não só a mesma rota — distinto do 🔘 acima): Chegada +
  // Saída pintadas de azul quando «Real» menciona "Velocidade implausível".
  // NOT("Conflito") explícito para o 🔘 manter prioridade caso uma linha
  // acumule as duas notas (mesmo estilo defensivo do 🟣 abaixo, não confia só
  // no número de priority).
  if (chegadaL && saidaL && realL) {
    ws.addConditionalFormatting({
      ref: colsRef(chegadaL, saidaL),
      rules: [
        {
          type: "expression",
          priority: 6,
          formulae: [
            `AND(ISNUMBER(SEARCH("Velocidade implausível",$${realL}2)),NOT(ISNUMBER(SEARCH("Conflito",$${realL}2))))`,
          ],
          style: solid(FILL_SPEED),
        },
      ],
    });
  }

  // 🟢 TRACKiT fallback: `stops` never resolved this row at all, filled from
  // /vehicleTravels instead (see TRACKIT_FALLBACK, common.ts). Cedes to 🔘
  // (conflito) and 🔵 (velocidade implausível) — same defensive NOT() style
  // as those two use against each other — when the row somehow accumulates
  // both notes (the later detectScheduleConflicts/detectImplausibleSpeed
  // passes run over every row regardless of Confiança).
  const trackit = confL ? `ISNUMBER(SEARCH("TRACKiT",$${confL}2))` : "FALSE";
  if (chegadaL && saidaL && confL) {
    const conflict = realL
      ? `ISNUMBER(SEARCH("Conflito",$${realL}2))`
      : "FALSE";
    const speed = realL
      ? `ISNUMBER(SEARCH("Velocidade implausível",$${realL}2))`
      : "FALSE";
    ws.addConditionalFormatting({
      ref: colsRef(chegadaL, saidaL),
      rules: [
        {
          type: "expression",
          priority: 7,
          formulae: [`AND(${trackit},NOT(${conflict}),NOT(${speed}))`],
          style: solid(FILL_TRACKIT),
        },
      ],
    });
  }

  // 🟣 short stop (< 5 min): painted on Chegada + Saída together, keyed off
  // the live WW duration. Suppressed while the row is still an unconfirmed
  // suggestion (same "plate cell == ZZ and Confiança <> OK" test as the red
  // rule above), when the row is in conflict (🔘) or implausibly fast (🔵) —
  // both keep priority over 🟣 — or when it's a TRACKiT-fallback row (🟢
  // keeps priority: knowing the source is unconfirmed matters more here than
  // knowing it's short, and the "confirma antes de aceitar" note already
  // covers it).
  if (chegadaL && saidaL) {
    const pending =
      confL && plateL
        ? `AND($${zzL}2<>"",$${plateL}2=$${zzL}2,$${confL}2<>"OK")`
        : "FALSE";
    const conflict = realL
      ? `ISNUMBER(SEARCH("Conflito",$${realL}2))`
      : "FALSE";
    const speed = realL
      ? `ISNUMBER(SEARCH("Velocidade implausível",$${realL}2))`
      : "FALSE";
    ws.addConditionalFormatting({
      ref: colsRef(chegadaL, saidaL),
      rules: [
        {
          type: "expression",
          priority: 8,
          formulae: [
            `AND(ISNUMBER($${wwL}2),$${wwL}2>=0,$${wwL}2<5,NOT(${pending}),NOT(${conflict}),NOT(${speed}),NOT(${trackit}))`,
          ],
          style: solid(FILL_PURPLE),
        },
      ],
    });
  }

  // 🟧 vehicle swap: current Matrícula differs from the PLANNED one (hidden
  // VV column, written by the matcher — see VV_COL, common.ts). Range is
  // Nº Camião + Matrícula on TFS, just Matrícula on Azambuja (colsRef drops
  // the null truckL on its own). Comparison ignores hyphens/spaces/case.
  // Lowest priority of every rule in this file — explicit NOT() against the
  // two red rules that also paint Matrícula (pending suggestion, no GPS
  // coverage), same defensive style as 🟢/🔘/🔵/🟣 above: reacting to a user
  // picking "OK" or hand-correcting the plate is the whole point (it's
  // conditional formatting, not a static fill), so it must never fight the
  // reds that take priority while a suggestion is still unconfirmed.
  if (plateL && vvL) {
    const pending =
      confL && plateL
        ? `AND($${zzL}2<>"",$${plateL}2=$${zzL}2,$${confL}2<>"OK")`
        : "FALSE";
    const noGpsRed = realL ? `ISNUMBER(SEARCH("cobertura GPS",$${realL}2))` : "FALSE";
    ws.addConditionalFormatting({
      ref: colsRef(truckL, plateL),
      rules: [
        {
          type: "expression",
          priority: 9,
          formulae: [
            `AND($${vvL}2<>"",$${plateL}2<>"",` +
              `SUBSTITUTE(UPPER(TRIM($${plateL}2)),"-","")<>SUBSTITUTE(UPPER(TRIM($${vvL}2)),"-",""),` +
              `NOT(${pending}),NOT(${noGpsRed}))`,
          ],
          style: solidBold(FILL_ORANGE),
        },
      ],
    });
  }

  // Dropdown ("OK") on the Confiança cell of every suggestion row.
  if (confL) {
    rows.forEach((r, i) => {
      if (!isSuggestion(r)) return;
      const cell = ws.getCell(`${confL}${i + 2}`);
      cell.dataValidation = {
        type: "list",
        allowBlank: true,
        formulae: ['"OK"'],
        showErrorMessage: false,
        showInputMessage: false,
      };
    });
  }

  return Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
}
