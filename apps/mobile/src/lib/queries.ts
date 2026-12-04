import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { IdentityLike } from '@/lib/apple';
import type { FirstRunState } from '@/lib/first-run';
import { readFunctionError } from '@/lib/functions';
import type { MerchantRule, MerchantRules } from '@/lib/merchants';
import { passwordChangeMessage } from '@/lib/password-change';
import { herdPayer, type PlanDetail, type PlanLimits } from '@/lib/paywall';
import type { PresetLine } from '@/lib/presets';
import { orderQueue, reviewQueueFilter } from '@/lib/review';
import type { SharedLine } from '@/lib/settle';
import { supabase } from '@/lib/supabase';

export type Account = {
  id: string;
  item_id: string;
  name: string;
  official_name: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  current_balance: number | null;
  available_balance: number | null;
  iso_currency_code: string;
  hidden: boolean;
  /** Visible only to the member who connected it (Phase 9c). */
  is_private: boolean;
  /** Who connected it: the only member who can make it private. */
  user_id: string;
  /** Whose account it is (Phase 9d), the default payer of its transactions; null = Joint. */
  owner_id: string | null;
  /** Counts in net worth (Phase 10). Off keeps the account visible but out of the totals, unlike hidden. */
  in_totals: boolean;
};

const ACCOUNT_COLUMNS =
  'id, item_id, user_id, owner_id, name, official_name, mask, type, subtype, current_balance, available_balance, iso_currency_code, hidden, is_private, in_totals';


/**
 * Home's accounts. A disconnected (archived) bank's accounts are excluded in
 * SQL rather than filtered here, so the hero never counts them while the
 * banks list is still loading. `!inner` drops the row instead of nulling the
 * embed, the same idiom as the feed's `accounts!inner(hidden)`.
 */
export function useAccounts() {
  return useQuery({
    queryKey: ['accounts'],
    queryFn: async (): Promise<Account[]> => {
      // A bank's accounts arrive in one upsert and share a created_at. Ties come
      // back in physical order, and an UPDATE moves the row — so without the
      // tiebreakers, hiding an account made it jump to the top of the list.
      const { data, error } = await supabase
        .from('accounts')
        .select(`${ACCOUNT_COLUMNS}, plaid_items!inner(status)`)
        .neq('plaid_items.status', 'archived')
        .order('created_at', { ascending: true })
        .order('name', { ascending: true })
        .order('id', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Every account of one bank, hidden ones included — the bank screen is the one
 * place hidden accounts are listed, so they can be unhidden. Keyed under
 * ['accounts'] so every existing accounts invalidation covers it by prefix.
 */
export function useItemAccounts(itemId: string) {
  return useQuery({
    queryKey: ['accounts', itemId],
    queryFn: async (): Promise<Account[]> => {
      // Same tiebreakers as useAccounts, for the same reason.
      const { data, error } = await supabase
        .from('accounts')
        .select(ACCOUNT_COLUMNS)
        .eq('item_id', itemId)
        .order('created_at', { ascending: true })
        .order('name', { ascending: true })
        .order('id', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Every query whose rows `accounts.hidden` or a bank's presence filters in SQL.
 * Hiding an account, connecting or disconnecting a bank, and syncing must
 * refetch all of them, or one screen goes stale while the rest move.
 */
export const HIDDEN_DEPENDENT_KEYS = [['accounts'], ['transactions'], ['reports'], ['net_worth'], ['recurring'], ['settle']];

/**
 * Hide or unhide one account. Optimistic on the bank screen's list, because a
 * Switch that lags the finger reads as broken; rolled back if the write fails.
 */
export function useSetAccountHidden() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ accountId, hidden }: { accountId: string; itemId: string; hidden: boolean }) => {
      const { error } = await supabase.from('accounts').update({ hidden }).eq('id', accountId);
      if (error) throw error;
    },
    onMutate: async ({ accountId, itemId, hidden }) => {
      const key = ['accounts', itemId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Account[]>(key);
      queryClient.setQueryData<Account[]>(key, (old) =>
        old?.map((a) => (a.id === accountId ? { ...a, hidden } : a)),
      );
      return { previous };
    },
    onError: (_err, { itemId }, context) => {
      if (context?.previous) queryClient.setQueryData(['accounts', itemId], context.previous);
    },
    onSettled: () => {
      for (const queryKey of HIDDEN_DEPENDENT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

/**
 * Count an account in net worth, or not (Phase 10). Optimistic like hiding;
 * Home's total and the history chart refetch.
 */
export function useSetAccountInTotals() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ accountId, inTotals }: { accountId: string; itemId: string; inTotals: boolean }) => {
      const { error } = await supabase.from('accounts').update({ in_totals: inTotals }).eq('id', accountId);
      if (error) throw error;
    },
    onMutate: async ({ accountId, itemId, inTotals }) => {
      const key = ['accounts', itemId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Account[]>(key);
      queryClient.setQueryData<Account[]>(key, (old) =>
        old?.map((a) => (a.id === accountId ? { ...a, in_totals: inTotals } : a)),
      );
      return { previous };
    },
    onError: (_err, { itemId }, context) => {
      if (context?.previous) queryClient.setQueryData(['accounts', itemId], context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['net_worth'] });
    },
  });
}

export type ItemStatus ='active' | 'login_required' | 'archived';

export type PlaidItem = {
  id: string;
  institution_id: string | null;
  institution_name: string | null;
  status: ItemStatus;
  created_at: string;
  /** Who connected it: the only member who can reconnect or disconnect it. */
  user_id: string;
};

export function usePlaidItems() {
  return useQuery({
    queryKey: ['plaid_items'],
    queryFn: async (): Promise<PlaidItem[]> => {
      const { data, error } = await supabase
        .from('plaid_items')
        .select('id, institution_id, institution_name, status, created_at, user_id')
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

export type Category = {
  id: string;
  /** Built-ins only; a custom category has none. */
  slug: string | null;
  /** The user's name for it: their rename of a built-in, or their own category's. */
  name: string;
  kind: 'income' | 'expense' | 'transfer';
  icon: string;
  /** The user's colour for it, as with name. */
  color: string;
  sort_order: number;
  /** null for a group; a child's group otherwise. */
  parent_id: string | null;
  /** Hidden by this user: out of the picker and Budgets' suggestions; its transactions and budget stay. */
  hidden: boolean;
  /** The user's own category, always a child of a built-in group. */
  is_custom: boolean;
  /** A built-in this user renamed, recoloured or hid. Reset deletes the override. */
  overridden: boolean;
};

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    staleTime: 1000 * 60 * 60, // the taxonomy only changes with a migration
    queryFn: async (): Promise<Category[]> => {
      const { data, error } = await supabase
        .from('user_categories')
        .select('id, slug, name, kind, icon, color, sort_order, parent_id, hidden, is_custom, overridden')
        .order('sort_order', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

export type Transaction = {
  id: string;
  account_id: string;
  name: string;
  merchant_name: string | null;
  /** Plaid's stable merchant id when known; preferred key for transaction alerts. */
  merchant_entity_id: string | null;
  /** normalizeMerchant(merchant_name ?? name), generated in SQL; '' for a name with no letters. Merchant rules key on it. */
  merchant_key: string | null;
  logo_url: string | null;
  /** Positive = money in, negative = money out (inverted from Plaid on ingest). */
  amount: number;
  iso_currency_code: string;
  date: string;
  pending: boolean;
  category_id: string | null;
  category_is_manual: boolean;
  /** Where the category came from (Phase 12): manual, rule, learned, community, ai, plaid or fallback. */
  category_source: string;
  /** The user's memo (Phase 8); null when none. */
  notes: string | null;
  /**
   * Who spent it (9d; since 15d a tag only, never a debt). Null =
   * Joint, shared equally. Follows the account's owner until set by hand.
   */
  paid_by: string | null;
  paid_by_is_manual: boolean;
  /** A custom split (11b), member id -> percent; `paid_by` is then null. Null = none. */
  split: Record<string, number> | null;
  /** When it left the review queue (Phase 8); null = waiting. Pending rows are never queued. */
  reviewed_at: string | null;
  /** Herd member an open ask was sent to. Null = the shared unreviewed queue. */
  review_assignee: string | null;
  /** Herd member who answered an ask. Null when nobody has. */
  answered_by: string | null;
  /** Jev's review triage (12d): 0 routine, 1 worth a glance, 2 likely needs a fix. Null = not judged. */
  review_priority: number | null;
  /** Jev thinks this looks shared (12d, shared herds only). A hint: never a split. */
  split_suggested: boolean | null;
};

const PAGE_SIZE = 50;
type PageCursor = { date: string; id: string } | null;

const TRANSACTION_COLUMNS =
  'id, account_id, name, merchant_name, merchant_entity_id, merchant_key, logo_url, amount, iso_currency_code, date, pending, category_id, category_is_manual, category_source, notes, paid_by, paid_by_is_manual, split, reviewed_at, review_assignee, answered_by, review_priority, split_suggested';

/**
 * Keyset pagination on (date, id), NOT offset. Sync inserts rows while the user
 * scrolls; with OFFSET every insertion shifts later pages, duplicating and
 * skipping rows. The (herd_id, date desc, id desc) index serves this directly.
 *
 * Hidden accounts leave the feed as well as net worth, as in Monarch. `!inner`
 * makes the embedded filter drop the transaction rather than null the embed.
 */
export function useTransactions() {
  return useInfiniteQuery({
    queryKey: ['transactions'],
    initialPageParam: null as PageCursor,
    queryFn: async ({ pageParam }): Promise<Transaction[]> => {
      let query = supabase
        .from('transactions')
        .select(`${TRANSACTION_COLUMNS}, accounts!inner(hidden)`)
        .eq('accounts.hidden', false)
        .order('date', { ascending: false })
        .order('id', { ascending: false })
        .limit(PAGE_SIZE);

      if (pageParam) {
        query = query.or(
          `date.lt.${pageParam.date},and(date.eq.${pageParam.date},id.lt.${pageParam.id})`,
        );
      }

      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
    getNextPageParam: (lastPage): PageCursor => {
      if (lastPage.length < PAGE_SIZE) return null;
      const last = lastPage[lastPage.length - 1];
      return { date: last.date, id: last.id };
    },
  });
}

type TransactionPages = { pages: Transaction[][]; pageParams: unknown[] };

/**
 * Recategorize. A direct PostgREST write — no Plaid secret is involved, and the
 * column-level grant means only these two columns are writable by the client.
 */
export function useSetTransactionCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ transactionId, categoryId }: { transactionId: string; categoryId: string }) => {
      const { error } = await supabase
        .from('transactions')
        .update({ category_id: categoryId, category_is_manual: true })
        .eq('id', transactionId);
      if (error) throw error;
      // Phase 12a: teach the merchant's other unreviewed rows. Best effort: the
      // choice itself is saved, and the next sync learns from it anyway.
      const { error: learnError } = await supabase.functions.invoke('apply-learning', {
        body: { transaction_id: transactionId },
      });
      if (learnError) console.warn('apply-learning failed', (await readFunctionError(learnError)).message);
    },
    onMutate: async ({ transactionId, categoryId }) => {
      await queryClient.cancelQueries({ queryKey: ['transactions'] });
      const previous = queryClient.getQueryData<TransactionPages>(['transactions']);
      queryClient.setQueryData<TransactionPages>(['transactions'], (old) =>
        !old ? old : {
          ...old,
          pages: old.pages.map((page) =>
            page.map((t) =>
              t.id === transactionId
                ? { ...t, category_id: categoryId, category_is_manual: true, category_source: 'manual' }
                : t,
            ),
          ),
        },
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(['transactions'], context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      // Budgets and reports read the same rows through a view; without this a
      // recategorized transaction moves the feed and leaves the budget bar stale.
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      // Only expenses count toward settle-up (11b), so a category can move a balance.
      queryClient.invalidateQueries({ queryKey: ['settle'] });
    },
  });
}

export type MonthlyTotal = {
  /** 'YYYY-MM-01' — the view truncates every date to the first of its month. */
  month: string;
  category_id: string | null;
  iso_currency_code: string;
  /** Ledger sign, so expenses are NEGATIVE. Read it through `spentFor`. */
  total: number;
  transaction_count: number;
};

/**
 * Monthly spend per category, from the `monthly_category_totals` view. Hidden
 * accounts are excluded in SQL, matching the feed and net worth.
 *
 * The key is the repo's first parameterized one. Its `'reports'` prefix is load
 * bearing: `invalidateQueries({ queryKey: ['reports'] })` then covers every range
 * any screen has cached, which is what keeps budgets in step with the feed.
 */
export function useMonthlyTotals(from: string, to: string, enabled = true) {
  return useQuery({
    // A caller that is mounted but not showing (the preset sheet) passes false,
    // so its window is fetched when it opens rather than on every visit.
    enabled,
    queryKey: ['reports', from, to],
    queryFn: async (): Promise<MonthlyTotal[]> => {
      const { data, error } = await supabase
        .from('monthly_category_totals')
        .select('month, category_id, iso_currency_code, total, transaction_count')
        .gte('month', from)
        .lte('month', to);
      if (error) throw error;
      return data;
    },
  });
}

/** A `monthly_person_totals` row (Phase 11a): monthly_category_totals, split by whose expense it was. */
export type MonthlyPersonTotal = MonthlyTotal & {
  /** Null = Joint. */
  paid_by: string | null;
};

/** Monthly spend per person and category, for Reports' "By person" card. Under `'reports'`, like the above. */
export function useMonthlyPersonTotals(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: ['reports', 'person', from, to],
    enabled,
    queryFn: async (): Promise<MonthlyPersonTotal[]> => {
      const { data, error } = await supabase
        .from('monthly_person_totals')
        .select('month, paid_by, category_id, iso_currency_code, total, transaction_count')
        .gte('month', from)
        .lte('month', to);
      if (error) throw error;
      return data;
    },
  });
}

export type Budget = {
  id: string;
  category_id: string;
  /** Always positive: what you intend to spend, not a signed ledger entry. */
  amount: number;
};

export function useBudgets() {
  return useQuery({
    queryKey: ['budgets'],
    queryFn: async (): Promise<Budget[]> => {
      const { data, error } = await supabase
        .from('budgets')
        .select('id, category_id, amount')
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Create or change the budget for a category — one amount per category, applied
 * to every month.
 *
 * `herd_id` is deliberately absent from the payload. PostgREST builds the insert
 * column list from the payload's keys, so an omitted column takes its default
 * (`private.my_herd_id()`) rather than null, and Postgres resolves defaults before
 * ON CONFLICT arbitration. That keeps the repo's rule that no client query ever
 * names an owner, with the RLS with-check doing the actual enforcing.
 */
export function useSetBudget() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ categoryId, amount }: { categoryId: string; amount: number }) => {
      const { error } = await supabase
        .from('budgets')
        .upsert({ category_id: categoryId, amount }, { onConflict: 'herd_id,category_id' });
      if (error) throw error;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['budgets'] });
    },
  });
}

export function useDeleteBudget() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (budgetId: string) => {
      const { error } = await supabase.from('budgets').delete().eq('id', budgetId);
      if (error) throw error;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['budgets'] });
    },
  });
}

/**
 * Apply a preset (Phase 13): the herd's budgets are replaced by these lines in
 * one transaction, so a dropped connection never leaves half a budget. The
 * function is security invoker, so the same herd policies as every other write
 * apply. Reports refresh too: the bars on Budgets read the totals view.
 */
export function useReplaceBudgets() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (lines: PresetLine[]) => {
      const { error } = await supabase.rpc('replace_budgets', {
        p_lines: lines.map((l) => ({ category_id: l.categoryId, amount: l.amount })),
      });
      if (error) throw error;
    },
    // onSettled, not onSuccess: a failed replace may still have deleted before
    // it failed to insert (the transaction protects the database, not this
    // cache), so refetching after an error is what keeps the screen honest.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['budgets'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
    },
  });
}

export type NetWorthPoint = {
  /** 'YYYY-MM-DD'. */
  date: string;
  /** Already signed and filtered by the view: credit and loan count against you. */
  net_worth: number;
};

/**
 * Net worth per day, from the `daily_net_worth` view. Only days a sync ran have
 * a row — gaps are real, not interpolated.
 *
 * The order is not optional. The view has no ORDER BY, its group-by yields an
 * arbitrary aggregate order, and PostgREST adds no default; a polyline fed
 * unordered rows draws a scribble. The limit is not optional either: PostgREST's
 * max_rows truncates SILENTLY, and under ascending order it is the newest points
 * that vanish — a chart frozen weeks in the past with no error anywhere.
 */
export function useNetWorthHistory(from: string, to: string) {
  return useQuery({
    queryKey: ['net_worth', from, to],
    queryFn: async (): Promise<NetWorthPoint[]> => {
      const { data, error } = await supabase
        .from('daily_net_worth')
        .select('date, net_worth')
        .gte('date', from)
        .lte('date', to)
        .order('date', { ascending: true })
        .limit(400);
      if (error) throw error;
      return data;
    },
  });
}

export type RecurringStream = {
  id: string;
  account_id: string;
  name: string;
  /** The same key as transactions.merchant_key, so a merchant's rename shows here too. */
  merchant_key: string;
  category_id: string | null;
  direction: 'outflow' | 'inflow';
  frequency: 'weekly' | 'biweekly' | 'monthly';
  /** Ledger sign, like Transaction.amount: bills are negative. */
  average_amount: number;
  last_amount: number;
  previous_amount: number;
  /** |last| − |previous|, only when a fixed price moved; positive = costs (or pays) more. */
  amount_change: number | null;
  last_date: string;
  /** 'YYYY-MM-DD' — predicted; may be in the past if a charge is late. */
  next_date: string;
  dismissed: boolean;
};

const STREAM_COLUMNS =
  'id, account_id, name, merchant_key, category_id, direction, frequency, average_amount, last_amount, previous_amount, amount_change, last_date, next_date, dismissed';

/**
 * Recurring streams, written by detection at the end of each sync. Hidden
 * accounts drop out exactly as they do from the feed — `!inner` makes the
 * embedded filter drop the row rather than null the embed.
 */
export function useRecurringStreams() {
  return useQuery({
    queryKey: ['recurring'],
    queryFn: async (): Promise<RecurringStream[]> => {
      const { data, error } = await supabase
        .from('recurring_streams')
        .select(`${STREAM_COLUMNS}, accounts!inner(hidden)`)
        .eq('accounts.hidden', false)
        .order('next_date', { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * "Not recurring" and its undo. The column grant makes `dismissed` the only
 * thing a client can write, and detection never touches it, so it sticks.
 */
export function useSetStreamDismissed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, dismissed }: { id: string; dismissed: boolean }) => {
      const { error } = await supabase.from('recurring_streams').update({ dismissed }).eq('id', id);
      if (error) throw error;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['recurring'] });
    },
  });
}

/** What a category edit changes on screen. Names resolve on the client, so these three are enough. */
const CATEGORY_EDIT_KEYS = [['categories'], ['reports'], ['budgets']];

export type CategoryPatch = { name?: string | null; color?: string | null; hidden?: boolean };

/**
 * Rename, recolour or hide a built-in for this user; a null patch resets it
 * (deletes the override). The upsert names only the patched columns, so the
 * others keep their stored values. Optimistic on `hidden`, so the switch
 * never lags.
 */
export function useCategoryOverride() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ categoryId, patch }: { categoryId: string; patch: CategoryPatch | null }) => {
      const { error } =
        patch === null
          ? await supabase.from('category_overrides').delete().eq('category_id', categoryId)
          : await supabase
              .from('category_overrides')
              .upsert({ category_id: categoryId, ...patch }, { onConflict: 'herd_id,category_id' });
      if (error) throw error;
    },
    onMutate: async ({ categoryId, patch }) => {
      const hidden = patch?.hidden;
      if (hidden === undefined) return {};
      await queryClient.cancelQueries({ queryKey: ['categories'] });
      const previous = queryClient.getQueryData<Category[]>(['categories']);
      queryClient.setQueryData<Category[]>(['categories'], (old) =>
        old?.map((c) => (c.id === categoryId ? { ...c, hidden } : c)),
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(['categories'], context.previous);
    },
    onSettled: () => {
      for (const queryKey of CATEGORY_EDIT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

/**
 * Add a custom category under a group. The payload names exactly the granted
 * columns; herd_id, kind and sort_order come from defaults and the tree trigger.
 */
export function useCreateCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ parentId, name, icon, color }: { parentId: string; name: string; icon: string; color: string }) => {
      const { error } = await supabase.from('categories').insert({ parent_id: parentId, name, icon, color });
      if (error) throw error;
    },
    onSettled: () => {
      for (const queryKey of CATEGORY_EDIT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** Edit one of the user's own categories. RLS refuses a built-in. */
export function useUpdateCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, name, icon, color }: { id: string; name: string; icon: string; color: string }) => {
      const { error } = await supabase.from('categories').update({ name, icon, color }).eq('id', id);
      if (error) throw error;
    },
    onSettled: () => {
      for (const queryKey of CATEGORY_EDIT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

/**
 * Delete one of the user's own categories through delete-category, which
 * moves its transactions and streams to the group first. Everything that
 * shows a category id can change.
 */
export function useDeleteCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (categoryId: string): Promise<{ moved: number }> => {
      const { data, error } = await supabase.functions.invoke('delete-category', {
        body: { category_id: categoryId },
      });
      if (error) {
        const { message } = await readFunctionError(error);
        throw new Error(message ?? 'Could not delete the category. Try again in a moment.');
      }
      return { moved: (data as { moved?: number } | null)?.moved ?? 0 };
    },
    onSettled: () => {
      for (const queryKey of [...CATEGORY_EDIT_KEYS, ...HIDDEN_DEPENDENT_KEYS]) {
        queryClient.invalidateQueries({ queryKey });
      }
    },
  });
}

/** How many of the user's transactions sit in one category, for the delete confirmation. */
export async function countCategoryTransactions(categoryId: string): Promise<number> {
  const { count, error } = await supabase
    .from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('category_id', categoryId);
  if (error) throw error;
  return count ?? 0;
}

/** The user's merchant rules, by merchant_key: renames and "always categorize as". Read-only; writes go through set-merchant-rule. */
export function useMerchantRules() {
  return useQuery({
    queryKey: ['merchant_rules'],
    queryFn: async (): Promise<MerchantRules> => {
      const { data, error } = await supabase.from('merchant_rules').select('merchant_key, category_id, display_name');
      if (error) throw error;
      return new Map((data as MerchantRule[]).map((r) => [r.merchant_key, r]));
    },
  });
}

/** What a rule write can change: names everywhere, and categories on the merchant's past rows. */
const RULE_DEPENDENT_KEYS = [['merchant_rules'], ['transactions'], ['reports'], ['recurring']];

/**
 * Set or clear one merchant's rule. An omitted field keeps its stored value,
 * null clears it; the function deletes the rule once both are null, and
 * re-resolves the merchant's non-manual rows when the category part changes.
 */
export function useSetMerchantRule() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      merchantKey: string;
      categoryId?: string | null;
      displayName?: string | null;
    }): Promise<{ updated: number }> => {
      const { data, error } = await supabase.functions.invoke('set-merchant-rule', {
        body: { merchant_key: input.merchantKey, category_id: input.categoryId, display_name: input.displayName },
      });
      if (error) {
        const { message } = await readFunctionError(error);
        throw new Error(message ?? 'Could not save the rule. Try again in a moment.');
      }
      return { updated: (data as { updated?: number } | null)?.updated ?? 0 };
    },
    onSettled: () => {
      for (const queryKey of RULE_DEPENDENT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

export type TransactionDetail = Transaction & {
  accounts: { name: string; mask: string | null; owner_id: string | null; is_private: boolean; hidden: boolean } | null;
};

/** One transaction, with its account, for the detail screen. Under ['transactions'], so every feed invalidation refreshes it. */
export function useTransaction(id: string) {
  return useQuery({
    queryKey: ['transactions', 'detail', id],
    queryFn: async (): Promise<TransactionDetail> => {
      const { data, error } = await supabase
        .from('transactions')
        .select(`${TRANSACTION_COLUMNS}, accounts(name, mask, owner_id, is_private, hidden)`)
        .eq('id', id)
        .single();
      if (error) throw error;
      return data as unknown as TransactionDetail;
    },
  });
}

// The review queue (Phase 8): unreviewed, posted rows on shown accounts, plus a
// row someone asked me about (review_assignee). Pending rows post under a new
// id, so they wait. An open ask is not in anyone else's queue.

async function reviewQueueUserId(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id ?? null;
}

/** How many transactions wait for my review. Under ['transactions'], so syncs and edits refresh it. */
export function useReviewCount() {
  return useQuery({
    queryKey: ['transactions', 'review-count'],
    queryFn: async (): Promise<number> => {
      const me = await reviewQueueUserId();
      let query = supabase
        .from('transactions')
        .select('id, accounts!inner(hidden)', { count: 'exact', head: true })
        .eq('pending', false)
        .eq('accounts.hidden', false);
      query = me
        ? query.or(reviewQueueFilter(me))
        : query.is('reviewed_at', null).is('review_assignee', null);
      const { count, error } = await query;
      if (error) throw error;
      return count ?? 0;
    },
  });
}

const REVIEW_BATCH = 200;

/**
 * The queue's ids, most likely fixes first (12d), else oldest first, snapshotted
 * once per visit. Deliberately NOT under ['transactions']: marking a card
 * reviewed invalidates that key, and a live queue would drop the card being
 * swiped. Cards read their row through useTransaction, which does stay live.
 */
export function useReviewQueue() {
  return useQuery({
    queryKey: ['review-queue'],
    staleTime: Infinity,
    gcTime: 0,
    queryFn: async (): Promise<string[]> => {
      const me = await reviewQueueUserId();
      let query = supabase
        .from('transactions')
        .select('id, review_priority, accounts!inner(hidden)')
        .eq('pending', false)
        .eq('accounts.hidden', false)
        .order('date', { ascending: true })
        .order('id', { ascending: true })
        .limit(REVIEW_BATCH);
      query = me
        ? query.or(reviewQueueFilter(me))
        : query.is('reviewed_at', null).is('review_assignee', null);
      const { data, error } = await query;
      if (error) throw error;
      // Rows a herd mate asked me about come first (15d), even outside the batch.
      // The filter above already drops asks meant for someone else.
      const asked = me
        ? await supabase
            .from('transaction_questions')
            .select('transaction_id')
            .eq('asked_to', me)
            .is('resolved_at', null)
            .order('created_at', { ascending: true })
        : { data: [], error: null };
      if (asked.error) throw asked.error;
      return orderQueue(
        data,
        (asked.data ?? []).map((q) => q.transaction_id as string),
      );
    },
  });
}

// Questions (Phase 15d): one herd mate asks another what a transaction was.
// Under ['transactions'], so every edit that might answer one refreshes them
// (the database resolves a question when its addressee changes the category,
// tags who spent it, splits, writes the memo, or reviews the row).

export type Question = {
  id: string;
  transaction_id: string;
  asked_by: string;
  asked_to: string;
  body: string | null;
  created_at: string;
};

/** Open questions on one transaction. */
export function useTransactionQuestions(transactionId: string | undefined) {
  return useQuery({
    queryKey: ['transactions', 'questions', 'on', transactionId],
    enabled: !!transactionId,
    queryFn: async (): Promise<Question[]> => {
      const { data, error } = await supabase
        .from('transaction_questions')
        .select('id, transaction_id, asked_by, asked_to, body, created_at')
        .eq('transaction_id', transactionId!)
        .is('resolved_at', null)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data as Question[];
    },
  });
}

/** Open questions waiting on me, oldest first. */
export function useMyQuestions(userId: string | undefined) {
  return useQuery({
    queryKey: ['transactions', 'questions', 'mine', userId],
    enabled: !!userId,
    queryFn: async (): Promise<Question[]> => {
      const { data, error } = await supabase
        .from('transaction_questions')
        .select('id, transaction_id, asked_by, asked_to, body, created_at')
        .eq('asked_to', userId!)
        .is('resolved_at', null)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data as Question[];
    },
  });
}

/** Open questions I asked someone else, oldest first. */
export function useQuestionsIAsked(userId: string | undefined) {
  return useQuery({
    queryKey: ['transactions', 'questions', 'asked', userId],
    enabled: !!userId,
    queryFn: async (): Promise<Question[]> => {
      const { data, error } = await supabase
        .from('transaction_questions')
        .select('id, transaction_id, asked_by, asked_to, body, created_at')
        .eq('asked_by', userId!)
        .is('resolved_at', null)
        .order('created_at', { ascending: true });
      if (error) throw error;
      return data as Question[];
    },
  });
}

export function useAskQuestion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ transactionId, askedTo, body }: { transactionId: string; askedTo: string; body: string | null }) => {
      const { error } = await supabase
        .from('transaction_questions')
        .insert({ transaction_id: transactionId, asked_to: askedTo, body });
      if (error) throw error;
    },
    // Asking requeues the row server-side, so the feed's check mark and the count move too.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['transactions'] }),
  });
}

/** Close a question without answering it, or take back one I asked. */
export function useDismissQuestion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, asker }: { id: string; asker: boolean }) => {
      const { error } = asker
        ? await supabase.from('transaction_questions').delete().eq('id', id)
        : await supabase.from('transaction_questions').update({ resolved_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
    },
    // Taking an ask back, or dismissing it, returns the row to the shared queue.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['transactions'] }),
  });
}

export function useMarkReviewed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (transactionId: string) => {
      const { error } = await supabase
        .from('transactions')
        .update({ reviewed_at: new Date().toISOString() })
        .eq('id', transactionId);
      if (error) throw error;
    },
    // Only the count (and a question it may have answered, 15d) shows review
    // state; refetching the feed per swipe is waste.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions', 'review-count'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'questions'] });
    },
  });
}

/**
 * Review or un-review one transaction from its own screen. Un-reviewing puts it
 * back in the queue. Refreshes the feed (its check marks) and the count.
 */
export function useSetReviewed() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ transactionId, reviewed }: { transactionId: string; reviewed: boolean }) => {
      const { error } = await supabase
        .from('transactions')
        .update({ reviewed_at: reviewed ? new Date().toISOString() : null })
        .eq('id', transactionId);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['transactions'] }),
  });
}

export function useSetTransactionNotes() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ transactionId, notes }: { transactionId: string; notes: string | null }) => {
      const { error } = await supabase.from('transactions').update({ notes }).eq('id', transactionId);
      if (error) throw error;
    },
    onMutate: async ({ transactionId, notes }) => {
      const queryKey = ['transactions', 'detail', transactionId];
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<TransactionDetail>(queryKey);
      if (previous) queryClient.setQueryData<TransactionDetail>(queryKey, { ...previous, notes });
      return { previous };
    },
    onError: (_err, { transactionId }, context) => {
      if (context?.previous) queryClient.setQueryData(['transactions', 'detail', transactionId], context.previous);
    },
    // A memo can answer an ask, which reviews the row for the herd.
    onSettled: (_data, _err, { transactionId }) => {
      queryClient.invalidateQueries({ queryKey: ['transactions', 'detail', transactionId] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'questions'] });
      queryClient.invalidateQueries({ queryKey: ['transactions', 'review-count'] });
    },
  });
}


export type Profile = { user_id: string; display_name: string; ai_categorize: boolean; two_factor: boolean };

/** The signed-in user's profile (Phase 9a). Created at signup by a trigger, so it always exists. */
/**
 * The sign-in methods linked to this account (Phase 17): "email", "apple", or both.
 * Read from Supabase Auth, so it covers an Apple account that never set a password.
 */
export function useIdentities(userId: string | undefined) {
  return useQuery({
    queryKey: ['identities', userId],
    enabled: !!userId,
    queryFn: async (): Promise<IdentityLike[]> => {
      const { data, error } = await supabase.auth.getUserIdentities();
      if (error) throw error;
      return data.identities.map((i) => ({ provider: i.provider, identity_data: i.identity_data ?? null }));
    },
  });
}

export function useProfile(userId: string | undefined) {
  return useQuery({
    queryKey: ['profile', userId],
    enabled: !!userId,
    queryFn: async (): Promise<Profile> => {
      const { data, error } = await supabase
        .from('profiles')
        .select('user_id, display_name, ai_categorize, two_factor')
        .eq('user_id', userId!)
        .single();
      if (error) throw error;
      return data;
    },
  });
}

/** The signed-in user's plan (Phase 14): my_plan() plus their own row (window, status, store, plan, expiry). */
export function usePlan(userId: string | undefined) {
  return useQuery({
    queryKey: ['plan'],
    enabled: !!userId,
    queryFn: async (): Promise<PlanDetail> => {
      const [plan, sub] = await Promise.all([
        supabase.rpc('my_plan').single(),
        supabase.from('subscriptions').select('over_limit_since, status, store, plan, expires_at').eq('user_id', userId!).maybeSingle(),
      ]);
      if (plan.error) throw plan.error;
      if (sub.error) throw sub.error;
      return {
        ...(plan.data as Omit<PlanDetail, 'over_limit_since' | 'status' | 'store' | 'own_plan' | 'own_expires_at'>),
        over_limit_since: sub.data?.over_limit_since ?? null,
        status: sub.data?.status ?? null,
        store: sub.data?.store ?? null,
        own_plan: sub.data?.plan ?? null,
        own_expires_at: sub.data?.expires_at ?? null,
      };
    },
  });
}

/** Every plan's limits (Phase 14c): the paywall's lines come from here, not from the app. */
export function usePlanLimits() {
  return useQuery({
    queryKey: ['plans'],
    queryFn: async (): Promise<PlanLimits[]> => {
      const { data, error } = await supabase.from('plans').select('id, max_banks, history_days, scope').order('rank');
      if (error) throw error;
      return data as PlanLimits[];
    },
  });
}

/** Who pays for the herd's Tusk Herd. RLS shows me only herd mates' Tusk Herd rows. */
export function useHerdPayer(userId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['plan', 'payer'],
    enabled: !!userId && enabled,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await supabase
        .from('subscriptions').select('user_id, status, expires_at').eq('plan', 'tusk_herd');
      if (error) throw error;
      return herdPayer(data ?? [], userId!, new Date());
    },
  });
}

export function useSetDisplayName() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, displayName }: { userId: string; displayName: string }) => {
      const { error } = await supabase.from('profiles').update({ display_name: displayName }).eq('user_id', userId);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['profile'] }),
  });
}

/**
 * The AI fallback switch (12b). Off by default: nothing reaches a model until
 * someone asks for it. Whether a herd may use it at all is decided server-side
 * in `aiAllowed`, never here.
 */
export function useSetAiCategorize() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ userId, enabled }: { userId: string; enabled: boolean }) => {
      const { error } = await supabase.from('profiles').update({ ai_categorize: enabled }).eq('user_id', userId);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['profile'] }),
  });
}

/**
 * Two-step sign-in (16e): switch it on or off. `set_two_factor` refuses unless
 * the session already proved a fresh emailed code, so the caller verifies the
 * code first (`confirmLoginCode`). Both the profile and the gate read the flag.
 */
export function useSetTwoFactor() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (on: boolean) => {
      const { error } = await supabase.rpc('set_two_factor', { p_on: on });
      if (error) throw error;
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['first-run'] });
    },
  });
}

/**
 * Crowd labels (12c): whether this user shares their category choices, with
 * no name attached, to the pool every Tusky user benefits from. Written only
 * through `set_consent`, which deletes what they shared when they withdraw.
 */
export function useCrowdConsent(userId: string | undefined) {
  return useQuery({
    queryKey: ['consent', 'crowd_labels', userId],
    enabled: !!userId,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase
        .from('consents')
        .select('id')
        .eq('user_id', userId!)
        .eq('kind', 'crowd_labels')
        .is('withdrawn_at', null)
        .maybeSingle();
      if (error) throw error;
      return !!data;
    },
  });
}

/**
 * The first-run gate (Phase 15c): which terms version this user accepted, and
 * whether they finished the first-run steps.
 */
export function useFirstRun(userId: string | undefined) {
  return useQuery({
    queryKey: ['first-run', userId],
    enabled: !!userId,
    queryFn: async (): Promise<FirstRunState> => {
      const [profile, terms] = await Promise.all([
        supabase.from('profiles').select('onboarded_at, two_factor').eq('user_id', userId!).single(),
        supabase
          .from('consents')
          .select('version')
          .eq('user_id', userId!)
          .eq('kind', 'terms')
          .is('withdrawn_at', null)
          .maybeSingle(),
      ]);
      if (profile.error) throw profile.error;
      if (terms.error) throw terms.error;
      const twoFactor = profile.data.two_factor === true;
      // Has the server verified this session? Asked only when two-step is on.
      let secondStepDone: boolean | null = null;
      if (twoFactor) {
        const { data, error } = await supabase.rpc('my_second_step_done');
        if (error) throw error;
        secondStepDone = data === true;
      }
      return {
        termsVersion: terms.data?.version ?? null,
        onboarded: profile.data.onboarded_at !== null,
        twoFactor,
        secondStepDone,
      };
    },
  });
}

export function useAcceptTerms() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (version: string) => {
      const { error } = await supabase.rpc('accept_terms', { p_version: version });
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['first-run'] }),
  });
}

export function useFinishOnboarding() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (userId: string) => {
      const { error } = await supabase
        .from('profiles')
        .update({ onboarded_at: new Date().toISOString() })
        .eq('user_id', userId);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['first-run'] }),
  });
}

export function useSetCrowdConsent() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (granted: boolean) => {
      const { error } = await supabase.rpc('set_consent', { p_kind: 'crowd_labels', p_granted: granted });
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['consent'] }),
  });
}

// Herds (Phase 9c). Reads go straight to the tables (RLS shows the caller's
// herd only); invites, joining, leaving and removing go through the `herd`
// function.

export type HerdMember = { user_id: string; role: 'owner' | 'member'; joined_at: string; display_name: string };
export type Herd = { id: string; name: string; members: HerdMember[] };

/** The caller's herd with its members, oldest first. Every user has one. */
export function useHerd() {
  return useQuery({
    queryKey: ['herd'],
    queryFn: async (): Promise<Herd> => {
      // No foreign key joins members to profiles (both point at auth.users), so three reads.
      const [herd, members, profiles] = await Promise.all([
        supabase.from('herds').select('id, name').single(),
        supabase.from('herd_members').select('user_id, role, joined_at').order('joined_at'),
        supabase.from('profiles').select('user_id, display_name'),
      ]);
      if (herd.error) throw herd.error;
      if (members.error) throw members.error;
      if (profiles.error) throw profiles.error;
      const names = new Map(profiles.data.map((p) => [p.user_id, p.display_name as string]));
      return {
        ...herd.data,
        members: members.data.map((m) => ({
          ...(m as Omit<HerdMember, 'display_name'>),
          display_name: names.get(m.user_id) ?? 'Member',
        })),
      };
    },
  });
}

export type HerdInvite = { code: string; expires_at: string };

/** Open invites: not used yet and not expired. */
export function useHerdInvites() {
  return useQuery({
    queryKey: ['herd', 'invites'],
    queryFn: async (): Promise<HerdInvite[]> => {
      const { data, error } = await supabase
        .from('herd_invites')
        .select('code, expires_at')
        .is('accepted_at', null)
        .gt('expires_at', new Date().toISOString())
        .order('created_at');
      if (error) throw error;
      return data;
    },
  });
}

/** Owner only (RLS refuses anyone else, so the update changes no row). */
export function useRenameHerd() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ herdId, name }: { herdId: string; name: string }) => {
      const { data, error } = await supabase.from('herds').update({ name }).eq('id', herdId).select('id');
      if (error) throw error;
      if (data.length === 0) throw new Error('Only the herd owner can rename it.');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['herd'] }),
  });
}

async function callHerd<T>(body: Record<string, unknown>, fallback: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke('herd', { body });
  if (error) {
    const { message } = await readFunctionError(error);
    throw new Error(message ?? fallback);
  }
  return data as T;
}

export function useCreateInvite() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => callHerd<HerdInvite>({ action: 'create_invite' }, 'Could not create an invite.'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['herd', 'invites'] }),
  });
}

export function useRevokeInvite() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (code: string) => callHerd({ action: 'revoke_invite', code }, 'Could not cancel the invite.'),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['herd', 'invites'] }),
  });
}

export type InvitePreview = {
  herd_name: string;
  inviter_name: string;
  member_count: number;
  expires_at: string;
  /** Why the caller can't join, or null. */
  blocked: string | null;
};

export function useInvitePreview(code: string | null) {
  return useQuery({
    queryKey: ['invite-preview', code],
    enabled: !!code,
    retry: false,
    gcTime: 0,
    queryFn: () => callHerd<InvitePreview>({ action: 'preview_invite', code }, 'Could not open this invite.'),
  });
}

/**
 * Joining, leaving and being removed change whose data every screen shows, so
 * each resets the whole cache: every query drops its data and refetches.
 */
function useResetAll() {
  const queryClient = useQueryClient();
  return () => queryClient.resetQueries();
}

export function useJoinHerd() {
  const resetAll = useResetAll();

  return useMutation({
    mutationFn: (input: { code: string; privateAccountIds: string[] }) =>
      callHerd<{ herd_id: string; hidden_account_ids: string[] }>(
        { action: 'join', code: input.code, private_account_ids: input.privateAccountIds },
        'Could not join the herd.',
      ),
    onSuccess: () => resetAll(),
  });
}

export function useLeaveHerd() {
  const resetAll = useResetAll();

  return useMutation({
    mutationFn: () => callHerd({ action: 'leave' }, 'Could not leave the herd.'),
    onSuccess: () => resetAll(),
  });
}

export function useRemoveMember() {
  const resetAll = useResetAll();

  return useMutation({
    mutationFn: (userId: string) =>
      callHerd({ action: 'remove_member', user_id: userId }, 'Could not remove them.'),
    onSuccess: () => resetAll(),
  });
}

/**
 * Whose account it is (Phase 9d). The database re-applies the new owner as
 * payer to every row of the account nobody set by hand, so transactions refetch.
 */
export function useSetAccountOwner() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ accountId, ownerId }: { accountId: string; itemId: string; ownerId: string | null }) => {
      const { error } = await supabase.from('accounts').update({ owner_id: ownerId }).eq('id', accountId);
      if (error) throw error;
    },
    onMutate: async ({ accountId, itemId, ownerId }) => {
      const key = ['accounts', itemId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Account[]>(key);
      queryClient.setQueryData<Account[]>(key, (old) =>
        old?.map((a) => (a.id === accountId ? { ...a, owner_id: ownerId } : a)),
      );
      return { previous };
    },
    onError: (_err, { itemId }, context) => {
      if (context?.previous) queryClient.setQueryData(['accounts', itemId], context.previous);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      // A new owner re-applies to the account's rows (9d), which moves spending
      // by person, and is who paid for them (11b), which moves balances.
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['settle'] });
    },
  });
}

/**
 * Who one transaction was for, set by hand: a person, Joint (`paidBy` null), or
 * a custom split (`split`, 11b). It no longer follows the account's owner.
 * Choosing a person or Joint clears any split; saving a split makes `paid_by`
 * null (the database does too).
 */
export function useSetPaidBy() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ transactionId, paidBy, split = null }: PaidByChoice) => {
      const { error } = await supabase
        .from('transactions')
        .update({ paid_by: split ? null : paidBy, paid_by_is_manual: true, split })
        .eq('id', transactionId);
      if (error) throw error;
    },
    onMutate: async ({ transactionId, paidBy, split = null }) => {
      const queryKey = ['transactions', 'detail', transactionId];
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<TransactionDetail>(queryKey);
      if (previous) {
        queryClient.setQueryData<TransactionDetail>(queryKey, {
          ...previous,
          paid_by: split ? null : paidBy,
          paid_by_is_manual: true,
          split,
        });
      }
      return { previous };
    },
    onError: (_err, { transactionId }, context) => {
      if (context?.previous) queryClient.setQueryData(['transactions', 'detail', transactionId], context.previous);
    },
    // The whole prefix, not just the detail: the feed filters by payer, Reports
    // totals by person (11a), and balances follow it (11b).
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['settle'] });
    },
  });
}

type PaidByChoice = { transactionId: string; paidBy: string | null; split?: Record<string, number> | null };

// Settle-up (11b). Everything lives under ['settle'], which every mutation that
// can move a balance invalidates: who a purchase was for, an account's owner,
// hiding or privacy, a category, and settlements themselves.

/** A `shared_lines` row: one purchase that makes someone owe someone. */
export type SharedLineDetail = SharedLine & {
  category_id: string | null;
  merchant_name: string | null;
  name: string;
};

export function useSharedLines(enabled = true) {
  return useQuery({
    queryKey: ['settle', 'lines'],
    enabled,
    queryFn: async (): Promise<SharedLineDetail[]> => {
      const { data, error } = await supabase
        .from('shared_lines')
        .select('id, date, amount, funded_by, paid_by, split, category_id, merchant_name, name')
        .order('date', { ascending: false })
        .order('id', { ascending: false });
      if (error) throw error;
      return data as SharedLineDetail[];
    },
  });
}

export type SettlementRow = {
  id: string;
  from_user: string;
  to_user: string;
  amount: number;
  date: string;
  note: string | null;
  created_by: string;
  created_at: string;
};

export function useSettlements(enabled = true) {
  return useQuery({
    queryKey: ['settle', 'settlements'],
    enabled,
    queryFn: async (): Promise<SettlementRow[]> => {
      const { data, error } = await supabase
        .from('settlements')
        .select('id, from_user, to_user, amount, date, note, created_by, created_at')
        .order('date', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Record a payment between two members: it moves the balance by its amount. */
export function useRecordSettlement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (s: { from_user: string; to_user: string; amount: number; note: string | null }) => {
      const { error } = await supabase.from('settlements').insert(s);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['settle'] }),
  });
}

/** Undo a recorded payment. */
export function useDeleteSettlement() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('settlements').delete().eq('id', id);
      if (error) throw error;
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['settle'] }),
  });
}

/**
 * Make an account private (visible to you alone) or shared with the herd. Only
 * its connector may; a trigger refuses anyone else. Optimistic on the bank
 * screen, like hiding.
 */
export function useSetAccountPrivate() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ accountId, isPrivate }: { accountId: string; itemId: string; isPrivate: boolean }) => {
      const { error } = await supabase.from('accounts').update({ is_private: isPrivate }).eq('id', accountId);
      if (error) throw error;
    },
    onMutate: async ({ accountId, itemId, isPrivate }) => {
      const key = ['accounts', itemId];
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<Account[]>(key);
      queryClient.setQueryData<Account[]>(key, (old) =>
        old?.map((a) => (a.id === accountId ? { ...a, is_private: isPrivate } : a)),
      );
      return { previous };
    },
    onError: (_err, { itemId }, context) => {
      if (context?.previous) queryClient.setQueryData(['accounts', itemId], context.previous);
    },
    onSettled: () => {
      for (const queryKey of HIDDEN_DEPENDENT_KEYS) queryClient.invalidateQueries({ queryKey });
    },
  });
}

/**
 * Delete my account (Phase 14d). The server removes every bank at Plaid first;
 * if one fails, nothing is deleted and trying again finishes the job.
 */
export type DeleteAccountProof =
  | { password: string }
  | { apple: { identity_token: string; authorization_code: string } };

/**
 * Change the password from Settings (issue #98). The server checks the current
 * password, limits wrong guesses, refuses breached passwords, and signs out every
 * other device; this session stays signed in.
 */
export function useChangePassword() {
  return useMutation({
    mutationFn: async (input: { current: string; next: string }): Promise<{ signedOutOthers: boolean }> => {
      const { data, error } = await supabase.functions.invoke('change-password', {
        body: { current_password: input.current, new_password: input.next },
      });
      if (!error) return { signedOutOthers: (data as { signed_out_others?: boolean } | null)?.signed_out_others !== false };
      const { status, message, body } = await readFunctionError(error);
      if (status === 401) throw new Error(passwordChangeMessage('session_expired'));
      // readFunctionError already reworded the two-step case into a sentence.
      if (message && !/^[a-z_]+$/.test(message)) throw new Error(message);
      throw new Error(passwordChangeMessage(message, body));
    },
  });
}

export function useDeleteAccount() {
  return useMutation({
    // The server checks the proof before it touches anything (Phase 16d): a password, or a fresh Apple sign-in (Phase 17).
    mutationFn: async (proof: DeleteAccountProof) => {
      const { error } = await supabase.functions.invoke('delete-account', { body: proof });
      if (!error) return;
      const { message } = await readFunctionError(error);
      if (message === 'wrong_password') throw new Error('That password is not right. Nothing was deleted.');
      if (message === 'apple_unverified') throw new Error("Apple could not confirm it's you. Nothing was deleted.");
      if (message === 'plaid_failed') {
        throw new Error('A bank could not be disconnected at Plaid, so nothing was deleted. Try again in a few minutes.');
      }
      if (message === 'busy') throw new Error('A bank is syncing right now. Try again in a minute.');
      throw new Error('Your account could not be deleted. Try again in a moment.');
    },
  });
}
