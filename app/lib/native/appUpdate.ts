import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { log } from '../observability/log';

/**
 * Finding out whether the phone is running the newest build.
 *
 * Every push to `main` produces a signed APK and publishes it as a GitHub
 * release tagged `v<build number>`, so "is there a newer version" is one
 * unauthenticated request against a public repository — no server of our own,
 * no account, nothing to keep running.
 *
 * The build number is also the Android versionCode, which is what makes the
 * comparison trustworthy: it is the same integer on both sides, and it only
 * ever goes up.
 */

/**
 * The repository CI actually publishes releases to. This used to name the
 * account the project lived under before it moved, which only kept working
 * while GitHub redirected the old name — and whoever holds that old name could
 * have answered this request instead.
 */
export const RELEASES_LATEST_URL =
  'https://api.github.com/repos/viberific/Covault/releases/latest';

export interface AvailableUpdate {
  /** Android versionCode of the release — the CI run number. */
  versionCode: number;
  /** Human-readable version, e.g. `1.0.42`. */
  versionName: string;
  /** Direct download for the APK asset. */
  apkUrl: string;
  /** What changed: the commit subject the release was built from. */
  notes: string;
  /**
   * Web bundles published with this release, keyed by the fingerprint of the
   * native code they were built against. A phone only ever applies its own.
   */
  webBundles: Record<string, string>;
  /**
   * The signature published beside each web bundle, keyed the same way. A
   * bundle without one is never applied: the phone checks it against the key
   * the installed app itself was signed with before unpacking anything.
   */
  webBundleSignatures: Record<string, string>;
}

/**
 * `covault-web-<nativeHash>.zip` → the fingerprint.
 *
 * The fingerprint travels in the filename rather than a manifest file because
 * that makes it impossible for the two to disagree.
 */
export function parseWebBundleName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const match = /^covault-web-([0-9a-f]{6,64})\.zip$/.exec(name.trim());
  return match ? match[1] : null;
}

/**
 * `covault-web-<nativeHash>.zip.sig` → the fingerprint of the bundle it signs.
 */
export function parseWebBundleSignatureName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const match = /^covault-web-([0-9a-f]{6,64})\.zip\.sig$/.exec(name.trim());
  return match ? match[1] : null;
}

/**
 * `v42` → 42. Anything else → null, which is treated as "no update", so a
 * hand-made tag can never be read as a version to install.
 */
export function parseReleaseTag(tag: unknown): number | null {
  if (typeof tag !== 'string') return null;
  const match = /^v(\d+)$/.exec(tag.trim());
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isSafeInteger(code) && code > 0 ? code : null;
}

/**
 * Pull the pieces we need out of a GitHub release payload, or null if it is
 * not something installable — a draft, a pre-release, a tag we don't
 * recognise, or a release with no APK attached (which is what a half-failed
 * build looks like).
 */
export function parseRelease(raw: unknown): AvailableUpdate | null {
  if (!raw || typeof raw !== 'object') return null;
  const release = raw as Record<string, unknown>;
  if (release.draft === true || release.prerelease === true) return null;

  const versionCode = parseReleaseTag(release.tag_name);
  if (versionCode === null) return null;

  const assets = Array.isArray(release.assets) ? release.assets : [];
  let apkUrl: string | null = null;
  const webBundles: Record<string, string> = {};
  const webBundleSignatures: Record<string, string> = {};
  for (const asset of assets) {
    if (!asset || typeof asset !== 'object') continue;
    const entry = asset as Record<string, unknown>;
    const url = entry.browser_download_url;
    if (typeof url !== 'string') continue;

    if (!apkUrl && url.toLowerCase().endsWith('.apk')) {
      apkUrl = url;
      continue;
    }
    const hash = parseWebBundleName(entry.name);
    if (hash) {
      webBundles[hash] = url;
      continue;
    }
    const signed = parseWebBundleSignatureName(entry.name);
    if (signed) webBundleSignatures[signed] = url;
  }
  if (!apkUrl) return null;

  const name = typeof release.name === 'string' ? release.name.trim() : '';
  const body = typeof release.body === 'string' ? release.body.trim() : '';

  return {
    versionCode,
    versionName: name || `1.0.${versionCode}`,
    apkUrl,
    notes: body,
    webBundles,
    webBundleSignatures,
  };
}

/**
 * The web bundle this phone may apply, or null if it must take the whole APK
 * instead.
 *
 * Null is the answer whenever there is any doubt — no fingerprint, no matching
 * bundle — because the cost of being wrong is an app that starts against
 * native code it wasn't built for.
 */
export function selectWebBundle(
  update: AvailableUpdate | null,
  nativeHash: string,
): string | null {
  if (!update || !nativeHash) return null;
  return update.webBundles[nativeHash] ?? null;
}

/**
 * Where the signature for this phone's web bundle is published, or null.
 *
 * Null means the bundle is not applied at all. An unsigned bundle is exactly
 * what someone other than this project would publish, so there is no "apply it
 * anyway" fallback.
 */
export function selectWebBundleSignature(
  update: AvailableUpdate | null,
  nativeHash: string,
): string | null {
  if (!update || !nativeHash) return null;
  return update.webBundleSignatures?.[nativeHash] ?? null;
}

/**
 * The versionCode of the build actually on the phone, or null off-device.
 *
 * Capacitor reports it as a string because iOS build numbers are not
 * necessarily numeric; on Android it is always the integer Gradle stamped in.
 */
export async function getInstalledVersionCode(): Promise<number | null> {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const info = await CapApp.getInfo();
    const code = Number(info.build);
    return Number.isSafeInteger(code) ? code : null;
  } catch (e) {
    log.warn('[appUpdate] Could not read the installed version:', e);
    return null;
  }
}

/**
 * The newest published release, or null if there isn't one, the network is
 * down, or GitHub is rate-limiting us. Never throws: a failed check has to be
 * indistinguishable from "nothing new" to everything upstream.
 */
export async function fetchLatestRelease(
  fetchImpl: typeof fetch = fetch,
): Promise<AvailableUpdate | null> {
  try {
    const response = await fetchImpl(RELEASES_LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
    });
    if (!response.ok) return null;
    return parseRelease(await response.json());
  } catch (e) {
    log.warn('[appUpdate] Update check failed:', e);
    return null;
  }
}

/**
 * The update to offer, or null if the phone is already current.
 *
 * Strictly greater than, so a phone running a build newer than the published
 * release — which is what a local `cap:build` install looks like — is never
 * told to downgrade.
 */
export function selectUpdate(
  latest: AvailableUpdate | null,
  installedVersionCode: number | null,
): AvailableUpdate | null {
  if (!latest || installedVersionCode === null) return null;
  return latest.versionCode > installedVersionCode ? latest : null;
}
