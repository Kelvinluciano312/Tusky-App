import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { herdNoticeBody, herdNoticeOutbound } from './mcp-herd-notice.ts';
import { typeEnabled, DEFAULT_PREFS, NOTIFY_TYPES } from './notify.ts';

Deno.test('herd notice: one push per claimed herd mate, never the connector', () => {
  const out = herdNoticeOutbound([
    { recipient_id: 'b', herd_id: 'h1', member_name: 'Pedro' },
    { recipient_id: 'c', herd_id: 'h1', member_name: 'Pedro' },
    { recipient_id: 'b', herd_id: 'h1', member_name: 'Pedro' },
    { recipient_id: 'a', herd_id: 'h1', member_name: 'Pedro' },
  ], 'a');
  assertEquals(out.map((o) => o.userId), ['b', 'c']);
  for (const o of out) {
    assertEquals(o.type, 'ai_herd_notice');
    assertEquals(o.dedupeKey, 'ai_herd_notice:h1');
    assertEquals(o.url, '/connected-ai');
    assertEquals(o.urgent, false);
  }
});

Deno.test('herd notice: body names the member, the herd scope and the opt-out', () => {
  const body = herdNoticeBody('Annie');
  assertStringIncludes(body, 'Annie connected an AI app');
  assertStringIncludes(body, 'accounts you share with the herd');
  assertStringIncludes(body, 'never your private ones');
  assertStringIncludes(body, 'Settings → Connected AI');
});

Deno.test('herd notice: blank or long names are cleaned', () => {
  assertStringIncludes(herdNoticeBody('   '), 'A herd mate connected');
  assertStringIncludes(herdNoticeBody(null), 'A herd mate connected');
  const long = herdNoticeBody('x'.repeat(80));
  assertStringIncludes(long, `${'x'.repeat(39)}… connected`);
});

Deno.test('herd notice: no claims, no pushes', () => {
  assertEquals(herdNoticeOutbound([], 'a'), []);
});

Deno.test('herd notice is a known, always-on type (not a preference)', () => {
  assertEquals((NOTIFY_TYPES as readonly string[]).includes('ai_herd_notice'), true);
  const allOff = Object.fromEntries(Object.entries(DEFAULT_PREFS).map(([k, v]) => [k, typeof v === 'boolean' ? false : v]));
  assertEquals(typeEnabled(allOff as typeof DEFAULT_PREFS, 'ai_herd_notice'), true);
});
