// Public values only (the publishable key is meant for browsers; RLS protects data).
// Prod: served by Dev Guy's Worker at https://mcp.studiosouroboros.com/connect.
window.TUSKY_CONNECT = {
  supabaseUrl: 'https://awiwcgrisyzimzxgddxu.supabase.co',
  publishableKey: 'REPLACE_WITH_PROD_PUBLISHABLE_KEY',
  oauthBase: 'https://mcp.studiosouroboros.com/oauth',
};
