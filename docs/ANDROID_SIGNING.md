# Android signing key

Every APK and every web bundle CI publishes is signed with one key. A phone
installs an APK update only when it carries the same signature as the copy
already installed, and unpacks a web bundle only when its signature verifies
against that same certificate (`CovaultUpdaterPlugin.isSignedByThisApp`).

That protection is only as private as the key. Until the secret below exists,
`.github/workflows/build-android.yml` falls back to
`native/android/covault-debug.keystore`, which is committed to this public
repository, and prints a warning on every run. With the committed key, anyone
can sign an update that phones accept.

## Moving to a private key

1. On your own computer, create a new key. The workflow expects the alias
   `androiddebugkey` and the passwords `android`; the protection comes from
   the file staying private, not from the password.

   `keytool -genkeypair -v -keystore covault-release.keystore -alias androiddebugkey -keyalg RSA -keysize 3072 -validity 10000 -storepass android -keypass android -dname "CN=Covault"`

2. Encode it: `base64 -w0 covault-release.keystore > keystore.txt`
   (on a Mac: `base64 -i covault-release.keystore -o keystore.txt`).
3. In GitHub: Settings → Secrets and variables → Actions → New repository
   secret. Name it `ANDROID_DEBUG_KEYSTORE_BASE64` and paste the contents of
   `keystore.txt`.
4. Keep `covault-release.keystore` somewhere safe and off GitHub. Losing it
   means every phone has to uninstall once more.

## What it costs

Android refuses to install an update signed with a different key. The first
build after the secret is set must therefore be installed by uninstalling
Covault and installing the new APK. Uninstalling erases what the app keeps on
the phone alone, such as captures still waiting to be saved and remembered
merchant names. Budgets, purchases and settings stored in the account are
unaffected. Open the app and let it finish saving before
uninstalling.

Web bundles follow automatically: CI signs them with whichever key signed the
APK.
