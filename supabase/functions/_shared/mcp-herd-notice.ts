/**
 * One-time herd heads-up for the official AI connector (pure).
 *
 * When a herd member approves a NEW AI connection, tusky-oauth claims the herd
 * mates who were never told (public.claim_herd_ai_notices records them, so
 * each recipient hears it once per herd, not once per connection) and sends
 * each one this push. It names the member, says the AI can read accounts
 * shared with the herd, and points to the opt-out.
 */
import type { Outbound } from './push-send.ts';

export type HerdNoticeClaim = { recipient_id: string; herd_id: string; member_name: string | null };

const MAX_NAME = 40;

function cleanName(name: string | null | undefined): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  if (!n) return 'A herd mate';
  return n.length > MAX_NAME ? `${n.slice(0, MAX_NAME - 1)}…` : n;
}

export function herdNoticeTitle(): string {
  return 'Your herd is using AI';
}

export function herdNoticeBody(memberName: string | null | undefined): string {
  return `${cleanName(memberName)} connected an AI app to Tusky. It can read the accounts you share with the herd (never your private ones). To opt out, go to Settings → Connected AI.`;
}

/** One push per claimed recipient. The dedupe key is per herd, matching the DB claim. */
export function herdNoticeOutbound(claims: HerdNoticeClaim[], connectorUserId: string): Outbound[] {
  const seen = new Set<string>();
  const out: Outbound[] = [];
  for (const c of claims) {
    if (!c?.recipient_id || !c.herd_id || c.recipient_id === connectorUserId) continue;
    const key = `${c.herd_id}:${c.recipient_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      userId: c.recipient_id,
      type: 'ai_herd_notice',
      dedupeKey: `ai_herd_notice:${c.herd_id}`,
      title: herdNoticeTitle(),
      body: herdNoticeBody(c.member_name),
      url: '/connected-ai',
      sound: true,
      urgent: false,
      channel: 'alerts',
    });
  }
  return out;
}
