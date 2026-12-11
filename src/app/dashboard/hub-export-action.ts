"use server";

// Data for the hub's «Exportar tudo» (one workbook, one sheet per section, at
// today's range). Used to be fetched by /dashboard/page.tsx on EVERY open —
// 8 queries, incl. the heavy views — only so the button had it ready. Now the
// hub renders instantly and this runs only when the button is clicked.

import { createAdminClient } from "@/lib/supabase/admin";
import type { Trip } from "./trajetos/trajetos-client";
import type { MatrixRow } from "./matriz/matriz-client";
import type { DwellStatRow } from "./paragens/paragens-client";
import type { RouteEstimateRow } from "./rotas/rotas-client";
import {
  todayInLisbon,
  addDaysYmd,
  lisbonDayStartISO,
  flattenStops,
  MAX_PLAUSIBLE_TRAVEL_SECONDS,
  type StopRow,
} from "./_server";
import { DEFAULT_MARGIN_PERCENT } from "@/lib/margins";
import {
  fetchTrips,
  fetchClosedStops,
  fetchDwellStats,
  fetchRouteEstimates,
} from "./_queries";

export type HubExportData = {
  trips: Trip[];
  matrix: MatrixRow[];
  stops: StopRow[];
  dwellStats: DwellStatRow[];
  routes: RouteEstimateRow[];
  routeOverrides: Record<string, number>;
  defaultMargin: number;
  anyError: string | null;
};

export async function loadHubExportData(): Promise<HubExportData> {
  const supabase = createAdminClient();
  const today = todayInLisbon();
  const fromISO = lisbonDayStartISO(today);
  const toISO = lisbonDayStartISO(addDaysYmd(today, 1));

  const [
    tripsRes,
    matrixRes,
    stopsRes,
    dwellRes,
    routesRes,
    marginsRes,
    settingsRes,
    platesRes,
  ] = await Promise.all([
    fetchTrips<Trip>(supabase, fromISO, toISO),
    supabase
      .from("v_location_pair_matrix")
      .select(
        "source, origin_name, destination_name, origin_code, destination_code, trip_count, avg_duration_seconds, median_duration_seconds, avg_distance_km",
      )
      .order("trip_count", { ascending: false })
      .limit(500),
    fetchClosedStops(supabase, fromISO, toISO),
    fetchDwellStats<DwellStatRow>(supabase),
    fetchRouteEstimates<RouteEstimateRow>(supabase),
    supabase
      .from("route_margins")
      .select("origin_location_id, destination_location_id, margin_percent"),
    supabase
      .from("dashboard_settings")
      .select("default_margin_percent")
      .eq("id", true)
      .maybeSingle(),
    supabase.from("latest_vehicle_plate").select("vehicle_id, plate"),
  ]);

  const plateByVehicle: Record<number, string | null> = {};
  for (const p of platesRes.data ?? []) plateByVehicle[p.vehicle_id] = p.plate;

  const routeOverrides: Record<string, number> = {};
  for (const m of marginsRes.data ?? []) {
    routeOverrides[`${m.origin_location_id}|${m.destination_location_id}`] =
      Number(m.margin_percent);
  }

  // Same sanity cut as /dashboard/trajetos so the export matches the page.
  const trips = tripsRes.data.filter(
    (t) =>
      t.travel_seconds == null ||
      t.travel_seconds <= MAX_PLAUSIBLE_TRAVEL_SECONDS,
  );

  return {
    trips,
    matrix: (matrixRes.data ?? []) as MatrixRow[],
    stops: flattenStops(stopsRes.data, plateByVehicle),
    dwellStats: dwellRes.data,
    routes: routesRes.data,
    routeOverrides,
    defaultMargin:
      settingsRes.data?.default_margin_percent != null
        ? Number(settingsRes.data.default_margin_percent)
        : DEFAULT_MARGIN_PERCENT,
    anyError:
      tripsRes.error ??
      matrixRes.error?.message ??
      stopsRes.error ??
      dwellRes.error ??
      routesRes.error ??
      null,
  };
}
