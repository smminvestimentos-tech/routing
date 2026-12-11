-- latest_vehicle_plate was a DISTINCT ON over the WHOLE vehicle_pings table
-- (0011): every read sorted/scanned millions of pings to return ~200 rows.
-- Measured 2026-12-11 from the app: 26 s cold, 2.7 s warm — and v_recent_trips
-- joins it, so /dashboard and /dashboard/trajetos paid it on every open.
--
-- Same columns, same result, now a loose index scan:
--   1. walk the distinct (trackit_account, vehicle_id) pairs by jumping
--      through vehicle_pings_account_vehicle_recorded_idx (one index probe
--      per vehicle, recursive CTE);
--   2. per vehicle, the newest ping with a plate (backward index scan, LIMIT 1).
-- ~2 probes per vehicle instead of a full scan.
--
-- CREATE OR REPLACE keeps the column list (trackit_account, vehicle_id,
-- plate), so v_recent_trips and grants are untouched. security_invoker is
-- restated because reloptions are reset by a replace without WITH.

create or replace view latest_vehicle_plate
with (security_invoker = on) as
with recursive veh as (
  (
    select vp.trackit_account, vp.vehicle_id
    from vehicle_pings vp
    order by vp.trackit_account, vp.vehicle_id
    limit 1
  )
  union all
  select nxt.trackit_account, nxt.vehicle_id
  from veh
  cross join lateral (
    select vp.trackit_account, vp.vehicle_id
    from vehicle_pings vp
    where (vp.trackit_account, vp.vehicle_id) > (veh.trackit_account, veh.vehicle_id)
    order by vp.trackit_account, vp.vehicle_id
    limit 1
  ) nxt
)
select veh.trackit_account, veh.vehicle_id, lp.plate
from veh
cross join lateral (
  select vp.plate
  from vehicle_pings vp
  where vp.trackit_account = veh.trackit_account
    and vp.vehicle_id = veh.vehicle_id
    and vp.plate is not null
  order by vp.recorded_at desc
  limit 1
) lp;

-- VERIFY (should be well under 100 ms and return the same ~211 rows):
--   explain (analyze, buffers) select * from latest_vehicle_plate;
