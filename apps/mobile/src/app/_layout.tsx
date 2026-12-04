import { Figtree_400Regular, Figtree_500Medium, Figtree_600SemiBold, Figtree_700Bold } from '@expo-google-fonts/figtree';
import { Fraunces_500Medium, Fraunces_600SemiBold } from '@expo-google-fonts/fraunces';
import { IBMPlexMono_500Medium, IBMPlexMono_600SemiBold } from '@expo-google-fonts/ibm-plex-mono';
import { focusManager, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, type Href, router } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform, useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { AppLockProvider } from '@/components/app-lock';
import { BootLoading } from '@/components/boot-loading';
import { PaywallClose } from '@/components/paywall-close';
import { RootErrorBoundary } from '@/components/root-error-boundary';
import { RealDataBanner } from '@/components/real-data-banner';
import { DialogHost } from '@/components/ui/dialog';
import { Palette } from '@/constants/theme';
import { TERMS_VERSION } from '@/constants/legal';
import { createFocusTracker } from '@/lib/app-focus';
import { useAppleCredentialWatch } from '@/lib/apple-auth';
import { gateFor } from '@/lib/first-run';
import {
  BOOT_VISIBLE_MS,
  SPLASH_HIDE_FALLBACK_MS,
  shouldShowBoot,
} from '@/lib/boot-animation';
import {
  SPLASH_GATE_TIMEOUT_MS,
  canOpenNotificationRoute,
} from '@/lib/notifications';
import { ensureAndroidChannels, listenForNotificationOpens, registerIfGranted } from '@/lib/push';
import { listenForRecovery, useRecovering } from '@/lib/recovery-session';
import { identifyPurchaser } from '@/lib/purchases';
import { useFirstRun } from '@/lib/queries';
import { SessionProvider, useSession } from '@/lib/session';
import { initCrashReporting } from '@/lib/sentry';
import { onTwoFactorRequired } from '@/lib/two-factor';

initCrashReporting();
SplashScreen.preventAutoHideAsync();

// Screens remounting or the app refocusing within 30 s reuse what they have instead of refetching
// everything. Mutations still invalidate explicitly (invalidateQueries ignores staleTime).
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } });

// React Native has no window focus, so tell React Query when the app returns to
// the foreground. Plaid webhooks change the database while the app is in the
// background; this refetch is how those changes reach the screen. Only a real
// return from the background counts: iOS also goes 'inactive' for Face ID, the
// Passwords bar and Control Center, which must not reload every screen.
focusManager.setEventListener((handleFocus) => {
  const track = createFocusTracker(AppState.currentState);
  const subscription = AppState.addEventListener('change', (state) => {
    const focused = track(state);
    if (focused === null) return;
    if (__DEV__) console.log(`[tusky] app focus ${focused}`);
    handleFocus(focused);
  });
  return () => subscription.remove();
});

if (__DEV__) {
  // Dev trace: lets a simulator run show what an overlay or a background trip actually refetches.
  queryClient.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'fetch') {
      console.log(`[tusky] fetch ${String(event.query.queryKey[0])}`);
    }
  });
}

const navThemes = {
  dark: {
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      background: Palette.dark.bg,
      card: Palette.dark.surface,
      text: Palette.dark.text,
      primary: Palette.dark.brand,
      border: 'transparent',
    },
  },
  light: {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      background: Palette.light.bg,
      card: Palette.light.surface,
      text: Palette.light.text,
      primary: Palette.light.brand,
      border: 'transparent',
    },
  },
};

export default function RootLayout() {
  const scheme = useColorScheme();
  const [fontsLoaded] = useFonts({
    Fraunces_500Medium,
    Fraunces_600SemiBold,
    Figtree_400Regular,
    Figtree_500Medium,
    Figtree_600SemiBold,
    Figtree_700Bold,
    IBMPlexMono_500Medium,
    IBMPlexMono_600SemiBold,
  });

  return (
    // Gestures anywhere in the app (the review deck's swipes) need this at the root.
    <GestureHandlerRootView style={{ flex: 1 }}>
    <RootErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <ThemeProvider value={scheme === 'light' ? navThemes.light : navThemes.dark}>
          <StatusBar style={scheme === 'light' ? 'dark' : 'light'} />
          <AppLockProvider>
            <RootNavigator fontsLoaded={fontsLoaded} />
          </AppLockProvider>
          <RealDataBanner />
          <DialogHost />
        </ThemeProvider>
      </SessionProvider>
    </QueryClientProvider>
    </RootErrorBoundary>
    </GestureHandlerRootView>
  );
}

function RootNavigator({ fontsLoaded }: { fontsLoaded: boolean }) {
  const { session, isLoading } = useSession();
  const userId = session?.user.id ?? null;
  // Phase 15c: terms, then the first-run steps, then the app. The splash waits
  // for the answer so the app never flashes before the terms screen.
  const firstRun = useFirstRun(userId ?? undefined);
  // Since 16e the first gate is the emailed code, for users with two-step on whose session the server has not verified.
  const { recovering } = useRecovering();
  const gate = session || recovering ? gateFor(session ? (firstRun.data ?? null) : null, TERMS_VERSION, recovering) : null;
  const dataReady = !isLoading && !(session && firstRun.isLoading && !recovering);
  const ready = fontsLoaded && dataReady;
  // If fonts, SecureStore, or the first-run query hang, stop blocking forever.
  const [bootTimedOut, setBootTimedOut] = useState(false);
  // Ref + bump: taps arrive from Expo before the Stack is up; we open once gate is app.
  const pendingNotificationRoute = useRef<string | null>(null);
  const [pendingNotificationVersion, setPendingNotificationVersion] = useState(0);

  // A function answering 403 two_factor_required means the gate's answer is stale: ask again.
  const queryClient = useQueryClient();
  useEffect(() => onTwoFactorRequired(() => void queryClient.invalidateQueries({ queryKey: ['first-run'] })), [queryClient]);

  // RevenueCat's user follows the Supabase user (Phase 14c).
  useEffect(() => {
    void identifyPurchaser(userId);
  }, [userId]);

  // Stopping Sign in with Apple for Tusky in iOS Settings signs the person out here (Phase 17).
  useAppleCredentialWatch(userId ?? undefined);

  // Channels once. Taps queue a route; we open it only after the app gate is up
  // so a cold start from a notification cannot race an unmounted Stack.
  useEffect(() => {
    void ensureAndroidChannels();
    return listenForNotificationOpens((route) => {
      pendingNotificationRoute.current = route;
      setPendingNotificationVersion((n) => n + 1);
    });
  }, []);
  useEffect(() => {
    const route = pendingNotificationRoute.current;
    if (!route || !canOpenNotificationRoute(gate)) return;
    pendingNotificationRoute.current = null;
    router.push(route as Href);
  }, [pendingNotificationVersion, gate]);
  useEffect(() => {
    if (userId) void registerIfGranted();
  }, [userId]);
  useEffect(() => listenForRecovery(), []);

  useEffect(() => {
    const timer = setTimeout(() => setBootTimedOut(true), SPLASH_GATE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, []);

  // The boot elephant reports when its art has drawn; until then the native splash covers it.
  // After the splash hides, keep the elephant up for BOOT_VISIBLE_MS so a fast restore
  // cannot skip the animation (that is what looked like the old loading screen).
  const [bootArtReady, setBootArtReady] = useState(false);
  const [splashHidden, setSplashHidden] = useState(false);
  const [bootHoldDone, setBootHoldDone] = useState(false);
  const onBootArtReady = useCallback(() => setBootArtReady(true), []);

  useEffect(() => {
    if (!bootTimedOut && !(fontsLoaded && bootArtReady)) return;
    let cancelled = false;
    const markHidden = () => {
      if (!cancelled) setSplashHidden(true);
    };
    // catch: hideAsync can reject if preventAutoHide never resolved; still paint.
    void SplashScreen.hideAsync().catch(() => undefined).finally(markHidden);
    const fallback = setTimeout(markHidden, SPLASH_HIDE_FALLBACK_MS);
    return () => {
      cancelled = true;
      clearTimeout(fallback);
    };
  }, [fontsLoaded, bootArtReady, bootTimedOut]);

  useEffect(() => {
    if (!splashHidden) return;
    const timer = setTimeout(() => setBootHoldDone(true), BOOT_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [splashHidden]);

  const showBoot = shouldShowBoot({ bootTimedOut, ready, holdDone: bootHoldDone });
  if (showBoot) {
    return <BootLoading onArtReady={onBootArtReady} play={splashHidden} />;
  }

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={gate === 'recovery'}>
        <Stack.Screen name="reset-password" />
      </Stack.Protected>
      <Stack.Protected guard={gate === 'verify'}>
        <Stack.Screen name="verify" />
      </Stack.Protected>
      <Stack.Protected guard={gate === 'terms'}>
        <Stack.Screen name="accept-terms" />
      </Stack.Protected>
      <Stack.Protected guard={gate === 'onboarding'}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={gate === 'app'}>
        <Stack.Screen name="(tabs)" />
        {/* Pushed from Home's Upcoming card; the native header supplies Back. */}
        <Stack.Screen name="recurring" options={{ headerShown: true, title: 'Recurring' }} />
        {/* Pushed from Settings and Home's account rows; the page sets its own title. */}
        <Stack.Screen name="bank/[id]" options={{ headerShown: true, title: '' }} />
        {/* Pushed from Settings. */}
        <Stack.Screen name="categories" options={{ headerShown: true, title: 'Categories' }} />
        <Stack.Screen name="rules" options={{ headerShown: true, title: 'Merchant rules' }} />
        {/* Pushed from the feed; the page sets its own title. */}
        <Stack.Screen name="transaction/[id]" options={{ headerShown: true, title: '' }} />
        {/* Pushed from Home's review card; the page sets "3 of 12" as its title. The deck owns horizontal
            swipes, so iOS's edge swipe-back is off and Back is the header button, as on Android. */}
        <Stack.Screen name="review" options={{ headerShown: true, title: 'Review', gestureEnabled: false }} />
        {/* Pushed from Settings; /join/[code] also opens from a tusky:///join/<code> invite link. */}
        <Stack.Screen name="herd" options={{ headerShown: true, title: 'Herd' }} />
        <Stack.Screen name="join-herd" options={{ headerShown: true, title: 'Join a herd' }} />
        <Stack.Screen name="join/[code]" options={{ headerShown: true, title: 'Invite' }} />
        <Stack.Screen name="plan" options={{ headerShown: true, title: 'Plan' }} />
        <Stack.Screen name="account" options={{ headerShown: true, title: 'Account & privacy' }} />
        <Stack.Screen name="notifications" options={{ headerShown: true, title: 'Notifications' }} />
        <Stack.Screen name="connected-ai" options={{ headerShown: true, title: 'Connected AI' }} />
        <Stack.Screen
          name="paywall"
          options={{
            headerShown: true,
            title: 'Plans',
            presentation: 'modal',
            headerRight: Platform.OS === 'ios' ? () => <PaywallClose /> : undefined,
          }}
        />
        {/* Pushed from Home's balance card and the herd screen (11b). */}
        <Stack.Screen name="settle" options={{ headerShown: true, title: 'Settle up' }} />
      </Stack.Protected>
      <Stack.Protected guard={session === null && gate !== 'recovery'}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
    </Stack>
  );
}
