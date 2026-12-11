// Matrícula do plano de cargas — pure helpers, no DB.
//
// The plan's MATRICULA column carries the truck's GPS number (only on each
// route's first line). fleet_gps_numbers (0047) turns it into a plate; the
// matcher then uses it as a second source for the route's plate (match.ts,
// «Matrícula do plano de cargas»). Numbers the table doesn't know yet are
// suggested from days where the GPS confirms who did the route — never saved
// on their own (trucks get swapped); the admin confirms each one.

import { normalizeGpsNumber } from "@/lib/fleet/gps-numbers";
import type { PlanLine } from "@/lib/azambuja-sheet/plano";

/** ROTA -> GPS number from the plan (the first line of the route that has one) */
export function planGpsByRota(plan: readonly PlanLine[]): Map<string, string> {
  const out = new Map<string, string>();
  const sorted = [...plan].sort((a, b) => (a.rota === b.rota ? a.seq - b.seq : 0));
  for (const l of sorted) {
    if (out.has(l.rota)) continue;
    const n = normalizeGpsNumber(l.frota);
    if (n) out.set(l.rota, n);
  }
  return out;
}

/**
 * «nº GPS -> matrícula» pairs to suggest: a plan number the table doesn't
 * know, on a route whose final plate stopped at at least half of the route's
 * stores (GPS proof). A number seen with two different confirmed plates the
 * same day is skipped (ambiguous). `plate` is returned normalised (no hyphens).
 */
export function learnGpsPairs(
  gpsByRota: ReadonlyMap<string, string>,
  routePlates: ReadonlyMap<string, { plate: string | null; hits: number; of: number }>,
  known: ReadonlySet<string>,
): { gps_number: string; plate: string }[] {
  const seen = new Map<string, Set<string>>();
  for (const [rota, gps] of gpsByRota) {
    if (known.has(gps)) continue;
    const rp = routePlates.get(rota);
    if (!rp?.plate || rp.of === 0 || rp.hits < Math.max(1, Math.ceil(rp.of / 2))) continue;
    (seen.get(gps) ?? seen.set(gps, new Set()).get(gps)!).add(rp.plate);
  }
  const out: { gps_number: string; plate: string }[] = [];
  for (const [gps_number, plates] of seen) {
    if (plates.size === 1) out.push({ gps_number, plate: [...plates][0] });
  }
  return out;
}
