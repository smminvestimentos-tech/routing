import "server-only";

// Dashboard reads that can pass 1000 rows. PostgREST answers at most
// `db-max-rows` (1000) per request, whatever `.limit()` says — so
// `.limit(2000)` on v_route_estimates was silently returning only the 1000
// busiest of 3940 routes (11-12-2026). These page through everything with
// fetchAllRows; each needs a stable order (ties broken by a unique key) so the
// pages don't overlap or skip rows. Pages are asked in parallel without a
// count (fetchAllRowsParallel): on these views a count is one more full
// evaluation, run before the pages.
//
// Shared by the section pages and the hub's «Exportar tudo» so both always
// show the same rows.

import type { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRowsParallel as fetchAllRows } from "@/lib/supabase/paginate";

type Db = ReturnType<typeof createAdminClient>;

// Guard against a runaway date range; far above any real week of data.
const RANGE_CAP = 50_000;

export const ROUTE_COLUMNS =
  "origin_location_id, destination_location_id, origin_code, origin_name, destination_code, destination_name, trip_count, avg_travel_minutes, origin_load_minutes, destination_load_minutes";

export function fetchRouteEstimates<T>(supabase: Db) {
  return fetchAllRows<T>((from, to) =>
    supabase
      .from("v_route_estimates")
      .select(ROUTE_COLUMNS)
      .order("trip_count", { ascending: false })
      .order("origin_location_id", { ascending: true })
      .order("destination_location_id", { ascending: true })
      .range(from, to)
      .overrideTypes<T[], { merge: false }>(),
  );
}

export const TRIP_COLUMNS =
  "vehicle_id, vehicle_plate, origin_name, destination_name, origin_code, destination_code, departed_at, arrived_at, travel_seconds, leg_km, destination_duration_minutes";

// Trips between known locations (both ends matched), arrived in [fromISO, toISO).
export function fetchTrips<T>(supabase: Db, fromISO: string, toISO: string) {
  return fetchAllRows<T>(
    (from, to) =>
      supabase
        .from("v_recent_trips")
        .select(TRIP_COLUMNS)
        .not("origin_location_id", "is", null)
        .not("destination_location_id", "is", null)
        .gte("arrived_at", fromISO)
        .lt("arrived_at", toISO)
        .order("arrived_at", { ascending: false })
        .order("vehicle_id", { ascending: true })
        .range(from, to)
        .overrideTypes<T[], { merge: false }>(),
    { hardCap: RANGE_CAP },
  );
}

// Closed stops arrived in [fromISO, toISO), with their matched location.
export function fetchClosedStops(supabase: Db, fromISO: string, toISO: string) {
  return fetchAllRows<unknown>(
    (from, to) =>
      supabase
        .from("stops")
        .select(
          "id, vehicle_id, arrived_at, departed_at, duration_minutes, ping_count, stop_kind, location:locations(code, name, type)",
        )
        .eq("status", "closed")
        .gte("arrived_at", fromISO)
        .lt("arrived_at", toISO)
        .order("arrived_at", { ascending: false })
        .order("id", { ascending: true })
        .range(from, to),
    { hardCap: RANGE_CAP },
  );
}

export const DWELL_COLUMNS =
  "location_id, location_code, location_name, location_type, stop_kind, stop_count, avg_duration_minutes, median_duration_minutes, min_duration_minutes, max_duration_minutes";

export function fetchDwellStats<T>(supabase: Db) {
  return fetchAllRows<T>((from, to) =>
    supabase
      .from("v_location_dwell_stats")
      .select(DWELL_COLUMNS)
      .order("stop_count", { ascending: false })
      .order("location_id", { ascending: true })
      .order("stop_kind", { ascending: true })
      .range(from, to)
      .overrideTypes<T[], { merge: false }>(),
  );
}
