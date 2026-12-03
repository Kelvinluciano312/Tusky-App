import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState, DevSettings } from 'react-native';
import 'react-native-url-polyfill/auto';

import { createFocusTracker } from '@/lib/app-focus';
import { type Backend, pickBackend } from '@/lib/environment';
import { createSecureStorage } from '@/lib/secure-storage';

// `||` not `??` throughout: unset EXPO_PUBLIC_ vars arrive as empty strings, not undefined.
const sandbox = {
  url: process.env.EXPO_PUBLIC_SUPABASE_URL || '',
  key: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || '',
};
const real = {
  url: process.env.EXPO_PUBLIC_PROD_SUPABASE_URL || '',
  key: process.env.EXPO_PUBLIC_PROD_SUPABASE_KEY || '',
};

const BACKEND_KEY = 'tusky.backend';

function readStoredBackend(): string | null {
  try {
    // Synchronous on purpose: the client below is created at import time.
    return SecureStore.getItem(BACKEND_KEY);
  } catch {
    return null;
  }
}

/** Whether the production project is set in .env; without it there is nothing to switch to. */
export const realConfigured = Boolean(real.url && real.key);

/** The backend this launch talks to. Fixed until the app reloads. */
export const backend: Backend = pickBackend({ stored: readStoredBackend(), isDev: __DEV__, realConfigured });

const target = backend === 'real' ? real : sandbox;

/** This launch's project URL (public). Used for links such as the AI connector URL. */
export const supabaseUrl = target.url;

/** False until the chosen backend's URL and key are set in apps/mobile/.env */
export const isSupabaseConfigured = Boolean(target.url && target.key);

if (__DEV__ && !isSupabaseConfigured) {
  console.warn(`[tusky] Supabase is not configured for the ${backend} backend: set it in apps/mobile/.env and restart Metro.`);
}

/**
 * Dev builds only: switch backends. Reloads the app so every module, query and
 * session starts over against the other project. Sessions never collide:
 * supabase-js stores each project's under its own key, so each side stays
 * signed in.
 */
export function switchBackend(next: Backend) {
  SecureStore.setItem(BACKEND_KEY, next);
  DevSettings.reload();
}

/**
 * The session lives in the keystore, not in AsyncStorage: it carries a
 * long-lived refresh token, and AsyncStorage is an unencrypted file. Sessions
 * written by older builds are moved across on first read (see secure-storage.ts).
 * On iOS the Keychain class is "when unlocked, this device only": the session
 * never leaves the phone in a backup or a restore. Refresh runs only in the
 * foreground (below), when the phone is unlocked. Android ignores the option.
 */
const sessionStorage = createSecureStorage(SecureStore, AsyncStorage, {
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
});

export const supabase = createClient(
  target.url || 'http://localhost:54321',
  target.key || 'unconfigured',
  {
    auth: {
      storage: sessionStorage,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  },
);

// Refresh auth tokens only while the app is foregrounded. iOS passes through
// 'inactive' for system overlays without leaving, so only the background stops it.
const trackFocus = createFocusTracker(AppState.currentState);
AppState.addEventListener('change', (state) => {
  const focused = trackFocus(state);
  if (focused === true) supabase.auth.startAutoRefresh();
  else if (focused === false) supabase.auth.stopAutoRefresh();
});
