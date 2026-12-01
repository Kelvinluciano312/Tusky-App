import { assert, assertEquals, assertMatch } from 'jsr:@std/assert';

import type { TransactionRow } from './mcp-finance.ts';
import { resolveConfig, sha256Hex } from './mcp-oauth.ts';
import {
  type AccessTokenLookup,
  handleMcpHttp,
  LATEST_PROTOCOL_VERSION,
  type McpStore,
  negotiateVersion,
  resolveTuskyScope,
  UPGRADE_MESSAGE,
  wwwAuthenticate,
} from './mcp-tusky.ts';
import {
  addDaysIso,
  bucketOf,
  categoryIndex,
  cleanQuery,
  flowOf,
  netWorthSeries,
  rangeOf,
  summarize,
  TOOLS,
  toolsForScopes,
  type TuskyAccountRow,
  weekStart,
} from './mcp-tusky-tools.ts';

const CFG = resolveConfig((k) => (k === 'MCP_PUBLIC_ORIGIN' ? 'https://mcp.example.com' : undefined));
const NOW = new Date('2026-12-01T12:00:00Z');

const ME = '11111111-1111-4111-8111-111111111111';
const MATE = '22222222-2222-4222-8222-222222222222';
const SHY = '33333333-3333-4333-8333-333333333333';
const HERD = '99999999-9999-4999-8999-999999999999';
const A_ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const A_MATE = 'aaaaaaaa-0000-4000-8000-000000000002';
const A_MATE_PRIVATE = 'aaaaaaaa-0000-4000-8000-000000000003';
const A_SHY = 'aaaaaaaa-0000-4000-8000-000000000004';
const A_CARD = 'aaaaaaaa-0000-4000-8000-000000000005';
const C_FOOD = 'cccccccc-0000-4000-8000-000000000001';
const C_GROC = 'cccccccc-0000-4000-8000-000000000002';
const C_PAY = 'cccccccc-0000-4000-8000-000000000003';
const C_TRANSFER = 'cccccccc-0000-4000-8000-000000000004';
const C_INCOME = 'cccccccc-0000-4000-8000-000000000005';

function acct(id: string, user: string, over: Partial<TuskyAccountRow> = {}): TuskyAccountRow {
  return {
    id, item_id: 'item-' + user.slice(0, 4), user_id: user, owner_id: null, name: 'Checking ' + id.slice(-1), official_name: null,
    mask: '1234', type: 'depository', subtype: 'checking', current_balance: 1000, available_balance: 900,
    iso_currency_code: 'USD', hidden: false, in_totals: true, is_private: false, ...over,
  };
}

function tx(id: number, account: string, amount: number, date: string, category: string | null, merchant = 'Shop'): TransactionRow {
  return {
    id: `dddddddd-0000-4000-8000-${String(id).padStart(12, '0')}`, account_id: account, name: merchant.toUpperCase(),
    merchant_name: merchant, amount, iso_currency_code: 'USD', date, pending: false, category_id: category, paid_by: null,
  };
}

const RAW_TOKEN = 'tka_' + 'x'.repeat(43);

function fixture(over: { entitled?: boolean; scopes?: AccessTokenLookup['scopes']; rate?: boolean; token?: Partial<AccessTokenLookup> } = {}) {
  const calls: string[] = [];
  const lapsed: boolean[] = [];
  const accounts = [
    acct(A_ME, ME),
    acct(A_CARD, ME, { type: 'credit', subtype: 'credit card', current_balance: 250, name: 'Card' }),
    acct(A_MATE, MATE),
    acct(A_MATE_PRIVATE, MATE, { is_private: true }),
    acct(A_SHY, SHY),
  ];
  const txs = [
    tx(1, A_ME, -50, '2026-11-20', C_GROC, 'Kroger'),
    tx(2, A_ME, -20, '2026-11-21', C_FOOD, 'Starbucks'),
    tx(3, A_ME, 3000, '2026-11-15', C_INCOME, 'Employer'),
    tx(4, A_ME, -250, '2026-11-25', C_PAY, 'Card payment'),
    tx(5, A_ME, -500, '2026-11-26', C_TRANSFER, 'To savings'),
    tx(6, A_MATE, -30, '2026-11-22', C_GROC, 'Kroger'),
    tx(7, A_MATE_PRIVATE, -999, '2026-11-22', C_GROC, 'Secret'),
    tx(8, A_SHY, -77, '2026-11-22', C_GROC, 'Shy shop'),
  ];
  const store: McpStore = {
    lookupAccessToken: async (h) =>
      h === (await sha256Hex(RAW_TOKEN))
        ? {
          token_id: 't1', connection_id: 'conn-1', user_id: ME, scopes: over.scopes ?? ['tusky.read'], resource: CFG.resource,
          expires_at: '2026-12-01T13:00:00Z', revoked_at: null, connection_revoked_at: null, entitlement_lapsed_at: null,
          last_used_at: null, ...over.token,
        }
        : null,
    takeRequest: async () => (over.rate === false ? { allowed: false, usageId: null, retryAfterSeconds: 42 } : { allowed: true, usageId: 7, retryAfterSeconds: 0 }),
    recordUsage: async (_id, tool, status) => void calls.push(`${tool}:${status}`),
    touchConnection: async () => {},
    getEntitlement: async () => ({ plan: over.entitled === false ? 'tusklet' : 'tusk', source: 'self', mcp: over.entitled !== false, history_days: 365 }),
    setEntitlementLapsed: async (_c, l) => void lapsed.push(l),
    getHerd: async () => ({ herd_id: HERD, role: 'owner' }),
    listHerdMembers: async () => [{ user_id: ME, role: 'owner' }, { user_id: MATE, role: 'member' }, { user_id: SHY, role: 'member' }],
    listProfiles: async () => [
      { user_id: ME, display_name: 'Pedro', share_with_herd_ai: true },
      { user_id: MATE, display_name: 'Ana', share_with_herd_ai: true },
      { user_id: SHY, display_name: 'Shy', share_with_herd_ai: false },
    ],
    listAccounts: async () => accounts,
    getHerdName: async () => 'Fernandes',
    listItems: async () => [],
    listCategories: async () => [
      { id: C_FOOD, name: 'Food', slug: 'food', kind: 'expense', parent_id: null, herd_id: null },
      { id: C_GROC, name: 'Groceries', slug: 'groceries', kind: 'expense', parent_id: C_FOOD, herd_id: null },
      { id: C_PAY, name: 'Credit card payment', slug: 'credit_card_payment', kind: 'transfer', parent_id: null, herd_id: null },
      { id: C_TRANSFER, name: 'Transfer', slug: 'transfer', kind: 'transfer', parent_id: null, herd_id: null },
      { id: C_INCOME, name: 'Paycheck', slug: 'paycheck', kind: 'income', parent_id: null, herd_id: null },
    ],
    listBudgets: async () => [{ id: 'b1', category_id: C_FOOD, amount: 500 }],
    listStreams: async () => [],
    searchTransactions: async (a) =>
      txs.filter((t) => a.accountIds.includes(t.account_id))
        .filter((t) => !a.query || `${t.name} ${t.merchant_name}`.toLowerCase().includes(a.query.toLowerCase()))
        .filter((t) => !a.categoryIds || a.categoryIds.includes(t.category_id ?? ''))
        .filter((t) => a.amountLte === undefined || t.amount <= a.amountLte)
        .filter((t) => a.amountGte === undefined || t.amount >= a.amountGte)
        .slice(0, a.limit),
    listAllTransactions: async (a) => txs.filter((t) => a.accountIds.includes(t.account_id) && t.date >= a.from && t.date <= a.to),
    getTransaction: async (id, ids) => {
      const t = txs.find((x) => x.id === id && ids.includes(x.account_id));
      return t ? { ...t, reviewed_at: null, category_source: 'rule' } : null;
    },
    listAllSnapshots: async () => [],
  };
  return { store, calls, lapsed };
}

async function rpc(store: McpStore, body: unknown, auth: string | null = `Bearer ${RAW_TOKEN}`) {
  return await handleMcpHttp({ method: 'POST', authorization: auth, protocolVersion: null, body: JSON.stringify(body) }, store, CFG, NOW);
}

async function call(store: McpStore, name: string, args: Record<string, unknown> = {}) {
  const r = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  return (r.body as { result: { isError: boolean; structuredContent?: Record<string, unknown>; content: { text: string }[] } }).result;
}

// ─── Registry invariants ───────────────────────────────────────────────────

Deno.test('registry: unique names, titles, closed schemas, read tools are read-only', () => {
  const names = new Set<string>();
  for (const t of TOOLS) {
    assert(!names.has(t.name), t.name);
    names.add(t.name);
    assertMatch(t.name, /^[a-z_]+$/);
    assert(t.title.length > 0);
    assert(t.description.length > 20);
    assertEquals(t.inputSchema.type, 'object');
    assertEquals(t.inputSchema.additionalProperties, false, t.name);
    if (t.scope === 'tusky.read') {
      assertEquals(t.annotations.readOnlyHint, true, t.name);
      assertEquals(t.annotations.destructiveHint, false, t.name);
    }
  }
  // Read-only MVP: nothing needs write yet.
  assertEquals(toolsForScopes(['tusky.write']).length, 0);
  assertEquals(toolsForScopes(['tusky.read']).length, TOOLS.length);
  // ChatGPT deep research / company knowledge shape.
  assert(names.has('search') && names.has('fetch'));
});

// ─── Pure helpers ──────────────────────────────────────────────────────────

Deno.test('dates and buckets', () => {
  assertEquals(addDaysIso('2026-03-01', -1), '2026-02-28');
  assertEquals(weekStart('2026-11-29'), '2026-11-23'); // Sunday → Monday
  assertEquals(bucketOf('2026-11-29', 'month'), '2026-11-01');
});

Deno.test('rangeOf clamps to the plan window and caps the span', () => {
  const ctx = { historyStart: '2026-09-01', today: '2026-12-01' };
  const r = rangeOf({ from: '2025-01-01' }, ctx, '2026-11-01');
  assert(r.ok && r.from === '2026-09-01' && r.clamped);
  const d = rangeOf({}, ctx, '2026-11-01');
  assert(d.ok && d.from === '2026-11-01' && d.to === '2026-12-01' && !d.clamped);
  assertEquals(rangeOf({ from: 'nope' }, ctx, '2026-11-01').ok, false);
  assertEquals(rangeOf({ from: '2026-11-10', to: '2026-11-01' }, ctx, '2026-11-01').ok, false);
  assertEquals(rangeOf({ from: '2026-09-01', to: '2026-12-01' }, ctx, '2026-11-01', 30).ok, false);
});

Deno.test('cleanQuery keeps PostgREST-safe characters only', () => {
  assertEquals(cleanQuery('  Trader Joe\'s  '), 'Trader Joe\'s');
  assertEquals(cleanQuery('a,b)or(id.eq.1'), 'a b or id.eq.1');
  assertEquals(cleanQuery('x*%"\\'), null);
  assertEquals(cleanQuery('AT&T #12'), 'AT&T #12');
  assertEquals(cleanQuery('a'), null);
  assertEquals(cleanQuery(42), null);
  assertEquals(cleanQuery('z'.repeat(100))!.length, 64);
});

Deno.test('flow: transfers and card payments excluded, income separate', () => {
  const fx = fixture();
  return fx.store.listCategories(HERD).then((cats) => {
    const idx = categoryIndex(cats);
    assertEquals(flowOf(idx.get(C_PAY)), 'excluded');
    assertEquals(flowOf(idx.get(C_TRANSFER)), 'excluded');
    assertEquals(flowOf(idx.get(C_INCOME)), 'income');
    assertEquals(flowOf(idx.get(C_GROC)), 'spending');
    assertEquals(flowOf(undefined), 'spending');
    assertEquals(idx.get(C_GROC)!.group_name, 'Food');
    const s = summarize(
      [tx(1, A_ME, -50, '2026-11-20', C_GROC), tx(2, A_ME, 10, '2026-11-21', C_GROC), tx(3, A_ME, 3000, '2026-11-15', C_INCOME), tx(4, A_ME, -250, '2026-11-25', C_PAY)],
      idx, 'group', () => ({ key: 'k', label: 'k' }),
    );
    assertEquals(s.spending, 40); // refund reduces spending
    assertEquals(s.income, 3000);
    assertEquals(s.excluded, 1);
  });
});

Deno.test('net worth series carries balances forward and signs liabilities', () => {
  const types = new Map([['a', 'depository'], ['c', 'credit']]);
  const pts = netWorthSeries(
    [
      { account_id: 'a', date: '2026-10-05', balance: 1000 },
      { account_id: 'c', date: '2026-10-06', balance: 200 },
      { account_id: 'a', date: '2026-11-03', balance: 1500 },
      { account_id: 'zz', date: '2026-11-03', balance: 99999 },
    ],
    types, 'month',
  );
  assertEquals(pts, [{ date: '2026-10-01', net_worth: 800 }, { date: '2026-11-01', net_worth: 1300 }]);
});

// ─── HTTP / auth ───────────────────────────────────────────────────────────

Deno.test('401 with resource metadata pointer when no or bad token', async () => {
  const { store } = fixture();
  const none = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, null);
  assertEquals(none.status, 401);
  assertEquals(none.headers['WWW-Authenticate'], `Bearer resource_metadata="${CFG.prmUrl}", scope="tusky.read"`);
  const bad = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'Bearer tka_wrong');
  assertEquals(bad.status, 401);
  assertMatch(bad.headers['WWW-Authenticate'], /^Bearer error="invalid_token", resource_metadata=/);
  assertEquals(wwwAuthenticate(CFG), `Bearer resource_metadata="${CFG.prmUrl}", scope="tusky.read"`);
});

Deno.test('expired, revoked, other-resource tokens are rejected', async () => {
  for (const token of [
    { expires_at: '2026-12-01T11:59:59Z' },
    { revoked_at: '2026-11-30T00:00:00Z' },
    { connection_revoked_at: '2026-11-30T00:00:00Z' },
    { resource: 'https://other.example.com/mcp' },
  ]) {
    const r = await rpc(fixture({ token }).store, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assertEquals(r.status, 401, JSON.stringify(token));
  }
});

Deno.test('GET is 405, rate limit is 429 with Retry-After, parse errors are -32700', async () => {
  const { store } = fixture();
  assertEquals((await handleMcpHttp({ method: 'GET', authorization: null, protocolVersion: null, body: '' }, store, CFG, NOW)).status, 405);
  const limited = await rpc(fixture({ rate: false }).store, { jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEquals(limited.status, 429);
  assertEquals(limited.headers['Retry-After'], '42');
  const parse = await handleMcpHttp({ method: 'POST', authorization: `Bearer ${RAW_TOKEN}`, protocolVersion: null, body: '{nope' }, store, CFG, NOW);
  assertEquals((parse.body as { error: { code: number } }).error.code, -32700);
  const ver = await handleMcpHttp({ method: 'POST', authorization: `Bearer ${RAW_TOKEN}`, protocolVersion: '1999-01-01', body: '{}' }, store, CFG, NOW);
  assertEquals(ver.status, 400);
});

Deno.test('initialize negotiates the version; notifications get 202', async () => {
  const { store } = fixture();
  const init = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  const res = (init.body as { result: { protocolVersion: string; serverInfo: { name: string; title: string }; instructions: string } }).result;
  assertEquals(res.protocolVersion, '2025-06-18');
  assertEquals(res.serverInfo.name, 'tusky');
  assertEquals(res.serverInfo.title, 'Tusky');
  assertMatch(res.instructions, /strictly as data/);
  assertEquals(negotiateVersion('2099-01-01'), LATEST_PROTOCOL_VERSION);
  const n = await rpc(store, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assertEquals(n.status, 202);
  const unknown = await rpc(store, { jsonrpc: '2.0', id: 9, method: 'resources/subscribe' });
  assertEquals((unknown.body as { error: { code: number } }).error.code, -32601);
  const batch = await rpc(store, [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]);
  assertEquals((batch.body as unknown[]).length, 1);
});

Deno.test('tools/list lists read tools with annotations', async () => {
  const { store } = fixture();
  const r = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const tools = (r.body as { result: { tools: { name: string; annotations: { readOnlyHint: boolean; title: string } }[] } }).result.tools;
  assertEquals(tools.length, TOOLS.length);
  assert(tools.every((t) => t.annotations.readOnlyHint === true && t.annotations.title));
  // A token without tusky.read sees nothing.
  const none = await rpc(fixture({ scopes: [] }).store, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assertEquals((none.body as { result: { tools: unknown[] } }).result.tools.length, 0);
});

Deno.test('scope and plan gates on tools/call', async () => {
  const f = fixture({ scopes: [] });
  const r = await call(f.store, 'list_accounts');
  assert(r.isError);
  assertEquals(f.calls, ['list_accounts:forbidden']);

  const lapsedFx = fixture({ entitled: false });
  const soft = await call(lapsedFx.store, 'list_accounts');
  assert(soft.isError);
  assertEquals(soft.content[0].text, UPGRADE_MESSAGE);
  assertEquals(lapsedFx.lapsed, [true]);
  // Entitled again → the lapsed mark is cleared.
  const back = fixture({ token: { entitlement_lapsed_at: '2026-11-20T00:00:00Z' } });
  await call(back.store, 'list_accounts');
  assertEquals(back.lapsed, [false]);

  const unknown = await call(fixture().store, 'delete_everything');
  assert(unknown.isError);
});

// ─── Herd scoping ──────────────────────────────────────────────────────────

Deno.test('herd scope hides private accounts and members who opted out', async () => {
  const { store } = fixture();
  const scope = (await resolveTuskyScope(store, ME))!;
  const ids = scope.visibleAccounts.map((a) => a.id).sort();
  assertEquals(ids, [A_ME, A_MATE, A_CARD].sort());
  // An opted-out member still sees their own accounts through their own AI.
  const shy = (await resolveTuskyScope(store, SHY))!;
  assert(shy.visibleAccounts.some((a) => a.id === A_SHY));
});

Deno.test('tools read only visible data', async () => {
  const { store, calls } = fixture();
  const accounts = await call(store, 'list_accounts');
  assert(!accounts.isError);
  const text = accounts.content[0].text;
  assert(!text.includes(A_MATE_PRIVATE) && !text.includes(A_SHY));
  assert(text.includes(A_MATE));
  assertEquals(calls, ['list_accounts:ok']);

  const found = await call(store, 'search_transactions', { query: 'kroger' });
  const rows = (found.structuredContent as { transactions: { merchant: string; member: { display_name: string } | null }[] }).transactions;
  assertEquals(rows.length, 2);
  assert(!found.content[0].text.includes('Secret') && !found.content[0].text.includes('Shy shop'));

  // A hidden account id cannot be fetched by id either.
  const priv = await call(store, 'get_transaction', { transaction_id: 'dddddddd-0000-4000-8000-000000000007' });
  assert(priv.isError);
  assertMatch(priv.content[0].text, /not visible/);
  const mine = await call(store, 'get_transaction', { transaction_id: 'dddddddd-0000-4000-8000-000000000001' });
  assert(!mine.isError, mine.content[0].text);
});

Deno.test('spending_summary excludes transfers and card payments', async () => {
  const { store } = fixture();
  const r = await call(store, 'spending_summary', { from: '2026-11-01', to: '2026-11-30' });
  assert(!r.isError, r.content[0].text);
  const s = r.structuredContent as { totals: { spending: number; income: number } };
  assertEquals(s.totals.spending, 100); // 50 + 20 + 30 (mate); not 250 card payment, not 500 transfer, not private/opted-out
  assertEquals(s.totals.income, 3000);
});

Deno.test('search_transactions amount filters use absolute values', async () => {
  const { store } = fixture();
  const r = await call(store, 'search_transactions', { direction: 'spending', min_amount: 25 });
  const rows = (r.structuredContent as { transactions: { amount: number }[] }).transactions;
  assert(rows.every((t) => t.amount <= -25), JSON.stringify(rows));
  const bad = await call(store, 'search_transactions', { min_amount: 25 });
  assert(bad.isError);
  const inj = await call(store, 'search_transactions', { query: '*,id.eq.1' });
  assert(!inj.isError);
});

Deno.test('search/fetch return ChatGPT-shaped results', async () => {
  const { store } = fixture();
  const s = await call(store, 'search', { query: 'starbucks' });
  const results = (s.structuredContent as { results: { id: string; title: string; url: string }[] }).results;
  assertEquals(results.length, 1);
  assertMatch(results[0].id, /^transaction:/);
  const f = await call(store, 'fetch', { id: results[0].id });
  assert(!f.isError, f.content[0].text);
  const doc = f.structuredContent as { id: string; title: string; text: string; url: string };
  assertEquals(doc.id, results[0].id);
  assertMatch(doc.text, /Starbucks/);
  const nope = await call(store, 'fetch', { id: `account:${A_MATE_PRIVATE}` });
  assert(nope.isError);
});

Deno.test('branding: serverInfo and tools carry Tusky icons', async () => {
  const { store } = fixture();
  const init = await rpc(store, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  type Icon = { src: string; mimeType?: string; sizes?: string[] };
  const info = (init.body as { result: { serverInfo: { title: string; icons: Icon[] } } }).result.serverInfo;
  assertEquals(info.title, 'Tusky');
  assert(info.icons.length >= 2);
  // First icon is a self-contained PNG so clients render it without fetching anything.
  assertMatch(info.icons[0].src, /^data:image\/png;base64,iVBORw0KGgo/);
  assert(info.icons.every((i) => i.mimeType && i.sizes?.length && /^(data:|https:\/\/mcp\.studiosouroboros\.com\/)/.test(i.src)));
  assert(info.icons.some((i) => i.src.endsWith('/icon-512.png') && i.sizes?.[0] === '512x512'));
  const r = await rpc(store, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = (r.body as { result: { tools: { icons: Icon[] }[] } }).result.tools;
  assert(tools.every((t) => t.icons?.[0]?.src === 'https://mcp.studiosouroboros.com/icon-192.png'));
});
