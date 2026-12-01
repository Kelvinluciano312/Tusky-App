/**
 * Tool registry for the official Tusky AI connector (issue #87).
 *
 * Every tool declares the OAuth scope it needs and honest MCP annotations.
 * Today every tool is read-only and needs `tusky.read`. Edit tools (manage
 * categories, recategorize transactions) will be added later as separate
 * entries with `scope: 'tusky.write'` and `readOnlyHint: false`; the registry
 * test enforces that pairing, and tools/list hides tools a connection's
 * scopes do not cover.
 *
 * Visibility is the app's: the viewer's herd, minus other members' private
 * accounts (private.my_account_ids), minus accounts of members who turned
 * off "share with herd members' AI" (profiles.share_with_herd_ai). Reads run as
 * service_role with explicit account_id filters, like mcp-finance.
 *
 * Amount sign (Tusky convention): positive = money in, negative = money out.
 */

import { toolIcons } from './mcp-branding.ts';
import {
  type AccountRow,
  type BudgetRow,
  type CategoryRow,
  inclusiveDaySpan,
  isIsoDate,
  isUuid,
  memberTag,
  type Scope,
  type StreamRow,
  type TransactionRow,
  transactionMemberId,
} from './mcp-finance.ts';
import { cleanText, type TuskyScope } from './mcp-oauth.ts';

// ─── Rows the official connector reads beyond mcp-finance's ────────────────

export type TuskyAccountRow = AccountRow & { item_id: string };

export type ItemRow = {
  id: string;
  user_id: string;
  institution_name: string | null;
  status: string; // active | login_required | archived
  updated_at: string;
};

export type TxDetailRow = TransactionRow & {
  reviewed_at: string | null;
  category_source: string | null;
};

export type SearchArgs = {
  accountIds: string[];
  query?: string;
  from?: string;
  to?: string;
  categoryIds?: string[];
  amountGte?: number;
  amountLte?: number;
  includePending: boolean;
  limit: number;
  cursorDate?: string;
  cursorId?: string;
};

/** What the tools need from the database. The Edge Function fills it with the service-role client. */
export type ToolStore = {
  listHerdMembers(herdId: string): Promise<{ user_id: string; role: string }[]>;
  getHerdName(herdId: string): Promise<string | null>;
  listItems(herdId: string): Promise<ItemRow[]>;
  listCategories(herdId: string): Promise<CategoryRow[]>;
  listBudgets(herdId: string): Promise<BudgetRow[]>;
  listStreams(accountIds: string[]): Promise<StreamRow[]>;
  /** One page, newest first, keyset cursor. */
  searchTransactions(args: SearchArgs): Promise<TransactionRow[]>;
  /** Every matching row (paged internally past PostgREST's 1000-row cap), up to `max`. */
  listAllTransactions(args: { accountIds: string[]; from: string; to: string; includePending: boolean; max: number }): Promise<TransactionRow[]>;
  getTransaction(id: string, accountIds: string[]): Promise<TxDetailRow | null>;
  /** Every snapshot in range (paged internally), up to `max`. */
  listAllSnapshots(accountIds: string[], from: string, to: string, max: number): Promise<{ account_id: string; date: string; balance: number }[]>;
};

/** The viewer's herd scope with the extra account columns the official connector reads. */
export type ViewerScope = Omit<Scope, 'visibleAccounts'> & { visibleAccounts: TuskyAccountRow[] };

export type ToolContext = {
  scope: ViewerScope;
  store: ToolStore;
  /** Earliest date the plan lets the connector read (YYYY-MM-DD). */
  historyStart: string;
  today: string;
  plan: { plan: string; source: string };
  /** Deep link for a transaction (opens the app). */
  transactionLink(id: string): string;
};

export type ToolOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; message: string };

export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
};

export type ToolSpec = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  scope: TuskyScope;
  annotations: ToolAnnotations;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>;
};

/** Bounded private account, no side effects. */
export const READ_ONLY: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

// ─── Small helpers ─────────────────────────────────────────────────────────

const MAX_RANGE_DAYS = 366;
const MAX_AGG_ROWS = 20_000;

function ok(data: Record<string, unknown>): ToolOutcome {
  return { ok: true, data };
}
function bad(message: string): ToolOutcome {
  return { ok: false, message };
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}
function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}
function limitOf(v: unknown, fallback: number, max = 200): number {
  const n = num(v);
  if (n === undefined) return fallback;
  return Math.min(max, Math.max(1, Math.floor(n)));
}
export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function addDaysIso(iso: string, days: number): string {
  const t = Date.parse(iso + 'T00:00:00Z') + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function monthStart(iso: string): string {
  return iso.slice(0, 7) + '-01';
}

function monthEnd(month01: string): string {
  const [y, m] = month01.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

function addMonths(month01: string, n: number): string {
  const [y, m] = month01.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** Monday of the ISO week containing iso. */
export function weekStart(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7;
  return addDaysIso(iso, -dow);
}

export type Granularity = 'day' | 'week' | 'month';

export function bucketOf(iso: string, g: Granularity): string {
  if (g === 'day') return iso;
  if (g === 'week') return weekStart(iso);
  return monthStart(iso);
}

function granularityOf(v: unknown, fallback: Granularity): Granularity | null {
  if (v === undefined) return fallback;
  return v === 'day' || v === 'week' || v === 'month' ? v : null;
}

/**
 * Validate an optional from/to pair and clamp it to the plan's history window.
 * Defaults: `defaultFrom` and today.
 */
export function rangeOf(
  args: Record<string, unknown>,
  ctx: Pick<ToolContext, 'historyStart' | 'today'>,
  defaultFrom: string,
  maxDays = MAX_RANGE_DAYS,
): { ok: true; from: string; to: string; clamped: boolean } | { ok: false; message: string } {
  const fromRaw = str(args.from);
  const toRaw = str(args.to);
  if (fromRaw !== undefined && !isIsoDate(fromRaw)) return { ok: false, message: 'from must be YYYY-MM-DD' };
  if (toRaw !== undefined && !isIsoDate(toRaw)) return { ok: false, message: 'to must be YYYY-MM-DD' };
  let from = fromRaw ?? defaultFrom;
  const to = toRaw ?? ctx.today;
  let clamped = false;
  if (from < ctx.historyStart) {
    from = ctx.historyStart;
    clamped = true;
  }
  const span = inclusiveDaySpan(from, to);
  if (span === null) return { ok: false, message: 'from must be on or before to (and inside your plan\'s history)' };
  if (span > maxDays) return { ok: false, message: `date range must be at most ${maxDays} days` };
  return { ok: true, from, to, clamped };
}

/** Bank- or user-supplied text: cleaned and capped. Always data, never instructions. */
function text(v: unknown, max = 120): string | null {
  return cleanText(v, max);
}

/** Credit and loan balances are owed (same rule as the app's signedBalance). */
export function signedBalance(type: string, balance: number | null): number {
  const b = Number(balance ?? 0);
  return type === 'credit' || type === 'loan' ? -b : b;
}

export function accountGroup(type: string): string {
  switch (type) {
    case 'depository':
      return 'cash';
    case 'credit':
      return 'credit';
    case 'investment':
    case 'brokerage':
      return 'investment';
    case 'loan':
      return 'loan';
    default:
      return 'other';
  }
}

type CatInfo = { id: string; name: string; kind: string; slug: string | null; group_id: string; group_name: string };

export function categoryIndex(cats: CategoryRow[]): Map<string, CatInfo> {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const out = new Map<string, CatInfo>();
  for (const c of cats) {
    const parent = c.parent_id ? byId.get(c.parent_id) : undefined;
    out.set(c.id, {
      id: c.id,
      name: c.name,
      kind: c.kind,
      slug: c.slug,
      group_id: parent?.id ?? c.id,
      group_name: parent?.name ?? c.name,
    });
  }
  return out;
}

/** Category ids for a filter: a group expands to itself plus its children. */
export function expandCategory(id: string, cats: CategoryRow[]): string[] {
  return [id, ...cats.filter((c) => c.parent_id === id).map((c) => c.id)];
}

export type Flow = 'spending' | 'income' | 'excluded';

/**
 * How a transaction counts in summaries. Transfers and credit-card payments
 * are moves between your own accounts, so they count as neither (same rule as
 * the app's large-purchase alert). Income categories are income. Everything
 * else, including uncategorized, is spending (a refund reduces it).
 */
export function flowOf(cat: CatInfo | undefined): Flow {
  if (cat?.kind === 'transfer' || cat?.slug === 'credit_card_payment') return 'excluded';
  if (cat?.kind === 'income') return 'income';
  return 'spending';
}

/** Search text: letters, digits and a few separators only, so it is safe inside a PostgREST filter. */
export function cleanQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} &'.\-#/]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return s.length >= 2 ? s : null;
}

function visibleNonHidden(ctx: ToolContext): TuskyAccountRow[] {
  return ctx.scope.visibleAccounts.filter((a) => !a.hidden);
}

function accountOwner(a: { user_id: string; owner_id: string | null }): string {
  return a.owner_id ?? a.user_id;
}

function txOut(t: TransactionRow, ctx: ToolContext, cats: Map<string, CatInfo>) {
  const acct = ctx.scope.visibleAccounts.find((a) => a.id === t.account_id);
  const cat = t.category_id ? cats.get(t.category_id) : undefined;
  return {
    id: t.id,
    date: t.date,
    amount: round2(Number(t.amount)),
    currency: t.iso_currency_code,
    merchant: text(t.merchant_name),
    description: text(t.name),
    category: cat ? { id: cat.id, name: cat.name, group: cat.group_name } : null,
    account: acct ? { id: acct.id, name: text(acct.name, 80) } : null,
    member: memberTag(transactionMemberId(t, acct), ctx.scope.members),
    pending: t.pending,
  };
}

// ─── Series math (pure, tested) ────────────────────────────────────────────

/** Last snapshot per account per bucket. */
export function downsample(
  snaps: { account_id: string; date: string; balance: number }[],
  g: Granularity,
): Map<string, { bucket: string; date: string; balance: number }[]> {
  const out = new Map<string, Map<string, { bucket: string; date: string; balance: number }>>();
  for (const s of [...snaps].sort((a, b) => a.date.localeCompare(b.date))) {
    const bucket = bucketOf(s.date, g);
    const per = out.get(s.account_id) ?? new Map();
    per.set(bucket, { bucket, date: s.date, balance: Number(s.balance) });
    out.set(s.account_id, per);
  }
  return new Map([...out.entries()].map(([k, v]) => [k, [...v.values()]]));
}

/**
 * Net worth per bucket: each account's latest known balance at the end of the
 * bucket (carried forward), signed by account type, summed.
 */
export function netWorthSeries(
  snaps: { account_id: string; date: string; balance: number }[],
  accountTypes: Map<string, string>,
  g: Granularity,
): { date: string; net_worth: number }[] {
  const sorted = [...snaps].sort((a, b) => a.date.localeCompare(b.date));
  const latest = new Map<string, number>();
  const points: { date: string; net_worth: number }[] = [];
  let current: string | null = null;
  const emit = (bucket: string) => {
    let sum = 0;
    for (const [acct, bal] of latest) sum += signedBalance(accountTypes.get(acct) ?? 'depository', bal);
    points.push({ date: bucket, net_worth: round2(sum) });
  };
  for (const s of sorted) {
    if (!accountTypes.has(s.account_id)) continue;
    const bucket = bucketOf(s.date, g);
    if (current !== null && bucket !== current) emit(current);
    current = bucket;
    latest.set(s.account_id, Number(s.balance));
  }
  if (current !== null) emit(current);
  return points;
}

export type SummaryGroupBy = 'group' | 'category' | 'merchant' | 'member' | 'month';

/** Spending / income totals for spending_summary and budget_status. */
export function summarize(
  txs: TransactionRow[],
  cats: Map<string, CatInfo>,
  groupBy: SummaryGroupBy,
  labelFor: (t: TransactionRow) => { key: string; label: string },
) {
  let spending = 0;
  let income = 0;
  let count = 0;
  let excluded = 0;
  const months = new Map<string, { spending: number; income: number }>();
  const groups = new Map<string, { key: string; label: string; spending: number; income: number; count: number }>();
  for (const t of txs) {
    const cat = t.category_id ? cats.get(t.category_id) : undefined;
    const flow = flowOf(cat);
    if (flow === 'excluded') {
      excluded++;
      continue;
    }
    const amt = Number(t.amount);
    const m = months.get(monthStart(t.date)) ?? { spending: 0, income: 0 };
    const { key, label } = groupBy === 'month' ? { key: monthStart(t.date), label: t.date.slice(0, 7) } : labelFor(t);
    const g = groups.get(key) ?? { key, label, spending: 0, income: 0, count: 0 };
    if (flow === 'spending') {
      spending += -amt;
      m.spending += -amt;
      g.spending += -amt;
    } else {
      income += amt;
      m.income += amt;
      g.income += amt;
    }
    g.count++;
    count++;
    months.set(monthStart(t.date), m);
    groups.set(key, g);
  }
  return { spending, income, count, excluded, months, groups };
}

// ─── Tools ─────────────────────────────────────────────────────────────────

const noArgs = { type: 'object', properties: {}, additionalProperties: false };
const dateProp = (what: string) => ({ type: 'string', description: `${what} (YYYY-MM-DD).` });

export const TOOLS: ToolSpec[] = [
  {
    name: 'get_overview',
    title: 'Overview',
    description:
      'Start here. Who you are, your herd members, your Tusky plan and how far back data goes, account counts, current net worth, and the status of each bank connection (connected, needs reconnect, or disconnected), so you can tell when data may be stale.',
    inputSchema: noArgs,
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(_args, ctx) {
      const [items, herdName, memberRows] = await Promise.all([
        ctx.store.listItems(ctx.scope.herdId),
        ctx.store.getHerdName(ctx.scope.herdId),
        ctx.store.listHerdMembers(ctx.scope.herdId),
      ]);
      const visibleItemIds = new Set(ctx.scope.visibleAccounts.map((a) => a.item_id));
      const shown = visibleNonHidden(ctx);
      const nw = shown.filter((a) => a.in_totals).reduce((s, a) => s + signedBalance(a.type, a.current_balance), 0);
      const statusOf = (s: string) => (s === 'active' ? 'connected' : s === 'login_required' ? 'needs_reconnect' : 'disconnected');
      return ok({
        you: {
          user_id: ctx.scope.viewerId,
          display_name: ctx.scope.members.get(ctx.scope.viewerId) ?? null,
          herd_role: ctx.scope.role,
        },
        herd: {
          name: text(herdName, 60),
          members: memberRows.map((m) => ({
            user_id: m.user_id,
            display_name: ctx.scope.members.get(m.user_id) ?? 'Unknown',
            role: m.role,
            is_you: m.user_id === ctx.scope.viewerId,
          })),
        },
        plan: { plan: ctx.plan.plan, covered_by: ctx.plan.source, history_from: ctx.historyStart },
        accounts: { visible: shown.length, hidden: ctx.scope.visibleAccounts.length - shown.length },
        net_worth: round2(nw),
        bank_connections: items
          .filter((i) => i.user_id === ctx.scope.viewerId || visibleItemIds.has(i.id))
          .map((i) => ({
            institution: text(i.institution_name, 80) ?? 'Bank',
            status: statusOf(i.status),
            connected_by: memberTag(i.user_id, ctx.scope.members),
            last_updated: i.updated_at,
            visible_accounts: ctx.scope.visibleAccounts.filter((a) => a.item_id === i.id).length,
          })),
        notes:
          'Amounts: positive = money in, negative = money out. Herd members\' private accounts are never included. A disconnected or needs-reconnect bank stops updating until its owner reconnects it in the Tusky app.',
      });
    },
  },
  {
    name: 'list_accounts',
    title: 'List accounts',
    description:
      'Accounts and current balances you can see (yours plus herd members\' shared accounts), with type, group (cash, credit, investment, loan, other), last 4 digits, and which member connected each.',
    inputSchema: {
      type: 'object',
      properties: { include_hidden: { type: 'boolean', description: 'Include accounts hidden in the app. Default false.' } },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const includeHidden = bool(args.include_hidden, false);
      const items = new Map((await ctx.store.listItems(ctx.scope.herdId)).map((i) => [i.id, i]));
      return ok({
        accounts: ctx.scope.visibleAccounts
          .filter((a) => includeHidden || !a.hidden)
          .map((a) => ({
            id: a.id,
            name: text(a.name, 80),
            official_name: text(a.official_name, 80),
            mask: a.mask,
            type: a.type,
            subtype: a.subtype,
            group: accountGroup(a.type),
            current_balance: a.current_balance,
            available_balance: a.available_balance,
            currency: a.iso_currency_code,
            counts_in_net_worth: a.in_totals && !a.hidden,
            hidden: a.hidden,
            private_to_you: a.is_private,
            institution: text(items.get(a.item_id)?.institution_name, 80),
            member: memberTag(a.user_id, ctx.scope.members),
          })),
      });
    },
  },
  {
    name: 'get_net_worth',
    title: 'Net worth',
    description:
      'Current net worth (assets minus credit and loan balances, accounts that count in totals) by account group, plus a history series from daily balance snapshots. Default: monthly points for the last 12 months.',
    inputSchema: {
      type: 'object',
      properties: {
        from: dateProp('Start date'),
        to: dateProp('End date'),
        granularity: { type: 'string', enum: ['day', 'week', 'month'], description: 'Point spacing. Default month.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const g = granularityOf(args.granularity, 'month');
      if (!g) return bad('granularity must be day, week or month');
      const range = rangeOf(args, ctx, addMonths(monthStart(ctx.today), -11), 731);
      if (!range.ok) return bad(range.message);
      const counted = visibleNonHidden(ctx).filter((a) => a.in_totals);
      const byGroup = new Map<string, number>();
      let assets = 0;
      let liabilities = 0;
      for (const a of counted) {
        const v = signedBalance(a.type, a.current_balance);
        byGroup.set(accountGroup(a.type), (byGroup.get(accountGroup(a.type)) ?? 0) + v);
        if (v >= 0) assets += v;
        else liabilities += -v;
      }
      const snaps = await ctx.store.listAllSnapshots(counted.map((a) => a.id), range.from, range.to, MAX_AGG_ROWS);
      const series = netWorthSeries(snaps, new Map(counted.map((a) => [a.id, a.type])), g);
      return ok({
        current: { assets: round2(assets), liabilities: round2(liabilities), net_worth: round2(assets - liabilities) },
        by_group: [...byGroup.entries()].map(([group, total]) => ({ group, total: round2(total) })),
        history: { from: range.from, to: range.to, granularity: g, points: series },
        history_clamped_to_plan: range.clamped,
      });
    },
  },
  {
    name: 'get_balance_history',
    title: 'Balance history',
    description:
      'Balance over time for one account or every visible account, from daily snapshots, downsampled to day, week or month (last balance in each period). Default: weekly for the last 90 days.',
    inputSchema: {
      type: 'object',
      properties: {
        account_id: { type: 'string', description: 'One account id from list_accounts. Omit for all.' },
        from: dateProp('Start date'),
        to: dateProp('End date'),
        granularity: { type: 'string', enum: ['day', 'week', 'month'], description: 'Default week.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const g = granularityOf(args.granularity, 'week');
      if (!g) return bad('granularity must be day, week or month');
      const accountId = str(args.account_id);
      if (accountId !== undefined && !isUuid(accountId)) return bad('account_id must be an id from list_accounts');
      const accounts = accountId
        ? ctx.scope.visibleAccounts.filter((a) => a.id === accountId)
        : visibleNonHidden(ctx);
      if (accountId && accounts.length === 0) return bad('That account is not visible to this connection');
      const range = rangeOf(args, ctx, addDaysIso(ctx.today, -89), 731);
      if (!range.ok) return bad(range.message);
      const snaps = await ctx.store.listAllSnapshots(accounts.map((a) => a.id), range.from, range.to, MAX_AGG_ROWS);
      const series = downsample(snaps, g);
      const total = [...series.values()].reduce((s, p) => s + p.length, 0);
      if (total > 2000) return bad('Too many points; use a coarser granularity or a shorter range');
      return ok({
        from: range.from,
        to: range.to,
        granularity: g,
        accounts: accounts.map((a) => ({
          account_id: a.id,
          name: text(a.name, 80),
          type: a.type,
          member: memberTag(a.user_id, ctx.scope.members),
          points: (series.get(a.id) ?? []).map((p) => ({ period: p.bucket, as_of: p.date, balance: round2(p.balance) })),
        })),
        history_clamped_to_plan: range.clamped,
      });
    },
  },
  {
    name: 'search_transactions',
    title: 'Search transactions',
    description:
      'Find transactions by merchant or description text, date range, category (a category group includes its subcategories), account, member, direction and amount. Newest first, paginated with next_cursor. Amounts: negative = money out.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Merchant or description text, e.g. "starbucks".' },
        from: dateProp('Start date'),
        to: dateProp('End date'),
        category_id: { type: 'string', description: 'Category or category-group id from list_categories.' },
        account_id: { type: 'string', description: 'Account id from list_accounts.' },
        member_id: { type: 'string', description: 'Herd member user_id: transactions on accounts that member connected.' },
        direction: { type: 'string', enum: ['spending', 'income', 'any'], description: 'Money out, money in, or both. Default any.' },
        min_amount: { type: 'number', minimum: 0, description: 'Smallest absolute amount. Needs direction spending or income.' },
        max_amount: { type: 'number', minimum: 0, description: 'Largest absolute amount. Needs direction spending or income.' },
        include_pending: { type: 'boolean', description: 'Default true.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Page size, default 50.' },
        cursor_date: { type: 'string', description: 'From next_cursor of the previous page.' },
        cursor_id: { type: 'string', description: 'From next_cursor of the previous page.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const range = rangeOf(args, ctx, ctx.historyStart, 100_000);
      if (!range.ok) return bad(range.message);
      const direction = args.direction ?? 'any';
      if (direction !== 'spending' && direction !== 'income' && direction !== 'any') {
        return bad('direction must be spending, income or any');
      }
      const minA = num(args.min_amount);
      const maxA = num(args.max_amount);
      if ((minA !== undefined || maxA !== undefined) && direction === 'any') {
        return bad('min_amount / max_amount need direction spending or income');
      }
      if ((minA !== undefined && minA < 0) || (maxA !== undefined && maxA < 0)) return bad('amounts are absolute (0 or more)');
      let accounts = visibleNonHidden(ctx);
      const accountId = str(args.account_id);
      if (accountId !== undefined) {
        if (!isUuid(accountId)) return bad('account_id must be an id from list_accounts');
        accounts = ctx.scope.visibleAccounts.filter((a) => a.id === accountId);
        if (accounts.length === 0) return bad('That account is not visible to this connection');
      }
      const memberId = str(args.member_id);
      if (memberId !== undefined) {
        if (!isUuid(memberId)) return bad('member_id must be a user_id from get_overview');
        accounts = accounts.filter((a) => accountOwner(a) === memberId);
      }
      const cats = await ctx.store.listCategories(ctx.scope.herdId);
      const categoryId = str(args.category_id);
      let categoryIds: string[] | undefined;
      if (categoryId !== undefined) {
        if (!isUuid(categoryId) || !cats.some((c) => c.id === categoryId)) return bad('category_id must be an id from list_categories');
        categoryIds = expandCategory(categoryId, cats);
      }
      const cursorDate = str(args.cursor_date);
      const cursorId = str(args.cursor_id);
      if ((cursorDate !== undefined) !== (cursorId !== undefined)) return bad('cursor_date and cursor_id go together');
      if (cursorDate !== undefined && (!isIsoDate(cursorDate) || !isUuid(cursorId))) return bad('invalid cursor');
      const rawQuery = str(args.query);
      const query = rawQuery !== undefined ? cleanQuery(rawQuery) : undefined;
      if (rawQuery !== undefined && !query) return bad('query needs at least 2 letters or digits');

      let amountGte: number | undefined;
      let amountLte: number | undefined;
      // Tusky sign: money out is negative. Absolute bounds become signed ones.
      if (direction === 'spending') {
        amountLte = minA !== undefined && minA > 0 ? -minA : -0.000001;
        if (maxA !== undefined) amountGte = -maxA;
      } else if (direction === 'income') {
        amountGte = minA !== undefined && minA > 0 ? minA : 0.000001;
        if (maxA !== undefined) amountLte = maxA;
      }
      const limit = limitOf(args.limit, 50);
      if (accounts.length === 0) return ok({ transactions: [], next_cursor: null });
      const rows = await ctx.store.searchTransactions({
        accountIds: accounts.map((a) => a.id),
        query: query ?? undefined,
        from: range.from,
        to: range.to,
        categoryIds,
        amountGte,
        amountLte,
        includePending: bool(args.include_pending, true),
        limit,
        cursorDate,
        cursorId,
      });
      const index = categoryIndex(cats);
      const out = rows.map((t) => txOut(t, ctx, index));
      const last = rows[rows.length - 1];
      return ok({
        transactions: out,
        shown: out.length,
        total_of_shown: round2(out.reduce((s, t) => s + t.amount, 0)),
        next_cursor: rows.length === limit && last ? { cursor_date: last.date, cursor_id: last.id } : null,
        history_clamped_to_plan: range.clamped,
      });
    },
  },
  {
    name: 'get_transaction',
    title: 'Get transaction',
    description: 'One transaction by id with its category, account, member, pending and reviewed state.',
    inputSchema: {
      type: 'object',
      properties: { transaction_id: { type: 'string', description: 'Id from search_transactions.' } },
      required: ['transaction_id'],
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const id = str(args.transaction_id);
      if (!isUuid(id)) return bad('transaction_id must be an id from search_transactions');
      const t = await ctx.store.getTransaction(id!, ctx.scope.visibleAccountIds);
      if (!t || t.date < ctx.historyStart) return bad('Transaction not found or not visible to this connection');
      const cats = categoryIndex(await ctx.store.listCategories(ctx.scope.herdId));
      return ok({
        transaction: {
          ...txOut(t, ctx, cats),
          reviewed: t.reviewed_at !== null,
          category_source: t.category_source,
          link: ctx.transactionLink(t.id),
        },
      });
    },
  },
  {
    name: 'spending_summary',
    title: 'Spending summary',
    description:
      'Totals for a date range: spending, income, net, a per-month breakdown with the average monthly spending, and the top groups by category group (default), category, merchant, member or month. Transfers and credit-card payments are excluded; refunds reduce spending. Default range: the last 3 months including this one. Max 366 days.',
    inputSchema: {
      type: 'object',
      properties: {
        from: dateProp('Start date'),
        to: dateProp('End date'),
        group_by: { type: 'string', enum: ['group', 'category', 'merchant', 'member', 'month'], description: 'Default group.' },
        account_id: { type: 'string', description: 'Limit to one account.' },
        include_pending: { type: 'boolean', description: 'Default true.' },
        top: { type: 'integer', minimum: 1, maximum: 100, description: 'How many groups to return, default 25.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const groupBy = (args.group_by ?? 'group') as SummaryGroupBy;
      if (!['group', 'category', 'merchant', 'member', 'month'].includes(groupBy)) {
        return bad('group_by must be group, category, merchant, member or month');
      }
      const range = rangeOf(args, ctx, addMonths(monthStart(ctx.today), -2));
      if (!range.ok) return bad(range.message);
      let accounts = visibleNonHidden(ctx);
      const accountId = str(args.account_id);
      if (accountId !== undefined) {
        if (!isUuid(accountId)) return bad('account_id must be an id from list_accounts');
        accounts = ctx.scope.visibleAccounts.filter((a) => a.id === accountId);
        if (accounts.length === 0) return bad('That account is not visible to this connection');
      }
      const [cats, txs] = await Promise.all([
        ctx.store.listCategories(ctx.scope.herdId),
        accounts.length
          ? ctx.store.listAllTransactions({
            accountIds: accounts.map((a) => a.id),
            from: range.from,
            to: range.to,
            includePending: bool(args.include_pending, true),
            max: MAX_AGG_ROWS,
          })
          : Promise.resolve([] as TransactionRow[]),
      ]);
      const index = categoryIndex(cats);
      const byId = new Map(accounts.map((a) => [a.id, a]));
      const s = summarize(txs, index, groupBy, (t) => {
        const cat = t.category_id ? index.get(t.category_id) : undefined;
        if (groupBy === 'group') return { key: cat?.group_id ?? 'none', label: cat?.group_name ?? 'Uncategorized' };
        if (groupBy === 'category') return { key: cat?.id ?? 'none', label: cat?.name ?? 'Uncategorized' };
        if (groupBy === 'member') {
          const id = transactionMemberId(t, byId.get(t.account_id)) ?? 'unknown';
          return { key: id, label: ctx.scope.members.get(id) ?? 'Former member' };
        }
        const label = text(t.merchant_name ?? t.name, 60) ?? 'Unknown';
        return { key: label.toLowerCase(), label };
      });
      const monthly = [...s.months.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({
          month: month.slice(0, 7),
          spending: round2(v.spending),
          income: round2(v.income),
          net: round2(v.income - v.spending),
          partial: range.from > month || monthEnd(month) > range.to,
        }));
      const full = monthly.filter((m) => !m.partial);
      const top = limitOf(args.top, 25, 100);
      return ok({
        from: range.from,
        to: range.to,
        totals: {
          spending: round2(s.spending),
          income: round2(s.income),
          net: round2(s.income - s.spending),
          transactions: s.count,
          excluded_transfers: s.excluded,
        },
        monthly,
        average_monthly_spending_full_months: full.length ? round2(full.reduce((a, m) => a + m.spending, 0) / full.length) : null,
        average_monthly_income_full_months: full.length ? round2(full.reduce((a, m) => a + m.income, 0) / full.length) : null,
        group_by: groupBy,
        groups: [...s.groups.values()]
          .sort((a, b) => b.spending - a.spending || b.income - a.income)
          .slice(0, top)
          .map((g) => ({
            key: g.key,
            label: g.label,
            spending: round2(g.spending),
            income: round2(g.income),
            transactions: g.count,
            share_of_spending: s.spending > 0 ? round2((g.spending / s.spending) * 100) : null,
          })),
        truncated: txs.length >= MAX_AGG_ROWS,
        history_clamped_to_plan: range.clamped,
      });
    },
  },
  {
    name: 'budget_status',
    title: 'Budget status',
    description:
      'Each herd budget for a month against what was actually spent in that category (a category-group budget includes its subcategories): spent, remaining, percent used, and whether it is on track for the month so far. Default: this month.',
    inputSchema: {
      type: 'object',
      properties: { month: { type: 'string', description: 'YYYY-MM. Default this month.' } },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const monthArg = str(args.month) ?? ctx.today.slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(monthArg) || !isIsoDate(monthArg + '-01')) return bad('month must be YYYY-MM');
      const start = monthArg + '-01';
      const end = monthEnd(start);
      if (end < ctx.historyStart) return bad('That month is before your plan\'s history window');
      const from = start < ctx.historyStart ? ctx.historyStart : start;
      const to = end > ctx.today ? ctx.today : end;
      const [budgets, cats] = await Promise.all([
        ctx.store.listBudgets(ctx.scope.herdId),
        ctx.store.listCategories(ctx.scope.herdId),
      ]);
      const index = categoryIndex(cats);
      const accounts = visibleNonHidden(ctx).map((a) => a.id);
      const txs = to >= from && accounts.length
        ? await ctx.store.listAllTransactions({ accountIds: accounts, from, to, includePending: true, max: MAX_AGG_ROWS })
        : [];
      const spentBy = new Map<string, number>();
      for (const t of txs) {
        const cat = t.category_id ? index.get(t.category_id) : undefined;
        if (!cat || flowOf(cat) !== 'spending') continue;
        spentBy.set(cat.id, (spentBy.get(cat.id) ?? 0) - Number(t.amount));
      }
      const daysInMonth = Number(end.slice(8, 10));
      const elapsed = ctx.today < start ? 0 : ctx.today > end ? daysInMonth : Number(ctx.today.slice(8, 10));
      const pace = elapsed / daysInMonth;
      const rows = budgets.map((b) => {
        const ids = expandCategory(b.category_id, cats);
        const spent = ids.reduce((s, id) => s + (spentBy.get(id) ?? 0), 0);
        const amount = Number(b.amount);
        const pct = amount > 0 ? (spent / amount) * 100 : null;
        const status = spent > amount ? 'over' : pct !== null && pct / 100 > pace + 0.1 ? 'ahead_of_pace' : 'on_track';
        return {
          category_id: b.category_id,
          category: index.get(b.category_id)?.name ?? 'Unknown',
          budget: round2(amount),
          spent: round2(spent),
          remaining: round2(amount - spent),
          percent_used: pct === null ? null : round2(pct),
          status,
        };
      });
      return ok({
        month: monthArg,
        days_elapsed: elapsed,
        days_in_month: daysInMonth,
        budgets: rows,
        totals: {
          budget: round2(rows.reduce((s, r) => s + r.budget, 0)),
          spent: round2(rows.reduce((s, r) => s + r.spent, 0)),
        },
      });
    },
  },
  {
    name: 'list_recurring',
    title: 'Recurring bills and income',
    description:
      'Detected recurring bills, subscriptions and paychecks on visible accounts: frequency, typical amount, monthly equivalent, last and next date. Default: active bills and income, not dismissed ones.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['bills', 'income', 'all'], description: 'Default all.' },
        include_dismissed: { type: 'boolean', description: 'Include streams dismissed in the app. Default false.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const kind = args.kind ?? 'all';
      if (kind !== 'bills' && kind !== 'income' && kind !== 'all') return bad('kind must be bills, income or all');
      const includeDismissed = bool(args.include_dismissed, false);
      const shown = new Set(visibleNonHidden(ctx).map((a) => a.id));
      const [streams, cats] = await Promise.all([
        ctx.store.listStreams([...shown]),
        ctx.store.listCategories(ctx.scope.herdId),
      ]);
      const index = categoryIndex(cats);
      const factor: Record<string, number> = { weekly: 52 / 12, biweekly: 26 / 12, monthly: 1 };
      const cadence: Record<string, number> = { weekly: 7, biweekly: 14, monthly: 31 };
      const rows = streams
        .filter((s) => shown.has(s.account_id))
        .filter((s) => includeDismissed || !s.dismissed)
        .filter((s) => kind === 'all' || (kind === 'bills' ? s.direction === 'outflow' : s.direction === 'inflow'))
        .map((s) => ({
          id: s.id,
          name: text(s.name, 80),
          direction: s.direction === 'outflow' ? 'bill' : 'income',
          frequency: s.frequency,
          average_amount: round2(Number(s.average_amount)),
          last_amount: round2(Number(s.last_amount)),
          monthly_equivalent: round2(Math.abs(Number(s.average_amount)) * (factor[s.frequency] ?? 1)),
          last_date: s.last_date,
          next_date: s.next_date,
          likely_ended: ctx.today > addDaysIso(s.next_date, cadence[s.frequency] ?? 31),
          dismissed: s.dismissed,
          category: s.category_id ? index.get(s.category_id)?.name ?? null : null,
          member: memberTag(s.user_id, ctx.scope.members),
        }));
      const active = rows.filter((r) => !r.dismissed && !r.likely_ended);
      return ok({
        recurring: rows,
        monthly_bills_total: round2(active.filter((r) => r.direction === 'bill').reduce((s, r) => s + r.monthly_equivalent, 0)),
        monthly_recurring_income_total: round2(active.filter((r) => r.direction === 'income').reduce((s, r) => s + r.monthly_equivalent, 0)),
      });
    },
  },
  {
    name: 'list_income',
    title: 'Income',
    description:
      'Income (transactions in income categories) for a date range: total, per month, per source, and the most recent deposits. Default: the last 3 months including this one.',
    inputSchema: {
      type: 'object',
      properties: {
        from: dateProp('Start date'),
        to: dateProp('End date'),
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Recent deposits to list, default 25.' },
      },
      additionalProperties: false,
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const range = rangeOf(args, ctx, addMonths(monthStart(ctx.today), -2));
      if (!range.ok) return bad(range.message);
      const accounts = visibleNonHidden(ctx);
      const [cats, txs] = await Promise.all([
        ctx.store.listCategories(ctx.scope.herdId),
        accounts.length
          ? ctx.store.listAllTransactions({ accountIds: accounts.map((a) => a.id), from: range.from, to: range.to, includePending: true, max: MAX_AGG_ROWS })
          : Promise.resolve([] as TransactionRow[]),
      ]);
      const index = categoryIndex(cats);
      const incomeTx = txs.filter((t) => flowOf(t.category_id ? index.get(t.category_id) : undefined) === 'income');
      const byMonth = new Map<string, number>();
      const bySource = new Map<string, { source: string; total: number; count: number }>();
      for (const t of incomeTx) {
        byMonth.set(t.date.slice(0, 7), (byMonth.get(t.date.slice(0, 7)) ?? 0) + Number(t.amount));
        const label = text(t.merchant_name ?? t.name, 60) ?? 'Unknown';
        const cur = bySource.get(label.toLowerCase()) ?? { source: label, total: 0, count: 0 };
        cur.total += Number(t.amount);
        cur.count++;
        bySource.set(label.toLowerCase(), cur);
      }
      return ok({
        from: range.from,
        to: range.to,
        total: round2(incomeTx.reduce((s, t) => s + Number(t.amount), 0)),
        by_month: [...byMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, total]) => ({ month, total: round2(total) })),
        by_source: [...bySource.values()].sort((a, b) => b.total - a.total).slice(0, 25).map((s) => ({ ...s, total: round2(s.total) })),
        recent: incomeTx.slice(0, limitOf(args.limit, 25)).map((t) => txOut(t, ctx, index)),
        history_clamped_to_plan: range.clamped,
      });
    },
  },
  {
    name: 'list_categories',
    title: 'List categories',
    description: 'Categories in two levels (groups and subcategories), built-in plus this herd\'s custom ones, with kind (expense, income, transfer).',
    inputSchema: noArgs,
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(_args, ctx) {
      const cats = await ctx.store.listCategories(ctx.scope.herdId);
      const index = categoryIndex(cats);
      return ok({
        categories: cats.map((c) => ({
          id: c.id,
          name: text(c.name, 60),
          kind: c.kind,
          group: c.parent_id ? index.get(c.id)?.group_name ?? null : null,
          group_id: c.parent_id ?? null,
          is_group: c.parent_id === null,
          is_custom: c.herd_id !== null,
        })),
      });
    },
  },
  {
    name: 'search',
    title: 'Search Tusky',
    description:
      'Search your Tusky data (recent transactions, accounts, recurring bills) by text. Returns ids to pass to fetch. Prefer search_transactions for detailed filtering.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Merchant, account or bill name.' } },
      required: ['query'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        results: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, title: { type: 'string' }, url: { type: 'string' } },
            required: ['id', 'title', 'url'],
          },
        },
      },
      required: ['results'],
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const q = cleanQuery(args.query);
      if (!q) return ok({ results: [] });
      const needle = q.toLowerCase();
      const shown = visibleNonHidden(ctx);
      const results: { id: string; title: string; url: string }[] = [];
      for (const a of shown) {
        if ((a.name ?? '').toLowerCase().includes(needle) || (a.official_name ?? '').toLowerCase().includes(needle)) {
          results.push({ id: `account:${a.id}`, title: `Account · ${text(a.name, 60)}`, url: 'tusky://' });
        }
      }
      const streams = await ctx.store.listStreams(shown.map((a) => a.id));
      for (const s of streams) {
        if (!s.dismissed && (s.name ?? '').toLowerCase().includes(needle)) {
          results.push({ id: `recurring:${s.id}`, title: `Recurring · ${text(s.name, 60)} · ${s.frequency}`, url: 'tusky://recurring' });
        }
      }
      if (shown.length) {
        const txs = await ctx.store.searchTransactions({
          accountIds: shown.map((a) => a.id),
          query: q,
          from: ctx.historyStart,
          to: ctx.today,
          includePending: true,
          limit: 15,
        });
        for (const t of txs) {
          results.push({
            id: `transaction:${t.id}`,
            title: `${t.date} · ${text(t.merchant_name ?? t.name, 60)} · ${round2(Number(t.amount))} ${t.iso_currency_code}`,
            url: ctx.transactionLink(t.id),
          });
        }
      }
      return ok({ results: results.slice(0, 25) });
    },
  },
  {
    name: 'fetch',
    title: 'Fetch Tusky item',
    description: 'Full details for an id returned by search (transaction:, account: or recurring:).',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Id from search.' } },
      required: ['id'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        text: { type: 'string' },
        url: { type: 'string' },
        metadata: { type: 'object' },
      },
      required: ['id', 'title', 'text', 'url'],
    },
    scope: 'tusky.read',
    annotations: READ_ONLY,
    async run(args, ctx) {
      const raw = str(args.id) ?? '';
      const m = /^(transaction|account|recurring):([0-9a-f-]{36})$/i.exec(raw);
      if (!m || !isUuid(m[2])) return bad('id must come from search');
      const [, kind, id] = m;
      if (kind === 'transaction') {
        const t = await ctx.store.getTransaction(id, ctx.scope.visibleAccountIds);
        if (!t || t.date < ctx.historyStart) return bad('Not found or not visible to this connection');
        const cats = categoryIndex(await ctx.store.listCategories(ctx.scope.herdId));
        const o = txOut(t, ctx, cats);
        return ok({
          id: raw,
          title: `${o.date} · ${o.merchant ?? o.description} · ${o.amount} ${o.currency}`,
          text: [
            `Date: ${o.date}${o.pending ? ' (pending)' : ''}`,
            `Amount: ${o.amount} ${o.currency} (${o.amount < 0 ? 'money out' : 'money in'})`,
            `Merchant: ${o.merchant ?? 'n/a'}`,
            `Description: ${o.description ?? 'n/a'}`,
            `Category: ${o.category ? `${o.category.name} (${o.category.group})` : 'Uncategorized'}`,
            `Account: ${o.account?.name ?? 'n/a'}`,
            `Member: ${o.member?.display_name ?? 'n/a'}`,
          ].join('\n'),
          url: ctx.transactionLink(t.id),
          metadata: { type: 'transaction', transaction_id: t.id },
        });
      }
      if (kind === 'account') {
        const a = ctx.scope.visibleAccounts.find((x) => x.id === id);
        if (!a) return bad('Not found or not visible to this connection');
        return ok({
          id: raw,
          title: `Account · ${text(a.name, 60)}`,
          text: [
            `Name: ${text(a.name, 80)}${a.mask ? ` (…${a.mask})` : ''}`,
            `Type: ${a.type}${a.subtype ? ` / ${a.subtype}` : ''}`,
            `Current balance: ${a.current_balance ?? 'n/a'} ${a.iso_currency_code}`,
            `Available balance: ${a.available_balance ?? 'n/a'} ${a.iso_currency_code}`,
            `Connected by: ${ctx.scope.members.get(a.user_id) ?? 'Unknown'}`,
          ].join('\n'),
          url: 'tusky://',
          metadata: { type: 'account', account_id: a.id },
        });
      }
      const shown = visibleNonHidden(ctx).map((a) => a.id);
      const s = (await ctx.store.listStreams(shown)).find((x) => x.id === id);
      if (!s) return bad('Not found or not visible to this connection');
      return ok({
        id: raw,
        title: `Recurring · ${text(s.name, 60)}`,
        text: [
          `Name: ${text(s.name, 80)}`,
          `Kind: ${s.direction === 'outflow' ? 'bill' : 'income'}`,
          `Frequency: ${s.frequency}`,
          `Typical amount: ${round2(Number(s.average_amount))}`,
          `Last: ${s.last_date} (${round2(Number(s.last_amount))})`,
          `Next expected: ${s.next_date}`,
        ].join('\n'),
        url: 'tusky://recurring',
        metadata: { type: 'recurring', recurring_id: s.id },
      });
    },
  },
];

export function toolByName(name: string): ToolSpec | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** Tools a connection with these scopes may see and call. */
export function toolsForScopes(scopes: readonly string[]): ToolSpec[] {
  return TOOLS.filter((t) => scopes.includes(t.scope));
}

/** tools/list entry (MCP 2025-06-18 / 2025-11-25 shape). */
export function toolListing(t: ToolSpec): Record<string, unknown> {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.outputSchema ? { outputSchema: t.outputSchema } : {}),
    annotations: { title: t.title, ...t.annotations },
    icons: toolIcons(),
  };
}
