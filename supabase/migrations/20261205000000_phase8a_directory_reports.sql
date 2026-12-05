-- Stage 8A: Casino Advantage Play Directory reader reports.
--
-- Contract: anonymous PostgREST RPC
--   POST /rest/v1/rpc/submit_directory_report
--   body {"report": {"property_id": "...", "property_name": "...",
--                    "field": "minimum_bet", "observed": "...",
--                    "evidence_url": "https://...", "notes": "..."}}
--   -> JSON literal true, and only after a row is inserted.
--
-- Security model:
--   * The table is not readable or writable by anon or authenticated.
--   * anon receives EXECUTE on one tightly scoped SECURITY DEFINER function.
--   * The function has a fixed body, pins search_path to '', schema-qualifies
--     every object, and is the only write path. It is owned by the migration
--     role (normally Supabase's postgres) because Supabase's postgres role is
--     not a superuser and cannot SET ROLE to a newly created owner role. A
--     separate owner role is therefore not portable across hosted Supabase;
--     the fixed function body is the security boundary instead.
--   * Row level security is enabled. No anon/authenticated table grants exist,
--     and a read policy is scoped only to directory_admin for dashboard use.
--   * No service_role credentials are used. Hosted default object grants to
--     service_role are explicitly revoked; BYPASSRLS only affects RLS, not
--     object privileges, so the revoke is still meaningful.
--   * No IP address, user agent, header, or other reporter data is collected.
--
-- Limits (deliberately hard, global, and server-side):
--   * 5 reports per property (id, or normalised name when id is absent) per
--     UTC day. This catches a single-property spam burst cheaply.
--   * 200 reports per UTC day across the whole directory.
--   * 5,000 reports in total. This is a hard ceiling that keeps the free tier
--     predictable; raise it with a migration after reviewing stored data.
--   * Identical (property, field, observed, evidence) reports are accepted at
--     most once per UTC day. The unique index makes this race-safe even
--     without the advisory lock.
--
-- Tradeoffs:
--   * The advisory lock serialises submissions so the global counters are
--     exact. At 200 accepted reports/day this is negligible. If volume grows,
--     replace the COUNT checks with a counter row updated by an UPSERT, or
--     partition by dedupe_day, before raising the quota.
--   * Dedupe normalises case and runs of whitespace in `observed`; it ignores
--     `notes`, so adding different notes cannot bypass suppression.
--   * Quotas are intentionally global and not per-IP: rejecting one report
--     because a shared NAT is busy is worse than accepting it, and IP storage
--     is out of scope for this privacy-first form.
--   * The 5,000 total cap is a cheap anti-flood device, not an archival
--     policy. Rows are never pruned by this migration; retention is an
--     operator decision.

begin;

-- Dedicated, non-login admin role. Creation is guarded so role objects do not
-- collide on a retried migration. It never changes the attributes of
-- Supabase's built-in anon/authenticated/service_role roles, and it grants
-- none of them access.
do $roles$
begin
  if not exists (
    select 1 from pg_catalog.pg_roles where rolname = 'directory_admin'
  ) then
    create role directory_admin nologin nosuperuser nocreatedb nocreaterole noinherit;
  end if;
end
$roles$;

create table public.directory_reports (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default pg_catalog.now(),
  dedupe_day    date not null default ((pg_catalog.now() at time zone 'utc')::date),
  property_id   text,
  property_name text not null,
  field         text not null,
  observed      text not null,
  evidence_url  text,
  notes         text,
  dedupe_hash   text not null,
  constraint directory_reports_property_id_len
    check (property_id is null or pg_catalog.char_length(property_id) between 1 and 100),
  constraint directory_reports_property_name_len
    check (pg_catalog.char_length(property_name) between 1 and 120),
  constraint directory_reports_field_allowed
    check (field in ('minimum_bet', 'game_availability', 'table_rules', 'last_verified', 'other')),
  constraint directory_reports_observed_len
    check (pg_catalog.char_length(observed) between 3 and 1000),
  constraint directory_reports_evidence_url_shape
    check (
      evidence_url is null
      or (
        pg_catalog.char_length(evidence_url) <= 500
        and evidence_url ~* '^https?://[^[:space:]]+$'
      )
    ),
  constraint directory_reports_notes_len
    check (notes is null or pg_catalog.char_length(notes) <= 500)
);

comment on table public.directory_reports is
  'Unverified reader reports for the Casino Advantage Play Directory. No IP or reporter identity data is stored. Insert only through public.submit_directory_report(jsonb).';
comment on column public.directory_reports.dedupe_day is
  'UTC submission day used for duplicate suppression and daily quotas.';
comment on column public.directory_reports.dedupe_hash is
  'SHA-256 of normalised property key, field, observed text, and evidence URL.';

create unique index directory_reports_dedupe_uidx
  on public.directory_reports (dedupe_hash, dedupe_day);

create index directory_reports_day_idx
  on public.directory_reports (dedupe_day);

create index directory_reports_property_day_idx
  on public.directory_reports ((pg_catalog.lower(coalesce(property_id, property_name))), dedupe_day);

-- RLS is enabled but not forced: the table owner (the migration role) must
-- be able to count quota rows and INSERT inside the SECURITY DEFINER
-- function. No API role has a table grant, so there is no direct path even
-- if a future policy were added by mistake.
alter table public.directory_reports enable row level security;

-- No direct access for API roles. Only the function is exposed to anon.
revoke all on table public.directory_reports from public;
revoke all on table public.directory_reports from anon;
revoke all on table public.directory_reports from authenticated;
-- Hosted Supabase commonly defaults ALL on new public tables to service_role.
-- BYPASSRLS changes row visibility, not object privileges, so revoke the
-- object grant as well. No service_role credential is used by this feature.
revoke all on table public.directory_reports from service_role;

-- Supabase default privileges also target sequences. The identity sequence is
-- useless without INSERT, but revoke it anyway so no API role can consume IDs.
revoke all on sequence public.directory_reports_id_seq from public;
revoke all on sequence public.directory_reports_id_seq from anon;
revoke all on sequence public.directory_reports_id_seq from authenticated;
revoke all on sequence public.directory_reports_id_seq from service_role;

-- Dashboard DB admins (postgres) bypass RLS as the table owner. This
-- read-only NOLOGIN role is for a deliberately scoped operator connection.
grant select on table public.directory_reports to directory_admin;

create policy directory_reports_admin_select
  on public.directory_reports
  for select
  to directory_admin
  using (true);

create function public.submit_directory_report(report jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c_allowed_keys constant text[] := array[
    'property_id', 'property_name', 'field', 'observed', 'evidence_url', 'notes'
  ];
  c_daily_quota constant integer := 200;
  c_total_quota constant integer := 5000;
  c_property_daily_quota constant integer := 5;
  c_trim_chars    constant text := E' \t\n\r\f\v';

  v_property_id   text;
  v_property_name text;
  v_field         text;
  v_observed      text;
  v_evidence_url  text;
  v_notes         text;
  v_property_key  text;
  v_dedupe_hash   text;
  v_day           date := (pg_catalog.now() at time zone 'utc')::date;
  v_count         bigint;
begin
  if report is null or pg_catalog.jsonb_typeof(report) <> 'object' then
    raise exception 'report must be a JSON object'
      using errcode = 'PT400';
  end if;

  if exists (
    select 1
      from pg_catalog.jsonb_object_keys(report) as k
     where k <> all (c_allowed_keys)
  ) then
    -- Do not echo the key: it is attacker-controlled and could be arbitrarily
    -- long or crafted to poison logs.
    raise exception 'unknown report key'
      using errcode = 'PT400';
  end if;

  -- Required string keys. jsonb null is not a string.
  if not (report ? 'property_name') or pg_catalog.jsonb_typeof(report -> 'property_name') <> 'string' then
    raise exception 'property_name is required and must be a string'
      using errcode = 'PT400';
  end if;

  if not (report ? 'field') or pg_catalog.jsonb_typeof(report -> 'field') <> 'string' then
    raise exception 'field is required and must be a string'
      using errcode = 'PT400';
  end if;

  if not (report ? 'observed') or pg_catalog.jsonb_typeof(report -> 'observed') <> 'string' then
    raise exception 'observed is required and must be a string'
      using errcode = 'PT400';
  end if;

  if report ? 'property_id'
     and pg_catalog.jsonb_typeof(report -> 'property_id') not in ('string', 'null') then
    raise exception 'property_id must be a string or null'
      using errcode = 'PT400';
  end if;

  if report ? 'evidence_url'
     and pg_catalog.jsonb_typeof(report -> 'evidence_url') not in ('string', 'null') then
    raise exception 'evidence_url must be a string or null'
      using errcode = 'PT400';
  end if;

  if report ? 'notes'
     and pg_catalog.jsonb_typeof(report -> 'notes') not in ('string', 'null') then
    raise exception 'notes must be a string or null'
      using errcode = 'PT400';
  end if;

  if report ? 'property_id' and pg_catalog.jsonb_typeof(report -> 'property_id') = 'string' then
    v_property_id := pg_catalog.btrim(report ->> 'property_id', c_trim_chars);
    if v_property_id = '' then
      v_property_id := null;
    end if;
  end if;

  v_property_name := pg_catalog.btrim(report ->> 'property_name', c_trim_chars);
  v_field := pg_catalog.btrim(report ->> 'field', c_trim_chars);
  v_observed := pg_catalog.btrim(report ->> 'observed', c_trim_chars);

  if report ? 'evidence_url' and pg_catalog.jsonb_typeof(report -> 'evidence_url') = 'string' then
    v_evidence_url := pg_catalog.btrim(report ->> 'evidence_url', c_trim_chars);
    if v_evidence_url = '' then
      v_evidence_url := null;
    end if;
  end if;

  if report ? 'notes' and pg_catalog.jsonb_typeof(report -> 'notes') = 'string' then
    v_notes := pg_catalog.btrim(report ->> 'notes', c_trim_chars);
    if v_notes = '' then
      v_notes := null;
    end if;
  end if;

  if v_property_id is not null and pg_catalog.char_length(v_property_id) > 100 then
    raise exception 'property_id must be at most 100 characters'
      using errcode = 'PT400';
  end if;

  if v_property_name !~ '[^[:space:]]' then
    raise exception 'property_name must not be empty or whitespace-only'
      using errcode = 'PT400';
  end if;

  if pg_catalog.char_length(v_property_name) > 120 then
    raise exception 'property_name must be at most 120 characters'
      using errcode = 'PT400';
  end if;

  if v_field not in ('minimum_bet', 'game_availability', 'table_rules', 'last_verified', 'other') then
    raise exception 'field is not an allowed value'
      using errcode = 'PT400';
  end if;

  if v_observed !~ '[^[:space:]]' then
    raise exception 'observed must not be empty or whitespace-only'
      using errcode = 'PT400';
  end if;

  if pg_catalog.char_length(v_observed) < 3 or pg_catalog.char_length(v_observed) > 1000 then
    raise exception 'observed must be between 3 and 1000 characters'
      using errcode = 'PT400';
  end if;

  if v_evidence_url is not null then
    if pg_catalog.char_length(v_evidence_url) > 500 then
      raise exception 'evidence_url must be at most 500 characters'
        using errcode = 'PT400';
    end if;
    if v_evidence_url !~* '^https?://[^[:space:]]+$' then
      raise exception 'evidence_url must be an absolute http(s) URL'
        using errcode = 'PT400';
    end if;
  end if;

  if v_notes is not null and pg_catalog.char_length(v_notes) > 500 then
    raise exception 'notes must be at most 500 characters'
      using errcode = 'PT400';
  end if;

  -- Property identity is the listed id when present, otherwise a lower-cased
  -- name. Dedupe ignores case and whitespace runs in the observation text, so
  -- trivial reformatting cannot create a second row.
  v_property_key := pg_catalog.lower(
    coalesce(v_property_id, v_property_name)
  );

  v_dedupe_hash := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        v_property_key || E'\x1f' || v_field || E'\x1f'
        || pg_catalog.regexp_replace(
             pg_catalog.lower(v_observed),
             '[[:space:]]+',
             ' ',
             'g'
           )
        || E'\x1f' || coalesce(v_evidence_url, ''),
        'UTF8'
      )
    ),
    'hex'
  );

  -- One lock per submission makes the three COUNT checks exact. It is held to
  -- the end of the implicit PostgREST transaction and released automatically.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('public.directory_reports.quota')
  );

  select pg_catalog.count(*)
    into v_count
    from public.directory_reports
   where dedupe_day = v_day
     and pg_catalog.lower(coalesce(property_id, property_name)) = v_property_key;

  if v_count >= c_property_daily_quota then
    raise exception 'property report limit reached; try again tomorrow'
      using errcode = 'PT429';
  end if;

  select pg_catalog.count(*)
    into v_count
    from public.directory_reports
   where dedupe_day = v_day;

  if v_count >= c_daily_quota then
    raise exception 'daily report limit reached; try again tomorrow'
      using errcode = 'PT429';
  end if;

  select pg_catalog.count(*)
    into v_count
    from public.directory_reports;

  if v_count >= c_total_quota then
    raise exception 'directory report queue is full'
      using errcode = 'PT429';
  end if;

  begin
    insert into public.directory_reports (
      property_id, property_name, field, observed, evidence_url, notes,
      dedupe_hash, dedupe_day
    ) values (
      v_property_id, v_property_name, v_field, v_observed, v_evidence_url, v_notes,
      v_dedupe_hash, v_day
    );
  exception
    when unique_violation then
      raise exception 'duplicate report ignored'
        using errcode = 'PT429';
    when check_violation then
      raise exception 'report failed a database constraint'
        using errcode = 'PT400';
  end;

  return true;
end;
$function$;

comment on function public.submit_directory_report(jsonb) is
  'Validates and stores one directory reader report. Returns true only after INSERT. PT400 invalid input, PT429 duplicate/rate/quota.';

revoke all on function public.submit_directory_report(jsonb) from public;
revoke all on function public.submit_directory_report(jsonb) from anon;
revoke all on function public.submit_directory_report(jsonb) from authenticated;
revoke all on function public.submit_directory_report(jsonb) from service_role;

grant execute on function public.submit_directory_report(jsonb) to anon;

commit;
