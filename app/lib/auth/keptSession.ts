// app/lib/auth/keptSession.ts
//
// Who is signed in when the sign-in server cannot be reached.
//
// A sign-in lasts an hour before it has to be renewed over the network. Open
// the app offline after that and Supabase reports no session at all, exactly
// as it does for somebody signed out, so the app showed the sign-in screen and
// threw away the copy of the dashboard it keeps for a slow launch. The
// person was still signed in: the session stays in storage, and is removed
// from there the moment the server really refuses it.

import type { User } from '@supabase/supabase-js';
import { supabase } from '../api/supabase';

export function keptSessionUser(): User | null {
  return keptSession()?.user ?? null;
}

/**
 * Whether the kept sign-in has to be renewed before it can be used. The
 * library starts renewing a minute and a half early, and offline it keeps
 * trying for most of half a minute before it says it could not.
 */
export function keptSessionNeedsRenewing(): boolean {
  const kept = keptSession();
  return !!kept && Number(kept.expires_at) * 1000 < Date.now() + 90_000;
}

function keptSession(): { user: User; expires_at?: number } | null {
  try {
    const { storageKey } = supabase.auth as unknown as { storageKey?: string };
    const raw = storageKey ? localStorage.getItem(storageKey) : null;
    const kept = raw ? JSON.parse(raw) : null;
    return kept?.refresh_token && typeof kept.user?.id === 'string' ? kept : null;
  } catch {
    return null;
  }
}
