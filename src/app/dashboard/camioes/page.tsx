import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { CamioesClient, type FleetTruck } from "./camioes-client";
import { GpsSection, type GpsRow } from "./gps-section";

// Internal tool, no auth yet (same as the rest of /dashboard). Master data —
// always render fresh so edits show up immediately after router.refresh().
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Camiões — Dashboard",
};

const COLUMNS = "id, truck_number, plate, updated_at";

export default async function CamioesPage() {
  const supabase = createAdminClient();

  const [{ data, error }, gps] = await Promise.all([
    supabase
      .from("fleet_trucks")
      .select(COLUMNS)
      .order("truck_number", { ascending: true }),
    supabase
      .from("fleet_gps_numbers")
      .select("gps_number, plate, source, updated_at")
      .limit(1000),
  ]);

  return (
    <CamioesClient
      trucks={(data ?? []) as FleetTruck[]}
      loadError={error?.message ?? null}
    >
      <GpsSection
        rows={(gps.data ?? []) as GpsRow[]}
        loadError={gps.error?.message ?? null}
      />
    </CamioesClient>
  );
}
