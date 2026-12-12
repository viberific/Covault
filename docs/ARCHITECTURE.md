# Covault — architecture reference

Read `CLAUDE.md` first. That routes you to the right file. This document is the
deep detail for when you're already there and need to understand *why*.

Every dated claim below is either re-verified on **2026-08-01** against the live
schema export, or explicitly marked unverified. Nothing carries an old date
forward unchecked.

---

## 1. Repo layout

```
app/
  App.tsx                Root state, auth, routing (onboarding → dashboard → review → settings)
  index.tsx              Browser entry, shared providers and static-page routing
constants.ts             The 7 system budget categories + their fixed UUIDs
types.ts                 Domain types: User, BudgetCategory, Transaction, Toast, Recurrence, ...
index.css                Tailwind 4 entry, shared theme, keyframes + reduced motion
public/app-unavailable.html  Plain HTML recovery for Android startup errors

App/Components/
  Dashboard/                 Home, balance, lazy chart, vials and local hooks
  Review/                    Captured purchases, rows, action sheets and learned rules
  Transactions/              Manual entry, transaction items and actions
  Settings/sections/         Settings dialog and one file per settings section
  Onboarding/steps/          Setup router, progress and steps
  Tour/                      Guided tour, its steps and the demo screen
  Auth/, Notifications/, Subscription/, Updates/, Legal/
  ui/, shared/               Reusable controls, portals and visual pieces
  CalendarPicker/            Shared calendar control

app/hooks/, app/data/        App-wide lifecycle and user/household orchestration

App/Lib/
  capture/                   Capture pipeline, parsing, sources, holds and review queue
  vendors/                   Names, matching, vendor overrides and community rules
  transactions/              Recurrence, refunds, ordering and completed-entry validation
  budgets/, money/           Allocation and category palette; strict money parsing/formatting
  api/, auth/, cache/        Supabase boundaries, account/auth helpers and cached state
  native/, ai/               Capacitor bridges/widget snapshots and on-device extraction
  time/, navigation/, observability/, settings/, ui/
  hooks/                     Reusable interaction hooks
  <owner>/Tests/         Unit/component tests next to their owner

test/__tests__/regressions/  Cross-module and source-reading regression checks

native/android/            SOURCE for native code. scripts/sync-android.sh copies into android/
  NotificationListener.java  Capture + capture notification + tray suppression + widget delta
  CovaultNotificationPlugin.java  JS↔native bridge
  MainActivity.java          Parks notification-tap routes
  CovaultWidgetProvider.java / WidgetRenderer.java / WidgetDeltaStore.java
  res/                       Icons, widget layout, appwidget-provider XML

supabase/
  schema.sql                 New-database schema, generated from live (see docs/DATABASE_SETUP.md)
  migrations/                The record of changes; which are applied on live is in docs/DATABASE_SETUP.md
```

`android/` is generated and gitignored. It used to contain four *tracked* stale
copies of the Java — `NotificationListener.java` was 609 lines against the real
937 — which is exactly the kind of thing an AI opens by mistake. Removed
2026-08-01.

---

See `FOLDER_STRUCTURE.md` for public entry points, ownership and loading exceptions.

## 2. Notification capture

The highest-risk subsystem. Make small changes and back them with tests.

```
Android bank notification
  → NotificationListener.java (native, runs with the app closed)
      persist  → SharedPreferences queue, commit() so it means "on disk"
      notify   → Covault's own "$12.40 at X" notification
      dismiss  → tray suppression (on by default), only if both above succeeded
      then     → widget delta (guarded; may never affect the above)
  → JS: processNotificationWithAI()
      1. in-memory dedup
      2. duplicate check vs transactions
      3. AI extraction when regex confidence is low
      4. filter non-transactions (balance alerts, OTPs)
      5. duplicate check by vendor + amount
      5a. category: vendor overrides first, then AI guess
      6. insert  (caught_cleared: true if auto-file took it)
      6b. post-insert race recovery (rolls back a losing duplicate insert)
  → Review UI in app/components/review/
```

**The ordering is the safety property.** A dismissed bank notification cannot be
recovered by `scanActiveNotifications()`, so suppression is gated on: the toggle
is on, the notification came from a monitored bank app, an amount was parsed,
the notification is clearable, and Covault has *replaced* it — the queue write
committed and Covault's own notification is actually visible. Any failure leaves
the bank's notification alone.

An alert the listener judges is not a purchase (money coming in, a declined
charge, a hold, a statement or balance notice, a promo, or one the user told
Covault to ignore) has nothing posted in its place. With the toggle on it is
cleared too, once its queue write has committed (`hideNotAPurchase`); with the
toggle off it stays. A known recurring charge is a real purchase and always
stays, and an alert with no amount never reaches either path.

"Replaced" is remembered across passes (`secured_notifications`, written with
`commit()`), not inferred from whether this pass was a live post or a rescan.
A notification the listener first meets during a scan — the service was
restarted, the phone rebooted — gets announced and becomes dismissible; one
already announced is never announced twice but stays dismissible, so a
dismissal that failed the first time gets another chance.

**The gate with no symptom of its own is Covault's own notification.** Posting
it needs `POST_NOTIFICATIONS`, which is a different permission from notification
*access*, is denied until asked on Android 13+, and is reset by a reinstall —
including the ones a signing-key change forces. When it is missing, capture
still works and suppression silently never fires: purchases arrive in Review
while the tray never empties, and the toggle still reads "on". So the settings
screen asks `getCaptureNotificationStatus()` and says so, and turning capture on
now requests the permission (`requestPostNotifications()`) rather than waiting
for whichever budget alert happens to fire first.

**Auto-file** (`auto_accept_known_vendors`, off by default) files a capture
straight to its budget when a rule *the user wrote* matches at ≥90%. Scored by
coverage — `matchKey.length / vendorKey.length` — so a rule like `"tim"` scores
0.17 against `TIM HORTONS DOWNTOWN` and does not qualify. Deliberately gated on
the override match, never on the AI's extraction confidence: those measure
different things.

---

## 3. Home-screen widget

RemoteViews — no WebView, no JS — so the app's d3 chart is unreachable and the
donut is drawn natively on a Canvas. It also has **no Supabase session**, so it
cannot fetch.

- The app pushes a pre-computed snapshot to SharedPreferences whenever the
  figures change (`app/lib/native/widgetSnapshot.ts`, pushed from `Dashboard.tsx`).
- The native listener appends optimistic **deltas** for captures made with the
  app closed, so a purchase moves the donut within seconds. Only for a capture
  it also announced: a quiet one (price alert, user skip rule, known recurring)
  is one the pipeline will produce no row for, so a delta for it is a number
  from nowhere that sticks until the next app open.
- Render = snapshot + deltas newer than it and inside its month. A fresh
  snapshot prunes them, so an optimistic guess the pipeline later rejects
  self-corrects on next app open.
- A midnight `AlarmManager` alarm handles month rollover; a stale month renders
  empty rather than showing last month's figures under this month's name.
- The bitmap is clamped by **pixel count** (density ≤2×, ≤180k px ≈ 720 KB).
  RemoteViews cross a Binder transaction with a ~1 MB ceiling; a 4×2 widget at
  xxhdpi is ~990 KB as ARGB_8888 and throws on larger devices. Clamping the
  area rather than each axis also keeps the bitmap's aspect equal to the
  widget's, which is what stops `fitCenter` letterboxing it.
- Everything is sized in dp from the density actually used, not from the
  bitmap's dimensions. Deriving sizes from the bitmap capped all text at ~7 dp.
- Wide enough, and the donut moves left and a legend of the biggest categories
  fills the right — otherwise a third of the card is empty on either side.

---

## 4. Database

Eight live tables (checked 2026-10-03): `settings`, `transactions`, `budgets`,
`overrides`, `banks`, `notification_rules`, and the two community-rule tables
`rule_contributions` and `community_rules`. RLS on all of them,
`auth.uid()`-based. A partner sees your rows only through
`linked_partner_id()`, which requires both settings rows to point at each
other. `share_level` decides how much they see. `supabase/schema.sql` is
generated from live, and `docs/DATABASE_SETUP.md` records what was compared.

Enums: `Budgets` (Housing/Groceries/Leisure/Utilities/Transport/Services/Other,
plus the opt-in Shopping/Personal/Travel, matching `constants.ts`), `Type`
(Manual/Automatic), `Recurrence` (One-time/Biweekly/Monthly/Yearly, with
`Yearly` added by `2026_add_yearly_recurrence.sql`).

### Verified 2026-08-01

Present and correct: all 15 `transactions` columns the app writes (including
`caught_cleared`, `confidence`, `source`, `raw_notification`); `overrides`
`match_key`/`match_type`/`updated_at`; `budgets."Visible"` with a capital V.

`2026_08_01_sync_schema_to_app.sql` added `settings.smart_notifications_enabled`,
`auto_accept_known_vendors`, `haptics_enabled`; fixed the
`subscription_status DEFAULT false` contradiction; and installed the partner
linking functions.

### Partner linking runs through RPCs, not REST

`settings` is RLS-gated to your own row, but linking has to touch the *other*
person's row. The old REST calls failed invisibly: the lookup returned zero rows
and the write returned `UPDATE 0` with no error. Loosening the policy cannot fix
it — RLS decides row-by-row and cannot see the client's WHERE clause, so any
policy permissive enough for a code lookup would expose every account's email.

So: `link_partner_by_code(p_code)`, `link_partner_by_email(p_email)`,
`unlink_partner()` — SECURITY DEFINER, pinned `search_path`, granted to
`authenticated`, revoked from PUBLIC. `budgeting_solo` stays client-side: it's a
per-user display preference and each side owns its own row for it.

### Known, deliberate, or unresolved

- **`pending_transactions` is gone** (2026-09). It described a table the
  database never had, so the read could not return a row, the queue was
  permanently empty, and the approve/reject/clear handlers built on it were
  unreachable. The references, the type and the second-phase dedup that only
  ran over that queue have all been removed. The queue that survives a closed
  app is the native SharedPreferences one.
- **`ensureDefaultBudgets`' retry looks dead and is not.** Its fallback posts
  `user_id`/`category`/`limit_amount`/`visible`, which this database does not
  have — but the column-name fallbacks are load-bearing across vaults with the
  other spelling. See the invariant in CLAUDE.md before removing it.
- **Theme default disagrees.** `settings.theme_selected` defaults to `'dark'`;
  the app's in-memory default is `'light'`. A new user renders light, then flips.
- **`budgets` uniqueness** is the table constraint `unique_user_budget`
  (`user_uuid, budget`), checked on live 2026-10-03. An earlier note here said
  it was a bare index; it is not. `ON CONFLICT` works either way.
- **`notification_rules.pattern_type`** allows only `exact`/`contains` — narrower
  than `overrides.match_type`, which also allows `prefix`.
- **Dead functions (checked 2026-10-03):** `get_my_partner_id` is gone.
  `generate_transaction_hash` and `update_updated_at_column` are still on
  live, unused by the app and open to signed-out callers; `match_vendor` is
  dropped by `2026_12_release_previous_partner.sql`. None of them is SECURITY
  DEFINER. See the loose ends in `docs/DATABASE_SETUP.md`.

### Tools

`scripts/verify-schema.sh` builds a throwaway copy from `schema.sql` in Docker,
prints its fingerprint (`scripts/schema-fingerprint.sql`) for comparison with
live, and runs the access-rule checks (`scripts/rls-check.sql`) as signed-in
test accounts. The read-only Supabase connection runs the same fingerprint
against live. The older `scripts/introspect_schema.sql` and
`scripts/check_schema_drift.sh` predate that, and they check less: no
policies, grants or function bodies.

---

## 5. Money model

- **Refund** = `amount < 0` and `is_income !== true`. `app/lib/transactions/refundMatching.ts`
  pairs it to an expense (same vendor, same |amount|, same budget, ≤30 days),
  hides the refund from every list, strikes through the matched expense, and
  lets the negative amount reduce the budget total.
- **Recurring** — display-only, never written to the database.
  `app/lib/transactions/projectedTransactions.ts` projects 3 months ahead; occurrences earlier in
  the current month are solidified to `is_projected: false` so they count in the
  dashboard total. There used to be a second system (`lib/recurringExecutor.ts`)
  that inserted a real row per due date; it double-counted every subscription
  against the projection and filled the review queue daily, and was removed.
  Rows already in the DB carrying `source: 'executor'` are still skipped as
  projection sources so history keeps rendering correctly.
- **`transaction.budget_id`** is the app's UUID; the DB column
  `transactions.budget` is the enum name. `transactionMappers.ts` translates.
- Refunds, income and projected rows are excluded from CSV export.

---

## 6. Subscriptions

`app/lib/auth/entitlement.ts`'s `getEntitlementStatus` is the single source of truth,
read once in `App.tsx` and applied to the whole app — there is no per-feature
gating (`PremiumGate`/`SubscribeModal` exist but are unused dead code left
over from an earlier, abandoned per-feature design; do not wire them back up).
Access is: `is_tester` OR `subscription_status === 'active'` OR now <
`trial_ends_at`. Anything else is `SubscriptionRequired`, a full-screen lock —
no dashboard, no data entry, nothing else reachable — with a "Sign out" escape
hatch. $6.99/month, one-month trial, granted by `handle_new_user()` on signup
and managed by the app, not by Google Play. `trial_consumed` means it never
resets across logout, reinstall or device change.

A third state, `'checking'`, exists deliberately: `useAuthState.ts`'s
`mapUser()` sets `authState` to `'authenticated'` before the DB load that
fills in `is_tester`/`subscription_status`/`trial_ends_at` has returned, so
treating "not loaded yet" as "not entitled" would flash the lock screen at
every sign-in. `getEntitlementStatus` reads all-three-fields-undefined as
still loading and returns `'checking'`, which renders a plain loader instead.

`is_tester` (`settings.is_tester`, added by
`2026_09_trial_and_tester_flag.sql`) is a manual, permanent exemption with no
admin UI — flipped by hand in the database for accounts that should never be
asked to pay. Do not build a self-serve way to set it; it is deliberately a
one-off DB write, not a feature.

Google Play Billing is **not implemented** — no billing plugin is installed,
`SubscriptionRequired`'s "Subscribe" button currently just says so rather than
attempting a fake purchase. The purchase flow, server-side receipt
verification and RTDN handling are all still to be built, and are blocked on
Play Console: a real subscription product has to exist there first.

---

## 7. Testing and verification

`npm run verify` = `typecheck` + `typecheck:unused` + `vitest run` + `build`.

Several tests exist specifically to catch *silent* drift, and are worth knowing
about before you change the thing they guard:

| Test | Catches |
|---|---|
| `tailwindAnimatePlugin.test.ts` | The plugin being removed while ~40 of its classes are still used |
| `widgetPalette.test.ts` | The Java widget palette drifting from `budgetColors.ts` |
| `widgetAutoFileThreshold.test.ts` | The Java auto-file threshold drifting from the TS constant |
| `caughtTransactionOps.test.ts` | Undo no longer being the exact inverse of file |
| `bulkAccept.test.ts` | Bulk accept picking up AI guesses instead of user rules |

**CI never runs the app.** Capture, suppression, on-device AI, the widget,
haptics and anything visual can only be verified on a device or in `npm run dev`.
