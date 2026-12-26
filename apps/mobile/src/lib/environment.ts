/**
 * Which backend the app talks to (Phase 9, Track P). Pure, so `node --test`
 * runs it; lib/backend.ts does the I/O.
 *
 * - `sandbox`: the dev Supabase project, with Plaid Sandbox.
 * - `real`: the production project (Ouroboros), with real banks.
 *
 * Dev builds choose in Settings. Release builds are always real data
 * once the production project is configured.
 */

export type Backend = 'sandbox' | 'real';

export function pickBackend({
  stored,
  isDev,
  realConfigured,
}: {
  stored: string | null;
  isDev: boolean;
  realConfigured: boolean;
}): Backend {
  if (!realConfigured) return 'sandbox';
  if (!isDev) return 'real';
  return stored === 'real' ? 'real' : 'sandbox';
}

export function backendLabel(backend: Backend): string {
  return backend === 'real' ? 'Real data' : 'Plaid Sandbox';
}

const STORE_KEY_PREFIX = { ios: 'appl_', android: 'goog_' } as const;

/**
 * RevenueCat's public key for this launch: one per store and per backend.
 * Empty means purchases are off, and the paywall says plans are coming soon.
 *
 * A key must belong to this platform's store (`appl_` on iOS, `goog_` on
 * Android), so a key pasted into the other store's slot turns purchases off
 * instead of configuring RevenueCat against the wrong store. The Test Store key
 * (`test_`) is accepted only on the sandbox backend: production refuses Test
 * Store purchases.
 */
export function pickRevenueCatKey(i: {
  backend: Backend;
  platform: string;
  keys: { android: string; ios: string; prodAndroid: string; prodIos: string };
}): string {
  if (i.platform !== 'ios' && i.platform !== 'android') return '';
  const real = i.backend === 'real';
  const key = (
    i.platform === 'ios' ? (real ? i.keys.prodIos : i.keys.ios) : real ? i.keys.prodAndroid : i.keys.android
  ).trim();
  if (key.startsWith(STORE_KEY_PREFIX[i.platform])) return key;
  if (!real && key.startsWith('test_')) return key;
  return '';
}
