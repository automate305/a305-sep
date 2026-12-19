-- Persist the exact rendered outbound body and inbound reply text.
-- Additive only: no rows are rewritten or backfilled. Past send_log rows
-- keep body null; the dashboard reconstructs those at read time from the
-- linked template and contact merge fields. Apply this in the Supabase SQL
-- editor before expecting stored bodies. Safe to run more than once.

alter table public.send_log add column if not exists body text;
alter table public.inbound_events add column if not exists body text;
