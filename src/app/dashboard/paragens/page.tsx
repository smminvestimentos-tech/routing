import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { ParagensClient, type DwellStatRow } from "./paragens-client";
import {
  todayInLisbon,
  resolveRange,
  addDaysYmd,
  lisbonDayStartISO,
  flattenStops,
} from "../_server";
import { fetchClosedStops, fetchDwellStats } from "../_queries";

// Internal tool, no auth yet. Operational data — always render fresh.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Paragens — Dashboard",
};

export default async function ParagensPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const today = todayInLisbon();
  const { fromYmd, toYmd } = resolveRange(sp, today);

  const supabase = createAdminClient();

  const [stopsRes, dwellRes, platesRes] = await Promise.all([
    // Closed stops in the date window, with their matched location (null when
    // the stop didn't match a known location).
    // Closed stops in the date window, with their matched location (null when
    // the stop didn't match a known location). Every row (see _queries.ts).
    fetchClosedStops(
      supabase,
      lisbonDayStartISO(fromYmd),
      lisbonDayStartISO(addDaysYmd(toYmd, 1)),
    ),
    // Dwell stats per location + classification — all closed stops, no date
    // filter (like the trip matrix).
    fetchDwellStats<DwellStatRow>(supabase),
    supabase.from("latest_vehicle_plate").select("vehicle_id, plate"),
  ]);

  const plateByVehicle: Record<number, string | null> = {};
  for (const p of platesRes.data ?? []) plateByVehicle[p.vehicle_id] = p.plate;

  return (
    <ParagensClient
      stops={flattenStops(stopsRes.data, plateByVehicle)}
      stopsError={stopsRes.error}
      dwellStats={dwellRes.data}
      dwellStatsError={dwellRes.error}
      filterFrom={fromYmd}
      filterTo={toYmd}
      today={today}
    />
  );
}
