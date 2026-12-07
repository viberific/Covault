// app/lib/api/supabase.ts
import { log } from '../observability/log';
import { createClient } from '@supabase/supabase-js';
import { fetchWithTimeout } from './fetchWithTimeout';
import { Capacitor } from '@capacitor/core';
import { captureOAuthCallback, callbackRecoveryMessage, clearOAuthCallbackParameters, OAUTH_CALLBACK_FAILURE } from '../auth/oauthCallback';

// The SDK starts URL detection during construction, so remember the callback first.
const initialWebCallback = !Capacitor.isNativePlatform() && typeof window !== 'undefined'
  ? captureOAuthCallback(new URL(window.location.href))
  : null;

// ✅ These MUST match what you have in Vercel / .env / GitHub
// Supports both naming conventions for compatibility:
//   VITE_SUPABASE_URL or VITE_PUBLIC_SUPABASE_URL = https://<your-project-ref>.supabase.co
//   VITE_SUPABASE_ANON_KEY = your anon key
export const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || import.meta.env.VITE_PUBLIC_SUPABASE_URL) as string | undefined;
export const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

const isSupabaseConfigured = !!supabaseUrl && !!supabaseAnonKey;

if (!isSupabaseConfigured) {
  log.error(
    '❌ Supabase URL or Anon Key is missing. ' +
      'Check your environment variables for VITE_SUPABASE_URL (or VITE_PUBLIC_SUPABASE_URL) and VITE_SUPABASE_ANON_KEY.'
  );
}

// Optional: very simple stub to avoid hard crashes in local dev
const createStubClient = () => {
  const queryBuilder = {
    select() {
      return queryBuilder;
    },
    eq() {
      return queryBuilder;
    },
    or() {
      return queryBuilder;
    },
    gte() {
      return queryBuilder;
    },
    ilike() {
      return queryBuilder;
    },
    order() {
      return queryBuilder;
    },
    limit() {
      return queryBuilder;
    },
    insert() {
      return queryBuilder;
    },
    update() {
      return queryBuilder;
    },
    delete() {
      return queryBuilder;
    },
    async maybeSingle() {
      return {
        data: null,
        error: { message: 'Supabase is not configured.' },
      };
    },
    async single() {
      return {
        data: null,
        error: { message: 'Supabase is not configured.' },
      };
    },
  };

  return {
    auth: {
      async initialize() {
        return { error: { message: 'Supabase is not configured.' } };
      },
      async getSession() {
        log.warn('[supabase] Stub client in use: getSession');
        return { data: { session: null }, error: null };
      },
      onAuthStateChange(callback?: (event: string, session: unknown | null) => void) {
        log.warn('[supabase] Stub client in use: onAuthStateChange');
        if (callback) {
          setTimeout(() => callback('SIGNED_OUT', null), 0);
        }
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      async signOut() {
        log.warn('[supabase] Stub client in use: signOut');
        return { error: { message: 'Supabase is not configured.' } };
      },
      async signInWithOAuth() {
        log.warn('[supabase] Stub client in use: signInWithOAuth');
        return { error: { message: 'Supabase is not configured.' } };
      },
    },
    from() {
      log.warn('[supabase] Stub client in use: from');
      return queryBuilder;
    },
    functions: {
      async invoke() {
        log.warn('[supabase] Stub client in use: functions.invoke');
        return { data: null, error: { message: 'Supabase is not configured.' } };
      },
    },
  } as unknown as ReturnType<typeof createClient>;
};

// ✅ Create and export the real Supabase client (or stub if misconfigured)
export const supabase = supabaseUrl && supabaseAnonKey
  ? createClient(supabaseUrl, supabaseAnonKey, {
      // The same time limit as the app's own requests. Captures are saved
      // through this client, and a save that never answers holds the queue.
      global: { fetch: (input, init) => fetchWithTimeout(input, init) },
      auth: {
        // Keep the user logged in across page reloads
        persistSession: true,

        // For Android/native apps, we handle deep links manually
        // For web, Supabase auto-detects the session from URL
        detectSessionInUrl: !Capacitor.isNativePlatform(),

        // Recommended for browser-based OAuth flows
        flowType: 'pkce',

        // NOT secure storage, whatever this used to claim. `undefined` means
        // "use supabase-js's default", which is the WebView's own
        // localStorage — so on Android the session, refresh token included,
        // sits in the app's data directory in plain text. That is private to
        // the app on a device that is not rooted, which is why this is left
        // as it is for now; what made it dangerous was the app also allowing
        // backups, so the token was being copied to Google Drive. The
        // manifest now says allowBackup="false". Moving this to the Android
        // keystore is a real improvement and a separate piece of work — do
        // not re-add a comment saying it has already happened.
        storage: Capacitor.isNativePlatform() ? undefined : localStorage,
      },
    })
  : createStubClient();

// Observe the SDK's existing initialization. Calling initialize again returns its
// cached result; getSession alone does not expose a failed callback exchange.
// Native callbacks remain exclusively in useDeepLinks and accept PKCE codes only.
async function resolveInitialWebAuthError(): Promise<string | null> {
  if (!initialWebCallback) return null;
  try {
    const initialization = await supabase.auth.initialize();
    const { data: { session }, error } = await supabase.auth.getSession();
    return callbackRecoveryMessage(initialWebCallback, {
      initializationFailed: !!initialization.error,
      sessionFailed: !!error,
      hasSession: !!session,
    });
  } catch {
    return OAUTH_CALLBACK_FAILURE;
  } finally {
    // Wait for URL detection before clearing code or error parameters.
    const cleaned = clearOAuthCallbackParameters(new URL(window.location.href), initialWebCallback);
    if (cleaned !== window.location.href) {
      try {
        window.history.replaceState(window.history.state, '', cleaned);
      } catch {
        log.warn('[Auth] Could not clear the completed sign-in callback from browser history.');
      }
    }
  }
}

export const initialWebAuthError = resolveInitialWebAuthError();
