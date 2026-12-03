/**
 * Tusky's OAuth 2.1 authorization server for the official AI connector
 * (issue #87). verify_jwt=false: clients hit /register, /authorize, /token
 * and /revoke without a Supabase JWT; /approve checks the consent page's
 * Supabase session itself (password + two-step, like every other function).
 *
 * Routes (relative to the function, or to https://<MCP_PUBLIC_ORIGIN>/oauth
 * behind Dev Guy's proxy):
 *   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
 *   GET  /.well-known/openid-configuration          same document (path-appended discovery)
 *   POST /register                                  RFC 7591 DCR
 *   GET  /authorize                                 park request, 302 to the consent page
 *   GET  /request?request=<handle>                  consent page reads what is asked
 *   POST /approve  {request, decision}              consent page (user JWT) approves/denies
 *   POST /token                                     authorization_code | refresh_token
 *   POST /revoke                                    RFC 7009
 *
 * Never logs tokens, codes, PKCE verifiers or request handles.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';

import { getAdminClient, getAuthedUser, loggable, requireSecondStep } from '../_shared/lib.ts';
import {
  authorizationServerMetadata,
  type ClientRow,
  type CodeRow,
  type ConnectionRow,
  type Entitlement,
  handleApprove,
  handleAuthorize,
  handleRegister,
  handleRequestDetails,
  handleRevoke,
  handleToken,
  type HttpResult,
  type OAuthStore,
  type RequestRow,
  resolveConfig,
  type TokenRow,
} from '../_shared/mcp-oauth.ts';
import { type HerdNoticeClaim, herdNoticeOutbound } from '../_shared/mcp-herd-notice.ts';
import { deliver } from '../_shared/push-send.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, x-client-info, apikey',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

const MAX_BODY = 16_000;

function respond(r: HttpResult): Response {
  const headers: Record<string, string> = { ...CORS, ...(r.headers ?? {}) };
  if (r.body === undefined) return new Response(null, { status: r.status, headers });
  headers['Content-Type'] = 'application/json';
  return new Response(JSON.stringify(r.body), { status: r.status, headers });
}

function routeOf(url: URL): string {
  const i = url.pathname.indexOf('/tusky-oauth');
  const rest = i >= 0 ? url.pathname.slice(i + '/tusky-oauth'.length) : url.pathname;
  return rest.replace(/\/+$/, '') || '/';
}

async function readText(req: Request): Promise<string | null> {
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY) return null;
  return new TextDecoder().decode(buf);
}

/** Token and revoke take form bodies (RFC 6749); accept JSON too for lenient clients. */
async function readForm(req: Request): Promise<URLSearchParams | null> {
  const text = await readText(req);
  if (text === null) return null;
  if ((req.headers.get('content-type') ?? '').includes('application/json')) {
    try {
      const obj = JSON.parse(text) as Record<string, unknown>;
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(obj)) if (typeof v === 'string') p.set(k, v);
      return p;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(text);
}

function supabaseStore(admin: SupabaseClient): OAuthStore {
  const one = async <T>(p: PromiseLike<{ data: unknown; error: unknown }>): Promise<T | null> => {
    const { data, error } = await p;
    if (error) throw error;
    return (data ?? null) as T | null;
  };
  const run = async (p: PromiseLike<{ error: unknown }>) => {
    const { error } = await p;
    if (error) throw error;
  };
  const connCols = 'id, user_id, client_id, display_name, client_kind, scopes, created_at, revoked_at';
  return {
    insertClient: (row: ClientRow) => run(admin.from('mcp_oauth_clients').insert(row)),
    getClient: (clientId) =>
      one<ClientRow>(
        admin.from('mcp_oauth_clients')
          .select('client_id, client_name, client_uri, logo_uri, redirect_uris, created_at')
          .eq('client_id', clientId).maybeSingle(),
      ),
    markClientAuthorized: (clientId) =>
      run(admin.from('mcp_oauth_clients').update({ first_authorized_at: new Date().toISOString() })
        .eq('client_id', clientId).is('first_authorized_at', null)),
    insertRequest: (row: RequestRow) => run(admin.from('mcp_oauth_requests').insert(row)),
    getRequest: (hash) =>
      one<RequestRow>(
        admin.from('mcp_oauth_requests')
          .select('request_hash, client_id, redirect_uri, state, code_challenge, scopes, resource, expires_at, decided_at')
          .eq('request_hash', hash).maybeSingle(),
      ),
    async decideRequest(hash) {
      const rows = await one<unknown[]>(
        admin.from('mcp_oauth_requests').update({ decided_at: new Date().toISOString() })
          .eq('request_hash', hash).is('decided_at', null).select('request_hash'),
      );
      return (rows ?? []).length === 1;
    },
    findActiveConnection: (userId, clientId) =>
      one<ConnectionRow>(
        admin.from('mcp_connections').select(connCols)
          .eq('user_id', userId).eq('client_id', clientId).is('revoked_at', null)
          .order('created_at', { ascending: false }).limit(1).maybeSingle(),
      ),
    async insertConnection(row) {
      const created = await one<ConnectionRow>(admin.from('mcp_connections').insert(row).select(connCols).single());
      if (!created) throw new Error('connection_insert_failed');
      return created;
    },
    updateConnectionScopes: (id, scopes) => run(admin.from('mcp_connections').update({ scopes }).eq('id', id)),
    getConnection: (id) => one<ConnectionRow>(admin.from('mcp_connections').select(connCols).eq('id', id).maybeSingle()),
    async revokeConnection(id, reason) {
      const at = new Date().toISOString();
      await run(admin.from('mcp_connections').update({ revoked_at: at, revoked_reason: reason }).eq('id', id).is('revoked_at', null));
      await run(admin.from('mcp_tokens').update({ revoked_at: at }).eq('connection_id', id).is('revoked_at', null));
    },
    insertCode: (row: CodeRow) => run(admin.from('mcp_oauth_codes').insert(row)),
    async consumeCode(hash) {
      const cols = 'code_hash, client_id, connection_id, redirect_uri, code_challenge, scopes, resource, expires_at, used_at, family_id';
      const rows = await one<CodeRow[]>(
        admin.from('mcp_oauth_codes').update({ used_at: new Date().toISOString() })
          .eq('code_hash', hash).is('used_at', null).select(cols),
      );
      if (rows && rows.length === 1) return rows[0];
      const existing = await one<CodeRow>(admin.from('mcp_oauth_codes').select(cols).eq('code_hash', hash).maybeSingle());
      return existing ? 'reused' : null;
    },
    getCode: (hash) =>
      one<CodeRow>(
        admin.from('mcp_oauth_codes')
          .select('code_hash, client_id, connection_id, redirect_uri, code_challenge, scopes, resource, expires_at, used_at, family_id')
          .eq('code_hash', hash).maybeSingle(),
      ),
    setCodeFamily: (hash, familyId) => run(admin.from('mcp_oauth_codes').update({ family_id: familyId }).eq('code_hash', hash)),
    insertTokens: (rows) => run(admin.from('mcp_tokens').insert(rows)),
    getToken: (hash) =>
      one<TokenRow>(
        admin.from('mcp_tokens')
          .select('id, connection_id, kind, token_hash, family_id, scopes, resource, expires_at, rotated_at, revoked_at')
          .eq('token_hash', hash).maybeSingle(),
      ),
    async rotateToken(id) {
      const rows = await one<unknown[]>(
        admin.from('mcp_tokens').update({ rotated_at: new Date().toISOString() })
          .eq('id', id).is('rotated_at', null).is('revoked_at', null).select('id'),
      );
      return (rows ?? []).length === 1;
    },
    revokeFamily: (familyId) =>
      run(admin.from('mcp_tokens').update({ revoked_at: new Date().toISOString() }).eq('family_id', familyId).is('revoked_at', null)),
    revokeTokenById: (id) =>
      run(admin.from('mcp_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', id).is('revoked_at', null)),
  };
}

async function entitlementOf(admin: SupabaseClient, userId: string): Promise<Entitlement> {
  const { data, error } = await admin.rpc('mcp_entitlement', { p_user: userId }).maybeSingle();
  if (error) throw error;
  const row = data as Entitlement | null;
  return row ?? { plan: 'free', source: 'free', mcp: false, history_days: 0 };
}

/** Security notice: a new AI can now read this account. Always on, like reconnect alerts. */
async function notifyConnected(admin: SupabaseClient, conn: ConnectionRow): Promise<void> {
  await deliver(admin, [{
    userId: conn.user_id,
    type: 'ai_connected',
    dedupeKey: `ai_connected:${conn.id}`,
    title: 'New AI connected',
    body: `${conn.display_name} can now read your Tusky data. Not you? Revoke it in Settings → Connected AI.`,
    url: '/connected-ai',
    sound: true,
    urgent: false,
    channel: 'alerts',
  }], new Date());
}

/**
 * One-time heads-up to herd mates: the first time a member's AI can read what
 * the herd shares, each other member hears it once per herd. The DB claim
 * (claim_herd_ai_notices) is what makes it once; the dedupe key is a backstop.
 */
async function notifyHerd(admin: SupabaseClient, conn: ConnectionRow): Promise<void> {
  const { data, error } = await admin.rpc('claim_herd_ai_notices', { p_user: conn.user_id });
  if (error) throw error;
  const pushes = herdNoticeOutbound((data ?? []) as HerdNoticeClaim[], conn.user_id);
  if (pushes.length) await deliver(admin, pushes, new Date());
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url);
  const route = routeOf(url);
  const cfg = resolveConfig((k) => Deno.env.get(k));
  const admin = getAdminClient();
  const store = supabaseStore(admin);
  const now = new Date();

  try {
    if (req.method === 'GET' && (route === '/.well-known/oauth-authorization-server' || route === '/.well-known/openid-configuration')) {
      return respond({ status: 200, headers: { 'Cache-Control': 'public, max-age=300' }, body: authorizationServerMetadata(cfg) });
    }
    if (req.method === 'POST' && route === '/register') {
      const text = await readText(req);
      if (text === null) return respond({ status: 413, body: { error: 'invalid_client_metadata', error_description: 'too large' } });
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return respond({ status: 400, body: { error: 'invalid_client_metadata', error_description: 'body must be JSON' } });
      }
      return respond(await handleRegister(body, store));
    }
    if (req.method === 'GET' && route === '/authorize') {
      return respond(await handleAuthorize(url.searchParams, store, cfg, now));
    }
    if (req.method === 'GET' && route === '/request') {
      return respond(await handleRequestDetails(url.searchParams.get('request'), store, now));
    }
    if (req.method === 'POST' && route === '/approve') {
      const text = await readText(req);
      let input: { request?: unknown; decision?: unknown } = {};
      try {
        input = text ? JSON.parse(text) : {};
      } catch {
        return respond({ status: 400, body: { error: 'invalid_request' } });
      }
      // Declining needs no sign-in: it only sends access_denied back to the
      // AI app, and the request handle is a 256-bit secret.
      if (input.decision === 'deny') {
        const denied = await handleApprove(input, '', store, cfg, { entitlement: (id) => entitlementOf(admin, id) }, now);
        const { newConnection: _none, ...http } = denied;
        return respond(http);
      }
      const user = await getAuthedUser(req, admin);
      if (!user) return respond({ status: 401, body: { error: 'not_signed_in' } });
      const blocked = await requireSecondStep(admin, req, user.id);
      if (blocked) {
        return respond({ status: blocked.status, body: await blocked.json() });
      }
      const result = await handleApprove(input, user.id, store, cfg, { entitlement: (id) => entitlementOf(admin, id) }, now);
      if (result.newConnection) {
        await notifyConnected(admin, result.newConnection).catch((err) => console.error('ai_connected push failed', loggable(err)));
        await notifyHerd(admin, result.newConnection).catch((err) => console.error('ai_herd_notice failed', loggable(err)));
      }
      const { newConnection: _ignored, ...http } = result;
      return respond(http);
    }
    if (req.method === 'POST' && route === '/token') {
      const form = await readForm(req);
      if (!form) return respond({ status: 400, body: { error: 'invalid_request' } });
      return respond(await handleToken(form, store, cfg, now));
    }
    if (req.method === 'POST' && route === '/revoke') {
      const form = await readForm(req);
      if (!form) return respond({ status: 400, body: { error: 'invalid_request' } });
      return respond(await handleRevoke(form, store));
    }
    return respond({ status: 404, body: { error: 'not_found' } });
  } catch (err) {
    console.error('tusky-oauth failed', route, loggable(err));
    return respond({ status: 500, body: { error: 'server_error' } });
  }
});
