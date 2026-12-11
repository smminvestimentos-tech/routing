import { NextRequest, NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/paginate";
import { normalizePlate } from "@/lib/fleet/validate";
import { coLocatedGroupsFromLocations, type DayStop } from "@/lib/sheet-match/common";
import {
  dashPlate,
  dedupeStops,
  findRotaDayConflicts,
  freeTextKeptSpanMs,
  parseServiceDay,
  resolveColumns,
  resolveDay,
  runMatch,
  stopQueryWindowMs,
  type MergedCodeEntry,
  type SheetRecord,
} from "@/lib/azambuja-sheet/match";
import { buildSheetWorkbook } from "@/lib/sheet-match/xlsx-out";
import { parsePlanoCargas, type PlanLine } from "@/lib/azambuja-sheet/plano";
import { learnGpsPairs, planGpsByRota } from "@/lib/azambuja-sheet/plan-plates";
import { parseRelatorioDiario, relatorioOverlap, type StoreChange, type WarehouseLine } from "@/lib/azambuja-sheet/relatorio";
import {
  formatTrackitDate,
  resolveTrackitFallback,
  type TrackitFallbackDiagnostics,
} from "@/lib/sheet-match/trackit-fallback";
import type { LocationForMatch } from "@/lib/sheet-match/trackit-candidates";

// Internal tool, no auth yet — same stance as the rest of /dashboard. Parses
// one day's Azambuja route sheet, matches it against our stops, and returns a
// filled-in workbook. Nothing is persisted between uploads.
//
// NOTE: stops/pings are NOT filtered by trackit_account. vehicle_id is unique
// company-wide and it's one shared fleet — a truck can run both Vialonga and
// Azambuja service on the same day — so the match wants every stop that truck
// made, regardless of which TRACKiT account recorded it.
export const dynamic = "force-dynamic";
// 150s (was 60s) — this project's Vercel plan/Fluid Compute already runs
// src/app/api/sync/positions (180s) and sync/stops, sync/travels (300s each)
// well above 60s, so 150s is comfortably inside a proven ceiling. Needed for
// the deadline-bounded TRACKiT /vehicleTravels fallback below — each call
// takes ~23-26s, and it keeps going until the deadline (see trackit-fallback.ts).
export const maxDuration = 150;

// A day's fleet at ~one ping / 5 min is a few thousand rows; cap generously.
// Hard ceiling on how many ping rows we'll page in for one day's window.
const PING_LIMIT = 200_000;

type StopEmbedRow = {
  id: string;
  vehicle_id: number;
  arrived_at: string;
  departed_at: string | null;
  centroid_lat: number | null;
  centroid_lng: number | null;
  location: { code: string | null } | { code: string | null }[] | null;
};

function embeddedCode(loc: StopEmbedRow["location"]): string | null {
  if (!loc) return null;
  return Array.isArray(loc) ? (loc[0]?.code ?? null) : loc.code;
}

export async function POST(request: NextRequest) {
  const fnStart = Date.now(); // TRACKiT fallback's global deadline is relative to this
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json(
      { error: "Envio inválido (esperado multipart/form-data)." },
      { status: 400 },
    );
  }

  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json(
      { error: "Nenhum ficheiro .xlsx enviado." },
      { status: 400 },
    );
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
  } catch {
    return NextResponse.json(
      { error: "Não consegui abrir o ficheiro como .xlsx." },
      { status: 400 },
    );
  }

  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  if (!ws) {
    return NextResponse.json(
      { error: "O ficheiro não tem nenhuma folha." },
      { status: 400 },
    );
  }

  const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    raw: false,
    defval: "",
    blankrows: false,
  });
  if (aoa.length < 2) {
    return NextResponse.json(
      { error: "A folha não tem linhas de dados." },
      { status: 400 },
    );
  }
  const header = (aoa[0] as unknown[]).map((h) => String(h).trim());
  const records = XLSX.utils.sheet_to_json<SheetRecord>(ws, {
    raw: false,
    defval: "",
    blankrows: false,
  });
  // A raw pass too: a hand-filled Chegada/Saída cell on a "kept" row comes in as
  // an Excel date serial; the display string ("9/8/26 0:12") is locale- and
  // format-dependent and can't be re-parsed reliably. Aligned to `records`.
  const recordsRaw = XLSX.utils.sheet_to_json<SheetRecord>(ws, {
    raw: true,
    defval: "",
    blankrows: false,
  });

  // Plano de Cargas (opcional): lido em memória, não é guardado nem consulta a
  // base. Dá a hora prevista e a carga de cada linha ao matcher (plano.ts).
  let plan: PlanLine[] | undefined;
  const planoFile = form.get("plano");
  if (planoFile instanceof File && planoFile.size > 0) {
    let pwb: XLSX.WorkBook;
    try {
      pwb = XLSX.read(Buffer.from(await planoFile.arrayBuffer()), { type: "buffer" });
    } catch {
      return NextResponse.json(
        { error: "Não consegui abrir o plano de cargas como .xlsx." },
        { status: 400 },
      );
    }
    const parsed = parsePlanoCargas(pwb);
    if ("error" in parsed) {
      return NextResponse.json({ error: parsed.error }, { status: 422 });
    }
    plan = parsed.lines;
  }

  const cols = resolveColumns(header);
  if (cols.errors.length > 0) {
    return NextResponse.json(
      { error: cols.errors.join(" "), errors: cols.errors },
      { status: 422 },
    );
  }

  // Relatório diário do armazém (opcional): lido em memória. Corrige a
  // matrícula, escolhe a visita que contém a carga real e preenche a coluna
  // «Armazém» — a folha continua com a entrada/saída do pátio (relatorio.ts).
  let warehouse: WarehouseLine[] | undefined;
  let storeChanges: StoreChange[] | undefined;
  let relatorioInfo:
    | { used: boolean; sheetRoutes: number; reportRoutes: number; common: number; warning?: string }
    | undefined;
  const relFile = form.get("relatorio");
  if (relFile instanceof File && relFile.size > 0) {
    let rwb: XLSX.WorkBook;
    try {
      rwb = XLSX.read(Buffer.from(await relFile.arrayBuffer()), { type: "buffer" });
    } catch {
      return NextResponse.json(
        { error: "Não consegui abrir o relatório diário como .xlsx." },
        { status: 400 },
      );
    }
    const parsed = parseRelatorioDiario(rwb);
    if ("error" in parsed) {
      return NextResponse.json({ error: parsed.error }, { status: 422 });
    }
    const ov = relatorioOverlap(parsed.lines, records.map((r) => String(r[cols.rotaCol] ?? "")));
    // stale reports happen (07-11 and 16-11 carried 04/05-11): use it only
    // when it covers at least half of the sheet's routes
    const used = ov.sheetRoutes > 0 && ov.common >= Math.ceil(ov.sheetRoutes / 2);
    relatorioInfo = {
      used,
      ...ov,
      ...(used
        ? {}
        : {
            warning:
              `O relatório diário só tem ${ov.common} das ${ov.sheetRoutes} rotas da folha — parece ser de ` +
              `outro dia; foi ignorado.`,
          }),
    };
    if (used) {
      warehouse = parsed.lines;
      storeChanges = parsed.changes;
    }
  }

  // The transporter's raw sheet carries no service-day column, so the day is
  // resolved, in order of trust:
  //   1. the explicit "Dia" field on the page
  //   2. our own "Dia Serviço" column (present on a re-uploaded conferido file)
  //   3. the sheet name ("route-…-YYYYMMDDHHMMSS-…")
  //   4. the file name (…YYYY-MM-DD… / …DD-MM-YYYY…)
  // If none give a date, refuse — better a clear error than 500 false negatives
  // from querying the wrong (or no) day.
  const dayField = String(form.get("day") ?? "").trim();
  const dayFromCell = cols.diaCol
    ? parseServiceDay(
        records.map((r) => r[cols.diaCol!]).find((v) => v != null && v !== "") ??
          "",
      )
    : null;
  const day =
    (dayField && parseServiceDay(dayField)) ||
    dayFromCell ||
    resolveDay(sheetName, file.name);
  if (!day) {
    return NextResponse.json(
      {
        error:
          "Não consigo determinar a data deste ficheiro (não há coluna «Dia " +
          "Serviço», e nem o nome da folha nem o do ficheiro têm uma data " +
          "reconhecível). Indica a data no campo «Dia» e volta a carregar.",
      },
      { status: 422 },
    );
  }

  // Safety check: the same ROTA on two different service days inside one file
  // would corrupt the (ROTA, N_LOJA) grouping (see findRotaDayConflicts). Only
  // fires on a re-uploaded file carrying our per-row «Dia Serviço» column.
  const rotaConflicts = findRotaDayConflicts(records, cols.rotaCol, cols.diaCol);
  if (rotaConflicts.length > 0) {
    const detail = rotaConflicts
      .slice(0, 5)
      .map((c) => `ROTA ${c.rota} → ${c.days.join(" e ")}`)
      .join("; ");
    return NextResponse.json(
      {
        error:
          `Este ficheiro tem a mesma ROTA em dias de serviço diferentes ` +
          `(${detail}${rotaConflicts.length > 5 ? "; …" : ""}). O emparelhamento ` +
          `agrupa por (ROTA, N_LOJA) e assume uma rota por dia — carrega um dia ` +
          `de cada vez.`,
        rotaConflicts,
      },
      { status: 422 },
    );
  }

  const supabase = createAdminClient();
  // Azambuja delivery cycles run heavily overnight (CICLO "20:00-1 | 08:00"),
  // so a route's stops straddle the calendar boundary of its service day. The
  // query window is the strict day skirted by 4h each side AND stretched to
  // reach the real shift day of any "…-1 | …" / "… | …+1" CICLO in the file
  // (a fixed skirt clips an early start like "18:00-1 …").
  const ciclosWin = stopQueryWindowMs(
    day,
    cols.cicloCol ? records.map((r) => r[cols.cicloCol!]) : [],
  );
  let { loMs, hiMs } = ciclosWin;
  // A free-text CICLO route ("Noturno", "Partenariados"…) also searches around
  // its own hand-filled rows when they fall outside the service day (the
  // matcher widens that route's window the same way — freeTextKeptSpanMs).
  const keptSpan = freeTextKeptSpanMs(day, records, cols, recordsRaw);
  if (keptSpan) {
    loMs = Math.min(loMs, keptSpan.loMs);
    hiMs = Math.max(hiMs, keptSpan.hiMs);
  }
  // With a Plano de Cargas, also reach every planned time ± 4h (the matcher's
  // plan window) — same single query, just a slightly wider range.
  if (plan) {
    const PLAN_PAD_MS = 4 * 3_600_000;
    for (const pl of plan) {
      if (pl.arrMs == null) continue;
      loMs = Math.min(loMs, pl.arrMs - PLAN_PAD_MS);
      hiMs = Math.max(hiMs, pl.arrMs + PLAN_PAD_MS);
    }
    // never more than one extra day either side, whatever the plan says
    loMs = Math.max(loMs, ciclosWin.loMs - 24 * 3_600_000);
    hiMs = Math.min(hiMs, ciclosWin.hiMs + 24 * 3_600_000);
  }
  const dayStart = new Date(loMs).toISOString();
  const dayEnd = new Date(hiMs).toISOString();

  // PostgREST caps every response at 1000 rows regardless of .limit(), so both
  // of these must be paged — a full backfilled day is well over 1000 stops and
  // tens of thousands of pings, and truncation shows up as silent "Rever
  // manualmente" for whichever vehicles fall past the cut.
  const [stopsRes, pingsRes, allPlatesRes, locationsRes] = await Promise.all([
    fetchAllRows<StopEmbedRow>((from, to) =>
      supabase
        .from("stops")
        .select("id, vehicle_id, arrived_at, departed_at, centroid_lat, centroid_lng, location:locations(code)", {
          count: "exact",
        })
        .gte("arrived_at", dayStart)
        .lt("arrived_at", dayEnd)
        .order("arrived_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{
      vehicle_id: number;
      plate: string | null;
      recorded_at: string;
      trackit_account: string;
    }>(
      (from, to) =>
        supabase
          .from("vehicle_pings")
          .select("vehicle_id, plate, recorded_at, trackit_account", { count: "exact" })
          .gte("recorded_at", dayStart)
          .lt("recorded_at", dayEnd)
          .not("plate", "is", null)
          .order("recorded_at", { ascending: true })
          .order("vehicle_id", { ascending: true })
          .range(from, to),
      { hardCap: PING_LIMIT },
    ),
    // Every plate our GPS feed has ever seen (one row per vehicle/account).
    // Used by the swap-suggestion logic to tell a real rival from a ghost.
    supabase.from("latest_vehicle_plate").select("plate"),
    // Every location's code/active/merged_into_id/colocated_with_id — resolves
    // a sheet code that still names a merged-away location (0019, 0030) to its
    // canonical code, and feeds the same-site co-location groups (0034).
    // "type" feeds codeTypes below — gates the KEPT-row plausibility check's
    // stricter <5min threshold to actual stores (loja), never armazém/CD.
    // "latitude, longitude" feed codeCoords — the consecutive-stop
    // implausible-speed check (detectImplausibleSpeed, common.ts).
    // "radius_meters" feeds the TRACKiT-fallback location matcher
    // (matchStopLocationTs, trackit-candidates.ts) — same radii detect_stops
    // itself uses.
    supabase
      .from("locations")
      .select(
        "id, code, type, latitude, longitude, radius_meters, active, merged_into_id, colocated_with_id",
      ),
  ]);

  if (stopsRes.error) {
    return NextResponse.json(
      { error: `Falha a ler paragens: ${stopsRes.error}` },
      { status: 500 },
    );
  }
  if (pingsRes.error) {
    return NextResponse.json(
      { error: `Falha a ler posições: ${pingsRes.error}` },
      { status: 500 },
    );
  }

  // Most-seen plate per vehicle that day (vehicle_pings.plate, normalised), and
  // per plate the [min, max] time span of its pings in this window (for the
  // swap-coverage gate). Also, directly (not by inverting plateByVehicle —
  // would be lossy if a vehicle_id ever shows >1 plate in a day) the
  // most-seen vehicle_id per PLATE and the set of trackit_accounts each
  // vehicle pinged under today — both only needed by the TRACKiT fallback
  // below, kept here so this stays a single pass over pingsRes.data.
  const plateTally = new Map<number, Map<string, number>>();
  const vehicleTallyByPlate = new Map<string, Map<number, number>>();
  const pingWindowByPlate = new Map<string, { min: number; max: number }>();
  const accountsByVehicle = new Map<number, Set<string>>();
  for (const p of pingsRes.data) {
    if (!p.plate) continue;
    const np = normalizePlate(String(p.plate));
    if (!np) continue;
    let m = plateTally.get(p.vehicle_id);
    if (!m) {
      m = new Map();
      plateTally.set(p.vehicle_id, m);
    }
    m.set(np, (m.get(np) ?? 0) + 1);

    let vm = vehicleTallyByPlate.get(np);
    if (!vm) {
      vm = new Map();
      vehicleTallyByPlate.set(np, vm);
    }
    vm.set(p.vehicle_id, (vm.get(p.vehicle_id) ?? 0) + 1);

    if (p.trackit_account) {
      let accs = accountsByVehicle.get(p.vehicle_id);
      if (!accs) {
        accs = new Set();
        accountsByVehicle.set(p.vehicle_id, accs);
      }
      accs.add(p.trackit_account);
    }

    const t = new Date(p.recorded_at as string).getTime();
    if (Number.isFinite(t)) {
      const span = pingWindowByPlate.get(np);
      if (!span) pingWindowByPlate.set(np, { min: t, max: t });
      else {
        if (t < span.min) span.min = t;
        if (t > span.max) span.max = t;
      }
    }
  }
  const plateByVehicle = new Map<number, string>();
  for (const [vid, m] of plateTally) {
    let best: string | null = null;
    let bestN = -1;
    for (const [pl, n] of m) {
      if (n > bestN) {
        best = pl;
        bestN = n;
      }
    }
    if (best) plateByVehicle.set(vid, best);
  }
  const vehicleIdByPlate = new Map<string, number>();
  for (const [pl, m] of vehicleTallyByPlate) {
    let best: number | null = null;
    let bestN = -1;
    for (const [vid, n] of m) {
      if (n > bestN) {
        best = vid;
        bestN = n;
      }
    }
    if (best != null) vehicleIdByPlate.set(pl, best);
  }

  // dedupeStops merges the same physical visit when a vehicle is tracked by
  // more than one TRACKiT account (the query spans all accounts).
  const stops: DayStop[] = dedupeStops(
    stopsRes.data.map((s) => ({
      id: s.id,
      vehicleId: s.vehicle_id,
      plate: plateByVehicle.get(s.vehicle_id) ?? null,
      code: embeddedCode(s.location),
      arrivedAt: s.arrived_at,
      departedAt: s.departed_at,
      lat: s.centroid_lat,
      lng: s.centroid_lng,
    })),
  );

  // Plates known to our GPS feed (any day). Falls back to the day's ping
  // plates if the view query failed, so the feature degrades gracefully.
  const platesWithGps = new Set<string>();
  for (const r of allPlatesRes.data ?? []) {
    const np = normalizePlate(String(r.plate ?? ""));
    if (np) platesWithGps.add(np);
  }
  for (const pl of plateByVehicle.values()) platesWithGps.add(pl);

  // A sheet code that still names a merged-away location (0019, 0030) resolves
  // to its canonical code before matching. Degrades to no resolution (today's
  // behaviour) if the query failed, same stance as platesWithGps above.
  const activeCodes: string[] = [];
  const mergedCodes: MergedCodeEntry[] = [];
  // Same-site co-location groups (0034) — degrades to [] (today's behaviour)
  // if the query failed, same stance as activeCodes/mergedCodes above.
  const coLocatedGroups = locationsRes.error
    ? []
    : coLocatedGroupsFromLocations(locationsRes.data ?? []);
  // locations.code -> locations.type — see classifyKeptDuration (common.ts).
  // locations.code -> {lat,lng} — see detectImplausibleSpeed (common.ts).
  // Both degrade to an empty map (no stricter threshold / no speed check
  // applied, today's behaviour) if the query failed, same stance as the
  // others above.
  const codeTypes = new Map<string, string>();
  const codeCoords = new Map<string, { lat: number; lng: number }>();
  const locationsForMatch: LocationForMatch[] = [];
  if (!locationsRes.error) {
    const codeById = new Map<string, string>();
    for (const l of locationsRes.data ?? []) codeById.set(l.id, l.code);
    for (const l of locationsRes.data ?? []) {
      if (l.active) {
        activeCodes.push(l.code);
      } else if (l.merged_into_id) {
        const canonicalCode = codeById.get(l.merged_into_id);
        if (canonicalCode) mergedCodes.push({ code: l.code, canonicalCode });
      }
      if (l.type) codeTypes.set(l.code, l.type);
      if (l.latitude != null && l.longitude != null) {
        codeCoords.set(l.code, { lat: l.latitude, lng: l.longitude });
      }
      if (l.latitude != null && l.longitude != null && l.radius_meters != null) {
        locationsForMatch.push({
          id: l.id,
          code: l.code,
          latitude: l.latitude,
          longitude: l.longitude,
          radius_meters: l.radius_meters,
          active: l.active,
        });
      }
    }
  }

  // Matrícula do plano: the plan's MATRICULA column is the truck's GPS number;
  // fleet_gps_numbers (0047) translates it. A missing table (migration not
  // applied yet) just means no plan plates — never an error for the upload.
  const gpsByRota = plan ? planGpsByRota(plan) : new Map<string, string>();
  let planPlateByRota: Map<string, { plate: string; gps: string }> | undefined;
  const knownGps = new Set<string>();
  let gpsTableOk = false;
  if (gpsByRota.size > 0) {
    const { data, error } = await supabase
      .from("fleet_gps_numbers")
      .select("gps_number, plate")
      .in("gps_number", [...new Set(gpsByRota.values())]);
    if (!error) {
      gpsTableOk = true;
      const plateOf = new Map<string, string>();
      for (const r of data ?? []) {
        knownGps.add(r.gps_number);
        plateOf.set(r.gps_number, normalizePlate(r.plate));
      }
      planPlateByRota = new Map();
      for (const [rota, gps] of gpsByRota) {
        const plate = plateOf.get(gps);
        if (plate) planPlateByRota.set(rota, { plate, gps });
      }
    }
  }

  // Pass 1: exactly today's matching, no I/O. If nothing is eligible for the
  // TRACKiT fallback (the common case), this is the final result — zero extra
  // cost. `stops` here is passed fresh each call and never mutated by
  // runMatch (it copies + resets `.assigned` internally), so pass 1 and pass
  // 2 are independently deterministic given the same inputs.
  const matchArgs = {
    day,
    records,
    rawRecords: recordsRaw,
    header,
    cols,
    stops,
    platesWithGps,
    pingWindowByPlate,
    activeCodes,
    mergedCodes,
    coLocatedGroups,
    codeTypes,
    codeCoords,
    plan,
    planPlateByRota,
    warehouse,
    storeChanges,
  };
  const tPass1 = Date.now();
  let matched = runMatch(matchArgs);
  const tPass1End = Date.now();
  let tFallback = 0;
  let tPass2 = 0;
  let trackitDiagnostics: (TrackitFallbackDiagnostics & { resolved: number }) | null = null;

  if (matched.pendingTrackitPlates.length > 0) {
    const realStopsByVehicle = new Map<number, DayStop[]>();
    for (const s of stops) {
      const arr = realStopsByVehicle.get(s.vehicleId) ?? [];
      arr.push(s);
      realStopsByVehicle.set(s.vehicleId, arr);
    }

    const { trackitStopsByPlate, diagnostics } = await resolveTrackitFallback({
      pendingPlates: matched.pendingTrackitPlates,
      vehicleIdByPlate,
      accountsByVehicle,
      realStopsByVehicle,
      locations: locationsForMatch,
      dateBegin: formatTrackitDate(loMs),
      dateEnd: formatTrackitDate(hiMs),
      fnStart,
      maxDurationMs: maxDuration * 1000,
    });

    tFallback = Date.now();
    matched = runMatch({ ...matchArgs, trackitStopsByPlate });
    tPass2 = Date.now();
    trackitDiagnostics = { ...diagnostics, resolved: matched.summary.trackitFallback };
  }

  const { rows, header: outHeader, summary } = matched;

  // Learn «nº GPS -> matrícula» for plan numbers the table didn't know, when
  // the GPS confirms the route's truck. Never overwrites an existing row.
  let gpsLearned: { gps_number: string; plate: string }[] = [];
  if (gpsTableOk) {
    const pairs = learnGpsPairs(gpsByRota, matched.routePlates, knownGps);
    if (pairs.length > 0) {
      const now = new Date().toISOString();
      const { error } = await supabase.from("fleet_gps_numbers").upsert(
        pairs.map((p) => ({ gps_number: p.gps_number, plate: dashPlate(p.plate), source: "aprendido", updated_at: now })),
        { onConflict: "gps_number", ignoreDuplicates: true },
      );
      if (!error) gpsLearned = pairs.map((p) => ({ ...p, plate: dashPlate(p.plate) }));
    }
  }

  // Keep the transporter's original sheet name when it's a valid one (it
  // usually encodes the day, "route-806-YYYYMMDD…") — Excel rejects names over
  // 31 chars or with []:*?/\, and needs something non-empty.
  const outSheetName =
    sheetName && sheetName.length <= 31 && !/[[\]:*?/\\]/.test(sheetName)
      ? sheetName
      : "Azambuja";
  // PROTOTYPE: output written with exceljs — conditional formatting (amber on
  // missing times, red on suggestions / "sem cobertura GPS") + the "OK"
  // dropdown. Input parsing above stays on SheetJS.
  const tExcelStart = Date.now();
  const fileBase64 = await buildSheetWorkbook({
    rows,
    header: outHeader,
    plateColName: cols.plateCol,
    chegadaColName: cols.chegadaCol,
    saidaColName: cols.saidaCol,
    sheetName: outSheetName,
  });
  const tExcelEnd = Date.now();

  return NextResponse.json({
    filename: `azambuja-${day}-conferido.xlsx`,
    fileBase64,
    day,
    summary: {
      ...summary,
      dayStops: stops.length,
      ...(plan
        ? {
            planGps: {
              routes: gpsByRota.size,
              translated: planPlateByRota?.size ?? 0,
              tableMissing: gpsByRota.size > 0 && !gpsTableOk,
              learned: gpsLearned,
            },
          }
        : {}),
    },
    ...(trackitDiagnostics ? { trackitFallback: trackitDiagnostics } : {}),
    ...(relatorioInfo ? { relatorio: relatorioInfo } : {}),
    // Tempo de cada fase do pedido — para afinar ROUTE_SAFETY_MARGIN_MS
    // (trackit-fallback.ts) com números reais: a margem tem de cobrir pass2 + excel.
    timingsMs: {
      preFallback: tPass1 - fnStart,
      pass1: tPass1End - tPass1,
      fallback: tFallback ? tFallback - tPass1End : 0,
      pass2: tPass2 ? tPass2 - tFallback : 0,
      excel: tExcelEnd - tExcelStart,
      total: tExcelEnd - fnStart,
    },
  });
}
