-- =============================================================================
-- Migration 0007: Stage 1.5A — Customer Identity & Anonymous Auth Remediation
-- Purpose:
--   1. Replace disconnected custom HMAC guest sessions (app.customer_id) with
--      Supabase Anonymous Auth (auth.uid() + is_anonymous JWT claim).
--   2. Link each anonymous customer idempotently to:
--        - public.profiles (id = auth.uid(), role = 'customer')
--        - public.customers (profile_id = auth.uid(), phone_verified = FALSE)
--   3. Derive customer ownership in RLS strictly from auth.uid() via a private
--      SECURITY DEFINER helper in non-exposed schema app_private.
--   4. Enable authenticated anonymous customers to use Supabase Realtime with
--      RLS enforced via their Supabase Auth JWT.
--   5. Drop obsolete custom guest-session table and functions additively while
--      preserving historical migrations 0001-0006 untouched.
-- =============================================================================

-- 1. Create private schema for internal RLS helpers (not exposed by PostgREST)
CREATE SCHEMA IF NOT EXISTS app_private;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC;
GRANT USAGE ON SCHEMA app_private TO authenticated, service_role;

-- 2. Track submitted customer phone numbers explicitly as unverified
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_customers_profile_active
  ON public.customers (profile_id)
  WHERE profile_id IS NOT NULL AND status = 'active';

-- 3. Trusted customer identity helper derived strictly from auth.uid()
--    Requires active profile with role = 'customer' AND active customer row.
CREATE OR REPLACE FUNCTION app_private.current_customer_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id
  FROM public.customers c
  INNER JOIN public.profiles p ON p.id = c.profile_id
  WHERE c.profile_id = auth.uid()
    AND p.role = 'customer'::public.app_role
    AND p.account_status = 'active'::public.account_status
    AND c.status = 'active'::public.account_status
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app_private.current_customer_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.current_customer_id() TO authenticated, service_role;

-- 4. Server-controlled, idempotent customer profile & record provisioning RPC
--    - Callable by authenticated Supabase users via ordinary RLS client (not service_role).
--    - Derives user identity strictly from auth.uid() and auth.jwt() ->> 'is_anonymous'.
--    - Hardcodes role = 'customer'; never accepts role or customer_id from caller input.
--    - Rejects non-customer accounts (riders / admins).
--    - Protects against duplicate records via ON CONFLICT constraints.
--    - Never marks submitted phone numbers as verified.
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
DECLARE
  v_uid UUID := auth.uid();
  v_is_anonymous BOOLEAN := COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE);
  v_existing_role public.app_role;
  v_existing_status public.account_status;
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
  FROM public.profiles p
  WHERE p.id = v_uid;

  IF FOUND THEN
    IF v_existing_role <> 'customer'::public.app_role THEN
      RAISE EXCEPTION 'This account is not a customer account.'
        USING ERRCODE = '42501';
    END IF;
    IF v_existing_status <> 'active'::public.account_status THEN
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

    INSERT INTO public.profiles (id, role, account_status, full_name)
    VALUES (
      v_uid,
      'customer'::public.app_role,
      'active'::public.account_status,
      v_profile_name
    )
    ON CONFLICT (id) DO NOTHING;

    -- Re-verify role after idempotent insert to defend against concurrent races
    SELECT p.role, p.account_status
    INTO v_existing_role, v_existing_status
    FROM public.profiles p
    WHERE p.id = v_uid;

    IF v_existing_role <> 'customer'::public.app_role
       OR v_existing_status <> 'active'::public.account_status THEN
      RAISE EXCEPTION 'Customer profile verification failed.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Update profile full_name if a valid display name (>= 2 chars) was supplied
  IF v_clean_name IS NOT NULL AND pg_catalog.char_length(v_clean_name) >= 2 THEN
    UPDATE public.profiles
    SET full_name = v_clean_name,
        updated_at = pg_catalog.now()
    WHERE id = v_uid
      AND role = 'customer'::public.app_role;
  END IF;

  -- Idempotent customer record creation/update linked via UNIQUE(profile_id)
  INSERT INTO public.customers (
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
  ON CONFLICT (profile_id) DO UPDATE
  SET display_name = COALESCE(EXCLUDED.display_name, public.customers.display_name),
      contact_phone = COALESCE(EXCLUDED.contact_phone, public.customers.contact_phone),
      phone_verified = CASE
        WHEN EXCLUDED.contact_phone IS NOT NULL
             AND EXCLUDED.contact_phone IS DISTINCT FROM public.customers.contact_phone
        THEN FALSE
        ELSE public.customers.phone_verified
      END,
      updated_at = pg_catalog.now();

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
  FROM public.customers c
  INNER JOIN public.profiles p ON p.id = c.profile_id
  WHERE c.profile_id = v_uid
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) TO authenticated;

-- 5. Revoke unauthenticated anon writes on customer marketplace tables
REVOKE INSERT, UPDATE, DELETE ON public.customers FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.ride_requests FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.offers FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.events FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.feedback FROM anon;

-- 6. Replace all customer RLS policies to derive ownership from auth.uid()
--    via app_private.current_customer_id() (removing app.customer_id dependency).

-- 6a. customers
DROP POLICY IF EXISTS "customers_select_own_or_admin" ON public.customers;
CREATE POLICY "customers_select_own_or_admin"
  ON public.customers FOR SELECT
  TO authenticated
  USING (
    id = app_private.current_customer_id()
    OR public.is_active_admin()
  );

DROP POLICY IF EXISTS "customers_update_own" ON public.customers;
CREATE POLICY "customers_update_own"
  ON public.customers FOR UPDATE
  TO authenticated
  USING (id = app_private.current_customer_id())
  WITH CHECK (
    id = app_private.current_customer_id()
    AND profile_id = auth.uid()
    AND status = 'active'::public.account_status
    AND phone_verified = FALSE
  );

-- 6b. ride_requests
DROP POLICY IF EXISTS "ride_requests_customer_select_own" ON public.ride_requests;
CREATE POLICY "ride_requests_customer_select_own"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (customer_id = app_private.current_customer_id());

DROP POLICY IF EXISTS "ride_requests_customer_insert_own" ON public.ride_requests;
CREATE POLICY "ride_requests_customer_insert_own"
  ON public.ride_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    customer_id = app_private.current_customer_id()
    AND vehicle_type = 'okada'
    AND status IN ('draft'::public.ride_request_status, 'open'::public.ride_request_status)
    AND matched_rider_id IS NULL
    AND agreed_fare_ngn IS NULL
    AND customer_agreed_at IS NULL
    AND rider_agreed_at IS NULL
  );

DROP POLICY IF EXISTS "ride_requests_customer_update_own" ON public.ride_requests;
CREATE POLICY "ride_requests_customer_update_own"
  ON public.ride_requests FOR UPDATE
  TO authenticated
  USING (customer_id = app_private.current_customer_id())
  WITH CHECK (
    customer_id = app_private.current_customer_id()
    AND vehicle_type = 'okada'
  );

-- 6c. offers
DROP POLICY IF EXISTS "offers_customer_select_own_requests" ON public.offers;
CREATE POLICY "offers_customer_select_own_requests"
  ON public.offers FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
    )
  );

DROP POLICY IF EXISTS "offers_customer_insert_own_requests" ON public.offers;
CREATE POLICY "offers_customer_insert_own_requests"
  ON public.offers FOR INSERT
  TO authenticated
  WITH CHECK (
    actor_type = 'customer'::public.offer_actor_type
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
    )
  );

-- 6d. events
DROP POLICY IF EXISTS "events_customer_select_own_requests" ON public.events;
CREATE POLICY "events_customer_select_own_requests"
  ON public.events FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = events.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
    )
  );

-- 6e. feedback
DROP POLICY IF EXISTS "feedback_customer_select_own" ON public.feedback;
CREATE POLICY "feedback_customer_select_own"
  ON public.feedback FOR SELECT
  TO authenticated
  USING (
    author_role = 'customer'::public.app_role
    AND author_customer_id = app_private.current_customer_id()
  );

DROP POLICY IF EXISTS "feedback_customer_insert_own" ON public.feedback;
CREATE POLICY "feedback_customer_insert_own"
  ON public.feedback FOR INSERT
  TO authenticated
  WITH CHECK (
    author_role = 'customer'::public.app_role
    AND author_customer_id = app_private.current_customer_id()
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = feedback.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
    )
  );

-- 7. Remove obsolete custom guest-session database objects (additive cleanup)
DROP POLICY IF EXISTS "guest_sessions_admin_read_only" ON public.customer_guest_sessions;
DROP FUNCTION IF EXISTS public.resolve_customer_guest_session(TEXT);
DROP FUNCTION IF EXISTS public.current_guest_customer_id();
DROP TABLE IF EXISTS public.customer_guest_sessions;
