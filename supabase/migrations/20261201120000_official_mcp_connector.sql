-- Official Tusky AI connector (MCP), read-only MVP. Issue #87.
-- Design: /workspace/tusky-patches/official-mcp-plan.md (decisions approved by Pedro).
--
-- Tusky runs its OWN thin OAuth 2.1 authorization server (Edge Function
-- `tusky-oauth`) instead of Supabase Auth's OAuth server: its tokens are
-- opaque random strings, stored here only as SHA-256 hex, and accepted only by
-- the `tusky-mcp` Edge Function. A leaked token can read one user's visible
-- Tusky data and nothing else: it is not a Supabase JWT, so PostgREST,
-- Realtime, Auth and the other functions all reject it.
--
-- Every new table is server-only, the same shape as mcp_connector_tokens:
-- RLS on, the explicit `no_client_access` rejection policy (20261128172729),
-- no anon/authenticated grants, service_role granted explicitly (Data API
-- rule in CLAUDE.md). The app reaches its own connections only through the
-- invoker-shell RPCs at the bottom (pattern from 20261128172730).
--
-- Scopes: 'tusky.read' is the only grantable scope today. 'tusky.write' is
-- reserved (allowed by the check constraints so a later migration only has to
-- start granting it); nothing issues it yet.

-- ───────────────────────────────────────────────────────────────────────────
-- 1. Plan flag and herd sharing switch
-- ───────────────────────────────────────────────────────────────────────────

-- Limits live in public.plans so tuning needs no release (Phase 14a).
alter table public.plans add column mcp boolean not null default false;
update public.plans set mcp = true where id in ('trial', 'tusk', 'tusk_herd');
comment on column public.plans.mcp is
  'Plan includes the Tusky AI connector (MCP). trial, tusk and tusk_herd; herd members covered by a Tusk Herd resolve to tusk_herd through private.effective_plan.';

-- A herd member can keep their shared (non-private) accounts out of OTHER
-- members' AI connectors. Their own connector is unaffected.
alter table public.profiles add column share_with_herd_ai boolean not null default true;
comment on column public.profiles.share_with_herd_ai is
  'When false, this member''s accounts are treated as private for other herd members'' AI connectors. Written only through set_share_with_herd_ai.';

-- ───────────────────────────────────────────────────────────────────────────
-- 2. OAuth clients (Dynamic Client Registration, RFC 7591)
-- ───────────────────────────────────────────────────────────────────────────

create table public.mcp_oauth_clients (
  client_id text primary key
    check (client_id ~ '^tkc_[A-Za-z0-9_-]{20,64}$'),
  client_name text
    check (client_name is null or length(client_name) between 1 and 100),
  client_uri text check (client_uri is null or length(client_uri) <= 512),
  logo_uri text check (logo_uri is null or length(logo_uri) <= 512),
  redirect_uris text[] not null
    check (cardinality(redirect_uris) between 1 and 10),
  -- Public clients only (PKCE). Kept as a column so a confidential client can
  -- be added later without a table change.
  token_endpoint_auth_method text not null default 'none'
    check (token_endpoint_auth_method = 'none'),
  source text not null default 'dcr' check (source in ('dcr', 'cimd')),
  created_at timestamptz not null default now(),
  first_authorized_at timestamptz
);

create index mcp_oauth_clients_unused_idx
  on public.mcp_oauth_clients (created_at)
  where first_authorized_at is null;

comment on table public.mcp_oauth_clients is
  'AI clients registered through tusky-oauth /register. Never authorized clients are purged after a day.';

-- ───────────────────────────────────────────────────────────────────────────
-- 3. Pending authorize requests and authorization codes
-- ───────────────────────────────────────────────────────────────────────────

-- The browser carries an opaque request handle to the consent page; only its
-- hash is stored. 10-minute life.
create table public.mcp_oauth_requests (
  request_hash text primary key check (request_hash ~ '^[0-9a-f]{64}$'),
  client_id text not null references public.mcp_oauth_clients (client_id) on delete cascade,
  redirect_uri text not null check (length(redirect_uri) <= 512),
  state text check (state is null or length(state) <= 1024),
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scopes text[] not null
    check (cardinality(scopes) >= 1 and scopes <@ array['tusky.read', 'tusky.write']::text[]),
  resource text not null check (length(resource) <= 512),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz
);

create index mcp_oauth_requests_client_idx on public.mcp_oauth_requests (client_id);
create index mcp_oauth_requests_expires_idx on public.mcp_oauth_requests (expires_at);

create table public.mcp_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id text not null references public.mcp_oauth_clients (client_id) on delete cascade,
  display_name text not null check (length(display_name) between 1 and 100),
  client_kind text not null default 'other'
    check (client_kind in ('claude', 'chatgpt', 'grok', 'gemini', 'desktop', 'other')),
  scopes text[] not null
    check (cardinality(scopes) >= 1 and scopes <@ array['tusky.read', 'tusky.write']::text[]),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text
    check (revoked_reason is null or revoked_reason in
      ('user', 'refresh_reuse', 'code_reuse', 'entitlement', 'inactive', 'admin')),
  entitlement_lapsed_at timestamptz
);

create index mcp_connections_user_idx on public.mcp_connections (user_id) where revoked_at is null;
create index mcp_connections_client_idx on public.mcp_connections (client_id);

comment on table public.mcp_connections is
  'One AI client a user approved on the consent page. Revoking here cuts every token at once (tusky-mcp and /token check revoked_at).';

create table public.mcp_oauth_codes (
  code_hash text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  client_id text not null references public.mcp_oauth_clients (client_id) on delete cascade,
  connection_id uuid not null references public.mcp_connections (id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null check (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scopes text[] not null
    check (cardinality(scopes) >= 1 and scopes <@ array['tusky.read', 'tusky.write']::text[]),
  resource text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  -- Token family minted from this code, so a replayed code can revoke it.
  family_id uuid
);

create index mcp_oauth_codes_client_idx on public.mcp_oauth_codes (client_id);
create index mcp_oauth_codes_connection_idx on public.mcp_oauth_codes (connection_id);
create index mcp_oauth_codes_expires_idx on public.mcp_oauth_codes (expires_at);

-- ───────────────────────────────────────────────────────────────────────────
-- 4. Tokens (opaque; hash only)
-- ───────────────────────────────────────────────────────────────────────────

create table public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.mcp_connections (id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  family_id uuid not null,
  scopes text[] not null
    check (cardinality(scopes) >= 1 and scopes <@ array['tusky.read', 'tusky.write']::text[]),
  resource text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- Refresh tokens: set when exchanged. Presenting a rotated one again is
  -- treated as theft and revokes the connection.
  rotated_at timestamptz,
  revoked_at timestamptz
);

create index mcp_tokens_connection_idx on public.mcp_tokens (connection_id);
create index mcp_tokens_family_idx on public.mcp_tokens (family_id);
create index mcp_tokens_expires_idx on public.mcp_tokens (expires_at);

-- ───────────────────────────────────────────────────────────────────────────
-- 5. Usage / rate limits (no arguments, no money data)
-- ───────────────────────────────────────────────────────────────────────────

create table public.mcp_connection_usage (
  id bigint generated always as identity primary key,
  connection_id uuid not null references public.mcp_connections (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  called_at timestamptz not null default now(),
  tool text check (tool is null or (tool = btrim(tool) and length(tool) between 1 and 64)),
  status text not null check (status in ('ok', 'error', 'rate_limited', 'forbidden'))
);

create index mcp_connection_usage_conn_idx on public.mcp_connection_usage (connection_id, called_at desc);
create index mcp_connection_usage_user_idx on public.mcp_connection_usage (user_id, called_at desc);
create index mcp_connection_usage_called_idx on public.mcp_connection_usage (called_at);

comment on table public.mcp_connection_usage is
  'Official connector request log for rate limits, "last used" and the 30-day call count. Never store arguments or money data. 90-day retention.';

-- ───────────────────────────────────────────────────────────────────────────
-- 6. Server-only posture for every new table
-- ───────────────────────────────────────────────────────────────────────────

do $lock$
declare
  t text;
begin
  for t in
    select unnest(array[
      'mcp_oauth_clients',
      'mcp_oauth_requests',
      'mcp_connections',
      'mcp_oauth_codes',
      'mcp_tokens',
      'mcp_connection_usage'
    ]::text[])
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    execute format(
      'create policy no_client_access on public.%I
         for all
         to anon, authenticated
         using (false)
         with check (false)',
      t
    );
  end loop;
end
$lock$;

-- ───────────────────────────────────────────────────────────────────────────
-- 7. Server RPCs (service_role only)
-- ───────────────────────────────────────────────────────────────────────────

-- Atomic per-connection and per-user budget. Same shape as
-- take_mcp_connector_request: serialize per connection with an advisory lock
-- so concurrent isolates cannot overshoot, and record the attempt.
create function public.take_mcp_connection_request(
  p_connection_id uuid,
  p_user_id uuid,
  p_max_per_minute int default 60,
  p_max_per_day int default 2000,
  p_max_user_per_day int default 5000
)
returns table (allowed boolean, retry_after_seconds int, usage_id bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_min int;
  v_day int;
  v_user_day int;
  v_oldest_min timestamptz;
  v_oldest_day timestamptz;
  v_oldest_user timestamptz;
  v_id bigint;
  v_retry int;
begin
  if p_max_per_minute < 1 or p_max_per_day < 1 or p_max_user_per_day < 1 then
    raise exception 'invalid rate limit bounds';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('mcp_conn:' || p_connection_id::text, 0));

  select count(*)::int, min(called_at) into v_min, v_oldest_min
    from public.mcp_connection_usage
   where connection_id = p_connection_id
     and status <> 'rate_limited'
     and called_at > now() - interval '1 minute';

  select count(*)::int, min(called_at) into v_day, v_oldest_day
    from public.mcp_connection_usage
   where connection_id = p_connection_id
     and status <> 'rate_limited'
     and called_at > now() - interval '1 day';

  select count(*)::int, min(called_at) into v_user_day, v_oldest_user
    from public.mcp_connection_usage
   where user_id = p_user_id
     and status <> 'rate_limited'
     and called_at > now() - interval '1 day';

  if v_min >= p_max_per_minute then
    v_retry := greatest(1, ceil(extract(epoch from (v_oldest_min + interval '1 minute' - now())))::int);
  elsif v_day >= p_max_per_day then
    v_retry := greatest(1, ceil(extract(epoch from (v_oldest_day + interval '1 day' - now())))::int);
  elsif v_user_day >= p_max_user_per_day then
    v_retry := greatest(1, ceil(extract(epoch from (v_oldest_user + interval '1 day' - now())))::int);
  end if;

  if v_retry is not null then
    insert into public.mcp_connection_usage (connection_id, user_id, status)
    values (p_connection_id, p_user_id, 'rate_limited')
    returning id into v_id;
    return query select false, v_retry, v_id;
    return;
  end if;

  insert into public.mcp_connection_usage (connection_id, user_id, status)
  values (p_connection_id, p_user_id, 'ok')
  returning id into v_id;
  return query select true, 0, v_id;
end
$$;

revoke execute on function public.take_mcp_connection_request(uuid, uuid, int, int, int)
  from public, anon, authenticated;
grant execute on function public.take_mcp_connection_request(uuid, uuid, int, int, int)
  to service_role;

-- Is the connector part of this user's effective plan? history_days clamps
-- what the connector may read, the same window the app uses.
create function public.mcp_entitlement(p_user uuid)
returns table (plan text, source text, mcp boolean, history_days int)
language sql
stable
security definer
set search_path = ''
as $$
  select e.plan, e.source, p.mcp, p.history_days
  from private.effective_plan(p_user) e
  join public.plans p on p.id = e.plan
$$;

revoke execute on function public.mcp_entitlement(uuid) from public, anon, authenticated;
grant execute on function public.mcp_entitlement(uuid) to service_role;

-- Hourly housekeeping. Entitlement: a connection whose owner lost the plan is
-- soft-locked (tools answer with an upgrade message) and revoked after 30
-- days; regaining the plan inside the window clears the mark.
create function private.mcp_maintenance()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.mcp_oauth_requests where expires_at < now() - interval '1 day';
  delete from public.mcp_oauth_codes where expires_at < now() - interval '1 day';
  delete from public.mcp_oauth_clients
   where first_authorized_at is null and created_at < now() - interval '1 day';
  delete from public.mcp_tokens where expires_at < now() - interval '7 days';

  update public.mcp_connections c
     set entitlement_lapsed_at = case
           when coalesce(e.mcp, false) then null
           else coalesce(c.entitlement_lapsed_at, now())
         end
    from (
      select c2.id, p.mcp
        from public.mcp_connections c2
        cross join lateral private.effective_plan(c2.user_id) ep
        join public.plans p on p.id = ep.plan
       where c2.revoked_at is null
    ) e
   where e.id = c.id
     and c.revoked_at is null;

  update public.mcp_connections
     set revoked_at = now(), revoked_reason = 'entitlement'
   where revoked_at is null
     and entitlement_lapsed_at < now() - interval '30 days';

  -- No live refresh token left (90 days unused): the AI has to sign in again.
  update public.mcp_connections c
     set revoked_at = now(), revoked_reason = 'inactive'
   where c.revoked_at is null
     and c.created_at < now() - interval '1 day'
     and not exists (
       select 1 from public.mcp_tokens t
        where t.connection_id = c.id
          and t.kind = 'refresh'
          and t.revoked_at is null
          and t.rotated_at is null
          and t.expires_at > now()
     );

  update public.mcp_tokens t
     set revoked_at = now()
    from public.mcp_connections c
   where c.id = t.connection_id
     and c.revoked_at is not null
     and t.revoked_at is null;

  delete from public.mcp_connection_usage where called_at < now() - interval '90 days';
end
$$;

revoke execute on function private.mcp_maintenance() from public, anon, authenticated;

select cron.schedule('mcp-official-maintenance', '17 * * * *', $$select private.mcp_maintenance()$$);

-- ───────────────────────────────────────────────────────────────────────────
-- 8. App RPCs: private security-definer bodies + public invoker shells
-- ───────────────────────────────────────────────────────────────────────────

-- Same two-step rule as private.my_herd_id: with two-step on, the session
-- must be verified before it can read or widen anything here.
create function private.mcp_caller_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
     and (
       not exists (select 1 from public.profiles p where p.user_id = (select auth.uid()) and p.two_factor)
       or (select private.session_verified())
     )
$$;

revoke all on function private.mcp_caller_ok() from public, anon;
grant execute on function private.mcp_caller_ok() to authenticated, service_role;

create function private.my_ai_connections()
returns table (
  id uuid,
  display_name text,
  client_kind text,
  scopes text[],
  created_at timestamptz,
  last_used_at timestamptz,
  calls_30d int,
  entitlement_lapsed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.mcp_caller_ok()) then
    raise exception 'two_factor_proof_required' using errcode = '42501';
  end if;
  return query
    select c.id, c.display_name, c.client_kind, c.scopes, c.created_at, c.last_used_at,
           (select count(*)::int from public.mcp_connection_usage u
             where u.connection_id = c.id
               and u.tool is not null
               and u.called_at > now() - interval '30 days'),
           c.entitlement_lapsed_at
      from public.mcp_connections c
     where c.user_id = (select auth.uid())
       and c.revoked_at is null
     order by c.created_at desc;
end
$$;

revoke all on function private.my_ai_connections() from public, anon;
grant execute on function private.my_ai_connections() to authenticated, service_role;

create function public.my_ai_connections()
returns table (
  id uuid,
  display_name text,
  client_kind text,
  scopes text[],
  created_at timestamptz,
  last_used_at timestamptz,
  calls_30d int,
  entitlement_lapsed_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_ai_connections()
$$;

revoke all on function public.my_ai_connections() from public, anon;
grant execute on function public.my_ai_connections() to authenticated, service_role;
comment on function public.my_ai_connections() is
  'Invoker shell. The body is private.my_ai_connections. Live AI connections of the caller.';

-- Revoking only ever narrows access, so it needs a signed-in caller but not
-- the second step (a half-signed-in phone can still cut off a stolen grant).
create function private.revoke_my_ai_connection(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_hit int;
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  update public.mcp_connections
     set revoked_at = now(), revoked_reason = 'user'
   where id = p_id and user_id = v_uid and revoked_at is null;
  get diagnostics v_hit = row_count;
  update public.mcp_tokens
     set revoked_at = now()
   where connection_id = p_id
     and revoked_at is null
     and exists (select 1 from public.mcp_connections c where c.id = p_id and c.user_id = v_uid);
  return v_hit > 0;
end
$$;

revoke all on function private.revoke_my_ai_connection(uuid) from public, anon;
grant execute on function private.revoke_my_ai_connection(uuid) to authenticated, service_role;

create function public.revoke_my_ai_connection(p_id uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select private.revoke_my_ai_connection(p_id)
$$;

revoke all on function public.revoke_my_ai_connection(uuid) from public, anon;
grant execute on function public.revoke_my_ai_connection(uuid) to authenticated, service_role;
comment on function public.revoke_my_ai_connection(uuid) is
  'Invoker shell. The body is private.revoke_my_ai_connection.';

create function private.my_ai_sharing()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v boolean;
begin
  if not (select private.mcp_caller_ok()) then
    raise exception 'two_factor_proof_required' using errcode = '42501';
  end if;
  select p.share_with_herd_ai into v from public.profiles p where p.user_id = (select auth.uid());
  return coalesce(v, true);
end
$$;

revoke all on function private.my_ai_sharing() from public, anon;
grant execute on function private.my_ai_sharing() to authenticated, service_role;

create function public.my_ai_sharing()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_ai_sharing()
$$;

revoke all on function public.my_ai_sharing() from public, anon;
grant execute on function public.my_ai_sharing() to authenticated, service_role;
comment on function public.my_ai_sharing() is 'Invoker shell. The body is private.my_ai_sharing.';

create function private.set_share_with_herd_ai(p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (select private.mcp_caller_ok()) then
    raise exception 'two_factor_proof_required' using errcode = '42501';
  end if;
  update public.profiles
     set share_with_herd_ai = coalesce(p_on, true)
   where user_id = (select auth.uid());
end
$$;

revoke all on function private.set_share_with_herd_ai(boolean) from public, anon;
grant execute on function private.set_share_with_herd_ai(boolean) to authenticated, service_role;

create function public.set_share_with_herd_ai(p_on boolean)
returns void
language sql
security invoker
set search_path = ''
as $$
  select private.set_share_with_herd_ai(p_on)
$$;

revoke all on function public.set_share_with_herd_ai(boolean) from public, anon;
grant execute on function public.set_share_with_herd_ai(boolean) to authenticated, service_role;
comment on function public.set_share_with_herd_ai(boolean) is
  'Invoker shell. The body is private.set_share_with_herd_ai.';
