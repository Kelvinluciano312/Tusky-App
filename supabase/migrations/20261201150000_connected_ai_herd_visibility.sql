-- Connected AI: herd heads-up and "what's connected where" (follow-up to #87).
--
-- 1. mcp_herd_ai_notices: one row per (herd, recipient) once that herd mate
--    has been told that a member's AI app can read accounts shared with the
--    herd. tusky-oauth claims rows through claim_herd_ai_notices when a member
--    approves a NEW connection; a recipient is told once per herd, not once per
--    connection. Server-only, same posture as the other connector tables.
-- 2. herd_ai_access(): for Settings → Connected AI. Lists herd mates whose live
--    AI connections can read accounts the caller shares: member name, app
--    names and dates only. Never ids of connections, scopes, tokens or usage.

-- ───────────────────────────────────────────────────────────────────────────
-- 1. One-time herd heads-up
-- ───────────────────────────────────────────────────────────────────────────

create table public.mcp_herd_ai_notices (
  herd_id uuid not null references public.herds (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  -- The member whose first connection triggered the notice (kept for support).
  about_user_id uuid references auth.users (id) on delete set null,
  notified_at timestamptz not null default now(),
  primary key (herd_id, recipient_id)
);

create index mcp_herd_ai_notices_recipient_idx on public.mcp_herd_ai_notices (recipient_id);
create index mcp_herd_ai_notices_about_idx on public.mcp_herd_ai_notices (about_user_id);

comment on table public.mcp_herd_ai_notices is
  'One-time "a herd mate connected an AI app" heads-up, per herd and recipient. Written only by claim_herd_ai_notices.';

alter table public.mcp_herd_ai_notices enable row level security;
revoke all on table public.mcp_herd_ai_notices from public, anon, authenticated;
grant select, insert, update, delete on table public.mcp_herd_ai_notices to service_role;
create policy no_client_access on public.mcp_herd_ai_notices
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- Called by tusky-oauth (service role) right after p_user approves a new AI
-- connection. Atomically records and returns the herd mates who have not been
-- told yet. Members who already keep their accounts out of herd AIs are
-- skipped and NOT recorded (the notice would not be true for them; if they
-- turn sharing back on, a later connection tells them).
create function public.claim_herd_ai_notices(p_user uuid)
returns table (recipient_id uuid, herd_id uuid, member_name text)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_herd uuid;
  v_name text;
begin
  select m.herd_id into v_herd from public.herd_members m where m.user_id = p_user;
  if v_herd is null then
    return;
  end if;
  select coalesce(nullif(btrim(p.display_name), ''), 'A herd mate') into v_name
    from public.profiles p where p.user_id = p_user;
  v_name := coalesce(v_name, 'A herd mate');

  return query
    with fresh as (
      insert into public.mcp_herd_ai_notices (herd_id, recipient_id, about_user_id)
      select v_herd, m.user_id, p_user
        from public.herd_members m
        left join public.profiles p on p.user_id = m.user_id
       where m.herd_id = v_herd
         and m.user_id <> p_user
         and coalesce(p.share_with_herd_ai, true)
      on conflict on constraint mcp_herd_ai_notices_pkey do nothing
      returning mcp_herd_ai_notices.recipient_id
    )
    select f.recipient_id, v_herd, v_name from fresh f;
end
$$;

revoke execute on function public.claim_herd_ai_notices(uuid) from public, anon, authenticated;
grant execute on function public.claim_herd_ai_notices(uuid) to service_role;
comment on function public.claim_herd_ai_notices(uuid) is
  'Service role only (tusky-oauth). Records and returns herd mates still owed the one-time herd AI heads-up.';

-- ───────────────────────────────────────────────────────────────────────────
-- 2. Herd AI access for Settings → Connected AI
-- ───────────────────────────────────────────────────────────────────────────

-- Live = not revoked and not paused for a lapsed plan (a paused connection
-- answers every tool with an upgrade message, so it reads nothing).
create function private.herd_ai_access()
returns table (
  member_name text,
  apps text[],
  first_connected_at timestamptz,
  last_used_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_herd uuid;
begin
  if not (select private.mcp_caller_ok()) then
    raise exception 'two_factor_proof_required' using errcode = '42501';
  end if;
  v_herd := (select private.my_herd_id());
  if v_herd is null then
    return;
  end if;
  return query
    select coalesce(nullif(btrim(p.display_name), ''), 'Herd mate') as member_name,
           array_agg(distinct c.display_name order by c.display_name) as apps,
           min(c.created_at) as first_connected_at,
           max(c.last_used_at) as last_used_at
      from public.herd_members m
      join public.mcp_connections c
        on c.user_id = m.user_id
       and c.revoked_at is null
       and c.entitlement_lapsed_at is null
      left join public.profiles p on p.user_id = m.user_id
     where m.herd_id = v_herd
       and m.user_id <> v_uid
     group by m.user_id, p.display_name
     order by 1;
end
$$;

revoke all on function private.herd_ai_access() from public, anon;
grant execute on function private.herd_ai_access() to authenticated, service_role;

create function public.herd_ai_access()
returns table (
  member_name text,
  apps text[],
  first_connected_at timestamptz,
  last_used_at timestamptz
)
language sql
stable
security invoker
set search_path = ''
as $$
  select * from private.herd_ai_access()
$$;

revoke all on function public.herd_ai_access() from public, anon;
grant execute on function public.herd_ai_access() to authenticated, service_role;
comment on function public.herd_ai_access() is
  'Invoker shell. The body is private.herd_ai_access. Herd mates whose live AI apps can read accounts the caller shares: names, app names and dates only.';
