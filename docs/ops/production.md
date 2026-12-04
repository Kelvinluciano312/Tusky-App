# Production (real data)

Two Supabase projects:

| | Dev / Sandbox | Production |
| --- | --- | --- |
| Project ref | `ifibrsgqdibcomzxencf` | `awiwcgrisyzimzxgddxu` |
| Organization | Pedro's | Ouroboros Studios |
| Plaid | Sandbox | Production (Kelvyn's keys) |
| Who | anyone testing | Pedro and Kelvyn only, ≤ 10 Items |

**The CLI stays linked to dev.** Never run `supabase init` or `supabase link` against production. Every production command names it with `--project-ref awiwcgrisyzimzxgddxu` (with `--linked` where the command needs it: the ref overrides the link for that one command and writes nothing). These commands run through Supabase's management API with the CLI login, so no database password and no IPv4 add-on is needed.

**Order: dev first, then production, and production only after Pedro's go-ahead.**

## Commands

```powershell
# Database: preview, then apply
npx -y supabase@2.118.0 db push --dry-run --linked --project-ref awiwcgrisyzimzxgddxu
npx -y supabase@2.118.0 db push --linked --project-ref awiwcgrisyzimzxgddxu

# Functions: every one EXCEPT plaid-sandbox (dev only; it also refuses unless PLAID_ENV=sandbox)
Get-ChildItem supabase/functions -Directory | Where-Object { $_.Name -notmatch '^_' -and $_.Name -ne 'plaid-sandbox' } |
  ForEach-Object { npx -y supabase@2.118.0 functions deploy $_.Name --project-ref awiwcgrisyzimzxgddxu --use-api }

# Read-only SQL
npx -y supabase@2.118.0 db query --linked --project-ref awiwcgrisyzimzxgddxu -o csv "select ..."

# Secrets: names and fingerprints only
npx -y supabase@2.118.0 secrets list --project-ref awiwcgrisyzimzxgddxu
```

## Secrets

`PLAID_CLIENT_ID`, `PLAID_SECRET` (production), `PLAID_ENV=production` and `JEV_API_KEY` (TypeSafe's Jev, which makes every AI decision since Phase 12d; without it the Jev passes are skipped silently and syncs are otherwise unaffected; `ANTHROPIC_API_KEY` is no longer read). Pedro or Kelvyn enter `PLAID_SECRET` in the dashboard themselves (Edge Functions → Secrets); it never goes through chat or a file in the repo. Supabase provides its own keys to functions automatically (`SUPABASE_SECRET_KEYS`, which `getAdminClient` reads).

**Apple and iOS (Phase 17).** Four more secrets, all set with `secrets set --project-ref awiwcgrisyzimzxgddxu`, one command each, never printed or committed:
- `APPLE_TEAM_ID` and `APPLE_KEY_ID`: the Team ID and the Key ID of the Sign in with Apple key (not secret, but set with the rest).
- `APPLE_PRIVATE_KEY`: the full contents of that key's `AuthKey_XXXX.p8`. It is shown once by Apple; keep the file in the team password manager and nowhere in the repo. Without these three, `delete-account` still deletes the account but cannot revoke Apple's grant (it logs `apple: not configured`), which Guideline 5.1.1(v) requires, so treat them as required for the iOS launch.
- The iOS Plaid redirect is not a secret. `linkTokenClientConfig` (`supabase/functions/_shared/link-token.ts`) always sends `https://studiosouroboros.com/tusky/plaid-oauth` on an iOS link token (and the Android package name otherwise, never both). Register that URI, with no query string, under Allowed redirect URIs on the Sandbox and production Plaid dashboards. An older Phase 17 note used `/tusky/plaid/oauth`; the code and the studio site use `plaid-oauth`.

PowerShell form for the key: `npx supabase secrets set "APPLE_PRIVATE_KEY=$(Get-Content C:\path\to\AuthKey_XXXX.p8 -Raw)" --project-ref awiwcgrisyzimzxgddxu`.

**`label_pepper` (Vault, Phase 12c).** The HMAC key for `community_labels.contributor`, created once per project by SQL, never in the repo or chat: `select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'label_pepper', 'HMAC pepper for community_labels.contributor (Phase 12c)');`. Without it, contributions are silently skipped. Never rotate it: every contributor would split into two, and withdrawal could no longer find their old rows.

**Cron (Vault + function secret, Phase 14b).** The hourly `plan-enforcer` job reads two Vault secrets, `cron_secret` and `project_url`, and the function compares the header with its `CRON_SECRET`. Create both once per project, **before** the 14b migration is pushed; without them the cron call fails harmlessly and nothing is enforced. In Git Bash, so the value lives only in a shell variable and is never printed:

```sh
S=$(node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))") && npx -y supabase@2.118.0 db query --linked --project-ref awiwcgrisyzimzxgddxu "select vault.create_secret('$S', 'cron_secret', 'plan-enforcer cron secret (Phase 14b)')" >/dev/null && npx -y supabase@2.118.0 secrets set --project-ref awiwcgrisyzimzxgddxu CRON_SECRET="$S" >/dev/null && echo set
npx -y supabase@2.118.0 db query --linked --project-ref awiwcgrisyzimzxgddxu "select vault.create_secret('https://awiwcgrisyzimzxgddxu.supabase.co', 'project_url', 'This project''s URL, for cron jobs (Phase 14b)')"
```

**RevenueCat (Phase 14c).** Production gets its own webhook in the same RevenueCat project (`Tusky production`; the one named `Tusky` is dev's), limited to the Play app, pointing at `https://awiwcgrisyzimzxgddxu.supabase.co/functions/v1/revenuecat-webhook` with its own Authorization value. Set `REVENUECAT_SECRET_KEY` (RevenueCat's v1 secret key) and `REVENUECAT_WEBHOOK_SECRET` (that Authorization value) with `secrets set --project-ref awiwcgrisyzimzxgddxu`, one at a time, never printed. The Authorization value is a random string made for this (`openssl rand -hex 32`), pasted bare into RevenueCat: the function compares the whole header, so a `Bearer ` prefix fails with 401. Without the webhook secret every webhook is refused, which is the safe default. Store builds carry `EXPO_PUBLIC_PROD_REVENUECAT_KEY` (the `goog_` key) and `EXPO_PUBLIC_PROD_REVENUECAT_IOS_KEY` (the `appl_` key) in the EAS `production` environment, so Play internal testers buy through license testing and iOS testers buy through the App Store (`docs/ops/release.md`). The production webhook is still limited to the Play app, so App Store events do not reach it until that filter includes the App Store app; a purchase still grants the plan when the app calls `plan-refresh`. Production never accepts Test Store purchases: that needs `PLAID_ENV=sandbox`.

## Settings outside the repo

These are set per project, in dashboards. Dev and production both have them (2026-10-06).

- **Email (Resend).** Auth → SMTP Settings uses Resend (`smtp.resend.com`, port 465, user `resend`, the API key as password), sending as `noreply@studiosouroboros.com`. The domain is verified in Resend; its DKIM, SPF and DMARC records live in Cloudflare DNS, all DNS only. Supabase's own sender delivers only to the org's team members, so nobody else can sign up without this.
- **Auth → Sign In / Providers → Email:** email confirmation ON, minimum password length 12, requirements "Lowercase, uppercase letters, digits and symbols", Email OTP length 8 (`CODE_LENGTH` in the app must match).
- **Auth → Emails → Magic link or OTP:** the body shows `{{ .Token }}` and no link. The subject carries no code (it would show on a lock screen).
- **Auth → Emails, every template:** the subject and HTML come from `supabase/templates/` (generated by `node scripts/build-auth-emails.mjs`, subjects in `supabase/config.toml`). After changing them, paste each into both projects, dev first. No subject or preview text carries a code. The recovery email's button is `https://studiosouroboros.com/tusky/reset?token_hash={{ .TokenHash }}&type=recovery`. That page only copies the token into a `tusky://reset-password` button; it does not call Supabase verify. The 8-digit `{{ .Token }}` code stays in the email under "Or enter this code in the app", because Gmail removes `tusky://` links. Paste this recovery template into the Supabase dashboards only after the website's `/tusky/reset` page is live. Until then the button 404s, and the code is the way in.
- **Changing the password from Settings (issue #98).** The app calls the `change-password` Edge Function, which checks the current password with a throwaway sign-in, allows 5 wrong guesses per user per 15 minutes (`take_password_change_attempt`), refuses passwords listed by HaveIBeenPwned (k-anonymity range API, only a 5-character hash prefix leaves; fails open), then sets the new one through Auth's `PUT /user` on the caller's session with `current_password`. Auth keeps that session and revokes every other one; the function also calls `logout?scope=others` and sends an always-on `password_changed` push. AI connector grants (tusky-oauth) are separate and stay connected. Dashboard switches that go with it, all-users settings, so Pedro flips them after the app update is out: **Auth → Providers → Email → "Require current password when updating"** ON (so a stolen session cannot skip the function by calling `PUT /user` itself; password-reset sessions are exempt), **Auth → Emails → Notifications → "Password changed"** ON with the subject and HTML from `supabase/templates/password_changed_notification.html` (sent through the Resend SMTP). Leave **"Secure password change"** (reauthentication nonce) OFF: the current password already covers it, and the app has no nonce screen. Leaked-password protection in Auth stays a Pro-plan decision; the function's own HIBP check covers only changes from Settings.
- **Auth → URL Configuration → Site URL:** `https://studiosouroboros.com/tusky/confirmed.html`. A confirmation link verifies at Supabase and then lands there. The default, `http://localhost:3000`, is a dead page and reads as spam. The page is in the Ouroboros-Inc repo (`public/tusky/confirmed.html`); it shows a "link didn't work" message when the address carries an error.
- **Plaid dashboard: allowed Android package names are per Plaid team.** `com.ouroborosstudios.tusky` must be under Developers → API → Allowed Android package names on the team that owns the keys in use: Kelvyn's team for production, Pedro's individual account for dev's Sandbox keys. Without it `/link/token/create` answers 400 `INVALID_FIELD` and `plaid-create-link-token` returns 500. Big OAuth banks wait on Plaid's production approval.
- **Sign in with Apple (Phase 17).** Three settings, none of which is in the repo:
  - Supabase → Authentication → Sign In / Providers → **Apple**: enabled, **Client IDs** = `com.ouroborosstudios.tusky`. Native sign-in needs no secret here. Dev and production both.
  - **Email → Confirm email must stay ON** (it is, see above). It is what stops someone pre-registering a victim's address and then having Apple's verified email link into their account. Turning it off re-opens that attack.
  - Apple Developer → Identifiers → `com.ouroborosstudios.tusky` → Sign in with Apple → Configure → **Server-to-Server Notification Endpoint** = `https://awiwcgrisyzimzxgddxu.supabase.co/functions/v1/apple-notifications`. The function is public (`verify_jwt = false`) and refuses anything not signed by Apple. Production only; dev has no endpoint.
- **Apple private email relay sender.** Apple Developer → Certificates, Identifiers & Profiles → Services → *Sign in with Apple for Email Communication*: register the domain `studiosouroboros.com` and the sender `noreply@studiosouroboros.com` (the Resend sender, SPF/DKIM already in Cloudflare). Without it, confirmation and two-step emails to a "Hide My Email" address (`@privaterelay.appleid.com`) bounce, so that person could never receive a two-step code. `docs/ops/app-review.md` refers to this.
- **Demo account for App Review.** Created and seeded as `docs/ops/app-review.md` describes (migration and four function deploys first). Its password lives in the team password manager. It is the only account allowed an `is_demo` bank, and it is on a 90-day trial plan, so re-seed before each submission.
- **Leaked-password protection** (finding 2 in `docs/ops/security-review-2026-09-27.md`) is a Supabase Pro setting. Turn it on in both projects if the plan allows it; if it does not, that review records it as accepted, mitigated by the 12-character minimum and mixed-class rule above. Not yet confirmed either way for production.
- **Backups:** the Free plan has none. Optional: a periodic `db dump` to a folder outside the repo.

## The app

`apps/mobile/.env` holds both projects: `EXPO_PUBLIC_SUPABASE_URL/_ANON_KEY` (dev) and `EXPO_PUBLIC_PROD_SUPABASE_URL/_KEY` (production, publishable key). `lib/environment.ts` picks one at launch:

- **Dev builds** switch in Settings → Data (dev build), or on the sign-in screen. Switching restarts the app. Each project keeps its own sign-in. A red REAL DATA pill shows while a dev build is on production.
- **Release builds** always use production.

Restart Metro after editing `.env`.

## State (2026-10-06)

- All migrations through Phase 16e are applied (the five Phase 16 migrations pushed 2026-10-05, after #37–#39 merged).
  Since then, pushed 2026-10-06 after #45 and #46: `delete_personal_herd` (20261016120000) and the advisor fixes
  (20261016130000: the category-map policy and three `transactions` indexes). `db push --dry-run` reports up to date.
- Secrets set: the three Plaid secrets, `JEV_API_KEY`, `CRON_SECRET` (with the Vault `cron_secret` and
  `project_url`), `REVENUECAT_SECRET_KEY` and `REVENUECAT_WEBHOOK_SECRET` (`secrets list`, 2026-10-06:
  names only, so present but not proven correct).
- The hourly `plan-enforcer` run is live: every hour it answers 202 and logs `2 judged, 0 acted`.
- All 14 functions are deployed (2026-10-06, from master at #41), everything except `plaid-sandbox`.
  Four were redeployed after #45 and #46: `delete-account`, `plaid-sync-transactions`, `plaid-webhook` and
  `two-factor`. They are deployed but not yet exercised on production. `two-factor` counts only
  `otp_expired` and `invalid_credentials` as a wrong code (confirmed on dev, not on production): any other
  Auth error answers 502, so try one wrong code on a real two-step sign-in.
  `plaid-webhook`, `plan-enforcer` and `revenuecat-webhook` run with `verify_jwt = false` and check
  their own secret.
  - Claude's auto mode blocks production deploys, pushes and queries unless Pedro allows them in `/permissions`; otherwise Pedro runs the command and Claude verifies with `db push --dry-run` and `functions list`.
- **Plaid errors no longer reach the logs whole (#41).** Before it, a failed Plaid call logged the SDK
  error with its request, `PLAID-SECRET` header included. Production's logs showed no such line in the
  24 hours before the fix, which is as far back as the log query reaches.
- **Email and Auth settings are in place and tested (2026-10-06)**, see "Settings outside the repo". On
  production, through the Auth API: three weak passwords were refused, a sign-up sent a confirmation
  email whose link redirects to the confirmed page, and a sign-in code arrived with 8 digits. Both came
  from `noreply@studiosouroboros.com`.
- Four accounts: Pedro (`tusk`, comp, one bank), and three on the signup trial (one with a bank, trial
  ends 2026-11-01; it will buy a plan, not be comped).
- First real bank: Bread Savings, active, synced.
- **Phase 17 (iOS) is on dev only.** Not yet on production: migrations `20261018130000_apple_identity.sql` and
  `20261018140000_demo_items.sql`; the new function `apple-notifications`; redeploys of `two-factor`,
  `plaid-create-link-token`, `delete-account`, `plaid-sync-transactions`, `plaid-webhook`, `plan-enforcer` and
  `revenuecat-webhook`; the secrets above. The exact commands, in order, are in
  `docs/superpowers/plans/2026-10-10-phase-17-ios-handoff.md` ("Production commands, all in order").

## Reading the Plaid log

Dashboard → Table editor → `plaid_events`, newest first, or SQL:

    select created_at, event, error_code, error_message, request_id, plaid_item_id, link_session_id
    from plaid_events where user_id = '<user id>' order by id desc limit 20;

For a Plaid support ticket give `request_id`, `plaid_item_id` (their item_id) and, for a failed
connection, `link_session_id`. Plaid's Item Debugger takes the same item_id. Rows last 90 days.
Function logs (Edge Functions → Logs) carry the same request ids but only for about a day on the
Free plan.

## Suspending a user

Dashboard → Authentication → Users → the user's menu → **Ban user**, with a duration. A banned user
cannot sign in or refresh a session; a session already open ends when its access token expires (1 hour by
default; the hosted value is the Auth JWT expiry setting in the dashboard). Lift it from the same menu.

What a ban does NOT do: their banks keep syncing through Plaid's webhooks, Plaid keeps billing for
them, and a store subscription keeps renewing. Stopping those needs code that does not exist yet
(a server-side suspend that removes their Items at Plaid). Until then, for abuse that costs money,
ask Pedro before touching their banks by hand.

## Known issues

- **OAuth banks can return to a white screen (Android).** When Link hands off to the browser (the bank's own login) and comes back, Tusky showed a blank white screen, and no Item was saved. A second attempt connected at once, likely because the browser still held the approval and skipped the hop. Metro logged several fresh bundle loads during the attempt, which hints the app was restarted. Suspects:
  - Android killed Tusky while it was backgrounded, losing the Link session;
  - expo-router treats the return intent as a deep link to an unknown route.

  Diagnose with `adb logcat` on the phone (wireless adb, same Wi-Fi) during an OAuth link.
- **No real RevenueCat event has reached production yet.** Production had no webhook until 2026-10-06:
  RevenueCat's only one pointed at dev, so a renewal would never have extended a row. `Tusky production`
  now exists (Play app, Production only, all events) with a fresh random `REVENUECAT_WEBHOOK_SECRET`,
  and RevenueCat's test event got 200 and logged `no_row` for its made-up user, so the secret matches.
  The purchase path is proven separately: with Pedro's row set to a trial, Restore purchases ran
  `plan-refresh`, which rewrote it to `tusk`, store `play`, ending when the paid period does (his row
  is a comp again). What is left is to see a real renewal or cancellation arrive and write a row.
- **Email can land in spam.** The sending domain is new. The first confirmation email went to Gmail's
  spam folder while its link still pointed at `localhost`; later ones reached the inbox, in a thread
  with one already marked not spam, so that is not clean proof. Watch the first outside sign-ups.
- **Gmail folds a repeat email.** A second identical email in the same thread shows as "Show quoted
  text", link hidden. It only affects someone who signs up or asks for a link twice.
