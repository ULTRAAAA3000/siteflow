-- =============================================================================
-- Qorax :: Outreach / Lead Finder module
-- All tables are prefixed with `qorax_outreach_` to avoid collisions with the
-- existing Qorax schema (monitoring, users, sites, etc).
--
-- NOTE ON MIGRATION NUMBERING:
--   The repo applies migrations in order (0001 -> ...). This file is named
--   0100_outreach_module.sql assuming existing migrations are below 0100.
--   Rename to match the next free number in your `supabase/migrations/` dir
--   before applying (e.g. `supabase migration list` or just check the folder).
-- =============================================================================

-- Needed for gen_random_uuid()
create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. qorax_outreach_keywords
--    Search terms the cron worker uses to query Google Custom Search daily.
-- -----------------------------------------------------------------------------
create table if not exists qorax_outreach_keywords (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,

  niche text not null,
  location text not null,
  search_query text not null,

  is_active boolean not null default true,

  last_run_at timestamptz,
  last_run_result_count integer not null default 0,
  total_leads_found integer not null default 0,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_qorax_outreach_keywords_active
  on qorax_outreach_keywords (is_active)
  where is_active = true;

create index if not exists idx_qorax_outreach_keywords_user
  on qorax_outreach_keywords (user_id);

-- -----------------------------------------------------------------------------
-- 2. qorax_outreach_leads
--    Discovered businesses + parsed metadata + outreach pipeline status.
-- -----------------------------------------------------------------------------
do $$ begin
  create type qorax_outreach_lead_status as enum (
    'new',
    'drafted',
    'sent',
    'replied',
    'converted',
    'rejected'
  );
exception
  when duplicate_object then null;
end $$;

create table if not exists qorax_outreach_leads (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,
  keyword_id uuid references qorax_outreach_keywords (id) on delete set null,

  domain text not null,
  source_url text not null,

  company_name text,
  title text,
  meta_description text,
  og_title text,
  og_description text,
  og_image_url text,
  theme_color text,
  logo_url text,

  contact_email text,
  phone text,

  status qorax_outreach_lead_status not null default 'new',
  pitch_text text,
  notes text,

  is_directory boolean not null default false,
  is_social_media boolean not null default false,
  is_existing_qorax_target boolean not null default false,

  parsed_at timestamptz,
  sent_at timestamptz,
  replied_at timestamptz,
  converted_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint qorax_outreach_leads_domain_unique unique (user_id, domain)
);

create index if not exists idx_qorax_outreach_leads_status
  on qorax_outreach_leads (status);

create index if not exists idx_qorax_outreach_leads_user
  on qorax_outreach_leads (user_id);

create index if not exists idx_qorax_outreach_leads_keyword
  on qorax_outreach_leads (keyword_id);

create index if not exists idx_qorax_outreach_leads_domain
  on qorax_outreach_leads (domain);

create index if not exists idx_qorax_outreach_leads_created_at
  on qorax_outreach_leads (created_at desc);

-- -----------------------------------------------------------------------------
-- 3. qorax_outreach_templates
--    Pitch / email templates with {{placeholder}} tokens.
-- -----------------------------------------------------------------------------
create table if not exists qorax_outreach_templates (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade,

  name text not null,
  subject text not null,
  body text not null,

  is_default boolean not null default false,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_qorax_outreach_templates_user
  on qorax_outreach_templates (user_id);

-- -----------------------------------------------------------------------------
-- updated_at triggers
-- -----------------------------------------------------------------------------
create or replace function qorax_outreach_set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_qorax_outreach_keywords_updated_at on qorax_outreach_keywords;
create trigger trg_qorax_outreach_keywords_updated_at
  before update on qorax_outreach_keywords
  for each row execute function qorax_outreach_set_updated_at();

drop trigger if exists trg_qorax_outreach_leads_updated_at on qorax_outreach_leads;
create trigger trg_qorax_outreach_leads_updated_at
  before update on qorax_outreach_leads
  for each row execute function qorax_outreach_set_updated_at();

drop trigger if exists trg_qorax_outreach_templates_updated_at on qorax_outreach_templates;
create trigger trg_qorax_outreach_templates_updated_at
  before update on qorax_outreach_templates
  for each row execute function qorax_outreach_set_updated_at();

-- -----------------------------------------------------------------------------
-- Row Level Security
-- -----------------------------------------------------------------------------
alter table qorax_outreach_keywords enable row level security;
alter table qorax_outreach_leads enable row level security;
alter table qorax_outreach_templates enable row level security;

drop policy if exists "Users manage their own keywords" on qorax_outreach_keywords;
create policy "Users manage their own keywords"
  on qorax_outreach_keywords
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage their own leads" on qorax_outreach_leads;
create policy "Users manage their own leads"
  on qorax_outreach_leads
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users manage their own templates" on qorax_outreach_templates;
create policy "Users manage their own templates"
  on qorax_outreach_templates
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);
