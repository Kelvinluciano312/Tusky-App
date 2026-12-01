-- Changing the password from Settings (issue #98): wrong CURRENT passwords
-- are counted per user and reserved atomically, like two-step codes
-- (take_two_factor_attempt). Only the change-password Edge Function (service
-- role) touches this. A row is a reserved guess; the function deletes it once
-- the current password proves right, or when Auth could not check it at all.

create table public.password_change_attempts (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index password_change_attempts_user_idx on public.password_change_attempts (user_id, created_at);
comment on table public.password_change_attempts is
  'Reserved current-password guesses for change-password (service role only; short-lived).';

alter table public.password_change_attempts enable row level security;
-- Service role only; the explicit rejection policy matches 20261128172729.
create policy no_client_access on public.password_change_attempts
  for all to anon, authenticated using (false) with check (false);
revoke all on public.password_change_attempts from public, anon, authenticated;
grant select, insert, delete on public.password_change_attempts to service_role;

-- Returns the reserved attempt's id, or null when the user is out of guesses
-- within the window. Serialised per user with an advisory lock.
create function public.take_password_change_attempt(p_user uuid, p_max int, p_window_minutes int)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('password_change:' || p_user::text, 0));
  delete from public.password_change_attempts
    where user_id = p_user and created_at < now() - make_interval(mins => p_window_minutes);
  if (select count(*) from public.password_change_attempts where user_id = p_user) >= p_max then
    return null;
  end if;
  insert into public.password_change_attempts (user_id) values (p_user) returning id into v_id;
  return v_id;
end
$$;

revoke execute on function public.take_password_change_attempt(uuid, int, int) from public, anon, authenticated;
grant execute on function public.take_password_change_attempt(uuid, int, int) to service_role;
