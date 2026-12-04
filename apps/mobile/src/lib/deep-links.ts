/**
 * Plaid sends the person back from an OAuth bank through our universal link.
 * The live redirect is `https://studiosouroboros.com/tusky/plaid-oauth` (see
 * `linkTokenClientConfig`). An older Phase 17 note used `/tusky/plaid/oauth`.
 * Both shapes count. The router leaves the live URL unchanged: the Plaid SDK
 * reads that return itself (`nativeIntentPath`).
 */
export function isPlaidOAuthReturn(path: string): boolean {
  return /\/tusky\/plaid(?:-oauth|\/)/.test(path);
}
