package com.covault.app;

import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import org.json.JSONArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.List;

@CapacitorPlugin(name = "CovaultNotification")
public class CovaultNotificationPlugin extends Plugin {

    private static final String TAG = "CovaultNotificationPlugin";
    private static final String TRANSACTION_ACTION = "com.covault.app.TRANSACTION_DETECTED";

    private BroadcastReceiver transactionReceiver;
    private BroadcastReceiver quickFileReceiver;

    @Override
    public void load() {
        // Register a BroadcastReceiver to pick up transactions from NotificationListener
        transactionReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (TRANSACTION_ACTION.equals(intent.getAction())) {
                    String data = intent.getStringExtra("transaction_data");
                    if (data != null) {
                        try {
                            JSONObject json = new JSONObject(data);
                            JSObject event = new JSObject();
                            if (json.has("amount")) {
                                event.put("amount", json.optDouble("amount", 0));
                            }
                            event.put("vendor", json.optString("vendor", "Unknown Merchant"));
                            event.put("source_app", json.optString("source_app", ""));
                            event.put("raw_text", json.optString("raw_text", ""));
                            putAlertParts(event, json);
                            event.put("from_scan", json.optBoolean("from_scan", false));
                            if (json.has("capture_notification_id")) {
                                event.put("capture_notification_id",
                                    json.optInt("capture_notification_id"));
                            }
                            putQuickFile(event, json);

                            // Send to JavaScript listeners
                            notifyListeners("transactionDetected", event);
                            Log.i(TAG, "Forwarded transaction to JS: " + (event.has("amount") ? "$" + event.optDouble("amount", 0) : "amount pending") + " at " + event.optString("vendor"));
                        } catch (Exception e) {
                            Log.e(TAG, "Error parsing transaction broadcast", e);
                        }
                    }
                }
            }
        };

        IntentFilter filter = new IntentFilter(TRANSACTION_ACTION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(transactionReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(transactionReceiver, filter);
        }
        Log.i(TAG, "Transaction broadcast receiver registered");

        // A button on a capture notification was tapped while the app is
        // running. The choice is already on disk (QuickFileReceiver); this only
        // says "look now" so the purchase is filed without waiting for a launch.
        quickFileReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                notifyListeners("quickFileChosen", new JSObject());
            }
        };
        IntentFilter quickFilter = new IntentFilter(QuickFileReceiver.ACTION_CHOSEN);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getContext().registerReceiver(quickFileReceiver, quickFilter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            getContext().registerReceiver(quickFileReceiver, quickFilter);
        }

        // Auto-detect installed banking apps and save to SharedPreferences
        // so the NotificationListener can monitor them immediately,
        // even before the user opens the notification settings UI.
        autoDetectBankingApps();
    }

    /**
     * Scan installed apps, cross-reference with the known banking apps list,
     * and merge any newly installed banking apps into the saved monitored list.
     */
    private void autoDetectBankingApps() {
        try {
            // Seeding only. This runs on every app launch and again on every
            // rescan, and it is add-only, so left unguarded it would put back
            // every bank the user had just switched off — every time they opened
            // the app. Deselection would appear to work and silently undo
            // itself, which is indistinguishable from the picker being broken.
            //
            // Once the user has answered, their list is the answer.
            if (getContext().getSharedPreferences("covault_prefs", 0)
                    .getBoolean("monitored_apps_chosen", false)) {
                Log.i(TAG, "autoDetectBankingApps: the user has chosen their apps; leaving the list alone");
                return;
            }

            String stored = getContext().getSharedPreferences("covault_prefs", 0)
                .getString("monitored_apps", "[]");
            org.json.JSONArray existing = new org.json.JSONArray(stored);

            // Build a set of already-saved package names
            java.util.Set<String> savedSet = new java.util.HashSet<>();
            for (int i = 0; i < existing.length(); i++) {
                String pkg = existing.optString(i, "").trim();
                if (!pkg.isEmpty()) {
                    savedSet.add(pkg);
                }
            }

            PackageManager pm = getContext().getPackageManager();
            List<ApplicationInfo> apps = pm.getInstalledApplications(PackageManager.GET_META_DATA);

            boolean changed = false;
            for (ApplicationInfo app : apps) {
                if (NotificationListener.BANKING_APPS.contains(app.packageName)) {
                    if (!savedSet.contains(app.packageName)) {
                        savedSet.add(app.packageName);
                        changed = true;
                    }
                }
            }

            if (changed) {
                org.json.JSONArray merged = new org.json.JSONArray();
                for (String pkg : savedSet) {
                    merged.put(pkg);
                }
                getContext().getSharedPreferences("covault_prefs", 0)
                    .edit()
                    .putString("monitored_apps", merged.toString())
                    .apply();
                Log.i(TAG, "autoDetectBankingApps: merged to " + savedSet.size() + " monitored apps");
            } else {
                Log.i(TAG, "autoDetectBankingApps: no new banking apps to add (" + savedSet.size() + " already saved)");
            }
        } catch (Exception e) {
            Log.w(TAG, "autoDetectBankingApps: error during auto-detection", e);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (transactionReceiver != null) {
            try {
                getContext().unregisterReceiver(transactionReceiver);
            } catch (Exception e) {
                // Already unregistered
            }
        }
        if (quickFileReceiver != null) {
            try {
                getContext().unregisterReceiver(quickFileReceiver);
            } catch (Exception e) {
                // Already unregistered
            }
        }
    }

    /** Installers that mean "came from a store", and so escape restricted settings. */
    private static boolean isStoreInstaller(String installer) {
        if (installer == null) return false;
        return installer.equals("com.android.vending")
            || installer.equals("com.google.android.feedback")
            || installer.equals("com.sec.android.app.samsungapps")
            || installer.equals("com.amazon.venezia");
    }

    /**
     * The extras Android's Settings app reads to scroll to and flash one row.
     *
     * String literals because there is no public constant: `EXTRA_FRAGMENT_ARG_KEY`
     * is @hide, and its value has been stable across every release that
     * supports it. Passed on the fallback route only — the per-app deep link
     * below lands on a page with a single toggle, where there is nothing to
     * pick out.
     */
    private static final String SETTINGS_FRAGMENT_ARG_KEY = ":settings:fragment_args_key";
    private static final String SETTINGS_SHOW_FRAGMENT_ARGS = ":settings:show_fragment_args";

    /**
     * A line of guidance the user can still read once they are inside Android's
     * Settings — the only kind there is.
     *
     * The setup flow's instructions live in Covault, and the moment the user
     * acts on them they are looking at a system screen where none of that text
     * exists any more. The step they are on is the one where a switch refuses
     * to move, or where the thing to tap is an unlabelled ⋮; forgetting which
     * is which between one screen and the next is the whole reason the flow is
     * hard. An app cannot draw over Settings — Android blocks overlays on it,
     * and rightly, since that is how tapjacking works — so a Toast is the only
     * surface left, and it is enough for one sentence.
     *
     * The sentence itself comes from the caller, in TypeScript, beside the rest
     * of the flow's copy. Keeping it here as well would be a second set of
     * words to keep in step with the first, and the mirrors that already exist
     * in this project are each held together by a test for exactly that reason.
     *
     * Posted from the UI thread because a Toast needs a Looper, and a plugin
     * method does not run on one. Best-effort throughout: a missing hint costs
     * a line of help, never the trip itself, so nothing here may throw before
     * the intent is started.
     */
    private void showHint(PluginCall call) {
        try {
            final String hint = call.getString("hint");
            if (hint == null || hint.trim().isEmpty()) return;
            final android.app.Activity activity = getActivity();
            if (activity == null) return;
            activity.runOnUiThread(() -> {
                try {
                    android.widget.Toast
                        .makeText(getContext(), hint, android.widget.Toast.LENGTH_LONG)
                        .show();
                } catch (Exception e) {
                    Log.w(TAG, "Could not show the setup hint", e);
                }
            });
        } catch (Exception e) {
            Log.w(TAG, "Could not read the setup hint", e);
        }
    }

    /**
     * Send the user to the page where notification access is granted.
     *
     * Two routes. Android 11 added a deep link to one app's own notification
     * access page, which lands on the single toggle that matters; without it
     * the only route is the device-wide list, where Covault has to be found
     * among every installed app. The list is kept as the fallback because the
     * deep link is optional for OEMs and a few skins don't implement it.
     */
    @PluginMethod
    public void requestAccess(PluginCall call) {
        // Before the intent, so the Toast is already queued when Settings takes
        // the screen — posting it afterwards races the transition and can land
        // behind it.
        showHint(call);
        boolean opened = false;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                ComponentName listener =
                    new ComponentName(getContext(), NotificationListener.class);
                Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS);
                intent.putExtra(
                    Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME,
                    listener.flattenToString()
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                opened = true;
            } catch (Exception e) {
                Log.w(TAG, "requestAccess: per-app listener page unavailable", e);
            }
        }

        if (!opened) {
            try {
                Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
                // Highlight Covault's own row in the device-wide list.
                //
                // The list is every installed app, in an order nobody can
                // predict, and the user has been sent there to find one row in
                // it. Settings looks for these two extras and scrolls to the
                // named preference with a brief flash behind it — the same
                // mechanism the system's own "find this setting" deep links
                // use. Undocumented and honoured only by some builds, which is
                // why it is decoration on a route that already works without
                // it: an OEM that ignores the extras shows the plain list, as
                // before.
                ComponentName listener =
                    new ComponentName(getContext(), NotificationListener.class);
                String key = listener.flattenToString();
                intent.putExtra(SETTINGS_FRAGMENT_ARG_KEY, key);
                Bundle args = new Bundle();
                args.putString(SETTINGS_FRAGMENT_ARG_KEY, key);
                intent.putExtra(SETTINGS_SHOW_FRAGMENT_ARGS, args);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception e) {
                Log.w(TAG, "requestAccess: could not open notification listener settings", e);
            }
        }

        call.resolve();
    }

    /**
     * Open Covault's App info page — the screen carrying the overflow menu with
     * "Allow restricted settings".
     *
     * Android 13 blocks notification access for anything not installed by a
     * store, and Covault never is. The block shows up as a toggle that refuses
     * to move, with the way through hidden behind an unlabelled ⋮ and a
     * fingerprint. Nothing in the platform will lead the user there, so this is
     * the only way the app can.
     *
     * Order matters: the menu item does not exist until Android has refused the
     * app once, so this is only ever offered after an attempt at the
     * notification-access switch, never before it.
     */
    @PluginMethod
    public void openAppInfo(PluginCall call) {
        showHint(call);
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "Could not open app info", e);
        }
        call.resolve();
    }

    /**
     * Whether the restricted-settings block is likely to be in the user's way.
     *
     * Android exposes no way to read whether the user has already allowed
     * restricted settings for this app, so this answers the question it can:
     * does the rule apply at all. Android 13 and up, installed from anywhere
     * other than a store. False means the step can be left out of the setup
     * flow entirely rather than sending the user after something that was never
     * blocking them.
     */
    @PluginMethod
    public void getRestrictedSettingsInfo(PluginCall call) {
        boolean applies = false;
        String installer = null;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                PackageManager pm = getContext().getPackageManager();
                String pkg = getContext().getPackageName();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    installer = pm.getInstallSourceInfo(pkg).getInstallingPackageName();
                } else {
                    installer = pm.getInstallerPackageName(pkg);
                }
            } catch (Exception e) {
                Log.w(TAG, "getRestrictedSettingsInfo: install source unavailable", e);
            }
            // Unknown installer counts as "applies". Being told about a step
            // that turns out to be unnecessary costs one tap; not being told
            // about it leaves the user stuck at a toggle that won't move.
            applies = !isStoreInstaller(installer);
        }

        JSObject ret = new JSObject();
        ret.put("applies", applies);
        ret.put("installer", installer == null ? "" : installer);
        Log.i(TAG, "getRestrictedSettingsInfo: applies=" + applies + " installer=" + installer);
        call.resolve(ret);
    }

    @PluginMethod
    public void isEnabled(PluginCall call) {
        String packageName = getContext().getPackageName();
        String flat = Settings.Secure.getString(
            getContext().getContentResolver(),
            "enabled_notification_listeners"
        );
        boolean enabled = flat != null && flat.contains(packageName);
        JSObject ret = new JSObject();
        ret.put("enabled", enabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void getInstalledApps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        List<ApplicationInfo> apps = pm.getInstalledApplications(PackageManager.GET_META_DATA);
        JSArray result = new JSArray();
        for (ApplicationInfo app : apps) {
            // Include non-system apps and any known banking or mail app (which
            // may be pre-installed or flagged as a system app on some devices).
            //
            // The mail half is not optional: Gmail ships preinstalled on most
            // Android phones and Samsung Email on every Samsung, so both carry
            // FLAG_SYSTEM. Without naming them here the picker would simply not
            // list the two mail apps most people actually use, and the whole
            // feature would look broken on the devices it matters most on.
            boolean isUserApp = (app.flags & ApplicationInfo.FLAG_SYSTEM) == 0;
            boolean isKnownBank = NotificationListener.BANKING_APPS.contains(app.packageName);
            boolean isKnownMail = NotificationListener.EMAIL_APPS.contains(app.packageName);
            if (isUserApp || isKnownBank || isKnownMail) {
                JSObject obj = new JSObject();
                obj.put("packageName", app.packageName);
                obj.put("name", pm.getApplicationLabel(app).toString());
                result.put(obj);
            }
        }
        JSObject ret = new JSObject();
        ret.put("apps", result);
        call.resolve(ret);
    }

    /**
     * Record exactly which apps may be listened to.
     *
     * Two things happen here that the listener depends on:
     *
     *   1. Package names are folded to lower case, because the listener now
     *      compares that way. The web side has always lowercased, and a
     *      mixed-case package ("com.ally.MobileBanking") written through the old
     *      path was stored verbatim and then never matched.
     *   2. `monitored_apps_chosen` is set, and this is the ONLY place that
     *      happens. It is what tells the listener the stored list is an answer
     *      rather than an absence — which is what makes unticking a bank stick,
     *      including unticking every one of them.
     *
     * Written with commit() rather than apply(): the very next notification may
     * be gated on this, and the two values must never be visible apart — a list
     * without its flag reads as "not chosen" and quietly restores the defaults.
     */
    @PluginMethod
    public void saveMonitoredApps(PluginCall call) {
        JSArray apps = call.getArray("apps");
        if (apps != null) {
            org.json.JSONArray normalized = new org.json.JSONArray();
            try {
                for (int i = 0; i < apps.length(); i++) {
                    String pkg = apps.optString(i, "").trim().toLowerCase(java.util.Locale.ROOT);
                    if (!pkg.isEmpty()) normalized.put(pkg);
                }
            } catch (Exception e) {
                Log.w(TAG, "saveMonitoredApps: could not normalise the list", e);
            }
            // `chosen` defaults to true, so every existing caller keeps meaning
            // "the user picked this". Seeding passes false. The flag is only
            // ever raised, never lowered: a seed write must not be able to
            // demote a real choice back to "we have not asked", which would let
            // auto-detect start overwriting the user's list again.
            boolean markChosen = !Boolean.FALSE.equals(call.getBoolean("chosen", true));
            android.content.SharedPreferences.Editor editor =
                getContext().getSharedPreferences("covault_prefs", 0)
                    .edit()
                    .putString("monitored_apps", normalized.toString());
            if (markChosen) editor.putBoolean("monitored_apps_chosen", true);
            editor.commit();
            Log.i(TAG, "saveMonitoredApps: " + normalized.length() + " app(s), chosen=" + markChosen);
        }
        call.resolve();
    }

    @PluginMethod
    public void getMonitoredApps(PluginCall call) {
        String stored = getContext().getSharedPreferences("covault_prefs", 0)
            .getString("monitored_apps", "[]");
        JSObject ret = new JSObject();
        try {
            ret.put("apps", new JSArray(stored));
        } catch (Exception e) {
            ret.put("apps", new JSArray());
        }
        call.resolve(ret);
    }

    /**
     * Hand over every notification captured while the JS side was not running,
     * then clear the queue.
     *
     * The listener service outlives the WebView, so notifications that arrive
     * with the app closed are broadcast to nobody. Without this the only
     * recovery was scanActiveNotifications(), which fails once the user swipes
     * the notification away. Re-delivery is safe: the JS pipeline dedups.
     */
    @PluginMethod
    public void drainPendingNotifications(PluginCall call) {
        JSObject ret = new JSObject();
        JSArray out = new JSArray();
        try {
            // Clear before returning so a failure downstream cannot loop forever
            // on the same batch. Losing a batch is preferable to wedging capture,
            // and anything still in the shade is recoverable by a scan.
            //
            // Take-and-clear happens under NotificationListener.QUEUE_LOCK so a
            // notification arriving mid-drain cannot be swallowed by the clear.
            // That race was survivable when the bank's notification stayed in
            // the shade; with tray suppression on, the queue is the only copy.
            String stored = NotificationListener.drainPendingQueue(getContext());

            JSONArray queue = new JSONArray(stored);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject json = queue.optJSONObject(i);
                if (json == null) continue;
                JSObject event = new JSObject();
                if (json.has("amount")) {
                    event.put("amount", json.optDouble("amount", 0));
                }
                event.put("vendor", json.optString("vendor", "Unknown Merchant"));
                event.put("source_app", json.optString("source_app", ""));
                event.put("raw_text", json.optString("raw_text", ""));
                putAlertParts(event, json);
                event.put("from_scan", true);
                if (json.has("capture_notification_id")) {
                    event.put("capture_notification_id", json.optInt("capture_notification_id"));
                }
                putQuickFile(event, json);
                out.put(event);
            }
            Log.i(TAG, "drainPendingNotifications: returning " + out.length() + " queued notifications");
        } catch (Exception e) {
            Log.e(TAG, "drainPendingNotifications failed", e);
        }
        ret.put("notifications", out);
        call.resolve(ret);
    }

    /**
     * Take down a capture notification the pipeline has since decided was not
     * an expense.
     *
     * The listener posts "$X at Y — captured" from a cold process, before
     * anything has classified the alert, because that is the only way capture
     * feels immediate with the app closed. When the web pipeline later rejects
     * it — a bank promo, a balance alert, something the user's own rule says to
     * ignore — this is what stops the shade claiming a purchase was captured
     * that will never appear in Review.
     */
    @PluginMethod
    public void cancelCaptureNotification(PluginCall call) {
        Integer id = call.getInt("id");
        if (id == null) {
            call.reject("Missing 'id'");
            return;
        }
        NotificationListener.cancelCaptureNotification(getContext(), id);
        Log.i(TAG, "cancelCaptureNotification: " + id);
        call.resolve();
    }

    /**
     * Take down the capture notices that ask for nothing: "Seen — already on
     * your books" and "Filed as …". Called by the app when it comes to the
     * front. See NotificationListener.clearSettledCaptureNotifications.
     */
    @PluginMethod
    public void clearSettledCaptureNotifications(PluginCall call) {
        int cleared = NotificationListener.clearSettledCaptureNotifications(getContext());
        Log.i(TAG, "clearSettledCaptureNotifications: " + cleared);
        JSObject result = new JSObject();
        result.put("cleared", cleared);
        call.resolve(result);
    }

    /**
     * Turn a posted capture notification into "Seen — already on your books,
     * nothing needed", in place, rather than taking it down.
     *
     * The web pipeline's fallback for a subscription its native counterpart
     * didn't recognise in advance (see NotificationListener.notifySeenRecurring
     * for the common case, which needs no round trip to the app at all). By
     * the time this is reached the ordinary "$X at Y — captured" notification
     * is already up, so the id it was posted under is what has to be updated,
     * not cancelled — cancelling here would go back to announcing nothing at
     * all for a charge the user does need to know Covault saw.
     */
    @PluginMethod
    public void acknowledgeCaptureNotification(PluginCall call) {
        Integer id = call.getInt("id");
        if (id == null) {
            call.reject("Missing 'id'");
            return;
        }
        Double amount = call.getDouble("amount");
        String vendor = call.getString("vendor");
        NotificationListener.acknowledgeCaptureNotification(getContext(), id, amount, vendor);
        Log.i(TAG, "acknowledgeCaptureNotification: " + id);
        call.resolve();
    }

    /**
     * Mirror the user's "not a transaction" rules into native storage.
     *
     * The rules live in the database and the web pipeline reads them from
     * there, but the notification is posted by a service that runs with the
     * WebView dead and no network. Without a local copy, an alert the user has
     * already dismissed as noise goes on announcing itself as a capture every
     * time it arrives, and is only withdrawn when the app is next opened.
     *
     * Rules arrive as the JSON the web layer already holds — a list of
     * {pattern, pattern_type} — so neither side has to learn a second shape.
     */
    @PluginMethod
    public void setSkipRules(PluginCall call) {
        String rules = call.getString("rules");
        if (rules == null) {
            call.reject("Missing 'rules'");
            return;
        }
        NotificationListener.saveSkipRules(getContext(), rules);
        call.resolve();
    }

    /**
     * Mirror the charges the app is already expecting into native storage.
     *
     * A subscription is announced twice — once by the bank, once by Covault's
     * own recurring machinery, which has had it on the books for months. The
     * web pipeline knows to ignore the bank's copy, but this notification is
     * posted long before that pipeline runs, so without a local copy of the
     * user's recurring charges they are told about money already accounted for.
     *
     * Charges arrive as a JSON list of {vendor, amount}. A match here only
     * skips the notification: the alert is still queued and still handed to the
     * pipeline, so a wrong entry costs a notice, never a purchase.
     */
    @PluginMethod
    public void setRecurringCharges(PluginCall call) {
        String charges = call.getString("charges");
        if (charges == null) {
            call.reject("Missing 'charges'");
            return;
        }
        NotificationListener.saveRecurringCharges(getContext(), charges);
        call.resolve();
    }

    /**
     * Forget what this phone holds about the account that just signed out.
     *
     * The home-screen widget kept drawing the last account's spending after
     * sign-out, and after the account was deleted, because nothing told it
     * otherwise. Its snapshot, the optimistic deltas, and the merchant rules,
     * skip rules and recurring charges mirrored for the listener all describe
     * one household and go together. The widget is redrawn at once so it
     * shows its empty state rather than waiting for its next timer.
     *
     * The pending capture queue is deliberately left alone: anything in it
     * arrived after the last drain and is a purchase nobody has filed yet.
     */
    @PluginMethod
    public void clearAccountData(PluginCall call) {
        try {
            getContext().getSharedPreferences("covault_prefs", 0)
                .edit()
                .remove(WidgetDeltaStore.SNAPSHOT_KEY)
                .remove(WidgetDeltaStore.DELTAS_KEY)
                .remove(WidgetDeltaStore.RULES_KEY)
                .remove(WidgetDeltaStore.AUTO_FILED_NOTE_KEY)
                .remove(QuickFileReceiver.CHOICES_KEY)
                .remove(NotificationListener.CAPTURE_LOG_PREF)
                .remove(NotificationListener.SKIP_RULES_KEY)
                .remove(NotificationListener.RECURRING_CHARGES_KEY)
                .commit();
            CovaultWidgetProvider.clearFocus(getContext());
            CovaultWidgetProvider.updateAll(getContext());
        } catch (Exception e) {
            Log.w(TAG, "clearAccountData failed", e);
        }
        call.resolve();
    }

    /**
     * Turn tray suppression on or off.
     *
     * When on, the listener dismisses a bank's own notification once it has
     * durably captured it and posted a Covault notification in its place. See
     * NotificationListener.maybeHideBankNotification for the full gate list —
     * every condition must hold, so the failure mode is always "the bank's
     * notification stays", never "the purchase is lost".
     *
     * Stored in SharedPreferences rather than the web layer's storage because
     * the listener service runs with the WebView dead and has to be able to
     * read it. commit() rather than apply() so a caller that immediately reads
     * it back sees the new value.
     */
    @PluginMethod
    public void setHideBankNotifications(PluginCall call) {
        Boolean hidden = call.getBoolean("hidden");
        if (hidden == null) {
            call.reject("Missing 'hidden'");
            return;
        }
        getContext().getSharedPreferences("covault_prefs", 0)
            .edit()
            .putBoolean(NotificationListener.HIDE_BANK_NOTIFICATIONS_KEY, hidden)
            .commit();
        Log.i(TAG, "setHideBankNotifications: " + hidden);
        call.resolve();
    }

    @PluginMethod
    public void getHideBankNotifications(PluginCall call) {
        // Shared with the listener rather than re-reading the preference here,
        // so the switch can never show a different answer than the one the
        // capture path acts on. See NotificationListener for the default.
        boolean hidden = NotificationListener.isHideBankNotificationsEnabled(getContext());
        JSObject ret = new JSObject();
        ret.put("hidden", hidden);
        call.resolve(ret);
    }

    /**
     * Whether Covault's own capture notification can actually reach the shade.
     *
     * This is the precondition of tray suppression that has no visible symptom
     * of its own. Dismissing a bank alert requires Covault to have put its own
     * notification in the alert's place, so when Android is blocking us —
     * POST_NOTIFICATIONS never granted, or revoked by a reinstall, or the
     * "Captured transactions" channel set to None — every dismissal is skipped
     * while capture itself carries on working. The purchase still lands in
     * Review, the bank's alert still sits in the tray, and the toggle sits
     * there saying "on". Reporting it here is what lets the settings screen
     * say so instead.
     *
     * Creates the channel first: until it exists Android shows no switch for
     * it, so a user sent to fix this would find nothing to fix.
     */
    @PluginMethod
    public void getCaptureNotificationStatus(PluginCall call) {
        NotificationListener.ensureCaptureChannel(getContext());
        boolean canPost = NotificationListener.canPostCaptureNotifications(getContext());
        JSObject ret = new JSObject();
        ret.put("canPost", canPost);
        Log.i(TAG, "getCaptureNotificationStatus: canPost=" + canPost);
        call.resolve(ret);
    }

    /**
     * What happened to each of the last few bank alerts.
     *
     * Suppression has several ways to decline and every one looks the same
     * in the tray: the alert stays. Without this the only account of which gate
     * stopped it is logcat, which needs a computer and a cable — so a report of
     * "it still isn't hiding them" costs a release per guess. The settings
     * screen reads these and says which it was.
     */
    @PluginMethod
    public void getCaptureDiagnostics(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("entries", NotificationListener.readCaptureOutcomes(getContext()));
        call.resolve(ret);
    }

    /**
     * Open Android's notification settings for Covault.
     *
     * Where the user goes when the runtime permission prompt is no longer
     * offered — Android stops showing it after a denial, so the only remaining
     * route is the settings page.
     */
    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception e) {
            // Nothing to recover — the user can still reach the page by hand.
            Log.w(TAG, "Could not open notification settings", e);
        }
        call.resolve();
    }

    /**
     * Send the user to ANOTHER app's notification settings — their bank's.
     *
     * The one repair Covault can offer for a bank whose own notifications are
     * switched off. It cannot detect that state (Android exposes no per-package
     * read to an ordinary app, see lib/bankHeartbeat.ts), so the app infers it
     * from having heard nothing, and this is the button on that guess.
     *
     * A separate method rather than a parameter on openNotificationSettings
     * above, deliberately: an APK built before this existed would ignore an
     * unknown parameter and open COVAULT's notification page instead, which
     * looks like the app misunderstood. A missing method throws, and the JS
     * wrapper falls back to telling the user where to go by hand.
     *
     * Both intents address the Settings app, which can see every package, so
     * this needs no package-visibility declaration of its own.
     */
    @PluginMethod
    public void openAppNotificationSettings(PluginCall call) {
        showHint(call);
        String packageName = call.getString("packageName");
        if (packageName == null || packageName.trim().isEmpty()) {
            call.reject("packageName is required");
            return;
        }
        try {
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, packageName);
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.fromParts("package", packageName, null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception e) {
            // Some launchers and skins refuse the per-app page. Fall back to
            // the App info screen, which every build of Android has.
            Log.w(TAG, "Could not open notification settings for " + packageName, e);
            try {
                Intent info = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                info.setData(Uri.fromParts("package", packageName, null));
                info.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(info);
            } catch (Exception inner) {
                Log.w(TAG, "Could not open app info for " + packageName, inner);
            }
        }
        call.resolve();
    }

    /**
     * The parts of the alert the web side cannot work out from its text: when it
     * was posted, whether it came by email, and an email's sender and body.
     *
     * Without the last three every bank email was turned away, because an email
     * is only read once its sender is known to be a bank. The post time is left
     * out when it is unknown rather than filled in with the clock: it is what
     * tells a repeated alert from a second purchase.
     */
    private static void putAlertParts(JSObject event, JSONObject json) {
        long postTime = json.optLong("timestamp", 0L);
        if (postTime > 0L) event.put("timestamp", postTime);
        for (String part : new String[] { "channel", "title", "body" }) {
            if (json.has(part)) event.put(part, json.optString(part, ""));
        }
    }

    /** The two categories a capture's notification offered, if it offered any. */
    private static void putQuickFile(JSObject event, JSONObject json) {
        org.json.JSONArray names = json.optJSONArray("quick_file");
        if (names == null || names.length() < 2) return;
        JSArray out = new JSArray();
        for (int i = 0; i < names.length(); i++) out.put(names.optString(i, ""));
        event.put("quick_file", out);
    }

    /**
     * Categories chosen from capture notifications and not yet filed, as
     * {"<notification id>": {"category", "atMs"}}. See QuickFileReceiver.
     */
    @PluginMethod
    public void readQuickFileChoices(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("choices", QuickFileReceiver.read(getContext()));
        call.resolve(ret);
    }

    /**
     * Drop the choices the app has dealt with: {"<id>": atMs}, the atMs it
     * read, so a newer tap on the same notification is kept.
     */
    @PluginMethod
    public void forgetQuickFileChoices(PluginCall call) {
        try {
            QuickFileReceiver.forget(getContext(), new JSONObject(call.getString("handled", "{}")));
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not forget quick-file choices", e);
        }
    }

    /**
     * Take the destination of a tapped notification, if there is one, and
     * clear it. MainActivity parks it; the web layer drains it on launch and
     * on resume.
     *
     * Take-and-clear rather than a plain read so a route is acted on exactly
     * once — otherwise every subsequent launch would bounce the user to the
     * same page.
     */
    @PluginMethod
    public void consumePendingRoute(PluginCall call) {
        JSObject ret = new JSObject();
        String route = null;
        try {
            android.content.SharedPreferences prefs =
                getContext().getSharedPreferences("covault_prefs", 0);
            route = prefs.getString(NotificationListener.PENDING_ROUTE_KEY, null);
            if (route != null) {
                prefs.edit().remove(NotificationListener.PENDING_ROUTE_KEY).commit();
                Log.i(TAG, "consumePendingRoute: " + route);
            }
        } catch (Exception e) {
            Log.w(TAG, "consumePendingRoute failed", e);
        }
        ret.put("route", route == null ? "" : route);
        call.resolve(ret);
    }

    /**
     * Hand the home-screen widget a fresh snapshot and redraw it.
     *
     * The widget has no Supabase session — auth lives in the WebView — so this
     * is the only way it gets authoritative data. Writing a snapshot also drops
     * every optimistic delta the notification listener recorded before it, so
     * any capture the JS pipeline went on to reject or dedup stops being
     * counted. See WidgetDeltaStore.
     *
     * `rules` is the user's vendor->category overrides, mirrored so the listener
     * can categorise a capture natively while the app is closed.
     */
    @PluginMethod
    public void updateWidget(PluginCall call) {
        String snapshot = call.getString("snapshot");
        if (snapshot == null) {
            call.reject("Missing 'snapshot'");
            return;
        }
        try {
            WidgetDeltaStore.writeSnapshot(
                getContext(),
                snapshot,
                call.getString("rules"),
                Boolean.TRUE.equals(call.getBoolean("autoFile", false)));
            CovaultWidgetProvider.updateAll(getContext());
        } catch (Exception e) {
            Log.w(TAG, "updateWidget failed", e);
        }
        call.resolve();
    }

    /**
     * The app filed a capture without review. Tells the widget, which may have
     * guessed it would wait in Review; see WidgetDeltaStore.markAutoFiled.
     */
    @PluginMethod
    public void markWidgetAutoFiled(PluginCall call) {
        try {
            Long atMs = call.getLong("atMs");
            if (atMs != null && WidgetDeltaStore.markAutoFiled(
                    getContext(), atMs, Boolean.TRUE.equals(call.getBoolean("announce", false)))) {
                CovaultWidgetProvider.updateAll(getContext());
            }
        } catch (Exception e) {
            Log.w(TAG, "markWidgetAutoFiled failed", e);
        }
        call.resolve();
    }

    /**
     * Whether Android is allowed to put Covault to sleep.
     *
     * The listener runs with the app closed, which is the whole point of it —
     * and on a phone that has decided Covault is a battery drain, "closed"
     * quietly becomes "stopped". Aggressive OEM power management is the most
     * common reason capture works for two days and then silently does nothing,
     * and it produces no error, no notification, and nothing in the app to see:
     * purchases simply stop arriving.
     *
     * Unlike the restricted-settings unlock, this one CAN be read back, so the
     * step that asks for it can be ticked off honestly rather than assumed.
     *
     * `canRequestDirectly` reports whether this build holds
     * REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, which is what decides between the
     * one-tap dialog and the device-wide list — and therefore which sentence
     * the app shows on the way out. The permission is checked rather than
     * assumed because it is the kind of line that gets removed from a manifest
     * for a store submission, and the failure would otherwise be a dialog that
     * never appears.
     *
     * `manufacturer` is passed back so the app can add the one extra place
     * this particular skin hides its own kill switch. Covault does not try to
     * open those screens: their intents are undocumented, vary by version, and
     * throw when they are missing.
     */
    @PluginMethod
    public void getBatteryOptimizationInfo(PluginCall call) {
        boolean exempt = false;
        boolean canRequestDirectly = false;

        try {
            PowerManager power = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
            if (power != null) {
                exempt = power.isIgnoringBatteryOptimizations(getContext().getPackageName());
            }
        } catch (Exception e) {
            Log.w(TAG, "getBatteryOptimizationInfo: could not read the exemption", e);
        }

        try {
            canRequestDirectly = getContext().checkSelfPermission(
                android.Manifest.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            ) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            Log.w(TAG, "getBatteryOptimizationInfo: could not read the permission", e);
        }

        JSObject ret = new JSObject();
        ret.put("exempt", exempt);
        ret.put("canRequestDirectly", canRequestDirectly);
        ret.put("manufacturer", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
        Log.i(TAG, "getBatteryOptimizationInfo: exempt=" + exempt
            + " canRequestDirectly=" + canRequestDirectly);
        call.resolve(ret);
    }

    /**
     * Ask Android to stop putting Covault to sleep.
     *
     * Three routes, best first, each falling through to the next so a skin that
     * is missing one still leaves the user somewhere they can finish the job.
     *
     *   1. The system dialog: one tap on "Allow" and it is done. Only offered
     *      where the permission is actually held — without it the action is
     *      ignored, and an ignored intent looks exactly like a broken button.
     *   2. The device-wide list, with the same extras used elsewhere in this
     *      file to scroll to Covault's row and flash it. Honoured by some
     *      builds only, which is why the hint still names what to look for.
     *   3. App info, which every phone has, where battery sits one tap in.
     *
     * The hint is posted before any of them, for the reason showHint explains:
     * queued afterwards it races the transition to Settings and can land
     * behind it.
     */
    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        showHint(call);
        String pkg = getContext().getPackageName();

        boolean canRequestDirectly = false;
        try {
            canRequestDirectly = getContext().checkSelfPermission(
                android.Manifest.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS
            ) == PackageManager.PERMISSION_GRANTED;
        } catch (Exception e) {
            Log.w(TAG, "requestBatteryExemption: could not read the permission", e);
        }

        if (canRequestDirectly) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + pkg));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
                call.resolve();
                return;
            } catch (Exception e) {
                Log.w(TAG, "requestBatteryExemption: the direct dialog was unavailable", e);
            }
        }

        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
            intent.putExtra(SETTINGS_FRAGMENT_ARG_KEY, pkg);
            Bundle args = new Bundle();
            args.putString(SETTINGS_FRAGMENT_ARG_KEY, pkg);
            intent.putExtra(SETTINGS_SHOW_FRAGMENT_ARGS, args);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
            return;
        } catch (Exception e) {
            Log.w(TAG, "requestBatteryExemption: could not open the battery list", e);
        }

        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", pkg, null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception e) {
            Log.w(TAG, "requestBatteryExemption: could not open app info either", e);
        }
        call.resolve();
    }

    @PluginMethod
    public void scanActiveNotifications(PluginCall call) {
        // Re-run auto-detection so newly installed banking apps are picked up
        // before scanning active notifications.
        autoDetectBankingApps();

        NotificationListener listener = NotificationListener.getInstance();
        if (listener != null) {
            listener.scanActiveNotifications();
            Log.i(TAG, "scanActiveNotifications: triggered scan of active notifications");
        } else {
            Log.w(TAG, "scanActiveNotifications: NotificationListener service is not running");
        }
        call.resolve();
    }
}
