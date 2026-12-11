import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { RotasClient, type RouteEstimateRow } from "./rotas-client";
import { DEFAULT_MARGIN_PERCENT } from "@/lib/margins";
import { fetchRouteEstimates } from "../_queries";

// Internal tool, no auth yet. Operational data — always render fresh.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Rotas — Dashboard",
};

export default async function RotasPage() {
  const supabase = createAdminClient();

  const [routesRes, marginsRes, settingsRes] = await Promise.all([
    // every route, not just the first 1000 (see _queries.ts)
    fetchRouteEstimates<RouteEstimateRow>(supabase),
    supabase
      .from("route_margins")
      .select("origin_location_id, destination_location_id, margin_percent"),
    supabase
      .from("dashboard_settings")
      .select("default_margin_percent")
      .eq("id", true)
      .maybeSingle(),
  ]);

  const initialOverrides: Record<string, number> = {};
  for (const m of marginsRes.data ?? []) {
    initialOverrides[`${m.origin_location_id}|${m.destination_location_id}`] =
      Number(m.margin_percent);
  }

  return (
    <RotasClient
      routes={routesRes.data}
      routesError={routesRes.error}
      initialOverrides={initialOverrides}
      initialDefaultMargin={
        settingsRes.data?.default_margin_percent != null
          ? Number(settingsRes.data.default_margin_percent)
          : DEFAULT_MARGIN_PERCENT
      }
    />
  );
}
