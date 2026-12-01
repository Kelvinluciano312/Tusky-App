import { createClient } from 'npm:@supabase/supabase-js@2';

import { corsHeaders, getAdminClient, getAuthedUser, jsonResponse, loggable, requireSecondStep } from '../_shared/lib.ts';
import {
  authUpdateError,
  type ChangeError,
  ERROR_STATUS,
  isPwned,
  MAX_WRONG_PASSWORDS,
  parseChange,
  passwordChangedPush,
  WRONG_PASSWORD_WINDOW_MINUTES,
} from '../_shared/password-change.ts';
import { deliver } from '../_shared/push-send.ts';

/**
 * Change the caller's password from Settings (issue #98). Order matters:
 * 1. a signed-in, two-step-verified session (requireSecondStep);
 * 2. the new password meets the sign-up rules (before any guess is spent);
 * 3. an attempt is reserved per user (take_password_change_attempt), then the
 *    CURRENT password is checked with a throwaway sign-in;
 * 4. the new password is checked against known breaches (HIBP range API);
 * 5. Auth's own PUT /user on the caller's session sets it, with current_password
 *    (enforced by Auth too once "Require current password" is on). Auth keeps
 *    this session and revokes every other one, and sends the password-changed
 *    email when that notification is on;
 * 6. any other session is signed out explicitly as well, and a push goes out.
 * AI connector grants (tusky-oauth) are separate tokens and stay connected.
 */
const fail = (error: ChangeError, extra: Record<string, unknown> = {}) =>
  jsonResponse({ error, ...extra }, ERROR_STATUS[error]);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);

  const admin = getAdminClient();
  const user = await getAuthedUser(req, admin);
  if (!user) return jsonResponse({ error: 'Unauthorized' }, 401);
  const blocked = await requireSecondStep(admin, req, user.id);
  if (blocked) return blocked;
  if (!user.email) return fail('change_failed');

  const parsed = parseChange(await req.json().catch(() => ({})), user.email);
  if (!parsed.ok) return fail(parsed.error, parsed.reasons ? { reasons: parsed.reasons } : {});
  const { current, next } = parsed.input;

  const authUrl = `${Deno.env.get('SUPABASE_URL')}/auth/v1`;
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!;
  const bearer = req.headers.get('Authorization')!;

  // Reserve a guess before checking it, so parallel guesses cannot all slip through.
  const { data: attemptId, error: takeError } = await admin.rpc('take_password_change_attempt', {
    p_user: user.id,
    p_max: MAX_WRONG_PASSWORDS,
    p_window_minutes: WRONG_PASSWORD_WINDOW_MINUTES,
  });
  if (takeError) {
    console.error('change-password: attempt reserve failed', loggable(takeError));
    return fail('change_failed');
  }
  if (attemptId === null) return fail('too_many_attempts', { retry_after_minutes: WRONG_PASSWORD_WINDOW_MINUTES });
  const refund = () => admin.from('password_change_attempts').delete().eq('id', attemptId).then(() => {}, () => {});

  // A throwaway client: never touches the caller's own session, and nothing persists.
  try {
    const anon = createClient(Deno.env.get('SUPABASE_URL')!, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await anon.auth.signInWithPassword({ email: user.email, password: current });
    if (error) {
      // Wrong password is 400 invalid_credentials. Anything else (rate limit, outage) is not a wrong guess.
      if (error.status === 400) return fail('wrong_password');
      await refund();
      return error.status === 429 ? fail('too_many_attempts') : fail('auth_unavailable');
    }
    await anon.auth.signOut({ scope: 'local' }).catch(() => {});
    if (data.user?.id !== user.id) return fail('wrong_password');
  } catch (err) {
    console.error('change-password: verify failed', loggable(err));
    await refund();
    return fail('auth_unavailable');
  }
  // The current password is proven: this attempt was not a wrong guess.
  await refund();

  if ((await isPwned(next)) === true) return fail('pwned_password');

  const res = await fetch(`${authUrl}/user`, {
    method: 'PUT',
    headers: { Authorization: bearer, apikey: anonKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: next, current_password: current }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const mapped = authUpdateError(res.status, body);
    console.warn(`change-password: auth refused for ${user.id}: ${res.status} ${mapped.error}`);
    return fail(mapped.error, mapped.reasons ? { reasons: mapped.reasons } : {});
  }

  // Auth already revoked the other sessions; ask again explicitly in case that ever changes.
  let signedOutOthers = true;
  const out = await fetch(`${authUrl}/logout?scope=others`, {
    method: 'POST',
    headers: { Authorization: bearer, apikey: anonKey },
  }).catch(() => null);
  if (!out || (!out.ok && out.status !== 404)) {
    signedOutOthers = false;
    console.warn(`change-password: logout others answered ${out?.status ?? 'network error'}`);
  }

  await deliver(admin, [passwordChangedPush(user.id, new Date())], new Date())
    .catch((err) => console.error('password_changed push failed', loggable(err)));

  console.log(`change-password: changed for ${user.id}`);
  return jsonResponse({ changed: true, signed_out_others: signedOutOthers });
});
