-- Advisor: rls_enabled_no_policy (INFO), production project, 2026-11-28.
--
-- These eleven tables already have RLS on, zero policies, and grants for
-- service_role only (anon and authenticated were revoked). With no policy,
-- anon and authenticated can see no rows. That is the intended shape: bank
-- tokens, the AI and crowd caches, the Plaid log, push delivery, the MCP
-- connector, and the two-step session tables are server-only. The Data API
-- comment in 20261023160000 lists the same choice.
--
-- The linter's own remediation for an intentional lock is an explicit
-- rejection policy, so the finding is not "we forgot". The policy names
-- anon and authenticated and never matches a row. It does not grant either
-- role anything: they still have no table privileges.
--
-- service_role and postgres both have BYPASSRLS, so this policy is not
-- consulted for Edge Functions, cron, or migrations. Security-definer
-- triggers that write community_labels, and the other server writes, keep
-- running as the table owner.
--
-- The policy is permissive. While it is the only policy, every client
-- command fails the check. A later permissive allow would OR with it; the
-- grant revoke is what keeps the Data API closed either way.

do $policy$
declare
  t text;
begin
  for t in
    select unnest(array[
      'ai_category_cache',
      'ai_custom_cache',
      'community_labels',
      'mcp_connector_tokens',
      'mcp_connector_usage',
      'notification_log',
      'plaid_detailed_map',
      'plaid_events',
      'plaid_tokens',
      'two_factor_failures',
      'two_factor_sessions'
    ]::text[])
  loop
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
$policy$;
