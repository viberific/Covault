-- Migration: one purchase can be split between two categories.
--
-- A purchase stays ONE row. `amount` is still the full charge and `budget` the
-- first category; the two new columns say how much of it went to a second
-- category. Keeping the row whole is deliberate: every duplicate check and
-- refund match compares what the bank announced against `amount`, and two
-- rows would each look like a different purchase from the charge announced
-- again a minute later. See app/lib/transactions/splitPurchase.ts.
--
-- 1. transactions.split_budget / split_amount, both empty for an ordinary
--    purchase. A check keeps them honest: both set or both empty, the second
--    share more than nothing and less than the whole charge, and a second
--    category different from the first.
--
-- 2. partner_month_summary, at the "category totals" sharing level, counts
--    each share in its own category. Without this a partner's split $67.50
--    would reach this phone as $67.50 of Groceries. The "total only" level
--    already sums whole charges and is unchanged, as are the arguments,
--    return shape, security and grants.
--
-- Applied to live 2026-12-06 as `split_purchases`, after
-- `partner_summary_skips_refunded`. Safe to run more than once. On a database
-- without it, choosing a second category shows that the split could not be
-- saved, and nothing else changes.

BEGIN;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS split_budget public."Budgets",
  ADD COLUMN IF NOT EXISTS split_amount numeric(12,2);

COMMENT ON COLUMN public.transactions.split_budget IS 'Second category of a split purchase, or NULL. The rest of amount stays under budget.';
COMMENT ON COLUMN public.transactions.split_amount IS 'The share of amount filed under split_budget, or NULL. amount is always the full charge.';

ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_split_check;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_split_check CHECK (
  (split_budget IS NULL AND split_amount IS NULL)
  OR (
    split_budget IS NOT NULL
    AND split_amount IS NOT NULL
    AND split_amount > 0
    AND split_amount < amount
    AND split_budget <> budget
  )
);

CREATE OR REPLACE FUNCTION public.partner_month_summary(p_month text)
 RETURNS TABLE(share_level text, budget text, total numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_partner uuid; v_level text;
BEGIN
  IF p_month IS NULL OR p_month !~ '^\d{4}-\d{2}$' THEN
    RAISE EXCEPTION 'Month must look like 2026-09';
  END IF;
  v_partner := public.linked_partner_id();
  IF v_partner IS NULL THEN RETURN; END IF;
  v_level := public.partner_share_level();
  IF v_level IS NULL OR v_level = 'transactions' THEN RETURN; END IF;
  IF v_level = 'categories' THEN
    RETURN QUERY
      SELECT v_level, shares.budget, SUM(shares.amount)::numeric
        FROM (
          SELECT t.budget::text AS budget, t.amount - COALESCE(t.split_amount, 0) AS amount
            FROM public.transactions t
           WHERE t.user_id = v_partner AND to_char(t.date, 'YYYY-MM') = p_month AND t.is_projected = false AND t.refunded = false
          UNION ALL
          SELECT t.split_budget::text, t.split_amount
            FROM public.transactions t
           WHERE t.user_id = v_partner AND to_char(t.date, 'YYYY-MM') = p_month AND t.is_projected = false AND t.refunded = false
             AND t.split_budget IS NOT NULL
        ) shares
       GROUP BY shares.budget;
  ELSE
    RETURN QUERY
      SELECT v_level, NULL::text, COALESCE(SUM(t.amount), 0)::numeric
        FROM public.transactions t
       WHERE t.user_id = v_partner AND to_char(t.date, 'YYYY-MM') = p_month AND t.is_projected = false AND t.refunded = false;
  END IF;
END;
$function$;

COMMIT;
