package com.covault.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONObject;

/**
 * A category button on a capture notification was tapped.
 *
 * The purchase may not be in the database yet — with the app closed it is
 * still waiting in the native queue — so the tap cannot file anything itself.
 * It is written down here, keyed by the notification's id, which the capture
 * also carries (`capture_notification_id`, and the marker the app writes into
 * the saved row). The app reads these choices when it next runs, finds the row
 * by that id, and files it; see app/lib/capture/notificationQuickFile.ts.
 *
 * The write uses commit(), for the same reason the capture queue does: the
 * notification is changed to say "Filed as Groceries" on the strength of it,
 * so it has to mean "on disk", not "will be".
 *
 * Undo replaces the choice with an "undo" entry rather than deleting it. If
 * the app has not filed the purchase yet, the two come to the same thing; if
 * it already has, the entry is what tells it to put the purchase back in
 * Review.
 */
public class QuickFileReceiver extends BroadcastReceiver {

    private static final String TAG = "CovaultQuickFile";

    static final String ACTION_FILE = "com.covault.app.QUICK_FILE";
    static final String ACTION_UNDO = "com.covault.app.QUICK_FILE_UNDO";
    /** Sent to a running app so it files at once rather than on next launch. */
    static final String ACTION_CHOSEN = "com.covault.app.QUICK_FILE_CHOSEN";

    static final String EXTRA_ID = "id";
    static final String EXTRA_CATEGORY = "category";
    static final String EXTRA_CHOICES = "choices";
    static final String EXTRA_AMOUNT = "amount";
    static final String EXTRA_VENDOR = "vendor";

    static final String CHOICES_KEY = "quick_file_choices";
    /** Marks an undo in place of a category name. */
    static final String UNDO = "__undo__";

    /** Every read-modify-write of CHOICES_KEY holds this. */
    static final Object LOCK = new Object();

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        boolean undo = ACTION_UNDO.equals(action);
        if (!undo && !ACTION_FILE.equals(action)) return;

        int id = intent.getIntExtra(EXTRA_ID, 0);
        String category = intent.getStringExtra(EXTRA_CATEGORY);
        String[] choices = intent.getStringArrayExtra(EXTRA_CHOICES);
        String vendor = intent.getStringExtra(EXTRA_VENDOR);
        Double amount = intent.hasExtra(EXTRA_AMOUNT)
            ? Double.valueOf(intent.getDoubleExtra(EXTRA_AMOUNT, 0))
            : null;
        if (id == 0 || (!undo && (category == null || category.isEmpty()))) return;

        if (!record(context, id, undo ? UNDO : category)) {
            // Not written, so nothing changes on screen: the buttons stay, and
            // the purchase still waits in Review as it would have anyway.
            Log.w(TAG, "Could not record the choice for " + id);
            return;
        }

        try {
            NotificationManager nm =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && NotificationListener.canPostCaptureNotifications(context)) {
                NotificationListener.ensureCaptureChannel(context);
                if (undo) {
                    // Back to the notification as it was, buttons and all, so
                    // a mis-tap can be answered again from the same place.
                    nm.notify(id, NotificationListener
                        .buildCaptureNotification(context, id, amount, vendor, choices)
                        .setSilent(true)
                        .build());
                } else {
                    nm.notify(id, filedNotification(context, id, amount, vendor, category, choices));
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not update the notification for " + id, e);
        }

        // A running app files it now. A closed one finds it on next launch.
        Intent chosen = new Intent(ACTION_CHOSEN);
        chosen.setPackage(context.getPackageName());
        context.sendBroadcast(chosen);
    }

    private static boolean record(Context context, int id, String value) {
        synchronized (LOCK) {
            try {
                SharedPreferences prefs = context.getSharedPreferences("covault_prefs", 0);
                JSONObject all;
                try {
                    all = new JSONObject(prefs.getString(CHOICES_KEY, "{}"));
                } catch (Exception e) {
                    all = new JSONObject();
                }
                JSONObject entry = new JSONObject();
                entry.put("category", value);
                entry.put("atMs", System.currentTimeMillis());
                all.put(String.valueOf(id), entry);
                return prefs.edit().putString(CHOICES_KEY, all.toString()).commit();
            } catch (Exception e) {
                return false;
            }
        }
    }

    /** Start of the line on a notice for a purchase filed from its button. */
    static final String FILED_PREFIX = "Filed as ";

    private static android.app.Notification filedNotification(
            Context context, int id, Double amount, String vendor, String category, String[] choices) {
        String merchant = vendor == null || vendor.isEmpty() ? "a purchase" : vendor;
        String title = amount != null
            ? String.format(java.util.Locale.US, "$%.2f at %s", amount, merchant)
            : merchant;

        Intent undo = new Intent(context, QuickFileReceiver.class)
            .setAction(ACTION_UNDO)
            .setData(android.net.Uri.parse("covault://quick-file/" + id + "/undo"))
            .putExtra(EXTRA_ID, id)
            .putExtra(EXTRA_CHOICES, choices)
            .putExtra(EXTRA_VENDOR, vendor == null ? "" : vendor);
        if (amount != null) undo.putExtra(EXTRA_AMOUNT, amount.doubleValue());
        android.app.PendingIntent undoIntent = android.app.PendingIntent.getBroadcast(
            context, 0, undo,
            android.app.PendingIntent.FLAG_UPDATE_CURRENT | android.app.PendingIntent.FLAG_IMMUTABLE);

        int smallIcon = context.getResources().getIdentifier("ic_stat_dollar", "drawable", context.getPackageName());
        if (smallIcon == 0) smallIcon = android.R.drawable.ic_menu_info_details;

        androidx.core.app.NotificationCompat.Builder b =
            new androidx.core.app.NotificationCompat.Builder(context, "covault_captures")
                .setSmallIcon(smallIcon)
                .setContentTitle(title)
                .setContentText(FILED_PREFIX + category)
                .setAutoCancel(true)
                // The tap was the user's own; confirming it needs no sound.
                .setSilent(true)
                .setPriority(androidx.core.app.NotificationCompat.PRIORITY_LOW)
                .addAction(new androidx.core.app.NotificationCompat.Action.Builder(0, "Undo", undoIntent)
                    .setAuthenticationRequired(true)
                    .build());
        android.app.PendingIntent home = NotificationListener.openApp(context, null, NotificationListener.OPEN_HOME_REQUEST);
        if (home != null) b.setContentIntent(home);
        return b.build();
    }

    /**
     * Every recorded choice, as {"<id>": {"category", "atMs"}}. Read by the
     * app through CovaultNotificationPlugin.readQuickFileChoices.
     */
    static String read(Context context) {
        synchronized (LOCK) {
            return context.getSharedPreferences("covault_prefs", 0).getString(CHOICES_KEY, "{}");
        }
    }

    /**
     * Drop choices the app has dealt with. Only an entry still holding the
     * value the app read is dropped, so a second tap that landed while the
     * app was filing the first is kept for the next pass.
     */
    static void forget(Context context, JSONObject handled) {
        synchronized (LOCK) {
            try {
                SharedPreferences prefs = context.getSharedPreferences("covault_prefs", 0);
                JSONObject all = new JSONObject(prefs.getString(CHOICES_KEY, "{}"));
                java.util.Iterator<String> keys = handled.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    JSONObject current = all.optJSONObject(key);
                    if (current == null) continue;
                    if (current.optLong("atMs", -1) == handled.optLong(key, -2)) all.remove(key);
                }
                prefs.edit().putString(CHOICES_KEY, all.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "Could not forget handled choices", e);
            }
        }
    }
}
