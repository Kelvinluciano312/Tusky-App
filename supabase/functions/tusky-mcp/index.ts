/**
 * Official Tusky AI connector: MCP over Streamable HTTP (issue #87).
 * verify_jwt=false: the bearer is an opaque token minted by `tusky-oauth`,
 * checked here by hash. Reads run as service_role with explicit herd /
 * account scoping (see _shared/mcp-tusky-tools.ts). Never logs tokens or tool
 * arguments.
 *
 *   POST /                                         JSON-RPC (initialize, tools/list, tools/call, ping)
 *   GET  /.well-known/oauth-protected-resource     RFC 9728 metadata (no auth)
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import { getAdminClient, loggable } from '../_shared/lib.ts';
import { parseTakeRequestResult, type TransactionRow } from '../_shared/mcp-finance.ts';
import { protectedResourceMetadata, resolveConfig } from '../_shared/mcp-oauth.ts';
import {
  type AccessTokenLookup,
  handleMcpHttp,
  type McpStore,
  RATE_PER_DAY,
  RATE_PER_MINUTE,
  RATE_USER_PER_DAY,
} from '../_shared/mcp-tusky.ts';
import type { TxDetailRow } from '../_shared/mcp-tusky-tools.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  'Access-Control-Max-Age': '86400',
};

const TX_COLUMNS = 'id, account_id, name, merchant_name, amount, iso_currency_code, date, pending, category_id, paid_by';
const PAGE = 1000; // PostgREST max_rows

function routeOf(url: URL): string {
  const i = url.pathname.indexOf('/tusky-mcp');
  const rest = i >= 0 ? url.pathname.slice(i + '/tusky-mcp'.length) : url.pathname;
  return rest.replace(/\/+$/, '') || '/';
}

const entitlementCache = new Map<string, { at: number; value: Awaited<ReturnType<McpStore['getEntitlement']>> }>();

function supabaseStore(admin: SupabaseClient): McpStore {
  const rows = async <T>(p: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
    const { data, error } = await p;
    if (error) throw error;
    return (data ?? []) as T[];
  };
  return {
    async lookupAccessToken(hash) {
      const { data, error } = await admin
        .from('mcp_tokens')
        .select('id, connection_id, scopes, resource, expires_at, revoked_at, mcp_connections!inner(user_id, revoked_at, entitlement_lapsed_at, last_used_at)')
        .eq('token_hash', hash)
        .eq('kind', 'access')
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const d = data as unknown as {
        id: string; connection_id: string; scopes: AccessTokenLookup['scopes']; resource: string; expires_at: string; revoked_at: string | null;
        mcp_connections: { user_id: string; revoked_at: string | null; entitlement_lapsed_at: string | null; last_used_at: string | null };
      };
      return {
        token_id: d.id,
        connection_id: d.connection_id,
        user_id: d.mcp_connections.user_id,
        scopes: d.scopes,
        resource: d.resource,
        expires_at: d.expires_at,
        revoked_at: d.revoked_at,
        connection_revoked_at: d.mcp_connections.revoked_at,
        entitlement_lapsed_at: d.mcp_connections.entitlement_lapsed_at,
        last_used_at: d.mcp_connections.last_used_at,
      };
    },
    async takeRequest(connectionId, userId) {
      const { data, error } = await admin.rpc('take_mcp_connection_request', {
        p_connection_id: connectionId,
        p_user_id: userId,
        p_max_per_minute: RATE_PER_MINUTE,
        p_max_per_day: RATE_PER_DAY,
        p_max_user_per_day: RATE_USER_PER_DAY,
      });
      if (error) throw error;
      return parseTakeRequestResult(data);
    },
    async recordUsage(usageId, tool, status) {
      const { error } = await admin.from('mcp_connection_usage').update({ tool, status }).eq('id', usageId);
      if (error) throw error;
    },
    async touchConnection(connectionId) {
      const { error } = await admin.from('mcp_connections').update({ last_used_at: new Date().toISOString() }).eq('id', connectionId);
      if (error) throw error;
    },
    async getEntitlement(userId) {
      const hit = entitlementCache.get(userId);
      if (hit && Date.now() - hit.at < 60_000) return hit.value;
      const { data, error } = await admin.rpc('mcp_entitlement', { p_user: userId }).maybeSingle();
      if (error) throw error;
      const value = (data as { plan: string; source: string; mcp: boolean; history_days: number } | null) ??
        { plan: 'free', source: 'free', mcp: false, history_days: 0 };
      entitlementCache.set(userId, { at: Date.now(), value });
      return value;
    },
    async setEntitlementLapsed(connectionId, lapsed) {
      const q = admin.from('mcp_connections').update({ entitlement_lapsed_at: lapsed ? new Date().toISOString() : null }).eq('id', connectionId);
      const { error } = await (lapsed ? q.is('entitlement_lapsed_at', null) : q);
      if (error) throw error;
    },
    async getHerd(userId) {
      const { data, error } = await admin.from('herd_members').select('herd_id, role').eq('user_id', userId).maybeSingle();
      if (error) throw error;
      return data as { herd_id: string; role: string } | null;
    },
    listHerdMembers: (herdId) => rows(admin.from('herd_members').select('user_id, role').eq('herd_id', herdId)),
    async listProfiles(userIds) {
      if (userIds.length === 0) return [];
      return rows(admin.from('profiles').select('user_id, display_name, share_with_herd_ai').in('user_id', userIds));
    },
    listAccounts: (herdId) =>
      rows(
        admin.from('accounts')
          .select('id, item_id, user_id, owner_id, name, official_name, mask, type, subtype, current_balance, available_balance, iso_currency_code, hidden, in_totals, is_private')
          .eq('herd_id', herdId),
      ),
    async getHerdName(herdId) {
      const { data, error } = await admin.from('herds').select('name').eq('id', herdId).maybeSingle();
      if (error) throw error;
      return (data as { name: string } | null)?.name ?? null;
    },
    listItems: (herdId) =>
      rows(admin.from('plaid_items').select('id, user_id, institution_name, status, updated_at').eq('herd_id', herdId)),
    listCategories: (herdId) =>
      rows(
        admin.from('categories')
          .select('id, name, slug, kind, parent_id, herd_id')
          .or(`herd_id.is.null,herd_id.eq.${herdId}`) // herdId comes from herd_members (uuid)
          .order('sort_order', { ascending: true }),
      ),
    listBudgets: (herdId) => rows(admin.from('budgets').select('id, category_id, amount').eq('herd_id', herdId)),
    async listStreams(accountIds) {
      if (accountIds.length === 0) return [];
      return rows(
        admin.from('recurring_streams')
          .select('id, account_id, user_id, name, merchant_key, direction, category_id, frequency, average_amount, last_amount, last_date, next_date, dismissed')
          .in('account_id', accountIds)
          .order('next_date', { ascending: true }),
      );
    },
    async searchTransactions(a) {
      if (a.accountIds.length === 0) return [];
      let q = admin.from('transactions').select(TX_COLUMNS).in('account_id', a.accountIds)
        .order('date', { ascending: false }).order('id', { ascending: false }).limit(Math.min(a.limit, 200));
      // a.query passed cleanQuery (letters, digits, space, & ' . - # / only), so it is safe inside quotes.
      if (a.query) q = q.or(`name.ilike."*${a.query}*",merchant_name.ilike."*${a.query}*"`);
      if (a.from) q = q.gte('date', a.from);
      if (a.to) q = q.lte('date', a.to);
      if (a.categoryIds?.length) q = q.in('category_id', a.categoryIds);
      if (a.amountGte !== undefined) q = q.gte('amount', a.amountGte);
      if (a.amountLte !== undefined) q = q.lte('amount', a.amountLte);
      if (!a.includePending) q = q.eq('pending', false);
      // cursor values were validated as YYYY-MM-DD + uuid by the tool.
      if (a.cursorDate && a.cursorId) q = q.or(`date.lt.${a.cursorDate},and(date.eq.${a.cursorDate},id.lt.${a.cursorId})`);
      return rows<TransactionRow>(q);
    },
    async listAllTransactions(a) {
      if (a.accountIds.length === 0) return [];
      const out: TransactionRow[] = [];
      for (let offset = 0; offset < a.max; offset += PAGE) {
        let q = admin.from('transactions').select(TX_COLUMNS).in('account_id', a.accountIds)
          .gte('date', a.from).lte('date', a.to)
          .order('date', { ascending: false }).order('id', { ascending: false })
          .range(offset, offset + PAGE - 1);
        if (!a.includePending) q = q.eq('pending', false);
        const page = await rows<TransactionRow>(q);
        out.push(...page);
        if (page.length < PAGE) break;
      }
      return out.slice(0, a.max);
    },
    async getTransaction(id, accountIds) {
      if (accountIds.length === 0) return null;
      const { data, error } = await admin.from('transactions')
        .select(`${TX_COLUMNS}, reviewed_at, category_source`)
        .eq('id', id).in('account_id', accountIds).maybeSingle();
      if (error) throw error;
      return data as TxDetailRow | null;
    },
    async listAllSnapshots(accountIds, from, to, max) {
      if (accountIds.length === 0) return [];
      const out: { account_id: string; date: string; balance: number }[] = [];
      for (let offset = 0; offset < max; offset += PAGE) {
        const page = await rows<{ account_id: string; date: string; balance: number }>(
          admin.from('balance_snapshots').select('account_id, date, balance').in('account_id', accountIds)
            .gte('date', from).lte('date', to)
            .order('date', { ascending: true }).order('account_id', { ascending: true })
            .range(offset, offset + PAGE - 1),
        );
        out.push(...page);
        if (page.length < PAGE) break;
      }
      return out.slice(0, max);
    },
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const route = routeOf(url);
  const cfg = resolveConfig((k) => Deno.env.get(k));

  if (req.method === 'GET' && route.startsWith('/.well-known/oauth-protected-resource')) {
    return new Response(JSON.stringify(protectedResourceMetadata(cfg)), {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
    });
  }
  if (route !== '/') {
    return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }

  try {
    let body = '';
    if (req.method === 'POST') {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > 64_000) {
        return new Response(JSON.stringify({ error: 'payload_too_large' }), { status: 413, headers: { ...CORS, 'Content-Type': 'application/json' } });
      }
      body = new TextDecoder().decode(buf);
    }
    const result = await handleMcpHttp(
      {
        method: req.method,
        authorization: req.headers.get('Authorization'),
        protocolVersion: req.headers.get('MCP-Protocol-Version'),
        body,
      },
      supabaseStore(getAdminClient()),
      cfg,
      new Date(),
    );
    const headers = { ...CORS, ...result.headers };
    return new Response(result.body === null ? null : JSON.stringify(result.body), { status: result.status, headers });
  } catch (err) {
    console.error('tusky-mcp failed', loggable(err));
    return new Response(JSON.stringify({ error: 'internal_error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
});
