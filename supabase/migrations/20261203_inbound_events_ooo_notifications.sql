-- Inbound reply log, out-of-office pause columns, and bell read state.
-- Additive only: no rows are dropped, rewritten or backfilled.
-- Safe to run more than once. Apply this before (or together with) the
-- deploy that ships the bell and the out-of-office pause.

-- 1. Out-of-office pause on an enrollment. status becomes 'paused' (already
--    an allowed value, and todays_queue only lists 'active'), pause_reason
--    is 'ooo', and resume_on is the America/New_York date the daily send
--    puts it back to 'active'. current_step is never changed by a pause.
alter table public.enrollments add column if not exists pause_reason text;
alter table public.enrollments add column if not exists paused_at timestamptz;
alter table public.enrollments add column if not exists resume_on date;

create index if not exists enrollments_ooo_resume_idx
  on public.enrollments (resume_on)
  where status = 'paused' and pause_reason = 'ooo';

-- 2. One row per inbound message the reply check classified. Replies were
--    never stored before, so this is not a copy of another table. The
--    unique message_key (the Message-ID) keeps a message inside the
--    14-day lookback from being acted on twice.
create table if not exists public.inbound_events (
  id          uuid primary key default gen_random_uuid(),
  message_key text not null unique,
  kind        text not null check (kind in ('human_reply', 'auto_reply', 'bounce_hard', 'bounce_soft', 'review')),
  mailbox     text,
  from_email  text,
  contact_id  uuid references public.contacts(id) on delete set null,
  received_at timestamptz not null default now(),
  subject     text,
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists inbound_events_received_at_idx
  on public.inbound_events (received_at desc);
create index if not exists inbound_events_contact_id_idx
  on public.inbound_events (contact_id);

-- 3. Bell read state. A notification is derived from inbound_events,
--    send_log or outbox_run_log; this only remembers which keys were read.
create table if not exists public.notification_reads (
  item_key text primary key,
  read_at  timestamptz not null default now()
);

-- Same lockdown as the other Outbox tables: server-side service role only.
alter table public.inbound_events enable row level security;
alter table public.notification_reads enable row level security;

revoke all on table public.inbound_events, public.notification_reads from anon, authenticated;
grant select, insert, update, delete on table public.inbound_events, public.notification_reads to service_role;
