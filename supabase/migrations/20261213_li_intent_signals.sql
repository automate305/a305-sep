-- LinkedIn intent signals (schema li).
-- Service role only. RLS on, with no policies for anon or authenticated.
-- Employee thresholds are columns, left null in the seed. Do not treat a
-- missing number as a match or a miss.
-- Safe to run more than once.

create schema if not exists li;

revoke all on schema li from public;
grant usage on schema li to service_role;

create table if not exists li.icps (
  id uuid primary key default gen_random_uuid(),
  client_slug text not null,
  name text not null,
  summary text not null,
  priority integer not null default 100,
  active boolean not null default true,
  titles text[] not null default '{}',
  title_keywords text[] not null default '{}',
  company_types text[] not null default '{}',
  industries text[] not null default '{}',
  geos text[] not null default '{}',
  keywords text[] not null default '{}',
  employee_min integer,
  employee_max integer,
  score_min integer,
  outbox_sequence text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint icps_client_name unique (client_slug, name),
  constraint icps_employee_range check (
    employee_min is null or employee_max is null or employee_min <= employee_max
  ),
  constraint icps_score_min check (score_min is null or (score_min >= 0 and score_min <= 100))
);

create table if not exists li.signal_sources (
  id uuid primary key default gen_random_uuid(),
  icp_id uuid not null references li.icps (id) on delete cascade,
  provider text not null,
  kind text not null,
  enabled boolean not null default true,
  config jsonb not null default '{}'::jsonb,
  last_run_at timestamptz,
  last_status text,
  last_error text,
  created_at timestamptz not null default now(),
  constraint signal_sources_provider check (provider in ('apify', 'getleads', 'snapshot')),
  constraint signal_sources_kind check (kind in ('hiring', 'funding', 'job_change', 'post_engagement')),
  constraint signal_sources_identity unique (icp_id, provider, kind)
);

create index if not exists signal_sources_icp_idx on li.signal_sources (icp_id);

create table if not exists li.signals (
  id uuid primary key default gen_random_uuid(),
  source_id uuid references li.signal_sources (id) on delete set null,
  icp_id uuid not null references li.icps (id) on delete cascade,
  provider text not null,
  kind text not null,
  external_id text not null,
  title text,
  company_name text,
  company_linkedin_url text,
  person_name text,
  first_name text,
  last_name text,
  linkedin_url text,
  email text,
  geo text,
  employee_count integer,
  occurred_at timestamptz,
  payload jsonb not null default '{}'::jsonb,
  ingested_at timestamptz not null default now(),
  constraint signals_identity unique (provider, kind, external_id)
);

create index if not exists signals_icp_ingested_idx on li.signals (icp_id, ingested_at desc);
create index if not exists signals_source_idx on li.signals (source_id);

create table if not exists li.profile_snapshots (
  id uuid primary key default gen_random_uuid(),
  linkedin_url text not null,
  title text,
  company_name text,
  payload jsonb not null default '{}'::jsonb,
  captured_at timestamptz not null default now()
);

create index if not exists profile_snapshots_url_idx
  on li.profile_snapshots (linkedin_url, captured_at desc);

create table if not exists li.prospects (
  id uuid primary key default gen_random_uuid(),
  icp_id uuid not null references li.icps (id) on delete cascade,
  source_signal_id uuid references li.signals (id) on delete set null,
  identity_key text not null,
  linkedin_url text,
  email text,
  full_name text,
  first_name text,
  last_name text,
  title text,
  company_name text,
  company_linkedin_url text,
  geo text,
  employee_count integer,
  score integer,
  score_reason text,
  status text not null default 'new',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint prospects_identity unique (icp_id, identity_key),
  constraint prospects_status check (
    status in ('new', 'scored', 'drafted', 'rejected', 'approved', 'handed_off', 'sent')
  ),
  constraint prospects_score check (score is null or (score >= 0 and score <= 100))
);

create index if not exists prospects_icp_status_idx on li.prospects (icp_id, status);
create index if not exists prospects_signal_idx on li.prospects (source_signal_id);

create table if not exists li.messages (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null references li.prospects (id) on delete cascade,
  channel text not null,
  subject text,
  body text not null,
  status text not null default 'draft',
  approved_by text,
  approved_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint messages_channel check (channel in ('linkedin_invite', 'linkedin_dm', 'email')),
  constraint messages_status check (status in ('draft', 'approved', 'rejected', 'sent'))
);

create index if not exists messages_prospect_idx on li.messages (prospect_id);
create index if not exists messages_open_review_idx
  on li.messages (created_at desc)
  where status in ('draft', 'approved');

create table if not exists li.events (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid references li.prospects (id) on delete set null,
  message_id uuid references li.messages (id) on delete set null,
  kind text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists events_created_idx on li.events (created_at desc);
create index if not exists events_prospect_idx on li.events (prospect_id);

create or replace function li.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function li.touch_updated_at() from public, anon, authenticated;

drop trigger if exists icps_touch on li.icps;
create trigger icps_touch before update on li.icps
for each row execute function li.touch_updated_at();

drop trigger if exists prospects_touch on li.prospects;
create trigger prospects_touch before update on li.prospects
for each row execute function li.touch_updated_at();

drop trigger if exists messages_touch on li.messages;
create trigger messages_touch before update on li.messages
for each row execute function li.touch_updated_at();

alter table li.icps enable row level security;
alter table li.signal_sources enable row level security;
alter table li.signals enable row level security;
alter table li.profile_snapshots enable row level security;
alter table li.prospects enable row level security;
alter table li.messages enable row level security;
alter table li.events enable row level security;

revoke all on all tables in schema li from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema li to service_role;

insert into li.icps (
  id, client_slug, name, summary, priority, active,
  titles, title_keywords, company_types, industries, geos, keywords,
  employee_min, employee_max, score_min, notes
) values
(
  '11111111-1111-4111-8111-111111111111',
  'exec_justcall',
  'Exec and JustCall',
  'HR leaders who are executives or C-suite decision makers, including CHRO, VP People, and Head of HR. Largely SaaS companies. Start with smaller to mid-size companies. Mid-market and enterprise come later.',
  1,
  true,
  array['CHRO','Chief People Officer','Chief Human Resources Officer','VP People','VP of People','Head of HR','Head of People','SVP People'],
  array['people','human resources','hr','chro','talent'],
  array['saas'],
  array[]::text[],
  array[]::text[],
  array['HR leadership','people team','CHRO','employee experience'],
  null,
  null,
  null,
  'Primary ICP. Employee minimum and maximum stay empty until you set them. A missing employee count is not a match and not a miss.'
),
(
  '22222222-2222-4222-8222-222222222222',
  'runeven',
  'RunEven',
  'Mid-market and SMB companies. Established marketing and SEO firms are a strong fit. RunEven is an outbound agency.',
  2,
  true,
  array['Founder','Owner','CEO','Managing Director','Managing Partner'],
  array['founder','owner','seo','marketing'],
  array['marketing','seo'],
  array[]::text[],
  array[]::text[],
  array['SEO agency','marketing agency'],
  null,
  null,
  null,
  'Size band is described in the summary. Employee minimum and maximum stay empty until you set them.'
),
(
  '33333333-3333-4333-8333-333333333333',
  'automate305',
  'Automate305',
  'Home services companies such as roofing, HVAC, electrical, plumbing, and mold restoration, in Miami and South Florida.',
  3,
  true,
  array['Owner','Founder','President','General Manager'],
  array['owner','founder'],
  array['roofing','hvac','electrical','plumbing','mold restoration'],
  array[]::text[],
  array['Miami','South Florida'],
  array['roofing','HVAC','electrician','plumber','mold restoration'],
  null,
  null,
  null,
  'Geography is Miami and South Florida. Employee minimum and maximum stay empty until you set them.'
)
on conflict (client_slug, name) do nothing;

insert into li.signal_sources (icp_id, provider, kind, enabled, config) values
(
  '11111111-1111-4111-8111-111111111111',
  'getleads', 'hiring', true,
  '{"max_items":8,"job_functions":["Human Resources"]}'::jsonb
),
(
  '11111111-1111-4111-8111-111111111111',
  'getleads', 'funding', true,
  '{"max_items":10,"region":"US"}'::jsonb
),
(
  '11111111-1111-4111-8111-111111111111',
  'apify', 'post_engagement', true,
  '{"max_posts":3,"max_reactions":5,"max_comments":5,"posted_limit":"week"}'::jsonb
),
(
  '11111111-1111-4111-8111-111111111111',
  'apify', 'job_change', true,
  '{"max_items":8}'::jsonb
),
(
  '11111111-1111-4111-8111-111111111111',
  'apify', 'hiring', false,
  '{"max_items":5}'::jsonb
),
(
  '22222222-2222-4222-8222-222222222222',
  'getleads', 'hiring', true,
  '{"max_items":8,"job_functions":["Marketing"]}'::jsonb
),
(
  '22222222-2222-4222-8222-222222222222',
  'getleads', 'funding', true,
  '{"max_items":10,"region":"US"}'::jsonb
),
(
  '22222222-2222-4222-8222-222222222222',
  'apify', 'post_engagement', true,
  '{"max_posts":3,"max_reactions":5,"max_comments":5,"posted_limit":"week"}'::jsonb
),
(
  '22222222-2222-4222-8222-222222222222',
  'apify', 'job_change', true,
  '{"max_items":8}'::jsonb
),
(
  '33333333-3333-4333-8333-333333333333',
  'getleads', 'hiring', true,
  '{"max_items":12,"title_keyword_groups":[["HVAC"],["roofing"],["electrician"],["plumber"],["mold"]]}'::jsonb
),
(
  '33333333-3333-4333-8333-333333333333',
  'getleads', 'funding', false,
  '{"max_items":5,"region":"US"}'::jsonb
),
(
  '33333333-3333-4333-8333-333333333333',
  'apify', 'post_engagement', true,
  '{"max_posts":3,"max_reactions":5,"max_comments":5,"posted_limit":"week"}'::jsonb
),
(
  '33333333-3333-4333-8333-333333333333',
  'apify', 'job_change', true,
  '{"max_items":8}'::jsonb
)
on conflict (icp_id, provider, kind) do nothing;

-- Append li to PostgREST exposed schemas only when that setting already
-- exists, and never replace public, sep, or tracker.
do $$
declare
  cfg text;
  schemas text[];
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    raise notice 'Add schema li in Supabase Data API exposed schemas. Keep public, sep, and tracker.';
    return;
  end if;

  select regexp_replace(item, '^pgrst\.db_schemas=', '')
    into cfg
  from pg_roles
  cross join lateral unnest(coalesce(rolconfig, array[]::text[])) as item
  where rolname = 'authenticator'
    and item like 'pgrst.db_schemas=%'
  limit 1;

  if cfg is null or btrim(cfg) = '' then
    raise notice 'Add schema li in Supabase Data API exposed schemas. Keep public, sep, and tracker.';
    return;
  end if;

  schemas := array(
    select btrim(value)
    from unnest(string_to_array(cfg, ',')) as value
    where btrim(value) <> ''
  );

  if not ('li' = any (schemas)) then
    schemas := schemas || array['li'];
    execute format(
      'alter role authenticator set pgrst.db_schemas = %L',
      array_to_string(schemas, ', ')
    );
    notify pgrst, 'reload config';
  end if;
end $$;
