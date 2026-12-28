-- =============================================================================
-- Migration 0010: Batch 1.5C — Fix PL/pgSQL 42702 Ambiguity in
--                 public.ensure_customer_profile()
-- Purpose:
--   Resolve PostgreSQL SQLSTATE 42702 ("column reference is ambiguous") defects
--   discovered during Batch 1.5C live verification of public.ensure_customer_profile():
--     1. `WHERE id = v_uid AND role = 'customer'::public.app_role` collided with
--        the RETURNS TABLE output parameter `role`.
--     2. `ON CONFLICT (profile_id) DO UPDATE` collided with the RETURNS TABLE
--        output parameter `profile_id`.
--   Remediation:
--     - Preserve exact function signature, return columns, SECURITY DEFINER,
--       SET search_path = '', REVOKE/GRANT privileges, and all authorization,
--       idempotency, suspended-account, and phone_verified rules.
--     - Add `#variable_conflict use_column` (all local variables use `v_*` and
--       all input parameters use `p_*`).
--     - Qualify every SQL table column reference using explicit table aliases
--       (`p` for public.profiles, `c` for public.customers).
--     - Replace column-list conflict targets with verified, unambiguous table
--       constraint names (`profiles_pkey` and `customers_profile_id_key` from
--       migration 0002).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.ensure_customer_profile(
  p_display_name TEXT DEFAULT NULL,
  p_contact_phone TEXT DEFAULT NULL
)
RETURNS TABLE (
  customer_id UUID,
  profile_id UUID,
  role public.app_role,
  display_name TEXT,
  contact_phone TEXT,
  phone_verified BOOLEAN,
  is_guest BOOLEAN,
  customer_status public.account_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid UUID := auth.uid();
  v_is_anonymous BOOLEAN := COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE);
  v_existing_role public.app_role;
  v_existing_status public.account_status;
  v_existing_customer_status public.account_status;
  v_clean_name TEXT;
  v_clean_phone TEXT;
  v_profile_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to initialize a customer session.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_name := NULLIF(pg_catalog.btrim(p_display_name), '');
  IF v_clean_name IS NOT NULL AND pg_catalog.char_length(v_clean_name) > 80 THEN
    RAISE EXCEPTION 'Display name exceeds maximum length of 80 characters.'
      USING ERRCODE = '22001';
  END IF;

  v_clean_phone := NULLIF(pg_catalog.btrim(p_contact_phone), '');
  IF v_clean_phone IS NOT NULL AND (
    pg_catalog.char_length(v_clean_phone) < 7 OR pg_catalog.char_length(v_clean_phone) > 25
  ) THEN
    RAISE EXCEPTION 'Contact phone must be between 7 and 25 characters.'
      USING ERRCODE = '22023';
  END IF;

  SELECT p.role, p.account_status
  INTO v_existing_role, v_existing_status
  FROM public.profiles AS p
  WHERE p.id = v_uid;

  IF FOUND THEN
    IF v_existing_role IS DISTINCT FROM 'customer'::public.app_role THEN
      RAISE EXCEPTION 'This account is not a customer account.'
        USING ERRCODE = '42501';
    END IF;
    IF v_existing_status IS DISTINCT FROM 'active'::public.account_status THEN
      RAISE EXCEPTION 'Customer account is not active.'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    -- Only verified Supabase anonymous users may self-initialize a new customer profile
    IF NOT v_is_anonymous THEN
      RAISE EXCEPTION 'New customer profile provisioning requires an anonymous Supabase Auth session.'
        USING ERRCODE = '42501';
    END IF;

    v_profile_name := CASE
      WHEN v_clean_name IS NOT NULL AND pg_catalog.char_length(v_clean_name) >= 2 THEN v_clean_name
      ELSE 'Guest Customer'
    END;

    INSERT INTO public.profiles AS p (id, role, account_status, full_name)
    VALUES (
      v_uid,
      'customer'::public.app_role,
      'active'::public.account_status,
      v_profile_name
    )
    ON CONFLICT ON CONSTRAINT profiles_pkey DO NOTHING;

    -- Re-verify role and status after idempotent insert to defend against concurrent races
    SELECT p.role, p.account_status
    INTO v_existing_role, v_existing_status
    FROM public.profiles AS p
    WHERE p.id = v_uid;

    IF v_existing_role IS DISTINCT FROM 'customer'::public.app_role
       OR v_existing_status IS DISTINCT FROM 'active'::public.account_status THEN
      RAISE EXCEPTION 'Customer profile verification failed.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Verify any existing customer row is still active before updating it
  SELECT c.status
  INTO v_existing_customer_status
  FROM public.customers AS c
  WHERE c.profile_id = v_uid;

  IF FOUND AND v_existing_customer_status IS DISTINCT FROM 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive customer accounts cannot be updated.'
      USING ERRCODE = '42501';
  END IF;

  -- Update profile full_name if a valid display name (>= 2 chars) was supplied
  IF v_clean_name IS NOT NULL AND pg_catalog.char_length(v_clean_name) >= 2 THEN
    UPDATE public.profiles AS p
    SET full_name = v_clean_name,
        updated_at = pg_catalog.now()
    WHERE p.id = v_uid
      AND p.role = 'customer'::public.app_role
      AND p.account_status = 'active'::public.account_status;
  END IF;

  -- Idempotent customer record creation/update targeting verified UNIQUE constraint customers_profile_id_key
  INSERT INTO public.customers AS c (
    profile_id,
    display_name,
    contact_phone,
    phone_verified,
    is_guest,
    status
  )
  VALUES (
    v_uid,
    v_clean_name,
    v_clean_phone,
    FALSE,
    v_is_anonymous,
    'active'::public.account_status
  )
  ON CONFLICT ON CONSTRAINT customers_profile_id_key DO UPDATE
  SET display_name = COALESCE(EXCLUDED.display_name, c.display_name),
      contact_phone = COALESCE(EXCLUDED.contact_phone, c.contact_phone),
      phone_verified = CASE
        WHEN EXCLUDED.contact_phone IS NOT NULL
             AND EXCLUDED.contact_phone IS DISTINCT FROM c.contact_phone
        THEN FALSE
        ELSE c.phone_verified
      END,
      updated_at = pg_catalog.now()
  WHERE c.status = 'active'::public.account_status;

  RETURN QUERY
  SELECT
    c.id AS customer_id,
    c.profile_id,
    p.role,
    c.display_name,
    c.contact_phone,
    c.phone_verified,
    c.is_guest,
    c.status AS customer_status
  FROM public.customers AS c
  INNER JOIN public.profiles AS p ON p.id = c.profile_id
  WHERE c.profile_id = v_uid
    AND p.account_status = 'active'::public.account_status
    AND c.status = 'active'::public.account_status
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) TO authenticated;
