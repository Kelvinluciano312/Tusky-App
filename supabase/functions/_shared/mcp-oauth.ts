/**
 * Tusky's own thin OAuth 2.1 authorization server for the official AI
 * connector (issue #87). Pure logic + a small store interface, so Deno tests
 * run the whole flow against an in-memory store; the `tusky-oauth` Edge
 * Function only wires Supabase and HTTP.
 *
 * What it implements (the common denominator of Claude, ChatGPT, Grok and
 * Gemini, researched Nov 2026):
 *   - RFC 8414 authorization server metadata (also served as
 *     openid-configuration for path-appended discovery)
 *   - RFC 7591 dynamic client registration (public clients only)
 *   - authorization code + PKCE S256 (no plain), RFC 8707 `resource`,
 *     RFC 9207 `iss` on every authorization response
 *   - refresh tokens rotated on every use with reuse detection
 *   - RFC 7009 revocation
 *
 * Tokens are opaque random strings; only SHA-256 hex is ever stored. They are
 * accepted by `tusky-mcp` and nothing else.
 */

import { TUSKY_LOGO_URI } from './mcp-branding.ts';

// ─── Scopes ────────────────────────────────────────────────────────────────

/** Every scope the schema knows. tusky.write is reserved for later edit tools. */
export const ALL_SCOPES = ['tusky.read', 'tusky.write'] as const;
export type TuskyScope = (typeof ALL_SCOPES)[number];

/** Scopes the consent page can grant today. Add 'tusky.write' when edit tools ship. */
export const GRANTABLE_SCOPES: readonly TuskyScope[] = ['tusky.read'];
export const DEFAULT_SCOPES: readonly TuskyScope[] = ['tusky.read'];

/** What each scope means, for the consent page and the app. */
export const SCOPE_LABELS: Record<TuskyScope, string> = {
  'tusky.read': 'Read your accounts, balances, transactions, budgets and bills',
  'tusky.write': 'Make changes such as categorizing transactions and editing categories',
};

export function isTuskyScope(s: string): s is TuskyScope {
  return (ALL_SCOPES as readonly string[]).includes(s);
}

/** Space-separated scope string → known scopes (unknown ones such as openid are ignored). */
export function parseScopes(raw: string | null | undefined): TuskyScope[] {
  if (!raw) return [];
  const out: TuskyScope[] = [];
  for (const part of raw.split(/\s+/)) {
    if (isTuskyScope(part) && !out.includes(part)) out.push(part);
  }
  return out;
}

/**
 * Scopes actually granted for a request: the known, grantable ones asked for;
 * with none of those, the default read scope. A request for tusky.write today
 * is narrowed to tusky.read (RFC 6749 §3.3 lets the server issue less).
 */
export function grantScopes(requested: TuskyScope[]): TuskyScope[] {
  const granted = requested.filter((s) => GRANTABLE_SCOPES.includes(s));
  return granted.length > 0 ? granted : [...DEFAULT_SCOPES];
}

// ─── Config ────────────────────────────────────────────────────────────────

export type OAuthConfig = {
  /** RFC 8414 issuer; exact value in the PRM authorization_servers list. */
  issuer: string;
  /** Base URL of the oauth endpoints (…/authorize, …/token, …). */
  oauthBase: string;
  /** Canonical MCP resource URL (tokens are bound to it). */
  resource: string;
  /** Protected resource metadata URL advertised in WWW-Authenticate. */
  prmUrl: string;
  /** Static consent page; gets ?request=<handle>. */
  consentUrl: string;
};

/**
 * With MCP_PUBLIC_ORIGIN (prod, e.g. https://mcp.studiosouroboros.com behind
 * Dev Guy's Worker) every URL hangs off that origin. Without it (dev, or a
 * fallback before the proxy exists) the functions' own URLs are used and the
 * consent page comes from MCP_CONSENT_URL.
 */
export function resolveConfig(env: (name: string) => string | undefined): OAuthConfig {
  const origin = trimSlash(env('MCP_PUBLIC_ORIGIN') ?? '');
  if (origin) {
    return {
      issuer: origin,
      oauthBase: `${origin}/oauth`,
      resource: `${origin}/mcp`,
      prmUrl: `${origin}/.well-known/oauth-protected-resource/mcp`,
      consentUrl: env('MCP_CONSENT_URL') ?? `${origin}/connect`,
    };
  }
  const supabaseUrl = trimSlash(env('SUPABASE_URL') ?? 'http://localhost:54321');
  const oauthBase = `${supabaseUrl}/functions/v1/tusky-oauth`;
  const resource = `${supabaseUrl}/functions/v1/tusky-mcp`;
  return {
    issuer: oauthBase,
    oauthBase,
    resource,
    prmUrl: `${resource}/.well-known/oauth-protected-resource`,
    consentUrl: env('MCP_CONSENT_URL') ?? 'https://mcp.studiosouroboros.com/connect',
  };
}

function trimSlash(s: string): string {
  return s.replace(/\/+$/, '');
}

/** Resource indicator comparison, tolerant of a trailing slash only. */
export function sameResource(a: string, b: string): boolean {
  return trimSlash(a) === trimSlash(b);
}

// ─── Lifetimes ─────────────────────────────────────────────────────────────

export const ACCESS_TOKEN_TTL_S = 60 * 60; // 1 hour
export const REFRESH_TOKEN_TTL_S = 90 * 24 * 60 * 60; // sliding 90 days
export const CONNECTION_MAX_AGE_S = 365 * 24 * 60 * 60; // absolute 1 year, then sign in again
export const CODE_TTL_S = 60;
export const REQUEST_TTL_S = 10 * 60;

// ─── Crypto helpers ────────────────────────────────────────────────────────

export function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** prefix + 32 random bytes (256 bits) in base64url. */
export function randomToken(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return prefix + base64url(bytes);
}

export async function sha256Hex(input: string): Promise<string> {
  const dig = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(dig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function s256Challenge(verifier: string): Promise<string> {
  const dig = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(dig));
}

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function isValidChallenge(c: string | null | undefined): c is string {
  return !!c && CHALLENGE_RE.test(c);
}

export async function verifyPkce(verifier: string | null | undefined, challenge: string): Promise<boolean> {
  if (!verifier || !VERIFIER_RE.test(verifier)) return false;
  return (await s256Challenge(verifier)) === challenge;
}

// ─── Redirect URIs and client identity ─────────────────────────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:']);

/**
 * Accept https (no fragment, no userinfo), http only on loopback (RFC 8252
 * §7.3, for Claude Code / Gemini CLI), and private-use reverse-domain schemes
 * (RFC 8252 §7.1, they must contain a dot).
 */
export function isAllowedRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (BLOCKED_SCHEMES.has(u.protocol)) return false;
  if (u.protocol === 'https:') return !!u.hostname;
  if (u.protocol === 'http:') return LOOPBACK_HOSTS.has(u.hostname);
  const scheme = u.protocol.slice(0, -1);
  return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+$/.test(scheme);
}

function isLoopback(u: URL): boolean {
  return u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname);
}

/**
 * Exact string match against a registered URI, except loopback redirects,
 * where only the port may differ (RFC 8252 §7.3).
 */
export function redirectUriMatches(registered: string[], candidate: string): boolean {
  if (registered.includes(candidate)) return true;
  let c: URL;
  try {
    c = new URL(candidate);
  } catch {
    return false;
  }
  if (!isLoopback(c)) return false;
  return registered.some((r) => {
    try {
      const u = new URL(r);
      return isLoopback(u) && u.hostname === c.hostname && u.pathname === c.pathname && u.search === c.search;
    } catch {
      return false;
    }
  });
}

export type ClientKind = 'claude' | 'chatgpt' | 'grok' | 'gemini' | 'desktop' | 'other';

const KIND_NAMES: Record<Exclude<ClientKind, 'desktop' | 'other'>, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  grok: 'Grok',
  gemini: 'Gemini',
};

function hostIs(host: string, domain: string): boolean {
  return host === domain || host.endsWith('.' + domain);
}

/** Who is asking, judged only by where the code goes back to (names can be spoofed). */
export function clientKindFor(redirectUri: string): ClientKind {
  let u: URL;
  try {
    u = new URL(redirectUri);
  } catch {
    return 'other';
  }
  if (isLoopback(u)) return 'desktop';
  if (u.protocol !== 'https:') return 'desktop';
  const h = u.hostname.toLowerCase();
  if (hostIs(h, 'claude.ai') || hostIs(h, 'claude.com') || hostIs(h, 'anthropic.com')) return 'claude';
  if (hostIs(h, 'chatgpt.com') || hostIs(h, 'openai.com')) return 'chatgpt';
  if (hostIs(h, 'grok.com') || hostIs(h, 'x.ai')) return 'grok';
  if (hostIs(h, 'gemini.google.com') || hostIs(h, 'googleusercontent.com') || h === 'google.com' || hostIs(h, 'withgoogle.com')) {
    return 'gemini';
  }
  return 'other';
}

/** Strip control, zero-width and bidi characters; collapse whitespace; cap length. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw
    // deno-lint-ignore no-control-regex -- stripping control characters is the point
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

/** Name the consent page and the app show for a connection. */
export function displayNameFor(kind: ClientKind, clientName: string | null, redirectUri: string): string {
  if (kind !== 'desktop' && kind !== 'other') return KIND_NAMES[kind];
  const name = cleanText(clientName, 60);
  if (kind === 'desktop') return name ?? 'App on your computer';
  let host = 'unknown app';
  try {
    host = new URL(redirectUri).hostname;
  } catch {
    // keep default
  }
  return name ? `${name} (${host})` : host;
}

export function isVerifiedKind(kind: ClientKind): boolean {
  return kind === 'claude' || kind === 'chatgpt' || kind === 'grok' || kind === 'gemini';
}

// ─── Store ─────────────────────────────────────────────────────────────────

export type ClientRow = {
  client_id: string;
  client_name: string | null;
  client_uri: string | null;
  logo_uri: string | null;
  redirect_uris: string[];
  created_at?: string;
};

export type RequestRow = {
  request_hash: string;
  client_id: string;
  redirect_uri: string;
  state: string | null;
  code_challenge: string;
  scopes: TuskyScope[];
  resource: string;
  expires_at: string;
  decided_at: string | null;
};

export type ConnectionRow = {
  id: string;
  user_id: string;
  client_id: string;
  display_name: string;
  client_kind: ClientKind;
  scopes: TuskyScope[];
  created_at: string;
  revoked_at: string | null;
};

export type CodeRow = {
  code_hash: string;
  client_id: string;
  connection_id: string;
  redirect_uri: string;
  code_challenge: string;
  scopes: TuskyScope[];
  resource: string;
  expires_at: string;
  used_at: string | null;
  family_id: string | null;
};

export type TokenRow = {
  id: string;
  connection_id: string;
  kind: 'access' | 'refresh';
  token_hash: string;
  family_id: string;
  scopes: TuskyScope[];
  resource: string;
  expires_at: string;
  rotated_at: string | null;
  revoked_at: string | null;
};

export type OAuthStore = {
  insertClient(row: ClientRow): Promise<void>;
  getClient(clientId: string): Promise<ClientRow | null>;
  markClientAuthorized(clientId: string): Promise<void>;
  insertRequest(row: RequestRow): Promise<void>;
  getRequest(hash: string): Promise<RequestRow | null>;
  /** Atomically set decided_at; false when it was already decided. */
  decideRequest(hash: string): Promise<boolean>;
  findActiveConnection(userId: string, clientId: string): Promise<ConnectionRow | null>;
  insertConnection(row: Omit<ConnectionRow, 'id' | 'created_at' | 'revoked_at'>): Promise<ConnectionRow>;
  updateConnectionScopes(id: string, scopes: TuskyScope[]): Promise<void>;
  getConnection(id: string): Promise<ConnectionRow | null>;
  revokeConnection(id: string, reason: 'refresh_reuse' | 'code_reuse' | 'user'): Promise<void>;
  insertCode(row: CodeRow): Promise<void>;
  /** Atomically mark used. Returns the row if THIS call used it, 'reused' if it was already used, null if unknown. */
  consumeCode(hash: string): Promise<CodeRow | 'reused' | null>;
  getCode(hash: string): Promise<CodeRow | null>;
  setCodeFamily(hash: string, familyId: string): Promise<void>;
  insertTokens(rows: Omit<TokenRow, 'id' | 'rotated_at' | 'revoked_at'>[]): Promise<void>;
  getToken(hash: string): Promise<TokenRow | null>;
  /** Atomically set rotated_at on a refresh token; false if it was already rotated. */
  rotateToken(id: string): Promise<boolean>;
  revokeFamily(familyId: string): Promise<void>;
  revokeTokenById(id: string): Promise<void>;
};

export type Entitlement = { plan: string; source: string; mcp: boolean; history_days: number };

// ─── HTTP-ish results ──────────────────────────────────────────────────────

export type HttpResult = {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
};

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function oauthError(status: number, error: string, description?: string): HttpResult {
  return {
    status,
    headers: { ...NO_STORE },
    body: description ? { error, error_description: description } : { error },
  };
}

function withParams(base: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined) u.searchParams.set(k, v);
  }
  return u.toString();
}

// ─── Metadata ──────────────────────────────────────────────────────────────

export function authorizationServerMetadata(cfg: OAuthConfig): Record<string, unknown> {
  return {
    issuer: cfg.issuer,
    authorization_endpoint: `${cfg.oauthBase}/authorize`,
    token_endpoint: `${cfg.oauthBase}/token`,
    registration_endpoint: `${cfg.oauthBase}/register`,
    revocation_endpoint: `${cfg.oauthBase}/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...GRANTABLE_SCOPES],
    authorization_response_iss_parameter_supported: true,
    service_documentation: 'https://studiosouroboros.com/tusky',
    logo_uri: TUSKY_LOGO_URI,
  };
}

export function protectedResourceMetadata(cfg: OAuthConfig): Record<string, unknown> {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    scopes_supported: [...GRANTABLE_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Tusky',
    resource_documentation: 'https://studiosouroboros.com/tusky',
    logo_uri: TUSKY_LOGO_URI,
  };
}

// ─── /register (RFC 7591) ──────────────────────────────────────────────────

export async function handleRegister(body: unknown, store: OAuthStore): Promise<HttpResult> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return oauthError(400, 'invalid_client_metadata', 'body must be a JSON object');
  }
  const b = body as Record<string, unknown>;
  const uris = b.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) {
    return oauthError(400, 'invalid_redirect_uri', 'redirect_uris must list 1 to 10 URIs');
  }
  if (!uris.every(isAllowedRedirectUri)) {
    return oauthError(400, 'invalid_redirect_uri', 'redirect URIs must be https, http loopback, or a reverse-domain app scheme');
  }
  const grantTypes = b.grant_types ?? ['authorization_code', 'refresh_token'];
  if (
    !Array.isArray(grantTypes) ||
    !grantTypes.every((g) => g === 'authorization_code' || g === 'refresh_token')
  ) {
    return oauthError(400, 'invalid_client_metadata', 'only authorization_code and refresh_token grants are supported');
  }
  const responseTypes = b.response_types ?? ['code'];
  if (!Array.isArray(responseTypes) || !responseTypes.every((r) => r === 'code')) {
    return oauthError(400, 'invalid_client_metadata', 'only the code response type is supported');
  }
  const httpsOrNull = (v: unknown): string | null => {
    if (typeof v !== 'string' || v.length > 512) return null;
    try {
      return new URL(v).protocol === 'https:' ? v : null;
    } catch {
      return null;
    }
  };
  const row: ClientRow = {
    client_id: randomToken('tkc_'),
    client_name: cleanText(b.client_name, 100),
    client_uri: httpsOrNull(b.client_uri),
    logo_uri: httpsOrNull(b.logo_uri),
    redirect_uris: uris as string[],
  };
  await store.insertClient(row);
  // Public client: whatever auth method was asked for, `none` is what we
  // register (RFC 7591 §3.2.1 lets the server replace requested values).
  return {
    status: 201,
    headers: { ...NO_STORE },
    body: {
      client_id: row.client_id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: row.client_name ?? undefined,
      client_uri: row.client_uri ?? undefined,
      logo_uri: row.logo_uri ?? undefined,
      redirect_uris: row.redirect_uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: GRANTABLE_SCOPES.join(' '),
    },
  };
}

// ─── /authorize ────────────────────────────────────────────────────────────

/**
 * Validate the client's authorization request, park it, and send the browser
 * to the consent page with an opaque handle. Errors about client_id or
 * redirect_uri are shown, never redirected (RFC 6749 §4.1.2.1).
 */
export async function handleAuthorize(
  params: URLSearchParams,
  store: OAuthStore,
  cfg: OAuthConfig,
  now: Date,
): Promise<HttpResult> {
  const clientId = params.get('client_id');
  if (!clientId) return oauthError(400, 'invalid_request', 'client_id is required');
  const client = await store.getClient(clientId);
  if (!client) return oauthError(400, 'invalid_client', 'unknown client_id; register first');

  let redirectUri = params.get('redirect_uri');
  if (!redirectUri && client.redirect_uris.length === 1) redirectUri = client.redirect_uris[0];
  if (!redirectUri || !redirectUriMatches(client.redirect_uris, redirectUri)) {
    return oauthError(400, 'invalid_request', 'redirect_uri does not match a registered URI');
  }

  const state = params.get('state');
  const fail = (error: string, description: string): HttpResult => ({
    status: 302,
    headers: {
      Location: withParams(redirectUri!, { error, error_description: description, state, iss: cfg.issuer }),
      ...NO_STORE,
    },
  });

  if (state && state.length > 1024) return fail('invalid_request', 'state is too long');
  if (params.get('response_type') !== 'code') return fail('unsupported_response_type', 'response_type must be code');
  const challenge = params.get('code_challenge');
  if (!isValidChallenge(challenge)) return fail('invalid_request', 'code_challenge (S256) is required');
  if ((params.get('code_challenge_method') ?? '') !== 'S256') {
    return fail('invalid_request', 'code_challenge_method must be S256');
  }
  const resource = params.get('resource') ?? cfg.resource;
  if (!sameResource(resource, cfg.resource)) return fail('invalid_target', 'unknown resource');

  const scopes = grantScopes(parseScopes(params.get('scope')));
  const handle = randomToken('tkq_');
  await store.insertRequest({
    request_hash: await sha256Hex(handle),
    client_id: client.client_id,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    scopes,
    resource: cfg.resource,
    expires_at: new Date(now.getTime() + REQUEST_TTL_S * 1000).toISOString(),
    decided_at: null,
  });
  return {
    status: 302,
    headers: { Location: withParams(cfg.consentUrl, { request: handle }), ...NO_STORE },
  };
}

// ─── Consent page API ──────────────────────────────────────────────────────

async function liveRequest(handle: unknown, store: OAuthStore, now: Date): Promise<RequestRow | null> {
  if (typeof handle !== 'string' || !/^tkq_[A-Za-z0-9_-]{43}$/.test(handle)) return null;
  const req = await store.getRequest(await sha256Hex(handle));
  if (!req || req.decided_at || Date.parse(req.expires_at) <= now.getTime()) return null;
  return req;
}

/** What the consent page shows. No user needed; the handle is a 256-bit secret. */
export async function handleRequestDetails(handle: unknown, store: OAuthStore, now: Date): Promise<HttpResult> {
  const req = await liveRequest(handle, store, now);
  if (!req) return oauthError(404, 'request_expired', 'This sign-in link expired. Start again from your AI app.');
  const client = await store.getClient(req.client_id);
  if (!client) return oauthError(404, 'request_expired');
  const kind = clientKindFor(req.redirect_uri);
  let redirectHost = '';
  try {
    redirectHost = new URL(req.redirect_uri).host;
  } catch {
    // leave empty
  }
  return {
    status: 200,
    headers: { ...NO_STORE },
    body: {
      client: {
        name: displayNameFor(kind, client.client_name, req.redirect_uri),
        registered_name: client.client_name,
        kind,
        verified: isVerifiedKind(kind),
        redirect_host: redirectHost,
      },
      scopes: req.scopes.map((s) => ({ scope: s, label: SCOPE_LABELS[s] })),
      read_only: !req.scopes.includes('tusky.write'),
      expires_at: req.expires_at,
    },
  };
}

export type ApproveDeps = {
  entitlement(userId: string): Promise<Entitlement>;
};

/**
 * The signed-in (and, with two-step on, verified) user approves or denies.
 * The caller has already checked the session; userId is trusted here.
 */
export async function handleApprove(
  input: { request?: unknown; decision?: unknown },
  userId: string,
  store: OAuthStore,
  cfg: OAuthConfig,
  deps: ApproveDeps,
  now: Date,
): Promise<HttpResult & { newConnection?: ConnectionRow }> {
  const req = await liveRequest(input.request, store, now);
  if (!req) return oauthError(404, 'request_expired', 'This sign-in link expired. Start again from your AI app.');
  const client = await store.getClient(req.client_id);
  if (!client) return oauthError(404, 'request_expired');

  if (input.decision === 'deny') {
    if (!(await store.decideRequest(req.request_hash))) return oauthError(409, 'request_used');
    return {
      status: 200,
      headers: { ...NO_STORE },
      body: {
        redirect_to: withParams(req.redirect_uri, {
          error: 'access_denied',
          error_description: 'The user declined',
          state: req.state,
          iss: cfg.issuer,
        }),
      },
    };
  }
  if (input.decision !== 'approve') return oauthError(400, 'invalid_request', 'decision must be approve or deny');

  const ent = await deps.entitlement(userId);
  if (!ent.mcp) {
    return oauthError(403, 'plan_required', 'AI connectors are part of Tusk and Tusk Herd. Upgrade in the Tusky app, then try again.');
  }

  if (!(await store.decideRequest(req.request_hash))) return oauthError(409, 'request_used');

  const kind = clientKindFor(req.redirect_uri);
  let connection = await store.findActiveConnection(userId, client.client_id);
  let created: ConnectionRow | undefined;
  if (connection) {
    if (connection.scopes.join(' ') !== req.scopes.join(' ')) {
      await store.updateConnectionScopes(connection.id, req.scopes);
      connection = { ...connection, scopes: req.scopes };
    }
  } else {
    connection = await store.insertConnection({
      user_id: userId,
      client_id: client.client_id,
      display_name: displayNameFor(kind, client.client_name, req.redirect_uri),
      client_kind: kind,
      scopes: req.scopes,
    });
    created = connection;
  }
  await store.markClientAuthorized(client.client_id);

  const code = randomToken('tko_');
  await store.insertCode({
    code_hash: await sha256Hex(code),
    client_id: client.client_id,
    connection_id: connection.id,
    redirect_uri: req.redirect_uri,
    code_challenge: req.code_challenge,
    scopes: req.scopes,
    resource: req.resource,
    expires_at: new Date(now.getTime() + CODE_TTL_S * 1000).toISOString(),
    used_at: null,
    family_id: null,
  });
  return {
    status: 200,
    headers: { ...NO_STORE },
    body: { redirect_to: withParams(req.redirect_uri, { code, state: req.state, iss: cfg.issuer }) },
    newConnection: created,
  };
}

// ─── /token ────────────────────────────────────────────────────────────────

async function mintPair(
  store: OAuthStore,
  connection: ConnectionRow,
  familyId: string,
  scopes: TuskyScope[],
  resource: string,
  now: Date,
): Promise<HttpResult> {
  const access = randomToken('tka_');
  const refresh = randomToken('tkr_');
  const absoluteEnd = Date.parse(connection.created_at) + CONNECTION_MAX_AGE_S * 1000;
  const refreshEnd = Math.min(now.getTime() + REFRESH_TOKEN_TTL_S * 1000, absoluteEnd);
  if (refreshEnd <= now.getTime()) return oauthError(400, 'invalid_grant', 'connection expired; sign in again');
  await store.insertTokens([
    {
      connection_id: connection.id,
      kind: 'access',
      token_hash: await sha256Hex(access),
      family_id: familyId,
      scopes,
      resource,
      expires_at: new Date(now.getTime() + ACCESS_TOKEN_TTL_S * 1000).toISOString(),
    },
    {
      connection_id: connection.id,
      kind: 'refresh',
      token_hash: await sha256Hex(refresh),
      family_id: familyId,
      scopes,
      resource,
      expires_at: new Date(refreshEnd).toISOString(),
    },
  ]);
  return {
    status: 200,
    headers: { ...NO_STORE },
    body: {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_TOKEN_TTL_S,
      refresh_token: refresh,
      scope: scopes.join(' '),
    },
  };
}

export async function handleToken(
  form: URLSearchParams,
  store: OAuthStore,
  cfg: OAuthConfig,
  now: Date,
  newId: () => string = () => crypto.randomUUID(),
): Promise<HttpResult> {
  const grant = form.get('grant_type');
  const clientId = form.get('client_id');
  const resourceParam = form.get('resource');
  if (resourceParam && !sameResource(resourceParam, cfg.resource)) {
    return oauthError(400, 'invalid_target', 'unknown resource');
  }

  if (grant === 'authorization_code') {
    const code = form.get('code');
    if (!code || !/^tko_[A-Za-z0-9_-]{43}$/.test(code)) return oauthError(400, 'invalid_grant', 'bad code');
    const hash = await sha256Hex(code);
    const used = await store.consumeCode(hash);
    if (used === null) return oauthError(400, 'invalid_grant', 'unknown code');
    if (used === 'reused') {
      // RFC 6749 §4.1.2: a replayed code revokes what it minted.
      const row = await store.getCode(hash);
      if (row?.family_id) await store.revokeFamily(row.family_id);
      if (row) await store.revokeConnection(row.connection_id, 'code_reuse');
      return oauthError(400, 'invalid_grant', 'code already used');
    }
    if (Date.parse(used.expires_at) <= now.getTime()) return oauthError(400, 'invalid_grant', 'code expired');
    if (!clientId || clientId !== used.client_id) return oauthError(401, 'invalid_client', 'client_id does not match the code');
    if (form.get('redirect_uri') !== used.redirect_uri) {
      return oauthError(400, 'invalid_grant', 'redirect_uri does not match the authorization request');
    }
    if (!(await verifyPkce(form.get('code_verifier'), used.code_challenge))) {
      return oauthError(400, 'invalid_grant', 'PKCE verification failed');
    }
    const connection = await store.getConnection(used.connection_id);
    if (!connection || connection.revoked_at) return oauthError(400, 'invalid_grant', 'access was revoked');
    const familyId = newId();
    await store.setCodeFamily(hash, familyId);
    return mintPair(store, connection, familyId, used.scopes, used.resource, now);
  }

  if (grant === 'refresh_token') {
    const raw = form.get('refresh_token');
    if (!raw || !/^tkr_[A-Za-z0-9_-]{43}$/.test(raw)) return oauthError(400, 'invalid_grant', 'bad refresh token');
    const tok = await store.getToken(await sha256Hex(raw));
    if (!tok || tok.kind !== 'refresh') return oauthError(400, 'invalid_grant', 'unknown refresh token');
    const connection = await store.getConnection(tok.connection_id);
    if (!connection || connection.revoked_at || tok.revoked_at) {
      return oauthError(400, 'invalid_grant', 'access was revoked');
    }
    if (!clientId || clientId !== connection.client_id) {
      return oauthError(401, 'invalid_client', 'client_id does not match the token');
    }
    if (tok.rotated_at) {
      // Reuse of a rotated refresh token: assume theft, cut the connection.
      await store.revokeFamily(tok.family_id);
      await store.revokeConnection(connection.id, 'refresh_reuse');
      return oauthError(400, 'invalid_grant', 'refresh token already used');
    }
    if (Date.parse(tok.expires_at) <= now.getTime()) return oauthError(400, 'invalid_grant', 'refresh token expired');
    if (!(await store.rotateToken(tok.id))) {
      await store.revokeFamily(tok.family_id);
      await store.revokeConnection(connection.id, 'refresh_reuse');
      return oauthError(400, 'invalid_grant', 'refresh token already used');
    }
    // Scope may be narrowed, never widened (RFC 6749 §6).
    const asked = parseScopes(form.get('scope'));
    const scopes = asked.length > 0 ? tok.scopes.filter((s) => asked.includes(s)) : tok.scopes;
    if (scopes.length === 0) return oauthError(400, 'invalid_scope', 'scope exceeds the original grant');
    // Connection scopes can shrink after the token was minted (e.g. a write
    // grant turned off in the app); never issue more than the connection has.
    const effective = scopes.filter((s) => connection.scopes.includes(s));
    if (effective.length === 0) return oauthError(400, 'invalid_scope', 'scope no longer granted');
    return mintPair(store, connection, tok.family_id, effective, tok.resource, now);
  }

  return oauthError(400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token');
}

// ─── /revoke (RFC 7009) ────────────────────────────────────────────────────

export async function handleRevoke(form: URLSearchParams, store: OAuthStore): Promise<HttpResult> {
  const raw = form.get('token');
  // RFC 7009 §2.2: unknown tokens still get 200.
  if (!raw || raw.length > 256) return { status: 200, headers: { ...NO_STORE }, body: {} };
  const tok = await store.getToken(await sha256Hex(raw));
  if (tok) {
    const clientId = form.get('client_id');
    const connection = await store.getConnection(tok.connection_id);
    if (connection && clientId && clientId !== connection.client_id) {
      return oauthError(401, 'invalid_client');
    }
    if (tok.kind === 'refresh') await store.revokeFamily(tok.family_id);
    else await store.revokeTokenById(tok.id);
  }
  return { status: 200, headers: { ...NO_STORE }, body: {} };
}
