import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { TrajetosClient, type Trip } from "./trajetos-client";
import {
  todayInLisbon,
  resolveRange,
  addDaysYmd,
  lisbonDayStartISO,
  MAX_PLAUSIBLE_TRAVEL_SECONDS,
  MAX_PLAUSIBLE_TRAVEL_HOURS,
} from "../_server";
import { fetchTrips } from "../_queries";

// Internal tool, no auth yet. Operational data — always render fresh.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Trajetos recentes — Dashboard",
};

export default async function TrajetosPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const today = todayInLisbon();
  const { fromYmd, toYmd } = resolveRange(sp, today);

  const supabase = createAdminClient();

  // Trips between known locations only, arrived in [start of `from` day,
  // start of the day after `to`). Every row, paged past PostgREST's 1000.
  const tripsRes = await fetchTrips<Trip>(
    supabase,
    lisbonDayStartISO(fromYmd),
    lisbonDayStartISO(addDaysYmd(toYmd, 1)),
  );

  // Drop implausibly long trips but keep a count so the page can note it.
  const allTrips = tripsRes.data;
  const trips = allTrips.filter(
    (t) =>
      t.travel_seconds == null ||
      t.travel_seconds <= MAX_PLAUSIBLE_TRAVEL_SECONDS,
  );

  return (
    <TrajetosClient
      trips={trips}
      tripsError={tripsRes.error}
      implausibleExcluded={allTrips.length - trips.length}
      implausibleThresholdHours={MAX_PLAUSIBLE_TRAVEL_HOURS}
      filterFrom={fromYmd}
      filterTo={toYmd}
      today={today}
    />
  );
}
