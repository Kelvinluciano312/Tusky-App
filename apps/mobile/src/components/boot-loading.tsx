import { useEffect, useState } from 'react';
import { AccessibilityInfo, Image, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import {
  BREATH_LIFT,
  BREATH_MS,
  BREATH_SCALE,
  DOT_COUNT,
  DOT_MIN_OPACITY,
  DOT_PULSE_MS,
  DOT_STATIC_OPACITY,
  ART_READY_FALLBACK_MS,
  EAR_FLAP_DEG,
  EAR_FLAP_MS,
  EAR_FLAP_REST_MS,
  EAR_FLAP_SQUASH,
  SPLASH_IMAGE_SIZE,
  bootMotion,
  dotDelay,
  earOrigin,
} from '@/lib/boot-animation';
import { BOOT_BACKGROUND } from '@/lib/notifications';

// The splash art split into layers; stacked unmoved they are pixel-identical to splash-icon.png.
const BODY = require('../../assets/images/boot-elephant-body.png');
const EAR_LEFT = require('../../assets/images/boot-elephant-ear-left.png');
const EAR_RIGHT = require('../../assets/images/boot-elephant-ear-right.png');

const LAYER_COUNT = 3;
const CREAM = '#EFEAE0';
const DOT_SIZE = 8;
const ease = Easing.inOut(Easing.sin);

/** Follows the system "Reduce motion" setting; starts still until we know. */
function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((on) => alive && setReduce(on))
      .catch(() => alive && setReduce(false));
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (on) => setReduce(on));
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return reduce;
}

/**
 * Shown under the native splash while fonts, session, and the first-run gate
 * finish, and held briefly after the splash hides so a fast restore still
 * shows the animation. Frame 0 is the splash exactly (same green, same white
 * elephant at 180pt, centered). `play` starts the breath, ear flaps, and
 * pulsing dots. Reduce motion shows the still elephant and still dots.
 * Reanimated runs on the UI thread, so a busy JS thread during boot cannot stutter it.
 */
export function BootLoading({
  onArtReady,
  play = false,
}: {
  onArtReady?: () => void;
  /** Start motion only after the native splash has hidden, so the hand-off is still the rest pose. */
  play?: boolean;
} = {}) {
  const reduce = useReduceMotion();
  // The native splash stays up until all three layers have drawn, so the hand-off never shows a bare green frame.
  const [layersLoaded, setLayersLoaded] = useState(0);
  const layerDone = () => setLayersLoaded((n) => n + 1);
  useEffect(() => {
    if (layersLoaded >= LAYER_COUNT) onArtReady?.();
  }, [layersLoaded, onArtReady]);
  useEffect(() => {
    const timer = setTimeout(() => onArtReady?.(), ART_READY_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [onArtReady]);
  const { animate } = bootMotion(reduce !== false);

  const breath = useSharedValue(0);
  const ear = useSharedValue(0);
  const dot0 = useSharedValue(0);
  const dot1 = useSharedValue(0);
  const dot2 = useSharedValue(0);
  const dotsShown = useSharedValue(0);

  useEffect(() => {
    const dots = [dot0, dot1, dot2];
    if (!play || reduce === null) return;
    if (!animate) {
      for (const v of [breath, ear, ...dots]) {
        cancelAnimation(v);
        v.set(0);
      }
      dotsShown.set(withTiming(1, { duration: 200 }));
      return;
    }
    breath.set(withRepeat(withTiming(1, { duration: BREATH_MS, easing: ease }), -1, true));
    const flap = withTiming(1, { duration: EAR_FLAP_MS, easing: ease });
    const back = withTiming(0, { duration: EAR_FLAP_MS, easing: ease });
    ear.set(withDelay(400, withRepeat(withSequence(flap, back, flap, back, withDelay(EAR_FLAP_REST_MS, withTiming(0, { duration: 0 }))), -1)));
    dots.forEach((v, i) => {
      v.set(withDelay(dotDelay(i), withRepeat(withTiming(1, { duration: DOT_PULSE_MS, easing: ease }), -1, true)));
    });
    dotsShown.set(withDelay(dotDelay(0), withTiming(1, { duration: 200 })));
    return () => {
      for (const v of [breath, ear, dotsShown, ...dots]) cancelAnimation(v);
    };
  }, [play, animate, reduce, breath, ear, dot0, dot1, dot2, dotsShown]);

  const elephantStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: -BREATH_LIFT * breath.get() },
      { scale: 1 + (BREATH_SCALE - 1) * breath.get() },
    ],
  }));
  const leftEarStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${-EAR_FLAP_DEG * ear.get()}deg` }, { scaleX: 1 - (1 - EAR_FLAP_SQUASH) * ear.get() }],
  }));
  const rightEarStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${EAR_FLAP_DEG * ear.get()}deg` }, { scaleX: 1 - (1 - EAR_FLAP_SQUASH) * ear.get() }],
  }));
  const dotsStyle = useAnimatedStyle(() => ({ opacity: dotsShown.get() }));

  return (
    <View style={styles.root} accessible accessibilityRole="progressbar" accessibilityLabel="Loading Tusky">
      <Animated.View style={[styles.elephant, elephantStyle]}>
        <Animated.Image
          source={EAR_LEFT}
          fadeDuration={0}
          onLoadEnd={layerDone}
          style={[styles.layer, { transformOrigin: earOrigin('left') }, leftEarStyle]}
        />
        <Animated.Image
          source={EAR_RIGHT}
          fadeDuration={0}
          onLoadEnd={layerDone}
          style={[styles.layer, { transformOrigin: earOrigin('right') }, rightEarStyle]}
        />
        <Image source={BODY} fadeDuration={0} onLoadEnd={layerDone} style={styles.layer} />
      </Animated.View>
      <Animated.View style={[styles.dots, dotsStyle]}>
        {[dot0, dot1, dot2].slice(0, DOT_COUNT).map((v, i) => (
          <Dot key={i} value={v} animate={animate} />
        ))}
      </Animated.View>
    </View>
  );
}

function Dot({ value, animate }: { value: SharedValue<number>; animate: boolean }) {
  const style = useAnimatedStyle(() => {
    const t = value.get();
    return animate
      ? { opacity: DOT_MIN_OPACITY + (1 - DOT_MIN_OPACITY) * t, transform: [{ scale: 0.8 + 0.2 * t }] }
      : { opacity: DOT_STATIC_OPACITY, transform: [{ scale: 1 }] };
  });
  return <Animated.View style={[styles.dot, style]} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BOOT_BACKGROUND },
  // Absolutely centered (no flex gap) so the elephant sits exactly where the splash drew it.
  elephant: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    width: SPLASH_IMAGE_SIZE,
    height: SPLASH_IMAGE_SIZE,
    marginLeft: -SPLASH_IMAGE_SIZE / 2,
    marginTop: -SPLASH_IMAGE_SIZE / 2,
  },
  layer: { position: 'absolute', width: SPLASH_IMAGE_SIZE, height: SPLASH_IMAGE_SIZE },
  dots: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    marginTop: SPLASH_IMAGE_SIZE / 2 + 28,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 10,
  },
  dot: { width: DOT_SIZE, height: DOT_SIZE, borderRadius: DOT_SIZE / 2, backgroundColor: CREAM },
});
