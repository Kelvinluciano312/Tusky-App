// Settings → Connected AI (issue #87): pure helpers, tested under node.

export type AiConnection = {
  id: string;
  display_name: string;
  client_kind: 'claude' | 'chatgpt' | 'grok' | 'gemini' | 'desktop' | 'other';
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
  calls_30d: number;
  entitlement_lapsed_at: string | null;
};

/** Plans that include AI connectors (mirrors plans.mcp; herd members inherit Tusk Herd). */
export const AI_PLANS = ['trial', 'tusk', 'tusk_herd'] as const;

export function planIncludesAi(plan: string | null | undefined): boolean {
  return !!plan && (AI_PLANS as readonly string[]).includes(plan);
}

const PROD_REF = 'awiwcgrisyzimzxgddxu';
export const PROD_MCP_URL = 'https://mcp.studiosouroboros.com/mcp';

/** The URL people paste into their AI app. Dev projects use the function URL directly. */
export function mcpUrlFor(supabaseUrl: string): string {
  if (!supabaseUrl || supabaseUrl.includes(PROD_REF)) return PROD_MCP_URL;
  return `${supabaseUrl.replace(/\/+$/, '')}/functions/v1/tusky-mcp`;
}

/** "Read only" today; "Read and edit" once tusky.write exists. */
export function accessLabel(scopes: string[]): string {
  if (scopes.includes('tusky.write')) return 'Read and edit';
  if (scopes.includes('tusky.read')) return 'Read only';
  return 'No access';
}

export const AUTO_REVOKE_DAYS = 30;

/** Days left before a lapsed connection is removed (never negative). */
export function daysUntilRevoke(lapsedAt: string | null, now: Date): number | null {
  if (!lapsedAt) return null;
  const end = Date.parse(lapsedAt) + AUTO_REVOKE_DAYS * 86_400_000;
  return Math.max(0, Math.ceil((end - now.getTime()) / 86_400_000));
}

/** "Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago", or a date. */
export function relativeTime(iso: string | null, now: Date): string {
  if (!iso) return 'Never';
  const ms = now.getTime() - Date.parse(iso);
  if (!Number.isFinite(ms)) return 'Never';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'Yesterday';
  if (d < 30) return `${d} days ago`;
  return shortDate(iso);
}

export function shortDate(iso: string): string {
  const d = new Date(iso);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

export function usageLabel(calls: number): string {
  if (calls <= 0) return 'Not used in the last 30 days';
  return calls === 1 ? '1 request in the last 30 days' : `${calls} requests in the last 30 days`;
}

export type ConnectGuide = { app: string; steps: string[] };

/**
 * How to connect each app (checked against each provider's help pages, Dec 1, 2026).
 * Keep short; the URL is shown once above. Tusky registers clients automatically
 * (dynamic client registration), so no client ID or secret is ever needed.
 */
export function connectGuides(): ConnectGuide[] {
  return [
    {
      app: 'Claude',
      steps: [
        'On claude.ai: Customize → Connectors → Add → Add custom connector.',
        'Name it Tusky, paste the Tusky URL, then Continue.',
        'Keep OAuth sign-in. If asked about the OAuth client, choose Register automatically. Click Add, then Connect and sign in to Tusky.',
      ],
    },
    {
      app: 'ChatGPT',
      steps: [
        'On chatgpt.com (web only): Plugins → Add → Add custom MCP server.',
        'Name it Tusky, paste the Tusky URL as the Server URL and choose OAuth.',
        'Tick "I understand and want to continue", then Create as a plugin. Sign in to Tusky and install the plugin.',
      ],
    },
    {
      app: 'Grok',
      steps: [
        'Go to grok.com/connectors → New Connector → Custom.',
        'Paste the Tusky URL (leave client ID and secret empty), then add it and sign in to Tusky.',
      ],
    },
    {
      app: 'Gemini',
      steps: [
        'On gemini.google.com (web only): Settings → Connected Apps (or Personal Intelligence → Connected Apps).',
        'Under Custom apps, choose Add a custom app, paste the Tusky URL, then Next and sign in to Tusky.',
        'Needs a personal Google account in the US with History on. Type @Tusky in a chat to use it.',
      ],
    },
    {
      app: 'Claude Code and other MCP apps',
      steps: ['Add a remote (HTTP) MCP server with the Tusky URL.', 'Your browser opens to sign in to Tusky.'],
    },
  ];
}

/** A herd mate whose live AI apps can read what the herd shares (from herd_ai_access). */
export type HerdAiAccess = {
  member_name: string;
  apps: string[];
  first_connected_at: string;
  last_used_at: string | null;
};

/** "Claude", "Claude and ChatGPT", "Claude, ChatGPT and Grok". */
export function appsLabel(apps: string[]): string {
  const list = [...new Set(apps.filter((a) => a && a.trim()))];
  if (list.length === 0) return 'An AI app';
  if (list.length === 1) return list[0];
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** One line under a herd mate: whether their AIs can see the caller's shared accounts. */
export function herdAccessLine(sharing: boolean): string {
  return sharing ? 'Can read the accounts you share with the herd' : "Can't see your accounts (you turned this off)";
}

/** What one of my own connections can read, given whether I'm in a herd. */
export function ownScopeLine(inHerd: boolean): string {
  return inHerd
    ? 'Can read your accounts and the accounts herd mates share with the herd (not their private ones).'
    : 'Can read your accounts.';
}
