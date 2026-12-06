import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.covault.app',
  appName: 'Covault',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    errorPath: 'app-unavailable.html'
  },
  plugins: {},
  android: {
    // Tailwind 4 needs Chromium 111's CSS features. Use a plain HTML recovery
    // page on older engines rather than opening an app its browser cannot draw.
    minWebViewVersion: 111,
    // An https page may not pull http subresources. This was true, which
    // together with usesCleartextTraffic in the manifest meant a page served
    // over https could still be fed plain-http content. Nothing in the app
    // loads over http, so turning it off costs nothing.
    allowMixedContent: false,
    captureInput: true,
    // Gated rather than hardcoded off. With this false there is no way to
    // attach chrome://inspect to the APK, which means nothing visual or
    // performance-related can ever be measured on a real device — every past
    // attempt at the budget-expand jank was a guess for exactly that reason.
    //
    // Note this is read by `cap sync`, which is a SEPARATE process from
    // `vite build` — vite setting NODE_ENV=production for itself does not
    // reach here. The APK CI publishes is synced with NODE_ENV=production, so
    // the copy on people's phones cannot be inspected. To measure something
    // on a real device, build locally without it (npm run cap:build).
    webContentsDebuggingEnabled: process.env.NODE_ENV !== 'production'
  }
};

export default config;
