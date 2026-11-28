-- Advisor: unindexed_foreign_keys (INFO), production project, 2026-11-28.
--
-- A foreign key is covered when some valid index starts with the FK columns in
-- order (the linter compares pg_index.indkey's leading entries to the
-- constraint's attnums). These 23 constraints had no such index. Nullable
-- columns get a partial index: a cascade looks up non-null keys, and the
-- partial index still has the same leading columns, so the linter accepts it.
--
-- Not dropped, even where a narrower index is now a leftmost-prefix duplicate:
--   accounts_item_id_idx beside (item_id, herd_id)
--   transactions_account_id_idx beside (account_id, herd_id)
--   transaction_questions_transaction beside (transaction_id, herd_id)
-- Dropping them is the unused-index advisor, which this migration does not touch.
--
-- 20261023180000 left accounts.owner_id, settlements.created_by,
-- transaction_questions.asked_by and recurring_streams.category_id alone as
-- small or cold. They are still on the advisor list, so they are indexed here.
-- Production row estimates that day were tiny (transactions about 4k, accounts
-- 12), and Supabase runs a migration inside a transaction, so CREATE INDEX
-- CONCURRENTLY is not available. The share lock is brief at that size.

create index accounts_item_herd_idx
  on public.accounts (item_id, herd_id);
create index accounts_owner_id_idx
  on public.accounts (owner_id) where owner_id is not null;

create index ai_category_cache_category_id_idx
  on public.ai_category_cache (category_id) where category_id is not null;
create index ai_custom_cache_category_id_idx
  on public.ai_custom_cache (category_id) where category_id is not null;

create index balance_snapshots_account_herd_idx
  on public.balance_snapshots (account_id, herd_id);
create index balance_snapshots_user_id_idx
  on public.balance_snapshots (user_id);

create index budgets_category_id_idx
  on public.budgets (category_id);
create index category_overrides_category_id_idx
  on public.category_overrides (category_id);
create index community_labels_category_id_idx
  on public.community_labels (category_id);

create index herd_invites_accepted_by_idx
  on public.herd_invites (accepted_by) where accepted_by is not null;
create index herd_invites_created_by_idx
  on public.herd_invites (created_by);

create index merchant_rules_category_id_idx
  on public.merchant_rules (category_id) where category_id is not null;

create index plaid_category_map_category_id_idx
  on public.plaid_category_map (category_id);
create index plaid_detailed_map_category_id_idx
  on public.plaid_detailed_map (category_id);

create index recurring_streams_account_herd_idx
  on public.recurring_streams (account_id, herd_id);
create index recurring_streams_category_id_idx
  on public.recurring_streams (category_id) where category_id is not null;
create index recurring_streams_user_id_idx
  on public.recurring_streams (user_id);

create index settlements_created_by_idx
  on public.settlements (created_by);
create index subscriptions_plan_idx
  on public.subscriptions (plan);

create index transaction_alerts_category_id_idx
  on public.transaction_alerts (category_id) where category_id is not null;
create index transaction_questions_asked_by_idx
  on public.transaction_questions (asked_by);
create index transaction_questions_transaction_herd_idx
  on public.transaction_questions (transaction_id, herd_id);

create index transactions_account_herd_idx
  on public.transactions (account_id, herd_id);
