-- Migration: the access rules ask who is signed in once per query, not once
-- per row, and the copies of indexes nothing needs are gone.
--
-- Nobody gains or loses access to anything. Every rule below keeps the
-- condition it had; only how often Postgres works it out changes.
--
-- 1. Rules on budgets, notification_rules, overrides, rule_contributions,
--    settings and transactions called auth.uid() for every row they looked at.
--    Wrapped in a SELECT, it is worked out once and reused.
--
-- 2. budgets, overrides and transactions each had two SELECT rules, "mine" and
--    "my partner's", and both ran on every read. They are now one rule with
--    the same two halves. The partner half still goes through
--    linked_partner_id(), which needs BOTH settings rows to point at each
--    other, and partner_share_level(), which hides individual purchases and
--    rules at the category and total levels.
--
-- 3. overrides, settings and transactions each carried a second unique index
--    on their primary key, and community_rules a plain copy of its own. Every
--    write kept both up to date. The primary keys stay.
--
-- 4. idx_transactions_user_vendor_amount and idx_rule_contributions_match_key
--    have never been used by a query (Supabase's index statistics, checked
--    2026-12-24). idx_transactions_user_vendor still covers a vendor lookup.
--
-- 5. settings.partner_id had no index, so unlinking and account deletion
--    looked through every settings row to find who points at whom.
--
-- Applied to live 2026-12-24 as `faster_access_rules`. Safe to run more than
-- once. Before that, a copy of the old schema with this file applied was
-- compared with one built from schema.sql (identical), and five test accounts
-- at all three sharing levels could read, change, delete and insert exactly
-- what they could before.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 1 and 2. Budgets --------------------------------------------------------
ALTER POLICY "Users can insert own budgets" ON public.budgets
  WITH CHECK (user_uuid = (SELECT auth.uid()));
ALTER POLICY "Users can update own budgets" ON public.budgets
  USING (user_uuid = (SELECT auth.uid()))
  WITH CHECK (user_uuid = (SELECT auth.uid()));

DROP POLICY IF EXISTS "Users can view own and partner budgets" ON public.budgets;
CREATE POLICY "Users can view own and partner budgets" ON public.budgets
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    user_uuid = (SELECT auth.uid())
    OR user_uuid = (SELECT public.linked_partner_id())
  );
DROP POLICY IF EXISTS "Users can view own budgets" ON public.budgets;
DROP POLICY IF EXISTS "Users can view partner budgets" ON public.budgets;

-- Notification rules ------------------------------------------------------
ALTER POLICY "Users can delete own notification rules" ON public.notification_rules
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can insert own notification rules" ON public.notification_rules
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can update own notification rules" ON public.notification_rules
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can view own notification rules" ON public.notification_rules
  USING ((SELECT auth.uid()) = user_id);

-- Vendor rules ------------------------------------------------------------
ALTER POLICY "Users can delete own overrides" ON public.overrides
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can update own vendor overrides" ON public.overrides
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can upsert own vendor overrides" ON public.overrides
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view own and partner overrides" ON public.overrides;
CREATE POLICY "Users can view own and partner overrides" ON public.overrides
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (
      user_id = (SELECT public.linked_partner_id())
      AND (SELECT public.partner_share_level()) = 'transactions'
    )
  );
DROP POLICY IF EXISTS "Users can view own vendor overrides" ON public.overrides;
DROP POLICY IF EXISTS "Users can view partner overrides" ON public.overrides;

-- Community contributions -------------------------------------------------
ALTER POLICY "Households can amend their contribution" ON public.rule_contributions
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Households can contribute" ON public.rule_contributions
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Households can see their own contributions" ON public.rule_contributions
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Households can withdraw" ON public.rule_contributions
  USING ((SELECT auth.uid()) = user_id);

-- Settings ----------------------------------------------------------------
ALTER POLICY "Users can insert own settings" ON public.settings
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can update own settings" ON public.settings
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can view own settings" ON public.settings
  USING ((SELECT auth.uid()) = user_id);

-- Transactions ------------------------------------------------------------
ALTER POLICY "Users can delete own transactions" ON public.transactions
  USING ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can insert own transactions" ON public.transactions
  WITH CHECK ((SELECT auth.uid()) = user_id);
ALTER POLICY "Users can update own transactions" ON public.transactions
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view own and partner transactions" ON public.transactions;
CREATE POLICY "Users can view own and partner transactions" ON public.transactions
  AS PERMISSIVE FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (
      user_id = (SELECT public.linked_partner_id())
      AND (SELECT public.partner_share_level()) = 'transactions'
    )
  );
DROP POLICY IF EXISTS "Users can view own transactions" ON public.transactions;
DROP POLICY IF EXISTS "Users can view partner transactions" ON public.transactions;

-- 3. Second copies of a primary key ---------------------------------------
ALTER TABLE public.overrides    DROP CONSTRAINT IF EXISTS overrides_id_key;
ALTER TABLE public.settings     DROP CONSTRAINT IF EXISTS settings_user_id_key;
ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_id_key;
DROP INDEX IF EXISTS public.idx_community_rules_key;

-- 4. Indexes no query has used --------------------------------------------
DROP INDEX IF EXISTS public.idx_transactions_user_vendor_amount;
DROP INDEX IF EXISTS public.idx_rule_contributions_match_key;

-- 5. The missing one ------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_settings_partner_id ON public.settings USING btree (partner_id);

COMMIT;
