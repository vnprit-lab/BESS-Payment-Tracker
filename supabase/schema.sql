-- =============================================================================
-- BESS Payment & LC Tracker — database setup
-- Paste this whole file into Supabase > SQL Editor > New query > Run.
-- It is safe to run more than once.
--
-- BEFORE YOU RUN: replace  you@yourcompany.com  (near the bottom) with YOUR
-- login email. That makes you the first admin.
-- =============================================================================

create extension if not exists pgcrypto;

-- ---------- 1. Who may use the app (allowlist + role) ----------
create table if not exists public.app_users (
  email     text primary key check (email = lower(email)),
  role      text not null default 'viewer' check (role in ('admin', 'editor', 'viewer')),
  added_at  timestamptz not null default now()
);

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.app_users
  where email = lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

create or replace function public.is_member() returns boolean
language sql stable as $$ select public.my_role() is not null $$;

create or replace function public.can_edit() returns boolean
language sql stable as $$ select coalesce(public.my_role() in ('admin', 'editor'), false) $$;

create or replace function public.is_admin() returns boolean
language sql stable as $$ select coalesce(public.my_role() = 'admin', false) $$;

-- Audit helper: stamps who changed a row and when
create or replace function public.stamp_audit() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.jwt() ->> 'email', new.updated_by);
  return new;
end $$;

-- ---------- 2. Upload history ----------
create table if not exists public.uploads (
  id              bigint generated always as identity primary key,
  file_name       text,
  uploaded_by     text default (auth.jwt() ->> 'email'),
  uploaded_at     timestamptz not null default now(),
  rows_in_file    int,
  rows_new        int,
  rows_updated    int,
  rows_unchanged  int,
  rows_missing    int,
  status          text not null default 'processing'
);

-- ---------- 3. Payment lines (one row per PO / payment type / invoice) ----------
create table if not exists public.payment_requests (
  row_key            text primary key,
  source             text,            -- 'main' (BESS sheet) or 'pending' (Pending sheet only)
  sheet_name         text,
  sl_no              text,
  requestor          text,
  po_number          text,
  vendor_code        text,
  vendor_name        text,
  item_description   text,
  category           text,
  entity             text,
  project            text,
  site_id            text,
  req_type           text,
  payment_terms      text,
  payment_type       text,            -- 'Advance', 'LC', ...
  invoice_no         text,
  invoice_date       date,
  requested_date     date,
  requested_date_raw text,
  currency           text,
  fx_amount          numeric,
  exchange_rate      numeric,
  inr_amount         numeric,
  amount_requested   numeric,
  pct_payment        numeric,
  sheet_status       text,
  amount_paid        numeric,
  utr_no             text,
  payment_date       date,
  remarks_finance    text,
  remarks_scm        text,
  docs_link          text,
  in_pending_sheet   boolean default false,
  in_latest_file     boolean default true,
  content_hash       text,
  raw                jsonb,
  last_upload_id     bigint references public.uploads(id) on delete set null,
  first_seen_at      timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  updated_by         text
);
create index if not exists payment_requests_po_idx on public.payment_requests (po_number);
create index if not exists payment_requests_type_idx on public.payment_requests (payment_type);

-- ---------- 4. LC details your team types in (never touched by uploads) ----------
create table if not exists public.lc_details (
  id             uuid primary key default gen_random_uuid(),
  row_key        text unique references public.payment_requests(row_key) on delete set null,
  po_number      text,     -- used for LCs added by hand
  vendor_name    text,
  item_group     text,
  currency       text,
  lc_amount      numeric,
  inr_amount     numeric,
  lc_number      text,
  bank           text,
  lc_issue_date  date,
  bl_date        date,
  trigger_date   date,
  usance_days    int,
  settled        boolean not null default false,
  settled_date   date,
  remarks        text,
  updated_at     timestamptz not null default now(),
  updated_by     text
);

-- ---------- 5. Manual status corrections (never touched by uploads) ----------
create table if not exists public.manual_updates (
  row_key          text primary key references public.payment_requests(row_key) on delete cascade,
  status_override  text check (status_override in ('Issued', 'Pending', 'On Hold')),
  note             text,
  updated_at       timestamptz not null default now(),
  updated_by       text
);

-- ---------- 6. App settings (grouping rules, banks, status rules) ----------
create table if not exists public.settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  text
);

-- ---------- audit triggers ----------
drop trigger if exists t_audit on public.payment_requests;
create trigger t_audit before insert or update on public.payment_requests for each row execute function public.stamp_audit();
drop trigger if exists t_audit on public.lc_details;
create trigger t_audit before insert or update on public.lc_details for each row execute function public.stamp_audit();
drop trigger if exists t_audit on public.manual_updates;
create trigger t_audit before insert or update on public.manual_updates for each row execute function public.stamp_audit();
drop trigger if exists t_audit on public.settings;
create trigger t_audit before insert or update on public.settings for each row execute function public.stamp_audit();

-- ---------- Row Level Security: nobody sees anything unless on the allowlist ----------
alter table public.app_users        enable row level security;
alter table public.uploads          enable row level security;
alter table public.payment_requests enable row level security;
alter table public.lc_details       enable row level security;
alter table public.manual_updates   enable row level security;
alter table public.settings         enable row level security;

do $$
declare t text;
begin
  foreach t in array array['app_users','uploads','payment_requests','lc_details','manual_updates','settings'] loop
    execute format('drop policy if exists p_read on public.%I', t);
    execute format('drop policy if exists p_insert on public.%I', t);
    execute format('drop policy if exists p_update on public.%I', t);
    execute format('drop policy if exists p_delete on public.%I', t);
    execute format('create policy p_read on public.%I for select to authenticated using (public.is_member())', t);
  end loop;
end $$;

-- Editors & admins: upload sheets, edit LCs, correct statuses
create policy p_insert on public.uploads          for insert to authenticated with check (public.can_edit());
create policy p_update on public.uploads          for update to authenticated using (public.can_edit());
create policy p_insert on public.payment_requests for insert to authenticated with check (public.can_edit());
create policy p_update on public.payment_requests for update to authenticated using (public.can_edit());
create policy p_delete on public.payment_requests for delete to authenticated using (public.is_admin());
create policy p_insert on public.lc_details       for insert to authenticated with check (public.can_edit());
create policy p_update on public.lc_details       for update to authenticated using (public.can_edit());
create policy p_delete on public.lc_details       for delete to authenticated using (public.can_edit());
create policy p_insert on public.manual_updates   for insert to authenticated with check (public.can_edit());
create policy p_update on public.manual_updates   for update to authenticated using (public.can_edit());
create policy p_delete on public.manual_updates   for delete to authenticated using (public.can_edit());
-- Admins only: settings and user list
create policy p_insert on public.settings  for insert to authenticated with check (public.is_admin());
create policy p_update on public.settings  for update to authenticated using (public.is_admin());
create policy p_insert on public.app_users for insert to authenticated with check (public.is_admin());
create policy p_update on public.app_users for update to authenticated using (public.is_admin());
create policy p_delete on public.app_users for delete to authenticated using (public.is_admin());

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.my_role(), public.is_member(), public.can_edit(), public.is_admin() to authenticated;

-- ---------- FIRST ADMIN: put your own login email here ----------
insert into public.app_users (email, role)
values (lower('you@yourcompany.com'), 'admin')
on conflict (email) do update set role = 'admin';
