// Changing the password from Settings (issue #98). Pure: the change-password
// Edge Function wires Auth, the database and push in. A signed-in phone left on
// a table must not be enough to take over the account, so the current password
// is checked server-side before anything changes, wrong guesses are counted
// per user, and the change itself goes through Auth's own PUT /user on the
// caller's session (Auth then enforces its password rules, revokes every other
// session, and sends the "password changed" email when that is switched on).

/** Wrong current passwords allowed per user within the window, then 429. */
export const MAX_WRONG_PASSWORDS = 5;
export const WRONG_PASSWORD_WINDOW_MINUTES = 15;

/** Matches the app's PASSWORD_MIN and the project's Auth setting. */
export const PASSWORD_MIN = 12;
/** bcrypt only reads the first 72 bytes; anything past that would be silently ignored. */
export const PASSWORD_MAX_BYTES = 72;

export type ChangeInput = { current: string; next: string };

export type InputProblem = 'missing_current' | 'weak_password' | 'too_long' | 'same_password';

export type ChangeError =
  | InputProblem
  | 'wrong_password'
  | 'too_many_attempts'
  | 'pwned_password'
  | 'reauthentication_needed'
  | 'session_expired'
  | 'auth_unavailable'
  | 'change_failed';

/** HTTP status for each error the function answers with. */
export const ERROR_STATUS: Record<ChangeError, number> = {
  missing_current: 400,
  weak_password: 422,
  too_long: 422,
  same_password: 422,
  wrong_password: 403,
  too_many_attempts: 429,
  pwned_password: 422,
  reauthentication_needed: 403,
  session_expired: 401,
  auth_unavailable: 503,
  change_failed: 500,
};

/** The same rules as the app's checklist (apps/mobile/src/lib/password.ts). */
export function weakReasons(password: string, email = ''): string[] {
  const local = email.trim().toLowerCase().split('@')[0] ?? '';
  const reasons: string[] = [];
  if (password.length < PASSWORD_MIN) reasons.push('length');
  if (!/\p{Ll}/u.test(password)) reasons.push('lower');
  if (!/\p{Lu}/u.test(password)) reasons.push('upper');
  if (!/\d/.test(password)) reasons.push('digit');
  if (!/[^\p{L}\p{N}\s]/u.test(password)) reasons.push('symbol');
  if (local.length >= 4 && password.toLowerCase().includes(local)) reasons.push('email');
  return reasons;
}

/**
 * Check the body before Auth is asked anything. Returns the parsed input, or
 * the problem (with the failing rules for weak_password).
 */
export function parseChange(
  body: unknown,
  email: string,
): { ok: true; input: ChangeInput } | { ok: false; error: InputProblem; reasons?: string[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const current = b.current_password;
  const next = b.new_password;
  if (typeof current !== 'string' || current === '') return { ok: false, error: 'missing_current' };
  if (typeof next !== 'string') return { ok: false, error: 'weak_password', reasons: weakReasons('', email) };
  if (new TextEncoder().encode(next).length > PASSWORD_MAX_BYTES) return { ok: false, error: 'too_long' };
  const reasons = weakReasons(next, email);
  if (reasons.length) return { ok: false, error: 'weak_password', reasons };
  if (next === current) return { ok: false, error: 'same_password' };
  return { ok: true, input: { current, next } };
}

/** What Auth's PUT /user answered, in the function's words. */
export function authUpdateError(status: number, body: unknown): { error: ChangeError; reasons?: string[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const code = typeof b.error_code === 'string' ? b.error_code : typeof b.code === 'string' ? b.code : '';
  if (code === 'same_password') return { error: 'same_password' };
  if (code === 'current_password_mismatch' || code === 'current_password_required') return { error: 'wrong_password' };
  if (code === 'reauthentication_needed' || code === 'reauthentication_not_valid') return { error: 'reauthentication_needed' };
  if (code === 'weak_password') {
    const weak = b.weak_password as { reasons?: unknown } | undefined;
    const reasons = Array.isArray(weak?.reasons) ? weak.reasons.filter((r): r is string => typeof r === 'string') : [];
    return reasons.includes('pwned') ? { error: 'pwned_password', reasons } : { error: 'weak_password', reasons };
  }
  if (code === 'session_not_found' || code === 'bad_jwt' || status === 401) return { error: 'session_expired' };
  if (status === 429 || code === 'over_request_rate_limit') return { error: 'too_many_attempts' };
  if (status >= 500) return { error: 'auth_unavailable' };
  return { error: 'change_failed' };
}

/** Uppercase hex SHA-1, for the Pwned Passwords range API. */
export async function sha1Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Does a range-API body list this suffix with a count above zero? (Padding rows have count 0.) */
export function suffixListed(rangeBody: string, suffix: string): boolean {
  const want = suffix.toUpperCase();
  for (const line of rangeBody.split(/\r?\n/)) {
    const [hash, count] = line.trim().split(':');
    if (hash?.toUpperCase() === want && Number(count) > 0) return true;
  }
  return false;
}

/**
 * Has this password shown up in a known breach? Uses HaveIBeenPwned's
 * k-anonymity range API: only the first 5 hex characters of the SHA-1 leave
 * the function, never the password. The project is on the Free plan, where
 * Auth's own leaked-password check is unavailable. Returns null when the API
 * cannot answer: the caller lets the change through (Auth's rules still apply)
 * rather than locking people out during an outage.
 */
export async function isPwned(password: string, fetchFn: typeof fetch = fetch, timeoutMs = 3000): Promise<boolean | null> {
  const hash = await sha1Hex(password);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'Tusky-change-password' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return suffixListed(await res.text(), hash.slice(5));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The security push after a change. Always on, like ai_connected; urgent so quiet hours never hold it. */
export function passwordChangedPush(userId: string, now: Date) {
  return {
    userId,
    type: 'password_changed' as const,
    dedupeKey: `password_changed:${userId}:${now.getTime()}`,
    title: 'Your Tusky password was changed',
    body: 'Other devices were signed out. Not you? Reset your password from the sign-in screen right away.',
    url: '/account',
    sound: true,
    urgent: true,
    channel: 'alerts' as const,
  };
}
