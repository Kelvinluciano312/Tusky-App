import { assert, assertEquals, assertMatch } from 'jsr:@std/assert';

import {
  authorizationServerMetadata,
  type ClientRow,
  clientKindFor,
  type CodeRow,
  type ConnectionRow,
  displayNameFor,
  grantScopes,
  handleApprove,
  handleAuthorize,
  handleRegister,
  handleRequestDetails,
  handleRevoke,
  handleToken,
  isAllowedRedirectUri,
  type OAuthStore,
  parseScopes,
  protectedResourceMetadata,
  redirectUriMatches,
  type RequestRow,
  resolveConfig,
  s256Challenge,
  sha256Hex,
  type TokenRow,
  verifyPkce,
} from './mcp-oauth.ts';

export function memoryOAuthStore() {
  const clients = new Map<string, ClientRow & { first_authorized_at?: string }>();
  const requests = new Map<string, RequestRow>();
  const connections = new Map<string, ConnectionRow & { revoked_reason?: string }>();
  const codes = new Map<string, CodeRow>();
  const tokens = new Map<string, TokenRow>();
  let seq = 0;
  const store: OAuthStore = {
    insertClient: async (row) => void clients.set(row.client_id, { ...row }),
    getClient: async (id) => clients.get(id) ?? null,
    markClientAuthorized: async (id) => {
      const c = clients.get(id);
      if (c && !c.first_authorized_at) c.first_authorized_at = new Date().toISOString();
    },
    insertRequest: async (row) => void requests.set(row.request_hash, { ...row }),
    getRequest: async (h) => requests.get(h) ?? null,
    decideRequest: async (h) => {
      const r = requests.get(h);
      if (!r || r.decided_at) return false;
      r.decided_at = new Date().toISOString();
      return true;
    },
    findActiveConnection: async (u, c) => [...connections.values()].find((x) => x.user_id === u && x.client_id === c && !x.revoked_at) ?? null,
    insertConnection: async (row) => {
      const c: ConnectionRow = { ...row, id: `conn-${++seq}`, created_at: new Date().toISOString(), revoked_at: null };
      connections.set(c.id, c);
      return { ...c };
    },
    updateConnectionScopes: async (id, scopes) => void (connections.get(id)!.scopes = scopes),
    getConnection: async (id) => {
      const c = connections.get(id);
      return c ? { ...c } : null;
    },
    revokeConnection: async (id, reason) => {
      const c = connections.get(id);
      if (c && !c.revoked_at) {
        c.revoked_at = new Date().toISOString();
        c.revoked_reason = reason;
      }
      for (const t of tokens.values()) if (t.connection_id === id && !t.revoked_at) t.revoked_at = new Date().toISOString();
    },
    insertCode: async (row) => void codes.set(row.code_hash, { ...row }),
    consumeCode: async (h) => {
      const c = codes.get(h);
      if (!c) return null;
      if (c.used_at) return 'reused';
      c.used_at = new Date().toISOString();
      return { ...c };
    },
    getCode: async (h) => codes.get(h) ?? null,
    setCodeFamily: async (h, f) => void (codes.get(h)!.family_id = f),
    insertTokens: async (rows) => {
      for (const r of rows) tokens.set(r.token_hash, { ...r, id: `tok-${++seq}`, rotated_at: null, revoked_at: null });
    },
    getToken: async (h) => {
      const t = tokens.get(h);
      return t ? { ...t } : null;
    },
    rotateToken: async (id) => {
      const t = [...tokens.values()].find((x) => x.id === id);
      if (!t || t.rotated_at || t.revoked_at) return false;
      t.rotated_at = new Date().toISOString();
      return true;
    },
    revokeFamily: async (f) => {
      for (const t of tokens.values()) if (t.family_id === f && !t.revoked_at) t.revoked_at = new Date().toISOString();
    },
    revokeTokenById: async (id) => {
      const t = [...tokens.values()].find((x) => x.id === id);
      if (t && !t.revoked_at) t.revoked_at = new Date().toISOString();
    },
  };
  return { store, clients, requests, connections, codes, tokens };
}

const CFG = resolveConfig((k) => ({ MCP_PUBLIC_ORIGIN: 'https://mcp.example.com/' } as Record<string, string>)[k]);
const NOW = new Date('2026-12-01T12:00:00Z');
const CLAUDE_CB = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'v'.repeat(20) + 'erifier-abcdefghijklmnopqrstuvwxyz0123';
const ENTITLED = { entitlement: async () => ({ plan: 'tusk', source: 'self', mcp: true, history_days: 730 }) };

async function connect(m = memoryOAuthStore(), user = 'user-1', scope = 'tusky.read') {
  const reg = await handleRegister({ client_name: 'Claude', redirect_uris: [CLAUDE_CB], token_endpoint_auth_method: 'client_secret_basic' }, m.store);
  assertEquals(reg.status, 201);
  const clientId = (reg.body as { client_id: string }).client_id;
  const challenge = await s256Challenge(VERIFIER);
  const auth = await handleAuthorize(
    new URLSearchParams({
      client_id: clientId, redirect_uri: CLAUDE_CB, response_type: 'code', state: 'st8',
      code_challenge: challenge, code_challenge_method: 'S256', resource: 'https://mcp.example.com/mcp', scope,
    }),
    m.store, CFG, NOW,
  );
  assertEquals(auth.status, 302);
  const handle = new URL(auth.headers!.Location).searchParams.get('request')!;
  const approve = await handleApprove({ request: handle, decision: 'approve' }, user, m.store, CFG, ENTITLED, NOW);
  assertEquals(approve.status, 200);
  const back = new URL((approve.body as { redirect_to: string }).redirect_to);
  const tok = await handleToken(
    new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id: clientId, redirect_uri: CLAUDE_CB, code_verifier: VERIFIER }),
    m.store, CFG, NOW,
  );
  return { m, clientId, handle, approve, back, tok, code: back.searchParams.get('code')! };
}

Deno.test('config: public origin vs function fallback', () => {
  assertEquals(CFG.issuer, 'https://mcp.example.com');
  assertEquals(CFG.resource, 'https://mcp.example.com/mcp');
  assertEquals(CFG.prmUrl, 'https://mcp.example.com/.well-known/oauth-protected-resource/mcp');
  assertEquals(CFG.consentUrl, 'https://mcp.example.com/connect');
  const dev = resolveConfig((k) => (k === 'SUPABASE_URL' ? 'https://x.supabase.co' : undefined));
  assertEquals(dev.issuer, 'https://x.supabase.co/functions/v1/tusky-oauth');
  assertEquals(dev.resource, 'https://x.supabase.co/functions/v1/tusky-mcp');
});

Deno.test('metadata advertises S256, none auth, read scope only, iss parameter', () => {
  const as = authorizationServerMetadata(CFG);
  assertEquals(as.code_challenge_methods_supported, ['S256']);
  assertEquals(as.token_endpoint_auth_methods_supported, ['none']);
  assertEquals(as.scopes_supported, ['tusky.read']);
  assertEquals(as.authorization_response_iss_parameter_supported, true);
  const prm = protectedResourceMetadata(CFG);
  assertEquals(prm.resource, CFG.resource);
  assertEquals(prm.authorization_servers, [CFG.issuer]);
  assertEquals(as.logo_uri, 'https://mcp.studiosouroboros.com/icon-512.png');
  assertEquals(prm.logo_uri, 'https://mcp.studiosouroboros.com/icon-512.png');
});

Deno.test('scopes: write is reserved, not grantable yet', () => {
  assertEquals(parseScopes('tusky.read tusky.write junk openid'), ['tusky.read', 'tusky.write']);
  assertEquals(grantScopes(['tusky.write']), ['tusky.read']);
  assertEquals(grantScopes([]), ['tusky.read']);
  assertEquals(grantScopes(['tusky.read', 'tusky.write']), ['tusky.read']);
});

Deno.test('redirect URIs: https, loopback http, reverse-domain schemes only', () => {
  assert(isAllowedRedirectUri(CLAUDE_CB));
  assert(isAllowedRedirectUri('http://127.0.0.1:33418/callback'));
  assert(isAllowedRedirectUri('http://localhost/cb'));
  assert(isAllowedRedirectUri('com.example.app:/oauth'));
  for (const bad of ['http://evil.com/cb', 'javascript:alert(1)', 'data:text/html,x', 'https://a.com/cb#frag', 'https://u:p@a.com/', 'myapp://cb', 'file:///etc/passwd', '']) {
    assertEquals(isAllowedRedirectUri(bad), false, bad);
  }
  assert(redirectUriMatches(['http://127.0.0.1:1000/cb'], 'http://127.0.0.1:5555/cb'));
  assertEquals(redirectUriMatches(['http://127.0.0.1:1000/cb'], 'http://127.0.0.1:5555/other'), false);
  assertEquals(redirectUriMatches([CLAUDE_CB], CLAUDE_CB + '?x=1'), false);
});

Deno.test('client kind comes from the redirect host, not the self-declared name', () => {
  assertEquals(clientKindFor(CLAUDE_CB), 'claude');
  assertEquals(clientKindFor('https://chatgpt.com/connector_platform_oauth_redirect'), 'chatgpt');
  assertEquals(clientKindFor('https://grok.com/oauth/callback'), 'grok');
  assertEquals(clientKindFor('https://gemini.google.com/cb'), 'gemini');
  assertEquals(clientKindFor('https://claude.ai.evil.com/cb'), 'other');
  assertEquals(clientKindFor('http://127.0.0.1:3000/cb'), 'desktop');
  assertEquals(displayNameFor('other', 'Claude', 'https://evil.com/cb'), 'Claude (evil.com)');
  assertEquals(displayNameFor('claude', 'whatever', CLAUDE_CB), 'Claude');
});

Deno.test('PKCE S256 round trip', async () => {
  const c = await s256Challenge(VERIFIER);
  assert(await verifyPkce(VERIFIER, c));
  assertEquals(await verifyPkce(VERIFIER + 'x', c), false);
  assertEquals(await verifyPkce('short', c), false);
  assertEquals(await verifyPkce(null, c), false);
});

Deno.test('register rejects bad metadata and forces public client', async () => {
  const m = memoryOAuthStore();
  assertEquals((await handleRegister({ redirect_uris: [] }, m.store)).status, 400);
  assertEquals((await handleRegister({ redirect_uris: ['http://evil.com/cb'] }, m.store)).status, 400);
  assertEquals((await handleRegister({ redirect_uris: [CLAUDE_CB], grant_types: ['client_credentials'] }, m.store)).status, 400);
  const ok = await handleRegister({ redirect_uris: [CLAUDE_CB], client_name: 'X\u202eY', logo_uri: 'http://insecure/logo.png' }, m.store);
  const body = ok.body as Record<string, unknown>;
  assertEquals(body.token_endpoint_auth_method, 'none');
  assertMatch(body.client_id as string, /^tkc_[A-Za-z0-9_-]{43}$/);
  assertEquals(body.logo_uri, undefined);
  assertEquals(body.client_name, 'X Y');
});

Deno.test('full flow: authorize → consent → code → tokens → refresh → revoke', async () => {
  const { m, clientId, back, tok, handle } = await connect();
  assertEquals(back.origin + back.pathname, CLAUDE_CB);
  assertEquals(back.searchParams.get('state'), 'st8');
  assertEquals(back.searchParams.get('iss'), CFG.issuer);
  assertEquals(tok.status, 200);
  const t = tok.body as Record<string, string | number>;
  assertMatch(t.access_token as string, /^tka_/);
  assertMatch(t.refresh_token as string, /^tkr_/);
  assertEquals(t.scope, 'tusky.read');
  assertEquals(t.expires_in, 3600);
  // Only hashes are stored.
  assert(!m.tokens.has(t.access_token as string));
  assert(m.tokens.has(await sha256Hex(t.access_token as string)));
  const access = m.tokens.get(await sha256Hex(t.access_token as string))!;
  assertEquals(access.resource, CFG.resource);

  // The consent handle is single use.
  assertEquals((await handleRequestDetails(handle, m.store, NOW)).status, 404);

  // Refresh rotates.
  const r1 = await handleToken(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token as string, client_id: clientId }), m.store, CFG, NOW);
  assertEquals(r1.status, 200);
  const t2 = r1.body as Record<string, string>;
  assert(t2.refresh_token !== t.refresh_token);

  // Revoking the new refresh token kills its family.
  assertEquals((await handleRevoke(new URLSearchParams({ token: t2.refresh_token, client_id: clientId }), m.store)).status, 200);
  assert(m.tokens.get(await sha256Hex(t2.access_token))!.revoked_at);
  const r2 = await handleToken(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t2.refresh_token, client_id: clientId }), m.store, CFG, NOW);
  assertEquals(r2.status, 400);
  // Unknown token revoke is still 200 (RFC 7009).
  assertEquals((await handleRevoke(new URLSearchParams({ token: 'nope' }), m.store)).status, 200);
});

Deno.test('refresh reuse revokes the whole connection', async () => {
  const { m, clientId, tok } = await connect();
  const t = tok.body as Record<string, string>;
  const ok = await handleToken(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }), m.store, CFG, NOW);
  assertEquals(ok.status, 200);
  const replay = await handleToken(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: t.refresh_token, client_id: clientId }), m.store, CFG, NOW);
  assertEquals(replay.status, 400);
  const conn = [...m.connections.values()][0];
  assert(conn.revoked_at);
  assertEquals(conn.revoked_reason, 'refresh_reuse');
  const fresh = (ok.body as Record<string, string>).refresh_token;
  assertEquals((await handleToken(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: fresh, client_id: clientId }), m.store, CFG, NOW)).status, 400);
});

Deno.test('code replay revokes tokens and connection', async () => {
  const { m, clientId, code, tok } = await connect();
  assertEquals(tok.status, 200);
  const replay = await handleToken(
    new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: CLAUDE_CB, code_verifier: VERIFIER }),
    m.store, CFG, NOW,
  );
  assertEquals(replay.status, 400);
  assert(m.tokens.get(await sha256Hex((tok.body as Record<string, string>).access_token))!.revoked_at);
  assertEquals([...m.connections.values()][0].revoked_reason, 'code_reuse');
});

Deno.test('token endpoint checks PKCE, client, redirect, expiry, resource', async () => {
  const m = memoryOAuthStore();
  const reg = await handleRegister({ redirect_uris: [CLAUDE_CB] }, m.store);
  const clientId = (reg.body as { client_id: string }).client_id;
  const mkCode = async () => {
    const auth = await handleAuthorize(new URLSearchParams({ client_id: clientId, response_type: 'code', code_challenge: await s256Challenge(VERIFIER), code_challenge_method: 'S256' }), m.store, CFG, NOW);
    const handle = new URL(auth.headers!.Location).searchParams.get('request')!;
    const ap = await handleApprove({ request: handle, decision: 'approve' }, 'u', m.store, CFG, ENTITLED, NOW);
    return new URL((ap.body as { redirect_to: string }).redirect_to).searchParams.get('code')!;
  };
  const base = { grant_type: 'authorization_code', client_id: clientId, redirect_uri: CLAUDE_CB, code_verifier: VERIFIER };
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode(), code_verifier: VERIFIER + 'x' }), m.store, CFG, NOW)).status, 400);
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode(), client_id: 'tkc_other' }), m.store, CFG, NOW)).status, 401);
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode(), redirect_uri: 'https://claude.ai/other' }), m.store, CFG, NOW)).status, 400);
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode() }), m.store, CFG, new Date(NOW.getTime() + 61_000))).status, 400);
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode(), resource: 'https://evil.com/mcp' }), m.store, CFG, NOW)).status, 400);
  assertEquals((await handleToken(new URLSearchParams({ ...base, code: await mkCode() }), m.store, CFG, NOW)).status, 200);
  assertEquals((await handleToken(new URLSearchParams({ grant_type: 'password' }), m.store, CFG, NOW)).status, 400);
});

Deno.test('authorize: client/redirect errors are shown, others redirect with state+iss', async () => {
  const m = memoryOAuthStore();
  const reg = await handleRegister({ redirect_uris: [CLAUDE_CB] }, m.store);
  const clientId = (reg.body as { client_id: string }).client_id;
  assertEquals((await handleAuthorize(new URLSearchParams({ client_id: 'tkc_unknown' }), m.store, CFG, NOW)).status, 400);
  assertEquals((await handleAuthorize(new URLSearchParams({ client_id: clientId, redirect_uri: 'https://evil.com/cb' }), m.store, CFG, NOW)).status, 400);
  const noPkce = await handleAuthorize(new URLSearchParams({ client_id: clientId, response_type: 'code', state: 's' }), m.store, CFG, NOW);
  assertEquals(noPkce.status, 302);
  const loc = new URL(noPkce.headers!.Location);
  assertEquals(loc.searchParams.get('error'), 'invalid_request');
  assertEquals(loc.searchParams.get('state'), 's');
  assertEquals(loc.searchParams.get('iss'), CFG.issuer);
  const badRes = await handleAuthorize(new URLSearchParams({ client_id: clientId, response_type: 'code', code_challenge: await s256Challenge(VERIFIER), code_challenge_method: 'S256', resource: 'https://other/mcp' }), m.store, CFG, NOW);
  assertEquals(new URL(badRes.headers!.Location).searchParams.get('error'), 'invalid_target');
  const plain = await handleAuthorize(new URLSearchParams({ client_id: clientId, response_type: 'code', code_challenge: await s256Challenge(VERIFIER), code_challenge_method: 'plain' }), m.store, CFG, NOW);
  assertEquals(new URL(plain.headers!.Location).searchParams.get('error'), 'invalid_request');
});

Deno.test('consent: details, deny, plan gate, expiry, reconnect reuses connection', async () => {
  const m = memoryOAuthStore();
  const reg = await handleRegister({ redirect_uris: [CLAUDE_CB], client_name: 'Totally Claude' }, m.store);
  const clientId = (reg.body as { client_id: string }).client_id;
  const start = async () => {
    const a = await handleAuthorize(new URLSearchParams({ client_id: clientId, response_type: 'code', state: 'q', code_challenge: await s256Challenge(VERIFIER), code_challenge_method: 'S256', scope: 'tusky.read tusky.write' }), m.store, CFG, NOW);
    return new URL(a.headers!.Location).searchParams.get('request')!;
  };
  const h1 = await start();
  const det = await handleRequestDetails(h1, m.store, NOW);
  const body = det.body as { client: { kind: string; verified: boolean; redirect_host: string }; read_only: boolean; scopes: { scope: string }[] };
  assertEquals(body.client.kind, 'claude');
  assertEquals(body.client.verified, true);
  assertEquals(body.client.redirect_host, 'claude.ai');
  assertEquals(body.read_only, true);
  assertEquals(body.scopes.map((s) => s.scope), ['tusky.read']);
  assertEquals((await handleRequestDetails(h1, m.store, new Date(NOW.getTime() + 11 * 60_000))).status, 404);
  assertEquals((await handleRequestDetails('garbage', m.store, NOW)).status, 404);

  const notEntitled = { entitlement: async () => ({ plan: 'tusklet', source: 'self', mcp: false, history_days: 90 }) };
  const gated = await handleApprove({ request: h1, decision: 'approve' }, 'u', m.store, CFG, notEntitled, NOW);
  assertEquals(gated.status, 403);
  assertEquals((gated.body as { error: string }).error, 'plan_required');

  const denied = await handleApprove({ request: h1, decision: 'deny' }, 'u', m.store, CFG, ENTITLED, NOW);
  const dl = new URL((denied.body as { redirect_to: string }).redirect_to);
  assertEquals(dl.searchParams.get('error'), 'access_denied');
  assertEquals(dl.searchParams.get('state'), 'q');
  assertEquals((await handleApprove({ request: h1, decision: 'approve' }, 'u', m.store, CFG, ENTITLED, NOW)).status, 404);

  const a1 = await handleApprove({ request: await start(), decision: 'approve' }, 'u', m.store, CFG, ENTITLED, NOW);
  assert(a1.newConnection);
  assertEquals(a1.newConnection!.display_name, 'Claude');
  const a2 = await handleApprove({ request: await start(), decision: 'approve' }, 'u', m.store, CFG, ENTITLED, NOW);
  assertEquals(a2.newConnection, undefined);
  assertEquals(m.connections.size, 1);
  assert(m.clients.get(clientId)!.first_authorized_at);
});
