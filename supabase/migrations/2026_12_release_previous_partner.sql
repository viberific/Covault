-- Migration: linking a new partner releases the old one, and the unused
-- match_vendor function is removed.
--
-- 1. link_partner_by_code overwrote the partner pointer on the two accounts
--    being linked but left the PREVIOUS partner of either account pointing at
--    them. That person's settings went on naming a partner who had moved on,
--    and their app kept showing them as linked. Reads were already safe (every
--    partner policy requires both rows to point at each other), so nothing
--    leaked; the fix is that a previous partner who still points back is now
--    cleared, exactly as unlink_partner clears the other side. Arguments,
--    return shape, security and grants are unchanged.
--
-- 2. public.match_vendor was never called by the app (matching runs on the
--    phone), was open to signed-out callers, and its key normalisation
--    lower-cased after stripping, so names with capitals never matched. It is
--    dropped. See docs/DATABASE_SETUP.md "Loose ends".
--
-- Applied to live 2026-12-06 as `release_previous_partner`. Safe to run more
-- than once.

BEGIN;

CREATE OR REPLACE FUNCTION public.link_partner_by_code(p_code text)
 RETURNS TABLE(partner_id uuid, partner_name text, partner_email text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_my_name text; v_my_email text; v_my_old uuid;
  v_other_id uuid; v_other_name text; v_other_email text; v_other_old uuid;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_code IS NULL OR btrim(p_code) = '' THEN RAISE EXCEPTION 'Invalid or expired link code'; END IF;
  SELECT s.name, s.email, s.partner_id INTO v_my_name, v_my_email, v_my_old
    FROM public.settings s WHERE s.user_id = v_me;
  SELECT s.user_id, s.partner_id INTO v_other_id, v_other_old
    FROM public.settings s
   WHERE upper(s.link_code) = upper(btrim(p_code))
     AND s.link_code_expires_at > now()
     AND s.user_id <> v_me
   FOR UPDATE;
  IF v_other_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired link code'; END IF;
  UPDATE public.settings s
     SET partner_id = v_me, partner_name = v_my_name, partner_email = v_my_email,
         link_code = NULL, link_code_expires_at = NULL
   WHERE s.user_id = v_other_id
  RETURNING s.name, s.email INTO v_other_name, v_other_email;
  UPDATE public.settings s
     SET partner_id = v_other_id, partner_name = v_other_name, partner_email = v_other_email
   WHERE s.user_id = v_me;
  -- A previous partner of either side who still points back is released, so
  -- they are not left believing they share a vault with someone who moved on.
  -- Only a row that points back is touched, as in unlink_partner.
  UPDATE public.settings s
     SET partner_id = NULL, partner_name = NULL, partner_email = NULL
   WHERE s.user_id IN (v_my_old, v_other_old)
     AND s.user_id NOT IN (v_me, v_other_id)
     AND s.partner_id IN (v_me, v_other_id);
  RETURN QUERY SELECT v_other_id, v_other_name, v_other_email;
END;
$function$;

DROP FUNCTION IF EXISTS public.match_vendor(uuid, text);

COMMIT;
