-- Aesthetic campaign claims and answers.
-- Service role only. RLS on, with no policies for anon or authenticated.
-- The knowledge pack stays in these tables. Do not copy pack contents into git.
-- Safe to run more than once. Does not change sending, sequences, or templates.

create table if not exists public.claims_knowledge_packs (
  campaign text primary key,
  version text not null,
  pack jsonb not null,
  imported_at timestamptz not null default now(),
  imported_by text not null,
  constraint claims_knowledge_packs_campaign check (campaign = 'aesthetic')
);

create table if not exists public.claims_items (
  id text primary key,
  campaign text not null default 'aesthetic',
  kind text not null,
  origin text not null,
  status text not null default 'pending_cam_approval',
  payload jsonb not null,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  constraint claims_items_campaign check (campaign = 'aesthetic'),
  constraint claims_items_kind check (kind in ('claim', 'answer')),
  constraint claims_items_origin check (origin in ('imported', 'asked')),
  constraint claims_items_status check (status in ('pending_cam_approval', 'approved', 'rejected')),
  constraint claims_items_review check (
    (status = 'pending_cam_approval' and reviewed_by is null and reviewed_at is null)
    or (status in ('approved', 'rejected') and reviewed_by is not null and reviewed_at is not null)
  )
);

create index if not exists claims_items_campaign_kind_idx
  on public.claims_items (campaign, kind, created_at desc);

alter table public.claims_knowledge_packs enable row level security;
alter table public.claims_items enable row level security;

revoke all on table public.claims_knowledge_packs from public, anon, authenticated;
revoke all on table public.claims_items from public, anon, authenticated;
grant select, insert, update, delete on table public.claims_knowledge_packs to service_role;
grant select, insert, update, delete on table public.claims_items to service_role;
