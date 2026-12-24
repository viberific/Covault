// app/hooks/useRetryAccountLoad.ts
import { useEffect } from 'react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';

/**
 * Load the account again once the phone is back online, or the app is.
 *
 * A launch without a connection used to be the only attempt: the account's
 * settings and purchases stayed as they were until the app was closed and
 * opened again.
 */
export function useRetryAccountLoad(unread: boolean, reload: () => void): void {
  useEffect(() => {
    if (!unread) return;
    window.addEventListener('online', reload);
    const resumed = Capacitor.isNativePlatform() ? CapApp.addListener('resume', reload) : null;
    return () => {
      window.removeEventListener('online', reload);
      void resumed?.then((handle) => handle.remove());
    };
  }, [unread, reload]);
}
