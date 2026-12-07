-- Migration: a purchase can carry a photo of its receipt.
--
-- 1. transactions.receipt_path: where the photo is kept in Storage, or NULL.
--    The path always starts with the owner's own id ("<user_id>/<file>.jpg"),
--    which is what the Storage rules below key on; the check makes a row that
--    points into someone else's folder impossible to write.
--
-- 2. A private "receipts" bucket. JPEG only, 5 MB at most (the app sends a
--    resized photo of a few hundred kilobytes). Not public: every read goes
--    through the rules below with the reader's own session.
--
-- 3. Storage rules, the same as for purchases themselves: the owner may read,
--    add, replace and delete their own receipts; a linked partner may READ
--    them only while the owner shares purchases ("transactions" level), the
--    same condition "Users can view partner transactions" uses. Nobody else
--    can read or list them.
--
-- A receipt is removed by the app when its purchase is deleted, when it is
-- taken off the purchase, and before an account is deleted (Storage files
-- cannot be removed from SQL).
--
-- Applied to live 2026-12-07 as `receipts`. Safe to run more than once.

BEGIN;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS receipt_path text;

COMMENT ON COLUMN public.transactions.receipt_path IS 'Storage path of the receipt photo in the receipts bucket ("<user_id>/<file>.jpg"), or NULL.';

ALTER TABLE public.transactions DROP CONSTRAINT IF EXISTS transactions_receipt_path_check;
ALTER TABLE public.transactions ADD CONSTRAINT transactions_receipt_path_check CHECK (
  receipt_path IS NULL
  OR (left(receipt_path, length(user_id::text) + 1) = user_id::text || '/' AND length(receipt_path) <= 200)
);

DO $storage$
BEGIN
  -- A plain Postgres (scripts/verify-schema.sh) has no Storage schema.
  IF to_regclass('storage.buckets') IS NULL THEN
    RETURN;
  END IF;

  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('receipts', 'receipts', false, 5242880, ARRAY['image/jpeg'])
  ON CONFLICT (id) DO UPDATE
    SET public = false, file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg'];

  DROP POLICY IF EXISTS "Receipts: owner reads" ON storage.objects;
  DROP POLICY IF EXISTS "Receipts: partner reads when purchases are shared" ON storage.objects;
  DROP POLICY IF EXISTS "Receipts: owner adds" ON storage.objects;
  DROP POLICY IF EXISTS "Receipts: owner replaces" ON storage.objects;
  DROP POLICY IF EXISTS "Receipts: owner deletes" ON storage.objects;

  CREATE POLICY "Receipts: owner reads" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

  CREATE POLICY "Receipts: partner reads when purchases are shared" ON storage.objects
    FOR SELECT TO authenticated
    USING (
      bucket_id = 'receipts'
      AND (storage.foldername(name))[1] = (SELECT public.linked_partner_id())::text
      AND (SELECT public.partner_share_level()) = 'transactions'
    );

  CREATE POLICY "Receipts: owner adds" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

  CREATE POLICY "Receipts: owner replaces" ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text)
    WITH CHECK (bucket_id = 'receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);

  CREATE POLICY "Receipts: owner deletes" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'receipts' AND (storage.foldername(name))[1] = (SELECT auth.uid())::text);
END
$storage$;

COMMIT;
