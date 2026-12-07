#!/bin/bash
# Sync custom Android resources into the Capacitor android project.
# Run this AFTER `npx cap sync android`.

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ANDROID_DIR="$PROJECT_DIR/android"
CUSTOM_DIR="$PROJECT_DIR/native/android"
MAIN_DIR="$ANDROID_DIR/app/src/main"
JAVA_DIR="$MAIN_DIR/java/com/covault/app"
RES_DIR="$MAIN_DIR/res"

if [ ! -d "$ANDROID_DIR" ]; then
  echo "Error: android/ directory not found. Run 'npx cap add android' first."
  exit 1
fi

echo "Syncing custom Android resources..."

# --- ICONS ---
# Remove ALL default Capacitor launcher icons (PNGs, WebPs, and XMLs)
# This ensures our custom adaptive icon takes full precedence.

# Remove density-specific PNG/WebP icons (the "two T's" placeholder)
for density in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  dir="$RES_DIR/mipmap-$density"
  if [ -d "$dir" ]; then
    echo "Cleaning mipmap-$density/"
    rm -f "$dir/ic_launcher.png" "$dir/ic_launcher.webp"
    rm -f "$dir/ic_launcher_round.png" "$dir/ic_launcher_round.webp"
    rm -f "$dir/ic_launcher_foreground.png" "$dir/ic_launcher_foreground.webp"
    rm -f "$dir/ic_launcher_background.png" "$dir/ic_launcher_background.webp"
  fi
done

# Remove Capacitor's default adaptive icon XMLs so ours take precedence
if [ -d "$RES_DIR/mipmap-anydpi-v26" ]; then
  echo "Cleaning mipmap-anydpi-v26/"
  rm -f "$RES_DIR/mipmap-anydpi-v26/ic_launcher.xml"
  rm -f "$RES_DIR/mipmap-anydpi-v26/ic_launcher_round.xml"
fi

# Remove Capacitor's default foreground drawable if it exists
rm -f "$RES_DIR/drawable/ic_launcher_foreground.xml"
rm -f "$RES_DIR/drawable-v24/ic_launcher_foreground.xml"

# Copy custom icon resources
mkdir -p "$RES_DIR/drawable"
mkdir -p "$RES_DIR/mipmap-anydpi-v26"
mkdir -p "$RES_DIR/values"

echo "Copying custom Covault icon resources..."
cp -v "$CUSTOM_DIR/res/drawable/ic_covault_foreground.xml" "$RES_DIR/drawable/"
cp -v "$CUSTOM_DIR/res/drawable/ic_launcher_legacy.xml" "$RES_DIR/drawable/" 2>/dev/null || true
cp -v "$CUSTOM_DIR/res/drawable/ic_stat_covault.xml" "$RES_DIR/drawable/"
cp -v "$CUSTOM_DIR/res/drawable/ic_stat_covault_mono.xml" "$RES_DIR/drawable/" 2>/dev/null || true
# The drawable app/lib/native/appNotifications.ts names in NOTIF_SMALL_ICON. Without it
# Android cannot resolve the small icon and substitutes a default glyph.
cp -v "$CUSTOM_DIR/res/drawable/ic_stat_dollar.xml" "$RES_DIR/drawable/"
cp -v "$CUSTOM_DIR/res/mipmap-anydpi-v26/ic_launcher.xml" "$RES_DIR/mipmap-anydpi-v26/"
cp -v "$CUSTOM_DIR/res/mipmap-anydpi-v26/ic_launcher_round.xml" "$RES_DIR/mipmap-anydpi-v26/"
cp -v "$CUSTOM_DIR/res/values/ic_launcher_background.xml" "$RES_DIR/values/"

# Home-screen widget resources.
#
# The icon drawables are the category glyphs the widget draws on the donut's
# arcs — they ARE the labels, there is no legend, so a missing one leaves a
# slice unidentifiable. The layout and appwidget-provider XML are referenced by
# name from CovaultWidgetProvider and AndroidManifest.xml respectively, so
# either being absent fails the Android build rather than degrading quietly.
mkdir -p "$RES_DIR/layout"
mkdir -p "$RES_DIR/xml"
echo "Copying Covault widget resources..."
for icon in housing groceries transport utilities leisure services other; do
  cp -v "$CUSTOM_DIR/res/drawable/ic_budget_$icon.xml" "$RES_DIR/drawable/"
done
cp -v "$CUSTOM_DIR/res/drawable/widget_preview.xml" "$RES_DIR/drawable/"
cp -v "$CUSTOM_DIR/res/layout/widget_covault.xml" "$RES_DIR/layout/"
cp -v "$CUSTOM_DIR/res/xml/covault_widget_info.xml" "$RES_DIR/xml/"
# Backup rules. The manifest names both by resource id, so a missing file is a
# build failure rather than a silent fallback to backing everything up — which
# is the whole reason they exist. See the allowBackup comment in the manifest.
cp -v "$CUSTOM_DIR/res/xml/backup_rules.xml" "$RES_DIR/xml/"
cp -v "$CUSTOM_DIR/res/xml/data_extraction_rules.xml" "$RES_DIR/xml/"
cp -v "$CUSTOM_DIR/res/values/widget_strings.xml" "$RES_DIR/values/"

# Notification status bar icon (monochrome white). Raster fallbacks at
# each density ensure older Android versions and the system status bar
# pick up a reliable icon. The smallIcon name referenced from
# app/lib/native/appNotifications.ts is `ic_stat_covault` (no extension).
for density in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  src_dir="$CUSTOM_DIR/res/mipmap-$density"
  if [ -d "$src_dir" ]; then
    mkdir -p "$RES_DIR/mipmap-$density"
    for f in "$src_dir"/*.png; do
      [ -f "$f" ] && cp -v "$f" "$RES_DIR/mipmap-$density/"
    done
  fi
done

# Verify the icon files are in place
echo ""
echo "Verifying icon setup..."
for f in \
  "$RES_DIR/drawable/ic_covault_foreground.xml" \
  "$RES_DIR/drawable/ic_stat_covault.xml" \
  "$RES_DIR/drawable/ic_stat_dollar.xml" \
  "$RES_DIR/mipmap-anydpi-v26/ic_launcher.xml" \
  "$RES_DIR/mipmap-anydpi-v26/ic_launcher_round.xml" \
  "$RES_DIR/values/ic_launcher_background.xml" \
  "$RES_DIR/layout/widget_covault.xml" \
  "$RES_DIR/drawable/widget_preview.xml" \
  "$RES_DIR/xml/covault_widget_info.xml" \
  "$RES_DIR/xml/backup_rules.xml" \
  "$RES_DIR/xml/data_extraction_rules.xml" \
  "$RES_DIR/values/widget_strings.xml" \
  "$RES_DIR/drawable/ic_budget_housing.xml" \
  "$RES_DIR/drawable/ic_budget_groceries.xml" \
  "$RES_DIR/drawable/ic_budget_transport.xml" \
  "$RES_DIR/drawable/ic_budget_utilities.xml" \
  "$RES_DIR/drawable/ic_budget_leisure.xml" \
  "$RES_DIR/drawable/ic_budget_services.xml" \
  "$RES_DIR/drawable/ic_budget_other.xml"; do
  if [ -f "$f" ]; then
    echo "  OK: $(basename "$f")"
  else
    echo "  MISSING: $f"
  fi
done

# Verify no default Capacitor PNGs remain
FOUND_DEFAULT=0
for density in mdpi hdpi xhdpi xxhdpi xxxhdpi; do
  dir="$RES_DIR/mipmap-$density"
  if [ -f "$dir/ic_launcher.png" ] || [ -f "$dir/ic_launcher.webp" ]; then
    echo "  WARNING: Default icon still exists in mipmap-$density/"
    FOUND_DEFAULT=1
  fi
done
if [ $FOUND_DEFAULT -eq 0 ]; then
  echo "  OK: No default Capacitor icons remain"
fi

# Verify notification status bar icon is in place
if [ -f "$RES_DIR/drawable/ic_stat_dollar.xml" ]; then
  echo "  OK: notification small icon (ic_stat_dollar) present"
else
  echo "  ERROR: ic_stat_dollar.xml missing — appNotifications.ts references it"
  echo "         as NOTIF_SMALL_ICON; without it Android shows a default glyph."
  exit 1
fi

# --- JAVA FILES ---
#
# Every .java in native/android/, not a hand-kept list. The list was the
# problem: a new file (CovaultWidgetPlugin) was added and registered in
# MainActivity but never added here, so the class simply was not in the
# project and the Gradle build failed with "cannot find symbol" — after the
# whole web build had already passed. Copying the directory means adding a
# native class is one step, not two, and the loop below fails loudly if the
# copy did not land.
mkdir -p "$JAVA_DIR"
JAVA_COUNT=0
for f in "$CUSTOM_DIR"/*.java; do
  [ -f "$f" ] || continue
  cp -v "$f" "$JAVA_DIR/"
  if [ ! -f "$JAVA_DIR/$(basename "$f")" ]; then
    echo "  ERROR: failed to copy $(basename "$f") into the Android project."
    exit 1
  fi
  JAVA_COUNT=$((JAVA_COUNT + 1))
done
if [ "$JAVA_COUNT" -eq 0 ]; then
  echo "  ERROR: no Java sources found in $CUSTOM_DIR."
  echo "         The app cannot build without MainActivity and its plugins."
  exit 1
fi
echo "  OK: $JAVA_COUNT custom Java sources synced"

# --- NATIVE LIBRARIES ---
# Libraries Covault's own Java needs (today: on-device text reading for
# receipt photos). Kept in native/android/dependencies.gradle so they are
# covered by the native fingerprint, and applied here because android/ is
# regenerated on every build. Missing, the Java above fails to compile.
cp -v "$CUSTOM_DIR/dependencies.gradle" "$ANDROID_DIR/app/covault-dependencies.gradle"
if ! grep -q "covault-dependencies.gradle" "$ANDROID_DIR/app/build.gradle"; then
  echo "" >> "$ANDROID_DIR/app/build.gradle"
  echo "apply from: 'covault-dependencies.gradle'" >> "$ANDROID_DIR/app/build.gradle"
fi
echo "  OK: native libraries applied"

# --- MANIFEST ---
# Two distributions want opposite things here. The sideloaded APK updates
# itself and looks at which apps are installed; Google Play forbids both. The
# default is the sideload manifest, unchanged — a Play build asks for the other
# one explicitly, so nothing about the APK path can be altered by accident.
if [ "${COVAULT_DISTRIBUTION:-sideload}" = "play" ]; then
  echo "  Distribution: play (stripping the permissions Play will not accept)"
  node "$SCRIPT_DIR/play-manifest.mjs" \
    "$CUSTOM_DIR/AndroidManifest.xml" "$MAIN_DIR/AndroidManifest.xml"
else
  cp -v "$CUSTOM_DIR/AndroidManifest.xml" "$MAIN_DIR/AndroidManifest.xml"
fi

# --- NATIVE FINGERPRINT ---
# Bake in the fingerprint of the native side, so the app can tell whether a
# published web bundle was built against the code it is actually running. See
# scripts/native-hash.mjs. Generated rather than committed: it has to be
# derived from the files as they are at build time, or it would lie.
NATIVE_HASH="$(node "$SCRIPT_DIR/native-hash.mjs")"
if [ -z "$NATIVE_HASH" ]; then
  echo "  ERROR: could not compute the native fingerprint."
  echo "         Without it the app can never apply a background web update."
  exit 1
fi
cat > "$RES_DIR/values/covault_build.xml" <<XML
<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by scripts/sync-android.sh. Do not edit. -->
<resources>
    <string name="covault_native_hash">$NATIVE_HASH</string>
</resources>
XML
echo "  OK: native fingerprint $NATIVE_HASH"

echo ""
echo "Done! Custom Android resources synced."
echo "Custom Covault icon installed (adaptive icon for API 26+)."
echo "Build: cd android && ./gradlew assembleDebug"
