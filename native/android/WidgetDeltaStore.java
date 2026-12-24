package com.covault.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.Locale;

/**
 * Keeps the widget current between app launches.
 *
 * The widget has no Supabase session, so the app writes it an authoritative
 * snapshot whenever it loads data. On its own that means the widget only
 * refreshes when the app is opened. This class closes most of that gap: the
 * notification listener already runs natively with the app closed and already
 * knows the amount of a captured purchase, so it appends an optimistic delta
 * here and the widget redraws immediately.
 *
 * Two things make that safe:
 *
 *   1. The snapshot always wins. Only deltas captured *after* the snapshot's
 *      timestamp, and *within* the month the snapshot describes, are applied
 *      (see mergeInto). When the app next writes a snapshot it prunes
 *      everything older. So an optimistic guess the JS pipeline later rejects
 *      as not-a-transaction, dedups away, or files under a different category
 *      simply disappears on the next app open. The widget can be briefly high;
 *      it cannot be permanently wrong.
 *
 *   2. Nothing here is allowed to affect capture. NotificationListener calls
 *      recordDelta strictly after its persist -> notify -> dismiss sequence has
 *      completed, inside a catch-all. A widget that misses a redraw is
 *      cosmetic; a capture pipeline that misses a purchase is not.
 *
 * The category matcher below is deliberately the short version of
 * lib/hooks/useVendorMatcher.ts. Being a third copy of those rules is a real
 * cost, accepted only because the blast radius is one arc drawn in the wrong
 * colour for a few hours.
 */
final class WidgetDeltaStore {

    private WidgetDeltaStore() {}

    private static final String PREFS = "covault_prefs";
    static final String SNAPSHOT_KEY = "widget_snapshot";
    static final String DELTAS_KEY = "widget_deltas";
    static final String RULES_KEY = "widget_rules";

    /** Enough for a very heavy month between app launches. */
    private static final int MAX_DELTAS = 100;

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, 0);
    }

    // ── Snapshot ──────────────────────────────────────────────────────────

    static void writeSnapshot(Context context, String snapshotJson, String rulesJson, boolean autoFile) {
        SharedPreferences.Editor editor = prefs(context).edit();
        editor.putString(SNAPSHOT_KEY, snapshotJson);
        if (rulesJson != null) editor.putString(RULES_KEY, rulesJson);
        // Mirrored so willAwaitReview can tell whether a capture made with the
        // app closed will be auto-filed or will wait in Review.
        editor.putBoolean("auto_accept_known_vendors", autoFile);
        // A fresh snapshot supersedes every optimistic delta before it. Dropping
        // them here rather than filtering at render time keeps the store from
        // growing without bound on a device the app is rarely opened on.
        editor.remove(DELTAS_KEY);
        // And it supersedes any category the user had opened on the donut. See
        // CovaultWidgetProvider.clearFocus for why that cannot simply stay.
        CovaultWidgetProvider.clearFocus(context);
        editor.commit();
    }

    static JSONObject readSnapshot(Context context) {
        String raw = prefs(context).getString(SNAPSHOT_KEY, null);
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    // ── Deltas ────────────────────────────────────────────────────────────

    /**
     * Record a captured purchase. Returns false if nothing was stored, so the
     * caller can skip a pointless widget redraw.
     */
    static boolean recordDelta(Context context, double amount, String vendor, long atMs) {
        if (amount <= 0) return false;
        // No snapshot means the app has never written one — there is nothing to
        // add to, and inventing a baseline would show numbers that came from
        // nowhere.
        if (prefs(context).getString(SNAPSHOT_KEY, null) == null) return false;
        try {
            JSONArray deltas = readDeltas(context);
            JSONObject entry = new JSONObject();
            entry.put("amount", amount);
            entry.put("category", categoryFor(context, vendor));
            entry.put("atMs", atMs);
            // Whether this will show up in Review, for the widget's badge.
            boolean pending = willAwaitReview(context, vendor);
            entry.put("pending", pending);
            deltas.put(entry);

            while (deltas.length() > MAX_DELTAS) deltas.remove(0);

            SharedPreferences.Editor editor = prefs(context).edit();
            editor.putString(DELTAS_KEY, deltas.toString());
            if (!pending) addToAutoFiledNote(editor, context, atMs);
            editor.commit();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    // ── The "N auto-filed" note ───────────────────────────────────────────
    //
    // A purchase that files itself never reaches Review, so nothing on the
    // widget said it had happened. The note says so once and then goes: it is
    // news, not a to-do, and the only thing the widget keeps showing is what
    // still waits in Review.
    //
    // Kept apart from the deltas on purpose. A snapshot wipes the deltas, and
    // the app writes one whenever it loads data — including in the background
    // moments after the capture — which would take the note down before
    // anybody had looked at the home screen. The note ends only when someone
    // has plausibly seen it: a few seconds after the next unlock
    // (NotificationListener.onUserPresent), or when Covault itself is opened,
    // which shows its own "while you were gone" summary instead.
    //
    // It starts from what THIS store guessed would file itself
    // (willAwaitReview), the deliberately simpler copy of the app's rules. When
    // the app's own pipeline then files a capture this copy expected to wait,
    // it says so through markAutoFiled, which moves that one capture from "to
    // review" to the note. With the app fully closed nothing can correct the
    // guess, so such a capture still shows as "to review" until the app runs.

    static final String AUTO_FILED_NOTE_KEY = "widget_autofiled_note";

    private static void addToAutoFiledNote(SharedPreferences.Editor editor, Context context, long atMs) {
        try {
            JSONObject note = readAutoFiledNote(context);
            JSONObject next = new JSONObject();
            next.put("count", note.optInt("count", 0) + 1);
            next.put("lastAtMs", Math.max(atMs, note.optLong("lastAtMs", 0)));
            editor.putString(AUTO_FILED_NOTE_KEY, next.toString());
        } catch (Exception e) {
            // A missing note costs nothing but the note.
        }
    }

    /**
     * The app's pipeline filed the capture posted at `atMs` without review.
     * If this store had guessed it would wait, its delta stops counting
     * towards "to review" and, when `announce` is set, it joins the note
     * instead. A delta this store already counted as auto-filed is left alone,
     * so nothing is counted twice, and so is one a snapshot has already
     * replaced. Returns whether anything changed, so the caller can skip a
     * pointless redraw.
     *
     * `announce` is false while Covault is on screen: the person is looking at
     * the app, and the note would only tell them later what they saw.
     */
    static boolean markAutoFiled(Context context, long atMs, boolean announce) {
        try {
            JSONArray deltas = readDeltas(context);
            for (int i = 0; i < deltas.length(); i++) {
                JSONObject d = deltas.optJSONObject(i);
                if (d == null || d.optLong("atMs", -1) != atMs) continue;
                if (!d.optBoolean("pending", true)) return false;
                d.put("pending", false);
                SharedPreferences.Editor editor = prefs(context).edit();
                editor.putString(DELTAS_KEY, deltas.toString());
                if (announce) addToAutoFiledNote(editor, context, atMs);
                editor.commit();
                return true;
            }
        } catch (Exception e) {
            // The widget then shows "to review" until the next snapshot.
        }
        return false;
    }

    private static JSONObject readAutoFiledNote(Context context) {
        try {
            return new JSONObject(prefs(context).getString(AUTO_FILED_NOTE_KEY, "{}"));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    static int autoFiledNoteCount(Context context) {
        return Math.max(0, readAutoFiledNote(context).optInt("count", 0));
    }

    /**
     * End the note if nothing has been added to it since `seenAtMs`. A
     * purchase that filed itself after the moment it was seen starts the
     * count again rather than vanishing with the older ones. Returns whether
     * anything changed, so the caller can skip a pointless redraw.
     */
    static boolean clearAutoFiledNote(Context context, long seenAtMs) {
        JSONObject note = readAutoFiledNote(context);
        if (note.optInt("count", 0) <= 0) return false;
        if (note.optLong("lastAtMs", 0) > seenAtMs) return false;
        prefs(context).edit().remove(AUTO_FILED_NOTE_KEY).commit();
        return true;
    }

    /** A copy of `snapshot` carrying the note, for the renderer. */
    static JSONObject withAutoFiledNote(Context context, JSONObject snapshot) {
        if (snapshot == null) return null;
        int count = autoFiledNoteCount(context);
        if (count <= 0) return snapshot;
        try {
            JSONObject copy = new JSONObject(snapshot.toString());
            copy.put("autoFiledNote", count);
            return copy;
        } catch (Exception e) {
            return snapshot;
        }
    }

    private static JSONArray readDeltas(Context context) {
        try {
            return new JSONArray(prefs(context).getString(DELTAS_KEY, "[]"));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    /**
     * Fold applicable deltas into a copy of the snapshot for rendering.
     *
     * Mirrors mergeWidgetDeltas in lib/widgetSnapshot.ts, whose tests are the
     * specification for both.
     */
    static JSONObject mergeInto(Context context, JSONObject snapshot) {
        return mergeInto(context, snapshot, -1);
    }

    /**
     * The same, as the figures stood before the most recent capture — which is
     * what the widget counts up FROM when one lands. Deltas are appended, so
     * the newest is the last of them.
     */
    static JSONObject mergeIntoExcludingLatest(Context context, JSONObject snapshot) {
        return mergeInto(context, snapshot, readDeltas(context).length() - 1);
    }

    private static JSONObject mergeInto(Context context, JSONObject snapshot, int skipIndex) {
        if (snapshot == null) return null;
        JSONArray deltas = readDeltas(context);
        if (deltas.length() == 0) return snapshot;

        long snapshotAt = snapshot.optLong("updatedAtMs", 0);
        String monthKey = snapshot.optString("monthKey", "");

        try {
            JSONArray slices = snapshot.optJSONArray("slices");
            if (slices == null) slices = new JSONArray();

            double totalSpent = snapshot.optDouble("totalSpent", 0);
            double added = 0;
            int pendingAdded = 0;

            for (int i = 0; i < deltas.length(); i++) {
                if (i == skipIndex) continue;
                JSONObject d = deltas.optJSONObject(i);
                if (d == null) continue;
                long atMs = d.optLong("atMs", 0);
                if (atMs <= snapshotAt) continue;

                double amount = d.optDouble("amount", 0);
                if (amount <= 0) continue;

                // Review is not a monthly list, so the badge counts a capture
                // from any month: one from the 30th still waits there on the
                // 1st. Absent means the delta predates this field — count it,
                // since the badge errs high rather than low.
                if (d.optBoolean("pending", true)) pendingAdded++;

                // The money, though, belongs to the month it was spent in.
                if (!monthKey.equals(monthKeyOf(atMs))) continue;
                String category = d.optString("category", "Other");

                added += amount;
                slices = addToSlice(slices, category, amount);
            }

            if (added == 0 && pendingAdded == 0) return snapshot;

            JSONObject merged = new JSONObject(snapshot.toString());
            merged.put("totalSpent", totalSpent + added);
            merged.put("remaining", snapshot.optDouble("remaining", 0) - added);
            merged.put("slices", sortDescending(slices));
            merged.put("pendingReview", snapshot.optInt("pendingReview", 0) + pendingAdded);
            return merged;
        } catch (Exception e) {
            // Rendering the un-merged snapshot is strictly better than failing.
            return snapshot;
        }
    }

    private static JSONArray addToSlice(JSONArray slices, String category, double amount) throws Exception {
        for (int i = 0; i < slices.length(); i++) {
            JSONObject s = slices.optJSONObject(i);
            if (s != null && category.equalsIgnoreCase(s.optString("name", ""))) {
                s.put("amount", s.optDouble("amount", 0) + amount);
                return slices;
            }
        }
        JSONObject fresh = new JSONObject();
        fresh.put("name", category);
        fresh.put("amount", amount);
        fresh.put("color", String.format(Locale.US, "#%06X",
            0xFFFFFF & WidgetRenderer.colorForCategory(category)));
        slices.put(fresh);
        return slices;
    }

    /** Largest first — the renderer drops icons from the tail. */
    private static JSONArray sortDescending(JSONArray slices) {
        java.util.List<JSONObject> list = new java.util.ArrayList<>();
        for (int i = 0; i < slices.length(); i++) {
            JSONObject o = slices.optJSONObject(i);
            if (o != null) list.add(o);
        }
        java.util.Collections.sort(list, (a, b) ->
            Double.compare(b.optDouble("amount", 0), a.optDouble("amount", 0)));
        return new JSONArray(list);
    }

    /**
     * Carry a snapshot into the month it is now, for a widget the app has not
     * written to since the month changed. Mirrors rollWidgetSnapshotToMonth in
     * app/lib/native/widgetSnapshot.ts, whose tests are the specification.
     *
     * Spending, slices and the per-category lists start empty and the balance
     * starts from the income. Everything else — the theme, the review count,
     * and above all `updatedAtMs` — is kept, so the captures since the app
     * last wrote are still merged on top. Call this BEFORE mergeInto: merged
     * the other way round, the new month's captures were filtered out against
     * the old month's key and the widget sat at nothing until the app opened.
     */
    static JSONObject rollToMonth(JSONObject snapshot, String monthKey, String monthLabel) {
        if (snapshot == null) return null;
        if (monthKey.equals(snapshot.optString("monthKey", ""))) return snapshot;
        try {
            JSONObject rolled = new JSONObject(snapshot.toString());
            rolled.put("monthKey", monthKey);
            rolled.put("monthLabel", monthLabel);
            rolled.put("totalSpent", 0);
            rolled.put("remaining", snapshot.optDouble("income", 0));
            rolled.put("slices", new JSONArray());
            rolled.put("recent", new JSONObject());
            return rolled;
        } catch (Exception e) {
            return null;
        }
    }

    /** Local-time "YYYY-MM", matching getLocalMonthKey in lib/dateUtils.ts. */
    static String monthKeyOf(long atMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(atMs);
        return String.format(Locale.US, "%04d-%02d",
            cal.get(Calendar.YEAR), cal.get(Calendar.MONTH) + 1);
    }

    // ── Category matching ─────────────────────────────────────────────────

    /**
     * Resolve a vendor to a category using the rules the app mirrored here.
     *
     * Short version of useVendorMatcher: normalise, then exact / prefix /
     * contains. Anything unresolved lands in "Other", which is also what the
     * app's own pipeline does.
     */
    static String categoryFor(Context context, String vendor) {
        return matchFor(context, vendor).category;
    }

    /** A resolved rule: which category, and how completely it explains the name. */
    static final class Match {
        final String category;
        final double confidence;
        Match(String category, double confidence) {
            this.category = category;
            this.confidence = confidence;
        }
    }

    /**
     * Auto-file threshold, mirroring AUTO_ACCEPT_MIN_CONFIDENCE in
     * lib/vendorMatchConfidence.ts. widgetAutoFileThreshold.test.ts fails the
     * build if the two drift apart.
     */
    // AUTO_FILE_THRESHOLD_BEGIN
    static final double AUTO_FILE_THRESHOLD = 0.9;
    // AUTO_FILE_THRESHOLD_END

    static Match matchFor(Context context, String vendor) {
        String asSent = normalize(vendor);
        String key = normalize(withoutStoreNumber(vendor));
        if (key.isEmpty()) return new Match("Other", 0);
        try {
            JSONArray rules = new JSONArray(prefs(context).getString(RULES_KEY, "[]"));
            Match contains = null;
            Match prefix = null;
            for (int i = 0; i < rules.length(); i++) {
                JSONObject r = rules.optJSONObject(i);
                if (r == null) continue;
                String matchKey = normalize(r.optString("matchKey", ""));
                String category = r.optString("category", "");
                if (matchKey.isEmpty() || category.isEmpty()) continue;

                // Exact wins outright, at full confidence.
                if (key.equals(matchKey) || asSent.equals(matchKey)) return new Match(category, 1);

                // Coverage score, same formula as scoreVendorMatch in
                // lib/vendorMatchConfidence.ts: how much of the incoming name
                // the rule accounts for. A short rule against a long vendor
                // scores low, which is what keeps "tim" from confidently
                // claiming "TIM HORTONS DOWNTOWN".
                double score = (double) matchKey.length() / (double) key.length();

                String type = r.optString("matchType", "");
                if ("prefix".equals(type) && key.startsWith(matchKey) && prefix == null) {
                    prefix = new Match(category, score);
                } else if (key.contains(matchKey) && contains == null) {
                    contains = new Match(category, score);
                }
            }
            if (prefix != null) return prefix;
            if (contains != null) return contains;
        } catch (Exception e) {
            // fall through
        }
        return new Match("Other", 0);
    }

    /**
     * Will this capture land in the Review queue?
     *
     * False only when auto-file is on AND a rule matches confidently enough to
     * take it. Everything else — auto-file off, weak match, unreadable
     * preferences — counts as pending, because the widget's badge exists to
     * catch a mis-dismissed notification and is useless if it under-reports.
     *
     * The opposite error matters too: if this said "pending" for a capture
     * auto-file then swallowed, the badge would show a phantom item after every
     * matched purchase until the app was next opened, and the user would learn
     * to ignore it.
     */
    static boolean willAwaitReview(Context context, String vendor) {
        try {
            boolean autoFile = prefs(context).getBoolean("auto_accept_known_vendors", false);
            if (!autoFile) return true;
            Match match = matchFor(context, vendor);
            if ("Other".equals(match.category)) return true;
            return match.confidence < AUTO_FILE_THRESHOLD;
        } catch (Exception e) {
            return true;
        }
    }

    /**
     * The two categories to offer as buttons on this capture's notification,
     * or null for no buttons.
     *
     * The app works the pair out (quickFileChoicesByShop in
     * app/components/review/quickFileChoices.ts: a shop filed under two or
     * more real categories, switched-off categories left out, most-used
     * first) and sends it along with each of that shop's rules. This only has
     * to find the shop, and it is stricter about that than matchFor: an exact
     * match, or a prefix rule the name starts with. A "contains" match is a
     * guess about which shop this is, and a button that files money on a
     * guess is worse than no button — the purchase still waits in Review.
     */
    static String[] quickFileFor(Context context, String vendor) {
        String asSent = normalize(vendor);
        String key = normalize(withoutStoreNumber(vendor));
        if (key.isEmpty()) return null;
        try {
            JSONArray rules = new JSONArray(prefs(context).getString(RULES_KEY, "[]"));
            String[] prefixMatch = null;
            for (int i = 0; i < rules.length(); i++) {
                JSONObject r = rules.optJSONObject(i);
                if (r == null) continue;
                String matchKey = normalize(r.optString("matchKey", ""));
                if (matchKey.isEmpty()) continue;
                boolean exact = key.equals(matchKey) || asSent.equals(matchKey);
                boolean prefix = "prefix".equals(r.optString("matchType", "")) && key.startsWith(matchKey);
                if (!exact && !prefix) continue;
                String[] pair = pairOf(r.optJSONArray("quickFile"));
                if (exact) return pair;
                if (prefixMatch == null) prefixMatch = pair;
            }
            return prefixMatch;
        } catch (Exception e) {
            return null;
        }
    }

    private static String[] pairOf(JSONArray names) {
        if (names == null || names.length() < 2) return null;
        String first = names.optString(0, "").trim();
        String second = names.optString(1, "").trim();
        if (first.isEmpty() || second.isEmpty() || first.equalsIgnoreCase(second)) return null;
        return new String[] { first, second };
    }

    /**
     * The same key the app saves its rules under: toMatchKey in
     * app/lib/vendors/vendorMatchConfidence.ts, letters and digits only. This
     * once took out spaces alone, so no rule for Wendy's, A&W or 7-Eleven ever
     * matched here and each of them was announced as waiting for Review.
     * widgetMatchesSavedRules.test.ts holds the two together.
     */
    // RULE_KEY_BEGIN
    private static String normalize(String s) {
        if (s == null) return "";
        return s.toLowerCase(Locale.US).replaceAll("[^a-z0-9]", "");
    }

    /** The bank's name for a shop without its store number, which the app takes off before a rule is saved. */
    private static String withoutStoreNumber(String vendor) {
        if (vendor == null) return "";
        String shop = vendor.replaceAll("\\s*#\\s*\\d+", " ").replaceAll("\\s+\\d{2,}\\s*$", "");
        return normalize(shop).isEmpty() ? vendor : shop;
    }
    // RULE_KEY_END
}
