/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  accessLabel,
  appsLabel,
  herdAccessLine,
  ownScopeLine,
  connectGuides,
  daysUntilRevoke,
  mcpUrlFor,
  planIncludesAi,
  PROD_MCP_URL,
  relativeTime,
  usageLabel,
} from './connected-ai.ts';

const NOW = new Date('2026-12-01T12:00:00Z');

test('AI connectors come with trial, Tusk and Tusk Herd, not Tusklet or free', () => {
  for (const p of ['trial', 'tusk', 'tusk_herd']) assert.equal(planIncludesAi(p), true, p);
  for (const p of ['tusklet', 'free', '', null, undefined]) assert.equal(planIncludesAi(p), false, String(p));
});

test('mcpUrlFor: prod uses the public domain, dev the function URL', () => {
  assert.equal(mcpUrlFor('https://awiwcgrisyzimzxgddxu.supabase.co'), PROD_MCP_URL);
  assert.equal(mcpUrlFor(''), PROD_MCP_URL);
  assert.equal(mcpUrlFor('https://devref.supabase.co/'), 'https://devref.supabase.co/functions/v1/tusky-mcp');
});

test('accessLabel names the scopes in plain words', () => {
  assert.equal(accessLabel(['tusky.read']), 'Read only');
  assert.equal(accessLabel(['tusky.read', 'tusky.write']), 'Read and edit');
  assert.equal(accessLabel([]), 'No access');
});

test('daysUntilRevoke counts down 30 days from the lapse', () => {
  assert.equal(daysUntilRevoke(null, NOW), null);
  assert.equal(daysUntilRevoke('2026-12-01T12:00:00Z', NOW), 30);
  assert.equal(daysUntilRevoke('2026-11-21T12:00:00Z', NOW), 20);
  assert.equal(daysUntilRevoke('2026-10-01T00:00:00Z', NOW), 0);
});

test('relativeTime and usageLabel', () => {
  assert.equal(relativeTime(null, NOW), 'Never');
  assert.equal(relativeTime('2026-12-01T11:59:50Z', NOW), 'Just now');
  assert.equal(relativeTime('2026-12-01T11:55:00Z', NOW), '5 min ago');
  assert.equal(relativeTime('2026-12-01T09:00:00Z', NOW), '3 h ago');
  assert.equal(relativeTime('2026-11-30T09:00:00Z', NOW), 'Yesterday');
  assert.equal(relativeTime('2026-11-25T12:00:00Z', NOW), '6 days ago');
  assert.equal(relativeTime('2026-09-02T12:00:00Z', NOW), 'Sep 2, 2026');
  assert.equal(usageLabel(0), 'Not used in the last 30 days');
  assert.equal(usageLabel(1), '1 request in the last 30 days');
  assert.equal(usageLabel(12), '12 requests in the last 30 days');
});

test('connectGuides covers Claude, ChatGPT, Grok and Gemini with current steps', () => {
  const guides = connectGuides();
  const apps = guides.map((g) => g.app);
  for (const name of ['Claude', 'ChatGPT', 'Grok', 'Gemini']) assert.ok(apps.includes(name), name);
  assert.ok(guides.every((g) => g.steps.length > 0 && g.steps.every((s) => s.trim().length > 0)));
  const text = (app: string) => guides.find((g) => g.app === app)!.steps.join(' ');
  assert.match(text('Claude'), /Customize → Connectors → Add → Add custom connector/);
  assert.match(text('Claude'), /Register automatically/);
  assert.match(text('ChatGPT'), /Plugins → Add → Add custom MCP server/);
  assert.match(text('ChatGPT'), /OAuth/);
  assert.doesNotMatch(text('ChatGPT'), /Developer mode/i);
  assert.match(text('Grok'), /grok\.com\/connectors → New Connector → Custom/);
  assert.match(text('Gemini'), /Connected Apps/);
  assert.match(text('Gemini'), /Add a custom app/);
  // Every app-specific guide points at the Tusky URL shown above it.
  for (const name of ['Claude', 'ChatGPT', 'Grok', 'Gemini']) assert.match(text(name), /Tusky URL/, name);
});

test('appsLabel joins app names and drops blanks and repeats', () => {
  assert.equal(appsLabel([]), 'An AI app');
  assert.equal(appsLabel(['Claude']), 'Claude');
  assert.equal(appsLabel(['Claude', 'ChatGPT']), 'Claude and ChatGPT');
  assert.equal(appsLabel(['Claude', ' ', 'ChatGPT', 'Grok', 'Claude']), 'Claude, ChatGPT and Grok');
});

test('herdAccessLine follows my sharing switch', () => {
  assert.match(herdAccessLine(true), /accounts you share with the herd/);
  assert.match(herdAccessLine(false), /Can't see your accounts/);
});

test('ownScopeLine mentions herd sharing only in a herd', () => {
  assert.equal(ownScopeLine(false), 'Can read your accounts.');
  assert.match(ownScopeLine(true), /herd mates share/);
  assert.match(ownScopeLine(true), /not their private ones/);
});
