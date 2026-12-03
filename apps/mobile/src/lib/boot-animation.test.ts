/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  BREATH_LIFT,
  BREATH_MS,
  BREATH_SCALE,
  DOT_COUNT,
  DOT_FADE_IN_DELAY_MS,
  DOT_MIN_OPACITY,
  DOT_STATIC_OPACITY,
  EAR_FLAP_DEG,
  EAR_FLAP_SQUASH,
  ART_READY_FALLBACK_MS,
  BOOT_VISIBLE_MS,
  SPLASH_HIDE_FALLBACK_MS,
  SPLASH_IMAGE_SIZE,
  bootMotion,
  dotDelay,
  earCycleMs,
  earOrigin,
  shouldShowBoot,
} from './boot-animation.ts';
import { BOOT_BACKGROUND } from './notifications.ts';

const appJson = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url), 'utf8'));
const splashPlugin = appJson.expo.plugins.find((p: unknown) => Array.isArray(p) && p[0] === 'expo-splash-screen')[1];

test('boot screen matches the native splash (color, art, size)', () => {
  assert.equal(splashPlugin.backgroundColor, BOOT_BACKGROUND);
  assert.equal(splashPlugin.imageWidth, SPLASH_IMAGE_SIZE);
  assert.equal(splashPlugin.image, './assets/images/splash-icon.png');
});

test('first frame is the splash pose, with or without motion', () => {
  for (const reduce of [false, true]) {
    assert.deepEqual(bootMotion(reduce).rest, { scale: 1, lift: 0, earDeg: 0, earScale: 1 });
  }
  assert.ok(DOT_FADE_IN_DELAY_MS > 0, 'dots must not be on the first frame');
  assert.equal(dotDelay(0), DOT_FADE_IN_DELAY_MS);
});

test('reduce motion turns animation off', () => {
  assert.equal(bootMotion(true).animate, false);
  assert.equal(bootMotion(false).animate, true);
  assert.ok(DOT_STATIC_OPACITY > DOT_MIN_OPACITY && DOT_STATIC_OPACITY <= 1);
});

test('motion stays subtle', () => {
  assert.ok(BREATH_SCALE > 1 && BREATH_SCALE <= 1.05);
  assert.ok(BREATH_LIFT > 0 && BREATH_LIFT <= 6);
  assert.ok(BREATH_MS >= 1_000, 'breathing should be slow');
  assert.ok(EAR_FLAP_DEG > 0 && EAR_FLAP_DEG <= 10);
  assert.ok(EAR_FLAP_SQUASH >= 0.85 && EAR_FLAP_SQUASH < 1);
  assert.ok(earCycleMs() >= 2_000, 'ears rest between flaps');
  assert.equal(DOT_COUNT, 3);
});

test('dots pulse in order and ear hinges sit on the inner edge', () => {
  assert.ok(dotDelay(1) > dotDelay(0) && dotDelay(2) > dotDelay(1));
  assert.equal(earOrigin('left'), '33% 36% 0px');
  assert.equal(earOrigin('right'), '67% 36% 0px');
});

test('BootLoading component wires the splash art, reduce motion, and an a11y label', () => {
  const src = readFileSync(new URL('../components/boot-loading.tsx', import.meta.url), 'utf8');
  for (const asset of ['boot-elephant-body.png', 'boot-elephant-ear-left.png', 'boot-elephant-ear-right.png']) {
    assert.match(src, new RegExp(asset.replace('.', '\\.')));
  }
  assert.match(src, /isReduceMotionEnabled/);
  assert.match(src, /reduceMotionChanged/);
  assert.match(src, /accessibilityLabel="Loading Tusky"/);
  assert.match(src, /cancelAnimation/);
  // Each layer reports its first draw (success or failure) and skips Android's default fade-in.
  assert.equal(src.match(/onLoadEnd=\{layerDone\}/g)?.length, 3);
  assert.equal(src.match(/fadeDuration=\{0\}/g)?.length, 3);
  assert.match(src, /ART_READY_FALLBACK_MS/);
  assert.match(src, /play \|\| reduce === null/);
});

test('a fast boot still shows the elephant after the splash hides, and the 8 s timeout still wins', () => {
  assert.ok(BOOT_VISIBLE_MS >= BREATH_MS);
  assert.ok(ART_READY_FALLBACK_MS < 8_000 && SPLASH_HIDE_FALLBACK_MS < ART_READY_FALLBACK_MS);
  // The bug: data is already ready while the native splash is up.
  assert.equal(shouldShowBoot({ bootTimedOut: false, ready: true, holdDone: false }), true);
  assert.equal(shouldShowBoot({ bootTimedOut: false, ready: true, holdDone: true }), false);
  assert.equal(shouldShowBoot({ bootTimedOut: false, ready: false, holdDone: true }), true);
  assert.equal(shouldShowBoot({ bootTimedOut: true, ready: false, holdDone: false }), false);

  const src = readFileSync(new URL('../app/_layout.tsx', import.meta.url), 'utf8');
  assert.match(src, /<BootLoading onArtReady=\{onBootArtReady\} play=\{splashHidden\} \/>/);
  assert.match(src, /if \(!bootTimedOut && !\(fontsLoaded && bootArtReady\)\) return;/);
  assert.match(src, /setTimeout\(\(\) => setBootHoldDone\(true\), BOOT_VISIBLE_MS\)/);
  assert.match(src, /setTimeout\(\(\) => setBootTimedOut\(true\), SPLASH_GATE_TIMEOUT_MS\)/);
  assert.doesNotMatch(src, /bootArtReady \|\| showNavigator/);
});
