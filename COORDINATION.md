# Coordination

Pedro (GitHub [DahVincis](https://github.com/DahVincis)) and Kelvyn (GitHub [Kelvinluciano312](https://github.com/Kelvinluciano312)) share this repo, often with AI coding agents. Follow these rules so the two of you do not collide.

## Rules

1. **Pull requests only.** Do not push directly to `master`. Every change goes through a pull request.
2. **Look before you start.** Check open pull requests, open issues, and recent commits on `master`.
3. **Claim the work.** Open an issue, or comment on an existing one, before you start, so the other person knows.
4. **Branch prefixes.** Pedro's branches are `pedro/...`. Kelvyn's branches are `kelvyn/...`. An AI agent working for someone uses that person's prefix. Do not create a branch named exactly `pedro` or `kelvyn`: Git stores that name as a file and then refuses every `pedro/...` or `kelvyn/...` branch.
5. **Stay off files another open pull request already touches.** If you must edit them, coordinate in the issue or pull request first.
6. **Keep the heads-up current.** Update [In progress / heads-up](#in-progress--heads-up) when you start, change, or finish work: who, what, branch or pull request, and the rough area or files.

## Connect GitHub to Cursor

Install the [Cursor GitHub app](https://github.com/apps/cursor) on this repository so cloud agents can read the repo and open pull requests.

A Cursor account admin does this from [dashboard Integrations](https://cursor.com/dashboard/integrations): **Connect** next to GitHub, then grant this repository (all repositories, or this one only). Details: [Cursor's GitHub docs](https://cursor.com/docs/integrations/github).

## Suggested repo settings

Recommendations only. This file does not change any repository settings.

Turn on branch protection for `master`:

- Require a pull request before merging.
- Require 1 approving review.

## In progress / heads-up

Update this table when you pick up or finish work. Leave a row blank when nothing is in flight.

| Who | What | Branch / PR | Area / files |
| --- | --- | --- | --- |
| Cloud agent (for Pedro's review) | iOS RevenueCat `appl_` key: per-store prefix check in `pickRevenueCatKey`, docs for the EAS production variable, stale webhook note. The key itself stays in EAS. | `cursor/revenuecat-ios-key-c946` | `apps/mobile/src/lib/environment{,.test}.ts`, `apps/mobile/.env.example`, `docs/ops/release.md`, `docs/ops/production.md` |
| Pedro (cloud agent) | Land Phase 17 iOS work from `kelvin` onto master. Issue [#105](https://github.com/Kelvinluciano312/Tusky-App/issues/105). | [`pedro/land-ios-phase17`](https://github.com/Kelvinluciano312/Tusky-App/pull/106), PR [#106](https://github.com/Kelvinluciano312/Tusky-App/pull/106) | iOS app config, Sign in with Apple, App lock, `apple-notifications`, demo seed, `apps/mobile`, `supabase/functions`, `supabase/migrations/20261018130000_apple_identity.sql`, `supabase/migrations/20261018140000_demo_items.sql` |
| Pedro (Tusky Guy) | Connect-guide refresh: current Claude / ChatGPT (Plugins) / Grok / Gemini steps in Settings → Connected AI; consent page favicon (`data:`) to stop the /favicon.ico 404 | `pedro/connect-guide-refresh`, issue [#94](https://github.com/Kelvinluciano312/Tusky-App/issues/94) | `apps/mobile/src/lib/connected-ai.ts`, `apps/mobile/src/lib/connected-ai.test.ts`, `web/mcp-connect/index.html` |
| Pedro (Tusky Guy) | Connected AI: herd visibility. One-time herd heads-up push, "Herd AI access" in Settings → Connected AI, consent-page note. DB migration + tusky-oauth v2 already on prod. | `pedro/connected-ai-herd-visibility`, issue [#92](https://github.com/Kelvinluciano312/Tusky-App/issues/92) | `supabase/migrations/20261201150000_connected_ai_herd_visibility.sql`, `supabase/functions/tusky-oauth/index.ts`, `supabase/functions/_shared/{mcp-herd-notice,notify}.ts`, `apps/mobile/src/app/connected-ai.tsx`, `apps/mobile/src/lib/connected-ai*.ts`, `web/mcp-connect/index.html` |
| Pedro | Notification tap deep-link + green splash hang | `pedro/notification-deeplink-fix`, issue [#82](https://github.com/Kelvinluciano312/Tusky-App/issues/82) | `apps/mobile/src/app/_layout.tsx`, `apps/mobile/src/lib/push.ts`, `apps/mobile/src/lib/notifications.ts`, `apps/mobile/src/lib/session.tsx`, `apps/mobile/src/components/boot-loading.tsx` |
| Pedro | Transaction alerts (merchant / category / amount) | `pedro/transaction-alerts` (stacked on notification-deeplink-fix), issue [#83](https://github.com/Kelvinluciano312/Tusky-App/issues/83) | `supabase/migrations/20261103190000_transaction_alerts.sql`, `supabase/functions/_shared/transaction-alerts.ts`, `supabase/functions/_shared/push-events.ts`, `apps/mobile/src/components/alert-sheet.tsx`, `apps/mobile/src/components/review-card.tsx`, `apps/mobile/src/app/transaction/[id].tsx`, `apps/mobile/src/components/notification-settings.tsx` |
| Cloud agent (for Pedro's review) | Supabase advisor cleanup: FK indexes, service-only RLS policies, security-definer RPC shells. Not applied to production. | [`cursor/supabase-advisor-cleanup-36aa`](https://github.com/Kelvinluciano312/Tusky-App/pull/86), PR [#86](https://github.com/Kelvinluciano312/Tusky-App/pull/86) | `supabase/migrations/20261128172728_advisor_fk_indexes.sql`, `supabase/migrations/20261128172729_advisor_service_only_rls.sql`, `supabase/migrations/20261128172730_advisor_rpc_invoker.sql` |
| Pedro (Tusky Guy) | Official Tusky AI connector (MCP + OAuth) for Claude, ChatGPT, Grok, Gemini — read-only MVP. Patch only; not applied to production. | `pedro/official-mcp-connector`, issue [#87](https://github.com/Kelvinluciano312/Tusky-App/issues/87) | `supabase/migrations/20261201120000_official_mcp_connector.sql`, `supabase/functions/tusky-oauth/`, `supabase/functions/tusky-mcp/`, `supabase/functions/_shared/mcp-oauth.ts`, `supabase/functions/_shared/mcp-tusky*.ts`, `supabase/functions/_shared/notify.ts`, `supabase/config.toml`, `web/mcp-connect/`, `apps/mobile/src/app/connected-ai.tsx`, `apps/mobile/src/lib/connected-ai*.ts`, `apps/mobile/src/app/(tabs)/settings.tsx`, `apps/mobile/src/app/_layout.tsx`, `apps/mobile/src/lib/notifications.ts`, `apps/mobile/src/lib/supabase.ts` |
| Pedro (Tusky Guy) | Animated elephant boot loader (replaces the BootLoading spinner; splash-matched first frame, reduce-motion fallback) | `pedro/elephant-loading-animation`, issue [#90](https://github.com/Kelvinluciano312/Tusky-App/issues/90) | `apps/mobile/src/components/boot-loading.tsx`, `apps/mobile/src/app/_layout.tsx`, `apps/mobile/src/lib/boot-animation.ts`, `apps/mobile/src/lib/boot-animation.test.ts`, `apps/mobile/assets/images/boot-elephant-*.png` |
| Pedro (Tusky Guy) | Tusky logo for AI connector clients: icon assets, `serverInfo.icons`, tool icons, `logo_uri` in OAuth/PRM metadata, consent-page logo. tusky-mcp v2 deployed; tusky-oauth `logo_uri` ships on its next deploy; Worker must serve the icon files (Dev Guy). | `pedro/mcp-connector-icons`, issue [#96](https://github.com/Kelvinluciano312/Tusky-App/issues/96) | `supabase/functions/_shared/mcp-branding.ts`, `supabase/functions/_shared/mcp-tusky.ts`, `supabase/functions/_shared/mcp-tusky-tools.ts`, `supabase/functions/_shared/mcp-oauth.ts`, `supabase/functions/_shared/mcp-tusky.test.ts`, `supabase/functions/_shared/mcp-oauth.test.ts`, `web/mcp-connect/` (favicon.ico, icon-32/192/512.png, apple-touch-icon.png, icon.svg, index.html, connect.css) |
| Pedro (Tusky Guy) | Secure password change: current password required server-side (`change-password` Edge Function), wrong-guess limit, breached-password check, other devices signed out, `password_changed` push. DB migration + function already on prod. | `pedro/secure-password-change`, issue [#98](https://github.com/Kelvinluciano312/Tusky-App/issues/98) | `supabase/migrations/20261201170000_password_change_attempts.sql`, `supabase/functions/change-password/index.ts`, `supabase/functions/_shared/password-change{,.test}.ts`, `supabase/functions/_shared/notify.ts`, `supabase/config.toml`, `docs/ops/production.md`, `apps/mobile/src/components/password-sheet.tsx`, `apps/mobile/src/app/account.tsx`, `apps/mobile/src/lib/password-change{,.test}.ts`, `apps/mobile/src/lib/queries.ts`, `apps/mobile/src/lib/notifications{,.test}.ts` |
| Pedro (Tusky Guy) | Paid plan beats a comp row: a live purchase of the same or a better plan replaces a complimentary row (RevenueCat sync used to skip comp rows entirely, so a comp user who paid kept the comp plan). | `pedro/paid-plan-over-comp`, issue #100 | `supabase/functions/_shared/revenuecat.ts`, `supabase/functions/_shared/revenuecat.test.ts` |
| Pedro (Tusky Guy) | Hold the boot elephant after the native splash hides, so a fast launch still shows the animation | `pedro/boot-elephant-hold`, issue [#101](https://github.com/Kelvinluciano312/Tusky-App/issues/101) | `apps/mobile/src/app/_layout.tsx`, `apps/mobile/src/components/boot-loading.tsx`, `apps/mobile/src/lib/boot-animation.ts`, `apps/mobile/src/lib/boot-animation.test.ts` |
