package com.covault.app;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PorterDuff;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Draws the widget.
 *
 * Pure rendering: it takes a snapshot and produces a Bitmap, and knows nothing
 * about AppWidgetManager, SharedPreferences or broadcasts. That keeps the part
 * with all the geometry in it reasonable to follow on its own.
 *
 * This is a second implementation of a chart that also exists in React
 * (components/dashboard_components/BudgetFlowChart.tsx draws the in-app one with
 * d3). A widget is RemoteViews — no WebView, no JavaScript — so sharing the
 * drawing code is not possible. What *can* be kept in step is the palette, and
 * lib/__tests__/widgetPalette.test.ts parses CATEGORY_COLORS below and fails the
 * build if it drifts from lib/budgetColors.ts.
 */
final class WidgetRenderer {

    private WidgetRenderer() {}

    // ── Palette ───────────────────────────────────────────────────────────
    // Mirrors BUDGET_CATEGORY_COLORS in lib/budgetColors.ts. Do not edit one
    // without the other; widgetPalette.test.ts enforces it.
    // CATEGORY_COLORS_BEGIN
    static final String[][] CATEGORY_COLORS = {
        { "Housing",   "#5b9e97" },
        { "Groceries", "#6b9e6e" },
        { "Transport", "#6e8ec4" },
        { "Utilities", "#c49a4a" },
        { "Leisure",   "#9a7bbf" },
        { "Services",  "#5ea0ad" },
        { "Shopping",  "#c0757f" },
        { "Personal",  "#b478ad" },
        { "Travel",    "#4a7f96" },
        { "Other",     "#8a95a3" },
    };
    // CATEGORY_COLORS_END

    /** Theme colours, matching the app's card surfaces and slate text ramp. */
    private static final class Palette {
        final int surface, primary, secondary, track, danger, balance;
        Palette(int surface, int primary, int secondary, int track, int danger, int balance) {
            this.surface = surface;
            this.primary = primary;
            this.secondary = secondary;
            this.track = track;
            this.danger = danger;
            // What the app paints the remaining balance. See DashboardBalanceSection.
            this.balance = balance;
        }
    }

    private static final Palette LIGHT = new Palette(
        Color.parseColor("#FFFFFF"),   // card surface
        Color.parseColor("#475569"),   // slate-600
        Color.parseColor("#94A3B8"),   // slate-400
        // slate-200, not slate-100. The track is the whole of an empty month,
        // and against a white card slate-100 is very nearly invisible.
        Color.parseColor("#E2E8F0"),
        Color.parseColor("#E11D48"),   // rose-600, for being over budget
        Color.parseColor("#10B981"));  // emerald-500 — the app's balance figure

    private static final Palette DARK = new Palette(
        Color.parseColor("#0F172A"),   // slate-900
        Color.parseColor("#F1F5F9"),
        Color.parseColor("#64748B"),   // slate-500
        Color.parseColor("#1E293B"),   // slate-800
        Color.parseColor("#FB7185"),   // rose-400
        Color.parseColor("#34D399"));  // emerald-400 — the app's balance figure

    /**
     * Smallest arc, in degrees, that can carry an icon chip without colliding
     * with its neighbours. Seven categories on a 4x2 widget will produce arcs
     * of a couple of degrees; those keep their colour and go unlabelled rather
     * than stacking icons on top of each other. Slices arrive largest-first, so
     * whatever loses its icon is the least significant spend.
     */
    /**
     * Widths the right-hand column is laid out against, in dp.
     *
     * The donut used to take a full square of the available height and the
     * legend got whatever was left over, which on a 4x2 widget at its usual
     * size is about 104dp — enough for a colour dot, an amount, and four
     * characters of the category name. Every row read "Ho…  $1,400". A legend
     * whose names are two letters long is not a legend; it is a colour key for
     * a ring that already has icon chips on it.
     *
     * So the donut gives way instead. It shrinks until the column has
     * LEGEND_WANTED_WIDTH to work with, but never past MIN_DONUT_FRACTION of
     * the height it would otherwise have had — below that the ring stops
     * reading as the thing this widget is, and a legend is not worth that.
     *
     * 148dp, up from 130. The figure was tuned while a title row sat across
     * the top of the card, which left the donut short of height and handed the
     * column the surplus — the legend was running about 147dp wide and its
     * names fitted because of it, not because 130 was enough for them.
     * Dropping the title row gave that height back to the ring, which would
     * have taken it out of the column's width instead: "Groceries $541.32" at
     * 130dp comes out as "Grocer…". A row whose name is cut off is the thing
     * this width exists to prevent, so the number now says what the legend has
     * actually needed all along, and the ring keeps the size it already had.
     */
    private static final float LEGEND_WANTED_WIDTH = 148f;
    private static final float LEGEND_MAX_WIDTH = 190f;
    private static final float MIN_DONUT_FRACTION = 0.62f;

    /**
     * Letter spacing for the big figures, in ems.
     *
     * The app's own numerals are `tracking-tighter`; this is the same idea at
     * a gentler value, because Android's sans-serif is already a touch tighter
     * than the web stack's Inter and matching -0.05em outright ran the digits
     * together at widget sizes.
     */
    private static final float NUMERAL_TRACKING = -0.03f;

    /**
     * The two lines in the middle of a widget too narrow for a column,
     * "$4,356 Spent" over "$989.21 Left". One size for both: a quarter of the
     * ring's radius, up to 15dp, still shrunk to fit the hole. COMPACT_LEADING
     * is baseline to baseline, as a multiple of that size.
     */
    private static final float COMPACT_LINE_OF_RADIUS = 0.25f;
    private static final float COMPACT_LINE_MAX_DP = 15f;
    private static final float COMPACT_LEADING = 1.25f;
    /** Height of a digit as a share of the text size, for centring. */
    private static final float CAP_HEIGHT = 0.72f;

    private static final float MIN_ICON_ARC_DEGREES = 26f;

    /** Gap between arcs, in degrees, so slice boundaries read at a glance. */
    private static final float ARC_GAP_DEGREES = 2f;

    /**
     * What is left of a band too thin to carry a gap and two round caps: a
     * bead the width of the ring, which is the smallest mark that still reads
     * as belonging to a category.
     */
    private static final float ARC_BEAD_DEGREES = 0.1f;

    /**
     * The text's own clock, as fractions of a morph.
     *
     * Text does not travel with the ring, it swaps — the month's total for one
     * category's, "left to spend" for that category's name, the legend for its
     * purchases. So the outgoing text is gone by the first of these and the
     * incoming one starts arriving at the second, leaving the middle of the
     * morph with nothing legible on it: the ring has the widget to itself
     * exactly while it is moving fastest and being drawn smallest.
     *
     * Deliberately on the morph's linear clock rather than the ring's easing.
     * The easing is most of the way done a third of the way through, and a
     * fade tied to it would be over before the ring had visibly moved.
     */
    private static final float TEXT_FADE_OUT_BY = 0.22f;
    private static final float TEXT_FADE_IN_FROM = 0.66f;

    /**
     * @param dp pixels per dp in the bitmap being drawn into. Everything is
     *           sized from this rather than from the bitmap's own dimensions —
     *           see the note on `render` below.
     * @param renderScale how much smaller than the widget this bitmap is being
     *           drawn, 1 for a settled one. A handful of sizes below are floors
     *           and ceilings in raw pixels rather than in dp, and those are the
     *           only things here that do not shrink with the bitmap on their
     *           own. Left alone they made a mid-morph frame — which is scaled
     *           back up to fill the widget — come out with a ring a tenth
     *           thicker and a caption half again too big, so the ring visibly
     *           swelled and the text jumped size the moment an animation
     *           started and again when it stopped. That was the wobble.
     */
    static Bitmap render(Context context, JSONObject snapshot, int widthPx, int heightPx,
                         boolean systemDark, float dp, float renderScale) {
        Palette p = resolvePalette(snapshot, systemDark);

        // Cleared up front, not where each is filled. Several paths below
        // return early — a widget too small to draw a ring in, a narrow one
        // with no legend — and any of them would otherwise leave the previous
        // render's targets in place, floating over whatever is drawn this time.
        LAST_LEGEND_HITS.clear();
        LAST_ARC_HITS.clear();
        LAST_CENTRE_HIT = null;
        LAST_REMAINING_HIT = null;
        LAST_REVIEW_HIT = null;

        Bitmap bitmap = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);

        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setStyle(Paint.Style.FILL);

        // Card surface, at the same corner weight as the app's cards. Drawn
        // into the bitmap so it looks right on launchers that don't clip
        // widgets themselves.
        float corner = Math.min(28f * dp, Math.min(widthPx, heightPx) * 0.22f);
        fill.setColor(p.surface);
        canvas.drawRoundRect(new RectF(0, 0, widthPx, heightPx), corner, corner, fill);

        // A hairline edge, which every card in the app has and this one did
        // not. A widget sits on the user's own wallpaper rather than on the
        // app's background, so a flat fill with no edge has nothing to end
        // against — a white card on a pale photograph simply dissolves into
        // it. Translucent rather than a named slate, so it reads as an edge on
        // whatever happens to be behind it.
        Paint edge = new Paint(Paint.ANTI_ALIAS_FLAG);
        edge.setStyle(Paint.Style.STROKE);
        edge.setStrokeWidth(Math.max(1f, dp));
        edge.setColor(p == DARK ? 0x22FFFFFF : 0x14000000);
        float edgeInset = edge.getStrokeWidth() / 2f;
        canvas.drawRoundRect(
            new RectF(edgeInset, edgeInset, widthPx - edgeInset, heightPx - edgeInset),
            corner, corner, edge);

        float pad = 14f * dp;

        String month = snapshot.optString("monthLabel", "");
        int pending = snapshot.optInt("pendingReview", 0);
        // Purchases that filed themselves since the note was last seen. See
        // WidgetDeltaStore's "N auto-filed" note for when it goes away.
        int autoFiled = snapshot.optInt("autoFiledNote", 0);

        // ── Composition ──
        // The widget's design size is 4x2 cells, i.e. more than twice as wide
        // as it is tall, while the donut can only ever be as big as the height
        // allows. Centring it left a third of the card empty on either side.
        // When there is room, the donut moves left and the space becomes the
        // legend the donut has never had — which also gives the small
        // categories a name, since an arc under MIN_ICON_ARC_DEGREES cannot
        // carry an icon.
        float availW = widthPx - (2 * pad);

        List<Slice> slices = readSlices(snapshot);
        double total = 0;
        for (Slice s : slices) total += s.amount;

        // Decided against the card's WHOLE height, before any header row is
        // taken out of it. A wide widget no longer draws one — the month sits
        // in the column instead — so measuring the shape of the card against a
        // row that may not exist would be deciding the layout from the layout.
        float fullH = heightPx - (2 * pad);
        boolean wide = availW > fullH * 1.5f && availW - fullH > 96f * dp;

        // The month is a header of its own only where there is no column to
        // put it in. It used to be one always, which cost the donut a row of
        // height it did not get back: the ring was centred in what was left
        // UNDER the title rather than in the card, so it sat low with a band
        // of nothing above it. On a wide widget the month is now the label
        // over the balance figure — which is where the app itself puts it —
        // and the ring has the whole card to centre in.
        float headerSize = 15f * dp;
        float availTop = wide ? pad : pad + headerSize + (6f * dp);
        float availH = heightPx - availTop - pad;

        float legendLeft = 0, legendWidth = 0;
        float diameter = availH;
        // No `total > 0` here any more. A month with nothing in it used to fall
        // to the donut-only layout, which put "$0.00 / No spending yet" in the
        // middle of an otherwise empty card and said nothing about the one
        // figure that is still perfectly well known on the first of the month:
        // what there is to spend. The column carries it now, and the ring is
        // simply the empty track it already draws.
        if (wide) {
            float gap = 12f * dp;
            // The donut yields to the column rather than the other way round —
            // see LEGEND_WANTED_WIDTH.
            diameter = clamp(availW - (LEGEND_WANTED_WIDTH * dp) - gap,
                availH * MIN_DONUT_FRACTION, availH);
            legendWidth = Math.min(availW - diameter - gap, LEGEND_MAX_WIDTH * dp);
            legendLeft = widthPx - pad - legendWidth;
        } else {
            diameter = Math.min(availW, availH);
        }

        // Where the right-hand column's lines land, worked out before any of
        // them is drawn: the month's own line is also where the review pill
        // has to sit, and the two are laid out by different pieces of code.
        Column column = legendWidth > 0
            ? measureColumn(snapshot, slices, month, legendWidth, availTop, availH, dp)
            : null;

        // ── Header: the SNAPSHOT's month, not today's ──
        // If the month rolled over while the app sat unopened, this says "July"
        // rather than quietly presenting July's numbers under August. On a
        // narrow widget it is the card's own title; on a wide one the column
        // draws it, over the figure it belongs to.
        if (!wide && !month.isEmpty()) {
            Paint text = new Paint(Paint.ANTI_ALIAS_FLAG);
            text.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
            text.setColor(p.secondary);
            text.setTextSize(headerSize);
            canvas.drawText(month, pad, pad + headerSize, text);
        }

        // ── "N to review" pill ──
        // Covault's capture notification is otherwise the only signal that
        // something needs attention, and dismissing it by mistake loses that.
        // Amber matches the "Needs a look" treatment in the app. Hidden
        // entirely at zero — an always-present "0 to review" is noise.
        //
        // It sits at the right-hand end of the month's line, whichever line
        // that is. On a wide widget that is inside the column, beside the
        // month and above the balance — not on a header row of its own, which
        // is a row of card the rest of the widget then has to do without.
        //
        // The "N auto-filed" note shares that line, to the left of the review
        // pill when there is one. The review pill is drawn first and keeps its
        // room: it is the one that stays, and the note is dropped outright
        // rather than squeezed when the line is short.
        float monthRoom = legendWidth;
        if (pending > 0 || autoFiled > 0) {
            float centreY;
            float pillRoom;
            // No month label to sit beside — a snapshot without one — and the
            // pill falls back to the corner it has always had rather than
            // hanging off the top edge of a line that is not there.
            boolean besideMonth = column != null && column.monthH > 0;
            if (besideMonth) {
                centreY = column.monthCentreY;
                // The month is measured first and the pill takes what is left:
                // the label says which month these figures are, which is the
                // one thing on the widget that must never be abbreviated away.
                // The pill has its own fallback to the bare number.
                pillRoom = Math.max(0f, legendWidth - column.monthWidth - (8f * dp));
            } else {
                // The header's OPTICAL centre, not half its point size. A text's
                // glyphs do not straddle its baseline evenly — most of a capital
                // sits above it and only the descenders fall below — so centring
                // the pill on `pad + headerSize / 2` put it a couple of dp above
                // the word it sits beside, which is the sort of gap that reads as
                // "something is off" without being nameable.
                Paint metrics = new Paint(Paint.ANTI_ALIAS_FLAG);
                metrics.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
                metrics.setTextSize(headerSize);
                Paint.FontMetrics hm = metrics.getFontMetrics();
                centreY = pad + headerSize + ((hm.ascent + hm.descent) / 2f);
                pillRoom = (widthPx / 2f) - pad;
            }
            float right = widthPx - pad;
            float pillLeft = right;
            if (pending > 0) {
                pillLeft = drawReviewPill(canvas, pending, right, centreY, pillRoom, dp, p);
            }
            if (autoFiled > 0) {
                float gap = pending > 0 ? 6f * dp : 0f;
                float noteRoom = pillRoom - (right - pillLeft) - gap;
                float noteLeft = drawAutoFiledNote(canvas, autoFiled, pillLeft - gap,
                    centreY, noteRoom, dp, p);
                if (!Float.isNaN(noteLeft)) pillLeft = noteLeft;
            }
            if (besideMonth) {
                monthRoom = Math.max(0f, pillLeft - legendLeft - (8f * dp));
            }
        }

        float ringStroke = clamp(diameter * 0.17f, 8f * renderScale, 34f * renderScale);
        float chipRadius = Math.min(ringStroke * 0.62f, diameter * 0.085f);
        float outerInset = chipRadius; // chips overhang the ring by up to this

        float cx = legendWidth > 0
            ? pad + (diameter / 2f)
            : widthPx / 2f;
        float cy = availTop + (availH / 2f);
        float radius = (diameter / 2f) - outerInset;
        if (radius <= 0) return bitmap;

        RectF ring = new RectF(cx - radius, cy - radius, cx + radius, cy + radius);

        Paint arc = new Paint(Paint.ANTI_ALIAS_FLAG);
        arc.setStyle(Paint.Style.STROKE);
        arc.setStrokeWidth(ringStroke);
        arc.setStrokeCap(Paint.Cap.BUTT);

        // Track always drawn, so an empty month is a ring rather than a void.
        arc.setColor(p.track);
        canvas.drawArc(ring, 0, 360, false, arc);

        // ── Opened on one category ──
        // The whole ring becomes that category, so the donut answers "how much
        // of this month is this" without needing a legend to read the arc
        // against. Everything else on the widget follows: the centre figure
        // becomes the category's spend, and the right-hand column becomes its
        // purchases. Drawn before the ordinary arcs so there is exactly one
        // path through this and no chance of both appearing.
        // ── Opening and closing a category ──
        //
        // One path, not two, with `t` running 0 (the whole month) to 1 (one
        // category filling the ring). The provider renders a run of frames
        // across that range to animate it and passes 0 or 1 for a settled
        // widget, so what is drawn mid-flight is the same code that draws
        // either end — there is no separate animation to fall out of step.
        //
        // The slices keep their own places and their own colours; only their
        // shares move. Because every share is interpolated towards a set of
        // targets that also sums to 360, the total stays 360 at every value of
        // t, so laying them out end to end from 12 o'clock works throughout.
        // What that looks like is the chosen category eating the others, which
        // is what opening it means.
        Slice focused = findFocused(slices, focusName(snapshot));
        float t = focused == null
            ? 0f
            : clamp((float) snapshot.optDouble("focusProgress", 1.0), 0f, 1f);

        // How far through the swap the words are — see TEXT_FADE_OUT_BY.
        //
        // `focusFade` is the morph's linear clock, absent on a settled widget.
        // `focusOpening` says which end the run finishes on, which is the one
        // thing the ring's own position cannot tell us: a half-open category is
        // the same picture whether it is on its way in or out.
        float fadeClock = (float) snapshot.optDouble("focusFade", -1.0);
        boolean morphing = fadeClock >= 0f;
        boolean opening = snapshot.optBoolean("focusOpening", true);
        boolean endsFocused = morphing ? opening : focused != null;
        boolean startsFocused = morphing ? !opening : focused != null;
        float leaving = morphing
            ? 1f - clamp(fadeClock / TEXT_FADE_OUT_BY, 0f, 1f)
            : 0f;
        float arriving = morphing
            ? clamp((fadeClock - TEXT_FADE_IN_FROM) / (1f - TEXT_FADE_IN_FROM), 0f, 1f)
            : 1f;
        // Settled, one of these is 1 and the other 0, which is the same code
        // drawing a widget nobody is touching.
        float focusedText = (endsFocused ? arriving : 0f) + (startsFocused ? leaving : 0f);
        float monthText = (endsFocused ? 0f : arriving) + (startsFocused ? 0f : leaving);

        if (total > 0) {
            // Rounded ends on the coloured bands, because a square corner at
            // every boundary reads as four hard edges per slice and the app's
            // own bars are rounded.
            //
            // A round cap draws half a stroke width PAST each end of the arc,
            // so every band has to give that length back or neighbours grow
            // into the gap between them and meet. In degrees at this radius,
            // that is capDegrees.
            arc.setStrokeCap(Paint.Cap.ROUND);
            float capDegrees = (float) Math.toDegrees((ringStroke / 2f) / radius);

            float start = -90f; // 12 o'clock
            // No gaps once a single category owns the ring — a notch in a solid
            // ring has nothing to separate.
            boolean gapped = slices.size() > 1 && t < 1f;
            for (Slice s : slices) {
                float share = (float) (s.amount / total) * 360f;
                float target = focused == null ? share : (s == focused ? 360f : 0f);
                float sweep = share + ((target - share) * t);
                if (sweep > 0.05f) {
                    // Taken off both ends rather than one, so a band sits in
                    // the middle of its own share. Off one end it drifted by
                    // half a gap, which nothing showed up against a square
                    // edge and a round one does.
                    float inset = gapped ? (ARC_GAP_DEGREES / 2f) + capDegrees : 0f;
                    float drawSweep = sweep - (inset * 2f);
                    // A band too narrow to survive the trim becomes the bead
                    // its two caps make on their own — and that bead is drawn
                    // NARROWER than the ring so it still fits inside the share
                    // it stands for. At this stroke width a full-width bead is
                    // twenty-odd degrees across, which for a category worth
                    // three percent of the month would be a blob sitting on top
                    // of its neighbours claiming several times its size.
                    //
                    // What it looks like instead is the ring's small categories
                    // trailing off into dots that shrink with their share, and
                    // it is also how a band leaves during a morph: it thins as
                    // it narrows rather than turning into a sliver.
                    if (drawSweep < ARC_BEAD_DEGREES) {
                        float room = (float) Math.toRadians(
                            Math.max(0f, sweep - ARC_GAP_DEGREES)) * radius;
                        arc.setStrokeWidth(Math.max(1f, Math.min(ringStroke, room)));
                        drawSweep = ARC_BEAD_DEGREES;
                        inset = Math.max(0f, (sweep - ARC_BEAD_DEGREES) / 2f);
                    } else {
                        arc.setStrokeWidth(ringStroke);
                    }
                    arc.setColor(s.color);
                    canvas.drawArc(ring, start + inset, drawSweep, false, arc);
                }
                s.midAngle = start + (sweep / 2f);
                s.sweep = sweep;
                start += sweep;
            }
        }

        // ── Centre: the number you actually read ──
        Paint centre = new Paint(Paint.ANTI_ALIAS_FLAG);
        centre.setTextAlign(Paint.Align.CENTER);
        centre.setColor(p.primary);
        centre.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        // The app sets `tracking-tighter` on every large figure it prints —
        // the dashboard balance, the amount on a transaction row, the limit on
        // a vial. This is the same figure in the same role and was the only
        // place drawing it at default tracking. Set before anything is
        // measured, because it changes what measureText returns and the fit
        // below depends on that being the truth.
        centre.setLetterSpacing(NUMERAL_TRACKING);

        // Opened on a category, the centre is that category's spend. Showing
        // the month's total inside a ring that is entirely one category would
        // be two different questions answered in the same place.
        //
        // The two figures cross-fade; they are not counted between. Counting
        // one into the other put a slot machine in the middle of the widget,
        // and because the figure is fitted to the hole it changed size as its
        // digits did — a five-character month shrinking into a four-character
        // category, one frame at a time.
        double monthSpent = snapshot.optDouble("totalSpent", 0);
        String monthValue = money(monthSpent);
        String focusedValue = focused != null ? money(focused.amount) : monthValue;

        // Shared by both layouts, decided up front so both can measure it.
        boolean nothingAtAll = total <= 0 && Math.abs(monthSpent) < 0.005;
        double remainingForSub = snapshot.optDouble("remaining", 0);
        boolean overBudget = remainingForSub < 0;
        String sizer = snapshot.optString("centreSizeLabel", "");
        float hole = (radius - (ringStroke / 2f)) * 2f * 0.88f;
        float totalSize;
        float measured;

        if (legendWidth <= 0) {
            // ── A widget with no column: two matching lines ──
            // "$4,356 Spent" over "$989.21 Left", same size, same weight, same
            // colour. A big total over a small grey line read as two different
            // kinds of thing fighting for the middle; the ring is the only
            // picture here, and the two numbers are equal halves of one
            // sentence about the month. Sized from the ring in dp, not capped
            // at a pixel size, which is what left the "left" line at about
            // 7dp on a 2x2 widget.
            String monthTop = monthValue + " Spent";
            String focusedTop = focusedValue + " Spent";
            String monthBottom = nothingAtAll
                ? "No spending yet"
                : overBudget
                    ? balanceMoney(-remainingForSub) + " Over"
                    : balanceMoney(remainingForSub) + " Left";
            String focusedBottom = focused != null ? focused.name : null;

            Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
            line.setTextAlign(Paint.Align.CENTER);
            line.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
            float size = clamp(radius * COMPACT_LINE_OF_RADIUS,
                9f * renderScale, COMPACT_LINE_MAX_DP * dp);
            line.setTextSize(size);

            // Both lines at ONE size, fitted to whichever of everything that
            // can be drawn here is widest — including the other half of a
            // cross-fade and a figure still counting towards its value — so
            // nothing changes size while it is being read.
            String widestTop = sizer.isEmpty() ? monthTop : sizer + " Spent";
            float widest = 0f;
            for (String s : new String[] { widestTop, monthTop, focusedTop,
                    monthBottom, focusedBottom }) {
                if (s != null) widest = Math.max(widest, line.measureText(s));
            }
            // The lines sit above and below the middle of the hole, where it
            // is narrower than across the centre; measured at the outer edge
            // of the pair. Shrinking only pulls them inwards, towards room.
            float holeRadius = radius - (ringStroke / 2f);
            float dy = size * ((CAP_HEIGHT + COMPACT_LEADING) / 2f);
            float room = 2f * (float) Math.sqrt(Math.max(0f,
                (holeRadius * holeRadius) - (dy * dy))) * 0.9f;
            if (widest > room && widest > 0) {
                size = Math.max(8f * renderScale, size * (room / widest));
                line.setTextSize(size);
            }

            float topBaseline = cy - (size * (CAP_HEIGHT + COMPACT_LEADING) / 2f)
                + (size * CAP_HEIGHT);
            float bottomBaseline = topBaseline + (size * COMPACT_LEADING);

            if (monthText > 0f) {
                line.setColor(p.primary);
                line.setAlpha(alpha255(monthText));
                canvas.drawText(monthTop, cx, topBaseline, line);
                // Being over is real information, so it keeps the app's rose
                // rather than reading like an ordinary balance.
                line.setColor(!nothingAtAll && overBudget ? p.danger : p.primary);
                line.setAlpha(alpha255(monthText));
                canvas.drawText(monthBottom, cx, bottomBaseline, line);
            }
            if (focused != null && focusedText > 0f) {
                line.setColor(p.primary);
                line.setAlpha(alpha255(focusedText));
                canvas.drawText(focusedTop, cx, topBaseline, line);
                // The category's own name in its own colour, because the ring
                // no longer says which one it is — every band is that colour.
                line.setColor(focused.color);
                line.setAlpha(alpha255(focusedText));
                canvas.drawText(focusedBottom, cx, bottomBaseline, line);
            }

            totalSize = size;
            measured = line.measureText(monthTop);
        } else {
            // ── A wide widget: the figure alone ──
            // Its column prints what is left, large, so the ring carries the
            // total and, opened on a category, that category's name.
            //
            // Shrink to fit the hole rather than drawing over the ring.
            // Fitted once, to whichever figure is widest, and every frame of
            // an animation is drawn at that size — including a run that is
            // genuinely counting, which hands in the value it is counting
            // towards. A figure that re-fits itself per frame is a figure that
            // changes size while you are reading it.
            if (sizer.isEmpty()) {
                sizer = centre.measureText(focusedValue) > centre.measureText(monthValue)
                    ? focusedValue
                    : monthValue;
            }
            totalSize = clamp(radius * 0.42f, 13f * renderScale, 40f * renderScale);
            centre.setTextSize(totalSize);
            measured = centre.measureText(sizer);
            if (measured > hole && measured > 0) {
                totalSize = Math.max(11f * renderScale, totalSize * (hole / measured));
                centre.setTextSize(totalSize);
                measured = centre.measureText(sizer);
            }

            float centreBaseline = cy + (totalSize * 0.34f);
            if (monthText > 0f) {
                centre.setAlpha(alpha255(monthText));
                canvas.drawText(monthValue, cx, centreBaseline, centre);
            }
            if (focused != null && focusedText > 0f) {
                centre.setAlpha(alpha255(focusedText));
                canvas.drawText(focusedValue, cx, centreBaseline, centre);
            }
            centre.setAlpha(255);

            Paint sub = new Paint(Paint.ANTI_ALIAS_FLAG);
            sub.setTextAlign(Paint.Align.CENTER);
            float subSize = clamp(totalSize * 0.36f, 9f * renderScale, 14f * renderScale);
            sub.setTextSize(subSize);

            // "No spending yet" is about there being nothing at all, not about
            // the ring being empty: a month with more refunds than purchases
            // must not print a negative total over those words.
            String monthSubText = nothingAtAll ? "No spending yet" : null;
            String focusedSubText = focused != null ? focused.name : null;

            // Fitted to whichever of the two is wider: during a cross-fade the
            // two lines must not be different sizes.
            float widest = 0f;
            if (monthSubText != null) widest = Math.max(widest, sub.measureText(monthSubText));
            if (focusedSubText != null) widest = Math.max(widest, sub.measureText(focusedSubText));
            if (widest > hole && widest > 0) {
                subSize = Math.max(8f * renderScale, subSize * (hole / widest));
                sub.setTextSize(subSize);
            }

            float subY = centreBaseline + subSize + (4f * dp);
            if (monthText > 0f && monthSubText != null) {
                sub.setColor(p.secondary);
                sub.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
                sub.setAlpha(alpha255(monthText));
                canvas.drawText(monthSubText, cx, subY, sub);
            }
            if (focusedSubText != null && focusedText > 0f) {
                sub.setColor(focused.color);
                sub.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
                sub.setAlpha(alpha255(focusedText));
                canvas.drawText(focusedSubText, cx, subY, sub);
            }
        }
        // ── Icons on the arcs. These are the labels; there is no legend. ──
        // Icon chips are how the arcs are labelled. With one category filling
        // the ring there is nothing to tell apart, and a single chip adrift on
        // a solid ring reads as a stray dot.
        if (t < 1f && total > 0 && chipRadius >= 6f * renderScale) {
            int chipAlpha = alpha255(1f - t);
            for (Slice s : slices) {
                if (s.sweep < MIN_ICON_ARC_DEGREES) continue;
                double rad = Math.toRadians(s.midAngle);
                float ix = cx + (float) (Math.cos(rad) * radius);
                float iy = cy + (float) (Math.sin(rad) * radius);

                fill.setColor(s.color);
                fill.setAlpha(chipAlpha);
                canvas.drawCircle(ix, iy, chipRadius, fill);
                fill.setAlpha(255);

                Drawable icon = iconFor(context, s.name);
                if (icon != null) {
                    // mutate() first: it can return a different instance, so
                    // bounds or filters set before it would be applied to the
                    // one we then throw away. It also stops the colour filter
                    // leaking into the shared constant state, which would tint
                    // every other user of the same drawable resource.
                    icon = icon.mutate();
                    // Knocked out in the surface colour so the glyph reads
                    // against its own category colour in either theme.
                    icon.setColorFilter(p.surface, PorterDuff.Mode.SRC_IN);
                    icon.setAlpha(chipAlpha);
                    int glyph = (int) Math.max(6f * renderScale, chipRadius * 1.15f);
                    icon.setBounds(
                        (int) (ix - glyph / 2f), (int) (iy - glyph / 2f),
                        (int) (ix + glyph / 2f), (int) (iy + glyph / 2f));
                    icon.draw(canvas);
                }
            }
        }

        // Both columns are drawn while the ring is moving, one leaving and one
        // arriving. Neither is a different widget; the column is saying a
        // different thing about the same month.
        if (column != null) {
            // The month's label does not swap with the rest of the column. It
            // says WHICH month every figure on this card belongs to, and a
            // widget that stops saying so the moment a category is opened on
            // it is a widget showing a month's numbers with nothing to name
            // the month.
            drawMonthLabel(canvas, column, month, monthRoom, legendLeft, dp, p);
            if (monthText > 0f) {
                drawLegend(context, canvas, snapshot, slices, column,
                    legendLeft, legendWidth, dp, p, monthText);
            }
            if (focused != null && focusedText > 0f) {
                // The same box the categories occupy, so opening one swaps
                // what the column says without moving where it says it.
                drawRecent(canvas, snapshot, focused, legendLeft, legendWidth,
                    column.contentTop, column.contentHeight, dp, p, focusedText);
            }
        }

        // Where each arc's chip sits, which is the one point on a slice a
        // rectangle can cover without straying onto its neighbours. The
        // launcher cannot hit-test a picture, so without these the ring is not
        // tappable at all. Recorded even for slices too thin to carry an icon —
        // the provider drops the ones whose targets would overlap.
        if (t <= 0f && total > 0) {
            for (Slice s : slices) {
                double rad = Math.toRadians(s.midAngle);
                float ix = cx + (float) (Math.cos(rad) * radius);
                float iy = cy + (float) (Math.sin(rad) * radius);
                float half = Math.max(ringStroke, 22f * dp) * 0.75f;
                LAST_ARC_HITS.add(new HitRect(s.name, ix - half, iy - half, ix + half, iy + half));
            }
        }

        // The middle of the ring, which does one of two things depending on
        // what is drawn there.
        //
        // Opened on a category it is the way back out: a widget is never told
        // about taps that land outside it, so tapping away cannot close this —
        // this is the gesture that does. It takes the whole hole, because
        // nothing else in there competes for the tap.
        //
        // Otherwise it is the month's total, and tapping the figure you read
        // opens the app. That target is deliberately small: it is sized to the
        // number itself rather than the hole, so it cannot reach out over an
        // arc's icon chip and swallow a tap meant for a category. The provider
        // drops it anyway if it would overlap one.
        //
        // The empty category name is what tells the two apart.
        if (focused != null && t >= 1f) {
            LAST_CENTRE_HIT = new HitRect(focused.name,
                cx - (radius * 0.6f), cy - (radius * 0.6f),
                cx + (radius * 0.6f), cy + (radius * 0.6f));
        } else if (focused == null || t <= 0f) {
            float holeRadius = radius - (ringStroke / 2f);
            float halfW = Math.min(Math.max(measured * 0.62f, 26f * dp), holeRadius * 0.9f);
            float halfH = Math.min(Math.max(totalSize * 0.95f, 22f * dp), holeRadius * 0.55f);
            LAST_CENTRE_HIT = new HitRect("",
                cx - halfW, cy - halfH, cx + halfW, cy + halfH);
        } else {
            LAST_CENTRE_HIT = null;
        }

        return bitmap;
    }

    /**
     * Where each legend row was drawn, so the provider can lay an invisible tap
     * target over it.
     *
     * The widget is one bitmap and the launcher cannot hit-test a picture, so a
     * row is only tappable if something tells the provider where it ended up.
     * Filled by the last render; read immediately after. Values are in bitmap
     * pixels — the caller scales them to the widget's own bounds, which differ
     * because the bitmap is deliberately drawn smaller (see the provider's
     * MAX_BITMAP_PIXELS).
     */
    static final class HitRect {
        final String category;
        final float left, top, right, bottom;

        HitRect(String category, float left, float top, float right, float bottom) {
            this.category = category;
            this.left = left;
            this.top = top;
            this.right = right;
            this.bottom = bottom;
        }
    }

    /**
     * Legend row hit rectangles from the most recent render, in draw order.
     *
     * Static, and therefore shared by every placed widget. That is safe only
     * because rendering and reading both happen on the main thread inside one
     * renderOne() call — the provider draws, reads, and is done before the next
     * widget starts. Anything that made rendering concurrent would have to
     * return these instead.
     */
    private static final List<HitRect> LAST_LEGEND_HITS = new ArrayList<>();

    static List<HitRect> lastLegendHits() {
        return new ArrayList<>(LAST_LEGEND_HITS);
    }

    /** Arc tap targets from the most recent render, largest slice first. */
    private static final List<HitRect> LAST_ARC_HITS = new ArrayList<>();
    private static HitRect LAST_CENTRE_HIT = null;

    /**
     * The "left to spend" figure at the top of the right-hand column, or null
     * when it was not drawn — a widget too narrow for the column, or one opened
     * on a category, where the column is that category's purchases instead.
     *
     * Nameless like the month's total, and for the same reason: it stands for
     * no category, so the provider opens the app rather than a budget.
     */
    private static HitRect LAST_REMAINING_HIT = null;

    static List<HitRect> lastArcHits() {
        return new ArrayList<>(LAST_ARC_HITS);
    }

    /**
     * The target in the middle of the ring from the most recent render, or
     * null mid-morph. An empty category name means it is the month's total
     * ("open the app"); a name means it is an opened category ("close it").
     */
    static HitRect lastCentreHit() {
        return LAST_CENTRE_HIT;
    }

    /**
     * The "left to spend" figure's target from the most recent render, or null
     * if the column that carries it was not drawn.
     */
    static HitRect lastRemainingHit() {
        return LAST_REMAINING_HIT;
    }

    /**
     * Where the "N to review" pill was drawn, or null when nothing is waiting.
     *
     * A plain rectangle rather than a HitRect: the pill belongs to no category
     * and does not open the app either — it opens Review — so it has no place
     * in the naming convention the other three targets share, where an empty
     * name means "open Covault".
     *
     * It needs recording at all because the pill moved. It used to sit in the
     * card's top-right corner, which the layout file could pin a target to
     * blind; it now sits at the end of the month's line inside the column,
     * which moves with how much that column has to say.
     */
    private static RectF LAST_REVIEW_HIT = null;

    static RectF lastReviewHit() {
        return LAST_REVIEW_HIT == null ? null : new RectF(LAST_REVIEW_HIT);
    }

    /** The category the widget is currently opened on, or "" for none. */
    private static String focusName(JSONObject snapshot) {
        return snapshot.optString("focus", "");
    }

    /**
     * The slice being shown on its own, or null.
     *
     * Matched by name against what is actually in the snapshot, so a category
     * that has since gone to zero — or been renamed — quietly falls back to the
     * whole month rather than drawing an empty ring nobody can get out of.
     */
    private static Slice findFocused(List<Slice> slices, String name) {
        if (name == null || name.isEmpty()) return null;
        for (Slice s : slices) {
            if (name.equalsIgnoreCase(s.name)) return s;
        }
        return null;
    }

    /**
     * The category's own purchases, in place of the month's categories.
     *
     * Same column, same row rhythm and the same tap targets as the legend, so
     * opening a category rearranges what the widget says rather than turning it
     * into a different widget.
     */
    private static void drawRecent(Canvas canvas, JSONObject snapshot, Slice focused,
                                   float left, float width, float top, float height,
                                   float dp, Palette p, float alpha) {
        Paint heading = new Paint(Paint.ANTI_ALIAS_FLAG);
        heading.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        heading.setColor(p.secondary);
        heading.setAlpha(alpha255(alpha));
        heading.setTextSize(11.5f * dp);
        float headH = (11.5f * dp) + (10f * dp);
        float rowH = 24f * dp;

        JSONObject all = snapshot.optJSONObject("recent");
        JSONArray rows = all == null ? null : all.optJSONArray(focused.name);

        // Centred in the box the categories occupy, the way that column is,
        // rather than hung off its top edge. Opening a category swaps what the
        // column says; it must not also shunt it upwards.
        int max = (int) Math.floor((height - headH) / rowH);
        int count = rows == null ? 0 : Math.min(rows.length(), Math.max(0, max));
        // "Nothing yet" is one line where the rows would have been, and has to
        // be counted or the block centres as though the column were empty.
        float blockH = headH + (count > 0 ? count * rowH : 12.5f * dp);
        float blockTop = top + Math.max(0f, (height - blockH) / 2f);
        canvas.drawText("Recent", left, blockTop + (11.5f * dp), heading);

        if (rows == null || rows.length() == 0) {
            Paint empty = new Paint(Paint.ANTI_ALIAS_FLAG);
            empty.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL));
            empty.setColor(p.secondary);
            empty.setAlpha(alpha255(alpha));
            empty.setTextSize(12.5f * dp);
            canvas.drawText("Nothing yet", left, blockTop + headH + (12.5f * dp), empty);
            return;
        }

        Paint vendor = new Paint(Paint.ANTI_ALIAS_FLAG);
        vendor.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        vendor.setColor(p.primary);
        vendor.setAlpha(alpha255(alpha));
        vendor.setTextSize(13.5f * dp);

        Paint value = new Paint(Paint.ANTI_ALIAS_FLAG);
        value.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        value.setColor(p.secondary);
        value.setAlpha(alpha255(alpha));
        value.setTextSize(13.5f * dp);
        value.setTextAlign(Paint.Align.RIGHT);

        Paint when = new Paint(Paint.ANTI_ALIAS_FLAG);
        when.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL));
        when.setColor(p.secondary);
        when.setAlpha(alpha255(alpha));
        when.setTextSize(10f * dp);

        float y = blockTop + headH;

        for (int i = 0; i < count; i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row == null) continue;
            String name = row.optString("vendor", "Unknown");
            String amount = money(row.optDouble("amount", 0));
            String day = row.optString("day", "");

            float baseline = y + (rowH / 2f) + (4f * dp);
            float amountW = value.measureText(amount);
            float dayW = day.isEmpty() ? 0 : when.measureText(day) + (5f * dp);
            float room = width - amountW - dayW - (8f * dp);

            canvas.drawText(ellipsise(name, vendor, room), left, baseline, vendor);
            if (!day.isEmpty()) {
                canvas.drawText(day, left + room + (4f * dp), baseline, when);
            }
            canvas.drawText(amount, left + width, baseline, value);
            y += rowH;
        }
    }

    /**
     * The month, drawn the way the app labels this exact figure: small, upper
     * case, widely tracked, in the secondary colour. See
     * DashboardBalanceSection, which prints "Remaining Balance" over the same
     * number in the same treatment.
     *
     * Deliberately not the 15dp sentence-case title it was as a header. Over a
     * 28dp balance figure that size reads as a second heading competing with
     * the number, rather than as the label saying which month the number is.
     */
    private static final float MONTH_LABEL_SIZE = 11f;
    private static final float MONTH_LABEL_TRACKING = 0.09f;

    private static Paint monthLabelPaint(float dp) {
        Paint m = new Paint(Paint.ANTI_ALIAS_FLAG);
        m.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        m.setTextSize(MONTH_LABEL_SIZE * dp);
        // Set before anything is measured: tracking changes what measureText
        // returns, and both the pill's room and the label's own fit depend on
        // that being the truth.
        m.setLetterSpacing(MONTH_LABEL_TRACKING);
        return m;
    }

    private static String monthLabelText(String month) {
        return month == null ? "" : month.toUpperCase(Locale.getDefault());
    }

    /** The balance figure's paint, at its unshrunk size. */
    private static Paint balanceFigurePaint(float dp) {
        Paint b = new Paint(Paint.ANTI_ALIAS_FLAG);
        b.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        // Same tracking as the app gives this figure. Before any measure,
        // which the shrink-to-fit depends on.
        b.setLetterSpacing(NUMERAL_TRACKING);
        // 28dp, down from 30. Not for its own sake: the column's height
        // decides how many category rows fit under this block, and at the
        // size a launcher actually gives a 4x2 widget the old figure left
        // room for exactly one. One row is the worst number — "Housing
        // $1,400" with nothing under it reads as though Housing is all
        // there was, rather than as the largest of seven. Four dp buys the
        // second row, which is the one that says "+6 more".
        b.setTextSize(28f * dp);
        return b;
    }

    /**
     * Where every line of the right-hand column lands, worked out before one
     * of them is drawn.
     *
     * Two callers need the same answer — drawLegend, which draws the column,
     * and render, which has to put the review pill at the end of the month's
     * own line — and a second hand-rolled copy of this arithmetic is exactly
     * how a badge and the word it sits beside drift apart.
     *
     * The block is CENTRED in the column rather than hung off its top edge.
     * The figure used to start hard against the top and the category rows were
     * centred in whatever was left underneath, which left a broad band of
     * empty card above the balance and almost none below the last row — the
     * widget looked like it had been pushed upwards inside its own card.
     */
    private static final class Column {
        float blockTop;
        float monthSize;
        float monthWidth;
        float monthBaseline;
        float monthCentreY;   // optical, for anything sitting beside it
        float monthH;         // the label plus the gap under it, or 0
        float balanceTop;
        float balanceSize;
        float headH;          // month, figure, caption, and the gap below them
        float contentTop;     // everything under the month label
        float contentHeight;
        float rowsTop;
        float rowH;
        int shown;
        boolean overflow;
    }

    private static Column measureColumn(JSONObject snapshot, List<Slice> slices,
                                        String month, float width, float top,
                                        float height, float dp) {
        Column c = new Column();
        // 24dp, down from 27, for the same reason the figure above shrank: at
        // the widget's usual height this is the difference between one row and
        // two. The rows are a name and an amount on one line; they were not
        // using the height.
        c.rowH = 24f * dp;

        String label = monthLabelText(month);
        if (!label.isEmpty()) {
            Paint m = monthLabelPaint(dp);
            c.monthSize = m.getTextSize();
            c.monthWidth = m.measureText(label);
            c.monthH = c.monthSize + (7f * dp);
        }

        if (snapshot.has("remaining")) {
            Paint b = balanceFigurePaint(dp);
            double remaining = snapshot.optDouble("remaining", 0);
            String value = balanceMoney(remaining < 0 ? -remaining : remaining);
            float size = b.getTextSize();
            // Shrink rather than run under the donut. A five-figure month at a
            // narrow widget width would otherwise print straight off the left
            // edge of its own column.
            float measured = b.measureText(value);
            if (measured > width && measured > 0) {
                size = Math.max(12f * dp, size * (width / measured));
            }
            c.balanceSize = size;
            c.headH = c.monthH + size + (13f * dp) + (12f * dp);
        } else {
            c.headH = c.monthH;
        }

        float legendHeight = height - c.headH;
        int fits = Math.min((int) Math.floor(legendHeight / c.rowH), 4);
        if (fits >= 1 && !slices.isEmpty()) {
            // More categories than there are rows to put them in: the last row
            // becomes the ones that did not fit, added up, and opens the app
            // rather than a budget. They were otherwise reachable only by
            // hitting their own band on the ring, which is not offered at all
            // for a band too thin to carry a tap target — so the tail of the
            // month had nowhere to be read from the home screen.
            //
            // Not when there is room for a single row: a lone "+5 more" says
            // less than the largest category does.
            c.overflow = slices.size() > fits && fits >= 2;
            c.shown = c.overflow ? fits - 1 : Math.min(fits, slices.size());
        }

        int rows = c.shown + (c.overflow ? 1 : 0);
        float blockH = c.headH + (rows * c.rowH);
        c.blockTop = top + Math.max(0f, (height - blockH) / 2f);
        c.monthBaseline = c.blockTop + c.monthSize;
        if (c.monthH > 0) {
            Paint m = monthLabelPaint(dp);
            Paint.FontMetrics fm = m.getFontMetrics();
            c.monthCentreY = c.monthBaseline + ((fm.ascent + fm.descent) / 2f);
        } else {
            c.monthCentreY = c.blockTop;
        }
        c.balanceTop = c.blockTop + c.monthH;
        c.rowsTop = c.blockTop + c.headH;
        c.contentTop = c.balanceTop;
        c.contentHeight = (c.headH - c.monthH) + (rows * c.rowH);
        return c;
    }

    /** The month, over the figure it belongs to. Drawn at full strength even
     *  while the rest of the column is swapping — see the call site. */
    private static void drawMonthLabel(Canvas canvas, Column col, String month,
                                       float room, float left, float dp, Palette p) {
        if (col.monthH <= 0) return;
        Paint m = monthLabelPaint(dp);
        m.setColor(p.secondary);
        canvas.drawText(ellipsise(monthLabelText(month), m, room),
            left, col.monthBaseline, m);
    }

    /**
     * The biggest categories, named, down the right-hand side.
     *
     * Only drawn when the widget is wide enough that the donut cannot use the
     * space anyway. Rows are capped by what actually fits rather than by a
     * fixed count, so a short widget shows two and a tall one shows four —
     * nothing is ever half-drawn at the bottom edge.
     */
    private static void drawLegend(Context context, Canvas canvas, JSONObject snapshot,
                                   List<Slice> slices, Column col,
                                   float left, float width,
                                   float dp, Palette p, float alpha) {
        // ── What's left, under the month ──
        //
        // The figure that answers "can I spend this" reads first, at the top of
        // the column, in the same weight and colour the app gives its own
        // total. It used to live under the donut's centre figure at a third of
        // the size, where it was a footnote to the number nobody needs as
        // often. Over budget keeps the app's rose, because a minus sign at this
        // size is easy to miss.
        double remaining = snapshot.optDouble("remaining", 0);
        if (snapshot.has("remaining")) {
            Paint remainingPaint = balanceFigurePaint(dp);
            // The same green the app gives this figure, and the same rose when
            // it has gone negative. It was the ordinary text colour, which made
            // the one number on the widget you look for read as a label.
            remainingPaint.setColor(remaining < 0 ? p.danger : p.balance);
            remainingPaint.setAlpha(alpha255(alpha));
            // Measured once, in measureColumn, because how tall this figure
            // ends up decides how many category rows fit under it.
            float size = col.balanceSize;
            remainingPaint.setTextSize(size);

            String value = balanceMoney(remaining < 0 ? -remaining : remaining);

            Paint caption = new Paint(Paint.ANTI_ALIAS_FLAG);
            caption.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
            caption.setColor(p.secondary);
            caption.setAlpha(alpha255(alpha));
            caption.setTextSize(11.5f * dp);

            String captionText = remaining < 0 ? "over budget" : "left to spend";
            float top = col.balanceTop;
            canvas.drawText(value, left, top + size, remainingPaint);
            canvas.drawText(captionText, left, top + size + (13f * dp), caption);

            // Where the provider lays the target that opens the app on this
            // figure. It is the number the user actually reads — "can I spend
            // this" — and it was the largest thing on the widget that did
            // nothing when tapped.
            //
            // Sized to the figure and its caption rather than to the column,
            // for the same reason the month's total in the ring is: a target
            // as wide as the column would reach over the category rows
            // beneath it and start swallowing taps meant for a budget. The
            // width comes from the text that was actually measured and drawn,
            // at the size it ended up after any shrink, so the box cannot
            // drift from the words.
            if (alpha >= 1f) {
                float blockWidth = Math.min(width, Math.max(
                    remainingPaint.measureText(value), caption.measureText(captionText)));
                if (blockWidth > 0) {
                    LAST_REMAINING_HIT = new HitRect("", left, top,
                        left + blockWidth, top + size + (16f * dp));
                }
            }
        }

        if (col.shown < 1 && !col.overflow) return;
        float rowH = col.rowH;
        float y = col.rowsTop;

        // The mark at the head of each row. It was a plain coloured dot, which
        // is a legend for a chart; the ring's own bands already carry the
        // category icons, and the app's transaction rows carry them too, so a
        // dot was the one place in the whole product where a category was
        // represented by nothing but a colour. `dot` stays as the geometry the
        // row is laid out against — the icon is drawn into a disc of the same
        // size — so nothing about the row's spacing changes.
        float dot = 5.5f * dp;
        float markRadius = 8.5f * dp;
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setStyle(Paint.Style.FILL);

        Paint name = new Paint(Paint.ANTI_ALIAS_FLAG);
        name.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        name.setColor(p.primary);
        name.setAlpha(alpha255(alpha));
        name.setTextSize(14.5f * dp);

        Paint amount = new Paint(Paint.ANTI_ALIAS_FLAG);
        amount.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        amount.setColor(p.secondary);
        amount.setAlpha(alpha255(alpha));
        amount.setTextSize(14.5f * dp);
        amount.setTextAlign(Paint.Align.RIGHT);

        for (int i = 0; i < col.shown && i < slices.size(); i++) {
            Slice s = slices.get(i);
            float baseline = y + (rowH / 2f) + (4f * dp);

            drawCategoryMark(context, canvas, fill, s.name, s.color,
                left + dot, y + (rowH / 2f), markRadius, alpha, p);

            String value = money(s.amount);
            float valueW = amount.measureText(value);
            float nameLeft = left + (dot * 2f) + (7f * dp);
            float nameRoom = width - (nameLeft - left) - valueW - (6f * dp);

            canvas.drawText(ellipsise(s.name, name, nameRoom), nameLeft, baseline, name);
            canvas.drawText(value, left + width, baseline, amount);

            // Where the provider should put this row's tap target. Recorded
            // from the geometry that actually drew it rather than recomputed,
            // so the target cannot drift from the row it belongs to.
            if (alpha >= 1f) {
                LAST_LEGEND_HITS.add(new HitRect(s.name, left, y, left + width, y + rowH));
            }

            y += rowH;
        }

        if (col.overflow) {
            double rest = 0;
            for (int i = col.shown; i < slices.size(); i++) rest += slices.get(i).amount;
            float baseline = y + (rowH / 2f) + (4f * dp);

            // A hollow dot rather than a filled one: this row is not a category
            // and must not look like it has a colour of its own.
            Paint hollow = new Paint(Paint.ANTI_ALIAS_FLAG);
            hollow.setStyle(Paint.Style.STROKE);
            hollow.setStrokeWidth(Math.max(1f, 1.4f * dp));
            hollow.setColor(p.secondary);
            hollow.setAlpha(alpha255(alpha * 0.7f));
            // Sized to the icon discs above it rather than to the old dot, so
            // the column of marks lines up down its own left edge.
            canvas.drawCircle(left + dot, y + (rowH / 2f), markRadius - (0.7f * dp), hollow);

            name.setColor(p.secondary);
            String label = "+" + (slices.size() - col.shown) + " more";
            String value = money(rest);
            float valueW = amount.measureText(value);
            float nameLeft = left + (dot * 2f) + (7f * dp);
            float nameRoom = width - (nameLeft - left) - valueW - (6f * dp);

            canvas.drawText(ellipsise(label, name, nameRoom), nameLeft, baseline, name);
            canvas.drawText(value, left + width, baseline, amount);

            // The empty category name is the provider's cue to open the app
            // rather than one budget — the same cue the month's total uses.
            if (alpha >= 1f) {
                LAST_LEGEND_HITS.add(new HitRect("", left, y, left + width, y + rowH));
            }
        }
    }

    /** Trim to fit, with an ellipsis, rather than running under the amount. */
    private static String ellipsise(String value, Paint paint, float room) {
        if (value == null || value.isEmpty() || room <= 0) return "";
        if (paint.measureText(value) <= room) return value;
        for (int end = value.length() - 1; end > 0; end--) {
            String candidate = value.substring(0, end) + "…";
            if (paint.measureText(candidate) <= room) return candidate;
        }
        return "";
    }

    /** Amber used for "needs a look" in the app (amber-500 / amber-100). */
    private static final int PILL_BG = Color.parseColor("#FEF3C7");
    private static final int PILL_BG_DARK = Color.parseColor("#78350F");
    private static final int PILL_FG = Color.parseColor("#92400E");
    private static final int PILL_FG_DARK = Color.parseColor("#FDE68A");

    /**
     * Returns the pill's left edge, so whatever shares its line knows how much
     * room is left. It sits beside the month label now rather than on a header
     * row of its own, and the two have to be laid out against each other.
     */
    private static float drawReviewPill(
        Canvas canvas, int pending, float right,
        float centreY, float room, float dp, Palette p
    ) {
        boolean dark = p == DARK;
        Paint pill = new Paint(Paint.ANTI_ALIAS_FLAG);
        pill.setStyle(Paint.Style.FILL);
        pill.setColor(dark ? PILL_BG_DARK : PILL_BG);

        Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        label.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        label.setColor(dark ? PILL_FG_DARK : PILL_FG);
        label.setTextSize(13.5f * dp);

        // Prefer words; fall back to the bare number when the widget is too
        // narrow, which is better than clipping "3 to revi…".
        String full = pending + " to review";
        String text = full;
        float textW = label.measureText(text);
        if (textW + (16f * dp) > room) {
            text = String.valueOf(pending);
            textW = label.measureText(text);
        }

        float padX = 8f * dp;
        float padY = 4.5f * dp;

        // Measured, not estimated. The height used to be the text's point size
        // plus padding, and the baseline inside it `0.82 * size` down from the
        // top — both guesses at what the font actually does, and both slightly
        // wrong in the same direction, so the label rode high inside a pill
        // that was itself a little too short for it.
        Paint.FontMetrics lm = label.getFontMetrics();
        float textH = lm.descent - lm.ascent;
        float h = textH + (padY * 2);
        float left = right - textW - (padX * 2);
        float top = centreY - (h / 2f);

        RectF box = new RectF(left, top, right, top + h);
        canvas.drawRoundRect(box, h / 2f, h / 2f, pill);
        canvas.drawText(text, left + padX, top + padY - lm.ascent, label);

        // Where the provider lays the target that opens Review. The pill no
        // longer sits in a fixed corner — it follows the month's line, which
        // moves with how much the column has to say — so a target pinned to
        // the top right in the layout file would miss it.
        LAST_REVIEW_HIT = new RectF(box);
        return left;
    }

    /** Emerald, the app's colour for a purchase already filed (emerald-100 / emerald-900). */
    private static final int NOTE_BG = Color.parseColor("#D1FAE5");
    private static final int NOTE_BG_DARK = Color.parseColor("#064E3B");
    private static final int NOTE_FG = Color.parseColor("#047857");
    private static final int NOTE_FG_DARK = Color.parseColor("#6EE7B7");

    /**
     * "N auto-filed", ending at `right`. The same pill as the review one, in
     * the app's filed-and-done green. Falls back to "✓ N" when the words do
     * not fit, and returns NaN having drawn nothing when even that does not:
     * the note is passing news, and a clipped one is worse than none.
     */
    private static float drawAutoFiledNote(
        Canvas canvas, int count, float right,
        float centreY, float room, float dp, Palette p
    ) {
        boolean dark = p == DARK;
        Paint label = new Paint(Paint.ANTI_ALIAS_FLAG);
        label.setTypeface(Typeface.create("sans-serif", Typeface.BOLD));
        label.setColor(dark ? NOTE_FG_DARK : NOTE_FG);
        label.setTextSize(13.5f * dp);

        float padX = 8f * dp;
        float padY = 4.5f * dp;
        String text = "\u2713 " + count + " auto-filed";
        float textW = label.measureText(text);
        if (textW + (padX * 2) > room) {
            text = "\u2713 " + count;
            textW = label.measureText(text);
            if (textW + (padX * 2) > room) return Float.NaN;
        }

        Paint pill = new Paint(Paint.ANTI_ALIAS_FLAG);
        pill.setStyle(Paint.Style.FILL);
        pill.setColor(dark ? NOTE_BG_DARK : NOTE_BG);

        Paint.FontMetrics lm = label.getFontMetrics();
        float h = (lm.descent - lm.ascent) + (padY * 2);
        float left = right - textW - (padX * 2);
        float top = centreY - (h / 2f);
        RectF box = new RectF(left, top, right, top + h);
        canvas.drawRoundRect(box, h / 2f, h / 2f, pill);
        canvas.drawText(text, left + padX, top + padY - lm.ascent, label);
        return left;
    }

    // ── Helpers ───────────────────────────────────────────────────────────

    /**
     * The app's own theme setting wins over the system's. A user who has forced
     * dark in-app should not get a light widget sitting beside a dark app.
     */
    private static Palette resolvePalette(JSONObject snapshot, boolean systemDark) {
        String theme = snapshot.optString("theme", "");
        if ("dark".equals(theme)) return DARK;
        if ("light".equals(theme)) return LIGHT;
        return systemDark ? DARK : LIGHT;
    }

    private static final class Slice {
        String name;
        double amount;
        int color;
        float midAngle;
        float sweep;
    }

    private static List<Slice> readSlices(JSONObject snapshot) {
        List<Slice> out = new ArrayList<>();
        JSONArray arr = snapshot.optJSONArray("slices");
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject o = arr.optJSONObject(i);
            if (o == null) continue;
            double amount = o.optDouble("amount", 0);
            if (amount <= 0) continue;
            Slice s = new Slice();
            s.name = o.optString("name", "Other");
            s.amount = amount;
            s.color = parseColorOr(o.optString("color", ""), colorForCategory(s.name));
            out.add(s);
        }
        return out;
    }

    private static int parseColorOr(String hex, int fallback) {
        try {
            return Color.parseColor(hex);
        } catch (Exception e) {
            return fallback;
        }
    }

    static int colorForCategory(String name) {
        for (String[] row : CATEGORY_COLORS) {
            if (row[0].equalsIgnoreCase(name)) return Color.parseColor(row[1]);
        }
        return Color.parseColor("#8a95a3");
    }

    /**
     * A category's icon in a disc of its own colour, for a legend row.
     *
     * The same mark the ring's arcs wear, so a row and its band are obviously
     * the same thing. Falls back to the filled disc on its own when the
     * drawable will not resolve — which is exactly what the row used to be, so
     * the worst case is the old appearance rather than an empty space.
     */
    private static void drawCategoryMark(Context context, Canvas canvas, Paint fill,
                                         String name, int color,
                                         float cx, float cy, float radius,
                                         float alpha, Palette p) {
        fill.setColor(color);
        fill.setAlpha(alpha255(alpha));
        canvas.drawCircle(cx, cy, radius, fill);
        fill.setAlpha(255);

        Drawable icon = iconFor(context, name);
        if (icon == null) return;
        // mutate() first, for the reason the arc chips give: the colour filter
        // would otherwise leak into the shared constant state and tint every
        // other user of the same resource.
        icon = icon.mutate();
        icon.setColorFilter(p.surface, PorterDuff.Mode.SRC_IN);
        icon.setAlpha(alpha255(alpha));
        int glyph = (int) Math.max(6f, radius * 1.15f);
        icon.setBounds(
            (int) (cx - glyph / 2f), (int) (cy - glyph / 2f),
            (int) (cx + glyph / 2f), (int) (cy + glyph / 2f));
        icon.draw(canvas);
    }

    /**
     * Resolved by name so a missing drawable degrades to a plain colour chip
     * rather than throwing inside a widget update, which the launcher would
     * surface as "Problem loading widget".
     */
    private static Drawable iconFor(Context context, String category) {
        String lower = category == null ? "" : category.toLowerCase(Locale.US);
        String res;
        // Shopping, Personal and Travel used to fall through to the generic
        // icon — three of the ten categories wearing the same mark as "Other"
        // while the app gave each of them its own. Their drawables are the
        // app's own paths, converted.
        //
        // The order below is getBudgetIcon()'s order, deliberately, down to
        // "services" being last. These are `contains` tests, so a household
        // that renames a category to something matching two of them ("Personal
        // Services") gets whichever comes first — and the phone answering that
        // differently from the app is the sort of drift nothing would catch.
        if (lower.contains("housing")) res = "ic_budget_housing";
        else if (lower.contains("groceries")) res = "ic_budget_groceries";
        else if (lower.contains("transport")) res = "ic_budget_transport";
        else if (lower.contains("leisure") || lower.contains("dining")) res = "ic_budget_leisure";
        else if (lower.contains("utilities")) res = "ic_budget_utilities";
        else if (lower.contains("shopping")) res = "ic_budget_shopping";
        else if (lower.contains("personal")) res = "ic_budget_personal";
        else if (lower.contains("travel")) res = "ic_budget_travel";
        else if (lower.contains("services")) res = "ic_budget_services";
        else res = "ic_budget_other";
        try {
            int id = context.getResources().getIdentifier(res, "drawable", context.getPackageName());
            if (id == 0) return null;
            return androidx.core.content.ContextCompat.getDrawable(context, id);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * The remaining balance, which always carries its cents.
     *
     * money() drops them past $1000 to keep a long figure inside a category
     * row. The balance has no such excuse — it is the one number the widget and
     * the app both print, and rounding it here while the app printed cents (or
     * the other way about) is the two of them disagreeing about the same
     * figure, which is exactly what a user notices. Its own formatter rather
     * than a flag on money(), so the space rule the rows depend on is not
     * changed by a decision about the balance.
     *
     * Pinned against DashboardBalanceSection by balanceCentsAgreement.test.ts.
     */
    // BALANCE_MONEY_BEGIN
    static String balanceMoney(double n) {
        String sign = n < 0 ? "-" : "";
        return String.format(Locale.US, "%s$%,.2f", sign, Math.abs(n));
    }
    // BALANCE_MONEY_END

    /** Matches lib/formatCurrency.ts, minus the cents when the number is large. */
    /** Package-private: the provider formats the same figures for TalkBack. */
    static String money(double n) {
        String sign = n < 0 ? "-" : "";
        double abs = Math.abs(n);
        if (abs >= 1000) {
            return String.format(Locale.US, "%s$%,.0f", sign, abs);
        }
        return String.format(Locale.US, "%s$%.2f", sign, abs);
    }

    private static float clamp(float v, float min, float max) {
        return Math.max(min, Math.min(max, v));
    }

    /** A 0–1 fade as a Paint alpha, which is what Canvas actually takes. */
    private static int alpha255(float fraction) {
        return (int) clamp(fraction * 255f, 0f, 255f);
    }
}
