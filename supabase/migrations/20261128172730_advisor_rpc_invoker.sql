-- Advisor: authenticated_security_definer_function_executable (WARN),
-- production project, 2026-11-28. Lint 0029.
--
-- These seven RPCs are the app's API (accept_terms, my_plan,
-- my_second_step_done, register_push_token, set_consent, set_two_factor,
-- unregister_push_token). Each one has to run as the owner: it writes a
-- column or table the client is not granted, or it calls a security-definer
-- helper that authenticated cannot execute (plan_for, record_terms,
-- session_verified, forget_crowd_labels). search_path is already pinned to
-- empty on every one of them, and anon cannot execute them. Switching the
-- public function itself to invoker, and leaving the body there, would make
-- the RPC fail under the caller's privileges.
--
-- The public functions become security invoker shells with the same names,
-- arguments, volatility and errors. The bodies move to private, still
-- security definer, still search_path = ''. config.toml exposes only public
-- and graphql_public, and lint 0029 only flags schemas in pgrst.db_schemas
-- (public when that setting is unset). private is not one of those, which
-- is why the same pattern already hides my_herd_id and session_verified.
--
-- authenticated gains EXECUTE on the new private functions so the invoker
-- shell can call them. anon does not, and anon has no USAGE on private.
-- Each body still keys off auth.uid() (or refuses a null uid), so a signed-in
-- user cannot pass another person's id. Do not add private to [api] schemas.
--
-- Grants on the public functions are unchanged: authenticated and
-- service_role, not anon. service_role can call the shell, which then calls
-- private as invoker, so service_role is granted there too.
--
-- pg_net (extension_in_public, WARN) is recorded at the bottom. It is not moved.

-- ── accept_terms ───────────────────────────────────────────────────────────

create function private.accept_terms(p_version text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in'; end if;
  perform private.record_terms(uid, p_version);
end;
$$;

revoke all on function private.accept_terms(text) from public, anon;
grant execute on function private.accept_terms(text) to authenticated, service_role;

create or replace function public.accept_terms(p_version text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.accept_terms(p_version);
end;
$$;

revoke all on function public.accept_terms(text) from public, anon;
grant execute on function public.accept_terms(text) to authenticated, service_role;

comment on function public.accept_terms(text) is
  'Invoker shell. The body is private.accept_terms, outside the Data API schemas.';

-- ── my_plan ────────────────────────────────────────────────────────────────

create function private.my_plan()
returns table (
  plan text, source text, expires_at timestamptz,
  max_banks int, history_days int, ai boolean, scope text, banks_used int
)
language sql
stable
security definer
set search_path = ''
as $$
  select * from public.plan_for((select auth.uid()))
$$;

revoke all on function private.my_plan() from public, anon;
grant execute on function private.my_plan() to authenticated, service_role;

create or replace function public.my_plan()
returns table (
  plan text, source text, expires_at timestamptz,
  max_banks int, history_days int, ai boolean, scope text, banks_used int
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.my_plan()
$$;

revoke all on function public.my_plan() from public, anon;
grant execute on function public.my_plan() to authenticated, service_role;

comment on function public.my_plan() is
  'Invoker shell. The body is private.my_plan, which calls plan_for for auth.uid() only.';

-- ── my_second_step_done ────────────────────────────────────────────────────

create function private.my_second_step_done()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select private.session_verified())
$$;

revoke all on function private.my_second_step_done() from public, anon;
grant execute on function private.my_second_step_done() to authenticated, service_role;

create or replace function public.my_second_step_done()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select private.my_second_step_done()
$$;

revoke all on function public.my_second_step_done() from public, anon;
grant execute on function public.my_second_step_done() to authenticated, service_role;

comment on function public.my_second_step_done() is
  'Invoker shell. The body is private.my_second_step_done.';

-- ── register_push_token / unregister_push_token ────────────────────────────

create function private.register_push_token(p_token text, p_platform text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'bad_platform';
  end if;
  if p_token is null or length(p_token) < 20 or length(p_token) > 255 or p_token <> btrim(p_token) then
    raise exception 'bad_token';
  end if;
  insert into public.push_tokens (user_id, token, platform, updated_at)
  values ((select auth.uid()), p_token, p_platform, now())
  on conflict (token) do update
    set user_id = excluded.user_id,
        platform = excluded.platform,
        updated_at = now();
end;
$$;

create function private.unregister_push_token(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not_authenticated';
  end if;
  delete from public.push_tokens
  where token = p_token and user_id = (select auth.uid());
end;
$$;

revoke all on function private.register_push_token(text, text) from public, anon;
revoke all on function private.unregister_push_token(text) from public, anon;
grant execute on function private.register_push_token(text, text) to authenticated, service_role;
grant execute on function private.unregister_push_token(text) to authenticated, service_role;

create or replace function public.register_push_token(p_token text, p_platform text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.register_push_token(p_token, p_platform);
end;
$$;

create or replace function public.unregister_push_token(p_token text)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.unregister_push_token(p_token);
end;
$$;

revoke all on function public.register_push_token(text, text) from public, anon;
revoke all on function public.unregister_push_token(text) from public, anon;
grant execute on function public.register_push_token(text, text) to authenticated, service_role;
grant execute on function public.unregister_push_token(text) to authenticated, service_role;

comment on function public.register_push_token(text, text) is
  'Invoker shell. The body is private.register_push_token.';
comment on function public.unregister_push_token(text) is
  'Invoker shell. The body is private.unregister_push_token.';

-- ── set_consent ────────────────────────────────────────────────────────────

create function private.set_consent(p_kind text, p_granted boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not signed in'; end if;
  if p_kind is distinct from 'crowd_labels' then raise exception 'unknown consent kind'; end if;
  if p_granted then
    insert into public.consents (user_id, kind) values (uid, p_kind)
      on conflict (user_id, kind) where withdrawn_at is null do nothing;
  else
    update public.consents set withdrawn_at = now()
      where user_id = uid and kind = p_kind and withdrawn_at is null;
    perform private.forget_crowd_labels(uid);
  end if;
end;
$$;

revoke all on function private.set_consent(text, boolean) from public, anon;
grant execute on function private.set_consent(text, boolean) to authenticated, service_role;

create or replace function public.set_consent(p_kind text, p_granted boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.set_consent(p_kind, p_granted);
end;
$$;

revoke all on function public.set_consent(text, boolean) from public, anon;
grant execute on function public.set_consent(text, boolean) to authenticated, service_role;

comment on function public.set_consent(text, boolean) is
  'Invoker shell. The body is private.set_consent. Clients still cannot write consents directly.';

-- ── set_two_factor ─────────────────────────────────────────────────────────

create function private.set_two_factor(p_on boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'not signed in' using errcode = '28000';
  end if;
  if not (select private.session_verified()) then
    raise exception 'two_factor_proof_required' using errcode = '42501';
  end if;
  update public.profiles set two_factor = coalesce(p_on, false) where user_id = (select auth.uid());
end
$$;

revoke all on function private.set_two_factor(boolean) from public, anon;
grant execute on function private.set_two_factor(boolean) to authenticated, service_role;

create or replace function public.set_two_factor(p_on boolean)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform private.set_two_factor(p_on);
end;
$$;

revoke all on function public.set_two_factor(boolean) from public, anon;
grant execute on function public.set_two_factor(boolean) to authenticated, service_role;

comment on function public.set_two_factor(boolean) is
  'Invoker shell. The body is private.set_two_factor. The client still has no UPDATE on profiles.two_factor.';

-- ── pg_net stays in public ─────────────────────────────────────────────────
--
-- extension_in_public flags pg_net because pg_extension.extnamespace is public
-- (version 0.20.4, extrelocatable = false). ALTER EXTENSION pg_net SET SCHEMA
-- extensions fails: the extension does not support SET SCHEMA.
--
-- Forcing it (flip extrelocatable, then SET SCHEMA) would move the extension's
-- own objects. Those objects are not in public. They are the net schema: 12
-- functions (net.http_post and the rest), net.http_request_queue,
-- net._http_response, and the queue sequence. plan-enforcer and
-- notifications-cron call net.http_post, and private.enqueue_push does too.
-- Moving the queue out of net would also break pg_net's background worker,
-- which is built against that schema.
--
-- Drop and recreate would delete the queue and any in-flight requests, and
-- CASCADE would drop anything that depends on net.http_post. The Data API does
-- not expose schema net (config.toml schemas are public and graphql_public),
-- so the functions are not RPC endpoints. The lint is the extension's recorded
-- schema, not a public HTTP function.
--
-- Left where Supabase installed it. This comment is the record on the database.

comment on extension pg_net is
  'Stays recorded in public: pg_net 0.20.4 is not relocatable, and its functions and queue live in schema net (net.http_post), which cron and private.enqueue_push call. Do not ALTER EXTENSION SET SCHEMA.';
