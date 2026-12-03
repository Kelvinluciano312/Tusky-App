/**
 * Timing and amplitude for the animated boot elephant (`components/boot-loading.tsx`).
 * Pure numbers so `node --test` can check them without React Native.
 *
 * Rule one: frame 0 must equal the native splash. Every motion starts at its
 * rest value (scale 1, offset 0, rotation 0) and the dots fade in after a
 * beat, so the hand-off from `expo-splash-screen` shows no jump.
 */

/** Matches `imageWidth` of the expo-splash-screen plugin in app.json. */
export const SPLASH_IMAGE_SIZE = 180;

/** One slow breath: scale up and back, with a small lift. */
export const BREATH_MS = 1_400;
export const BREATH_SCALE = 1.03;
export const BREATH_LIFT = 4;

/** Two quick ear flaps, then a rest, on a loop. */
export const EAR_FLAP_MS = 180;
export const EAR_FLAP_REST_MS = 1_600;
export const EAR_FLAP_DEG = 7;
/** Ears fold slightly toward the head while they swing. */
export const EAR_FLAP_SQUASH = 0.93;
/** Hinge of each ear as a fraction of the 768px splash canvas (where the ear meets the head). */
export const EAR_PIVOT = { left: { x: 0.33, y: 0.36 }, right: { x: 0.67, y: 0.36 } } as const;

/** Three dots under the elephant pulse in turn. */
export const DOT_COUNT = 3;
export const DOT_PULSE_MS = 480;
export const DOT_STAGGER_MS = 160;
export const DOT_MIN_OPACITY = 0.3;
/** Dots appear after this so the first frame is the bare splash. */
export const DOT_FADE_IN_DELAY_MS = 250;
/** Opacity of the dots when reduce motion is on (no pulse). */
export const DOT_STATIC_OPACITY = 0.7;

export type BootMotion = {
  animate: boolean;
  /** First-frame values: always the splash pose. */
  rest: { scale: 1; lift: 0; earDeg: 0; earScale: 1 };
};

/** Reduce motion → a still elephant and still dots. */
export function bootMotion(reduceMotion: boolean): BootMotion {
  return { animate: !reduceMotion, rest: { scale: 1, lift: 0, earDeg: 0, earScale: 1 } };
}

/** CSS-style transform-origin for an ear layer laid over the full splash canvas. */
export function earOrigin(side: 'left' | 'right'): string {
  const p = EAR_PIVOT[side];
  return `${Math.round(p.x * 100)}% ${Math.round(p.y * 100)}% 0px`;
}

/** Delay before dot `i` starts its pulse loop. */
export function dotDelay(i: number): number {
  return DOT_FADE_IN_DELAY_MS + i * DOT_STAGGER_MS;
}

/** Length of one full ear cycle: out, back, out, back, rest. */
export function earCycleMs(): number {
  return EAR_FLAP_MS * 4 + EAR_FLAP_REST_MS;
}

/**
 * After the native splash hides, keep the JS elephant up at least this long
 * so a fast session restore cannot skip the animation. Matches one breath out.
 */
export const BOOT_VISIBLE_MS = 1_400;
/** If a layer never fires onLoadEnd, don't leave the native splash up until the 8 s timeout. */
export const ART_READY_FALLBACK_MS = 1_000;
/** hideAsync can hang; start the hold even if it never resolves. */
export const SPLASH_HIDE_FALLBACK_MS = 400;

/** The boot elephant stays up until the app is ready and the hold has finished, unless the 8 s timeout fires. */
export function shouldShowBoot(opts: { bootTimedOut: boolean; ready: boolean; holdDone: boolean }): boolean {
  if (opts.bootTimedOut) return false;
  return !opts.ready || !opts.holdDone;
}
