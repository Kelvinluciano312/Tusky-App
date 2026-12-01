import { assert, assertEquals } from 'jsr:@std/assert@1';

import {
  authUpdateError,
  ERROR_STATUS,
  isPwned,
  parseChange,
  passwordChangedPush,
  sha1Hex,
  suffixListed,
  weakReasons,
} from './password-change.ts';
import { planDelivery, DEFAULT_PREFS, typeEnabled } from './notify.ts';

const GOOD = 'Elephant-42-Trunk';

Deno.test('parseChange: needs a current password', () => {
  assertEquals(parseChange({ new_password: GOOD }, 'p@x.com'), { ok: false, error: 'missing_current' });
  assertEquals(parseChange({ current_password: '', new_password: GOOD }, 'p@x.com'), { ok: false, error: 'missing_current' });
  assertEquals(parseChange(null, 'p@x.com'), { ok: false, error: 'missing_current' });
});

Deno.test('parseChange: new password follows the sign-up rules', () => {
  const r = parseChange({ current_password: 'old', new_password: 'short' }, 'p@x.com');
  assert(!r.ok);
  assertEquals(r.error, 'weak_password');
  assertEquals(r.reasons, ['length', 'upper', 'digit', 'symbol']);
  const email = parseChange({ current_password: 'old', new_password: 'Ph.leao2099!!x' }, 'ph.leao2099@gmail.com');
  assert(!email.ok);
  assertEquals(email.reasons, ['email']);
  const notString = parseChange({ current_password: 'old', new_password: 42 }, 'p@x.com');
  assert(!notString.ok);
  assertEquals(notString.error, 'weak_password');
});

Deno.test('parseChange: refuses passwords bcrypt would truncate', () => {
  const long = 'Aa1!' + 'x'.repeat(69); // 73 bytes
  assertEquals(parseChange({ current_password: 'old', new_password: long }, 'p@x.com'), { ok: false, error: 'too_long' });
  const multibyte = 'Aa1!' + 'é'.repeat(35); // 4 + 70 bytes
  assertEquals(parseChange({ current_password: 'old', new_password: multibyte }, 'p@x.com'), { ok: false, error: 'too_long' });
});

Deno.test('parseChange: same password refused, good one passes', () => {
  assertEquals(parseChange({ current_password: GOOD, new_password: GOOD }, 'p@x.com'), { ok: false, error: 'same_password' });
  assertEquals(parseChange({ current_password: 'Old-pass-123!', new_password: GOOD }, 'p@x.com'), {
    ok: true,
    input: { current: 'Old-pass-123!', next: GOOD },
  });
});

Deno.test('weakReasons mirrors the app checklist', () => {
  assertEquals(weakReasons(GOOD, 'pedro@example.com'), []);
  assertEquals(weakReasons('Abcdefghij1234'), ['symbol']);
  assertEquals(weakReasons('abcdefgh12345!'), ['upper']);
});

Deno.test('authUpdateError maps Auth answers', () => {
  assertEquals(authUpdateError(422, { error_code: 'same_password' }), { error: 'same_password' });
  assertEquals(authUpdateError(400, { error_code: 'current_password_mismatch' }), { error: 'wrong_password' });
  assertEquals(authUpdateError(400, { error_code: 'current_password_required' }), { error: 'wrong_password' });
  assertEquals(authUpdateError(400, { error_code: 'reauthentication_needed' }), { error: 'reauthentication_needed' });
  assertEquals(authUpdateError(422, { error_code: 'weak_password', weak_password: { reasons: ['length', 'pwned'] } }), {
    error: 'pwned_password',
    reasons: ['length', 'pwned'],
  });
  assertEquals(authUpdateError(422, { error_code: 'weak_password', weak_password: { reasons: ['characters'] } }), {
    error: 'weak_password',
    reasons: ['characters'],
  });
  assertEquals(authUpdateError(401, {}), { error: 'session_expired' });
  assertEquals(authUpdateError(403, { error_code: 'session_not_found' }), { error: 'session_expired' });
  assertEquals(authUpdateError(429, {}), { error: 'too_many_attempts' });
  assertEquals(authUpdateError(502, 'nope'), { error: 'auth_unavailable' });
  assertEquals(authUpdateError(400, {}), { error: 'change_failed' });
});

Deno.test('every error has a status; wrong password is 403 and the limit 429', () => {
  assertEquals(ERROR_STATUS.wrong_password, 403);
  assertEquals(ERROR_STATUS.too_many_attempts, 429);
  for (const s of Object.values(ERROR_STATUS)) assert(s >= 400 && s < 600);
});

Deno.test('sha1Hex and suffixListed (HIBP range format, padding rows count 0)', async () => {
  // SHA-1("password") = 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8
  assertEquals(await sha1Hex('password'), '5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8');
  const body = '1E4C9B93F3F0682250B6CF8331B7EE68FD8:9545824\r\nAAAA:0\r\n';
  assert(suffixListed(body, '1e4c9b93f3f0682250b6cf8331b7ee68fd8'));
  assert(!suffixListed(body, 'AAAA'));
  assert(!suffixListed(body, 'BBBB'));
});

Deno.test('isPwned sends only the 5-char prefix and fails open', async () => {
  let asked = '';
  const fake = ((url: string) => {
    asked = url;
    return Promise.resolve(new Response('1E4C9B93F3F0682250B6CF8331B7EE68FD8:3\n'));
  }) as unknown as typeof fetch;
  assertEquals(await isPwned('password', fake), true);
  assertEquals(asked, 'https://api.pwnedpasswords.com/range/5BAA6');
  assertEquals(await isPwned(GOOD, fake), false);
  const down = (() => Promise.resolve(new Response('', { status: 503 }))) as unknown as typeof fetch;
  assertEquals(await isPwned('password', down), null);
  const broken = (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch;
  assertEquals(await isPwned('password', broken), null);
});

Deno.test('the password_changed push is always on and beats quiet hours', () => {
  const push = passwordChangedPush('u1', new Date('2026-12-01T08:00:00Z'));
  assertEquals(push.type, 'password_changed');
  assertEquals(push.url, '/account');
  assert(push.dedupeKey.startsWith('password_changed:u1:'));
  const off = { ...DEFAULT_PREFS, timezone: 'America/Chicago', quiet_start: 0, quiet_end: 23 };
  assert(typeEnabled(off, 'password_changed'));
  const plan = planDelivery({
    type: push.type,
    prefs: off,
    now: new Date('2026-12-01T08:00:00Z'),
    duplicate: false,
    urgent: push.urgent,
    sound: push.sound,
    title: push.title,
    body: push.body,
  });
  assertEquals(plan.action, 'send');
});
