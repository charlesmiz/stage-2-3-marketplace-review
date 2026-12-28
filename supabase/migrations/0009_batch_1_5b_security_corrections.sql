-- =============================================================================
-- Migration 0009: Batch 1.5B Corrective Security Pass
-- Purpose:
--   Additive remediation of findings A–E from the independent Batch 1.5B
--   security review without modifying historical migrations 0001–0008 and
--   without using CASCADE:
--     A. Serialize concurrent offer insertion against offer acceptance by
--        locking the parent ride_requests row (SELECT ... FOR UPDATE) inside
--        app_private.validate_offer_insert() via a trigger-only helper.
--     B. Harden app_private.is_privileged_db_context() (explicit SECURITY
--        INVOKER, remove GUC current_setting('role') check, fail-closed on
--        anon/authenticated/authenticator), enforce pg_trigger_depth() > 0 on
--        trigger-only SECURITY DEFINER helpers, revoke PUBLIC/anon/authenticated
--        EXECUTE on trigger functions, and close suspended-customer RPC update
--        edge case in public.ensure_customer_profile().
--     C. Audit and tighten RLS policies, schema privileges, and sequence
--        privileges:
--          * Remove redundant OR public.is_active_admin() from the 5 anon
--            public-read catalog/config policies so anon SELECT does not fail
--            with permission denied on public.is_active_admin().
--          * Replace overly broad FOR ALL admin policies on profiles,
--            customers, riders, ride_requests, offers, and
--            request_notifications with explicit minimal command policies
--            aligned to 0008 authenticated table grants (zero DELETE policies).
--          * Tighten events_admin_insert_only attribution and
--            ride_requests_customer_insert_own cancellation-null checks.
--          * Explicitly revoke CREATE on public/app_private and revoke all
--            sequence privileges from PUBLIC, anon, authenticated.
--     E. Harden app_private.validate_ride_request_insert() with null-safe
--        IS DISTINCT FROM / IS NOT DISTINCT FROM comparisons, explicit
--        distinct-landmark & vehicle_type checks, and INTO STRICT fare
--        guidance lookups that detect duplicate active pricing anomalies.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Schema & Sequence Privilege Hardening (Correction C)
-- -----------------------------------------------------------------------------

REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

REVOKE ALL ON SCHEMA app_private FROM PUBLIC, anon;
REVOKE CREATE ON SCHEMA app_private FROM authenticated;
GRANT USAGE ON SCHEMA app_private TO authenticated, service_role;

-- All 15 active tables use UUID or TEXT primary keys (no custom sequences),
-- but explicitly revoking sequence grants closes default Supabase template grants.
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app_private FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 2. Privileged-Context & Helper Security Hardening (Correction B)
-- -----------------------------------------------------------------------------

-- Explicitly SECURITY INVOKER so auth.uid()/auth.jwt() always reflect active session
CREATE OR REPLACE FUNCTION app_private.is_non_anonymous_authenticated()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE) = FALSE;
$$;

REVOKE ALL ON FUNCTION app_private.is_non_anonymous_authenticated() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_non_anonymous_authenticated() TO authenticated, service_role;

-- Explicitly SECURITY INVOKER; never consults GUC current_setting('role', true);
-- explicitly denies anon, authenticated, and authenticator roles.
CREATE OR REPLACE FUNCTION app_private.is_privileged_db_context()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT
    current_user NOT IN ('anon', 'authenticated', 'authenticator')
    AND (
      current_user IN ('service_role', 'postgres', 'supabase_admin')
      OR EXISTS (
        SELECT 1
        FROM pg_catalog.pg_roles r
        WHERE r.rolname = current_user
          AND (r.rolsuper OR r.rolbypassrls)
      )
    );
$$;

REVOKE ALL ON FUNCTION app_private.is_privileged_db_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_privileged_db_context() TO authenticated, service_role;

-- Explicitly SECURITY INVOKER combined guard helper
CREATE OR REPLACE FUNCTION app_private.is_privileged_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT app_private.is_privileged_db_context()
    OR app_private.is_active_admin();
$$;

REVOKE ALL ON FUNCTION app_private.is_privileged_or_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_privileged_or_admin() TO authenticated, service_role;

-- Defense-in-depth on riders update trigger: explicitly SECURITY INVOKER and
-- reject anonymous sessions directly inside the trigger as well as RLS.
CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  IF NOT app_private.is_non_anonymous_authenticated()
     OR NOT EXISTS (
       SELECT 1
       FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.role = 'rider'::public.app_role
         AND p.account_status = 'active'::public.account_status
     ) THEN
    RAISE EXCEPTION 'Active non-anonymous rider profile is required to update rider operational details.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
     OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected rider approval or administrative fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- Close suspended-customer update edge case in SECURITY DEFINER RPC ensure_customer_profile()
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
  FROM public.profiles p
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

    SELECT p.role, p.account_status
    INTO v_existing_role, v_existing_status
    FROM public.profiles p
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
  FROM public.customers c
  WHERE c.profile_id = v_uid;

  IF FOUND AND v_existing_customer_status IS DISTINCT FROM 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive customer accounts cannot be updated.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_name IS NOT NULL AND pg_catalog.char_length(v_clean_name) >= 2 THEN
    UPDATE public.profiles
    SET full_name = v_clean_name,
        updated_at = pg_catalog.now()
    WHERE id = v_uid
      AND role = 'customer'::public.app_role
      AND account_status = 'active'::public.account_status;
  END IF;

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
      updated_at = pg_catalog.now()
  WHERE public.customers.status = 'active'::public.account_status;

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
    AND p.account_status = 'active'::public.account_status
    AND c.status = 'active'::public.account_status
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ensure_customer_profile(TEXT, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. Offer Insertion Race Remediation & Trigger-Only Helpers (Correction A & B)
-- -----------------------------------------------------------------------------

-- Trigger-only SECURITY DEFINER helper that acquires SELECT ... FOR UPDATE on
-- the parent ride_requests row (matching accept_ride_offer's lock order) and
-- evaluates accepted-offer state under that lock.
CREATE OR REPLACE FUNCTION app_private.lock_and_get_ride_request_for_offer(
  p_ride_request_id UUID
)
RETURNS TABLE (
  id UUID,
  customer_id UUID,
  status public.ride_request_status,
  matched_rider_id UUID,
  expires_at TIMESTAMPTZ,
  has_accepted_offer BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_req RECORD;
BEGIN
  IF pg_catalog.pg_trigger_depth() = 0 THEN
    RAISE EXCEPTION 'Internal trigger helper cannot be invoked directly.'
      USING ERRCODE = '42501';
  END IF;

  SELECT rr.id, rr.customer_id, rr.status, rr.matched_rider_id, rr.expires_at
  INTO v_req
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    v_req.id,
    v_req.customer_id,
    v_req.status,
    v_req.matched_rider_id,
    v_req.expires_at,
    EXISTS (
      SELECT 1
      FROM public.offers o
      WHERE o.ride_request_id = v_req.id
        AND o.status = 'accepted'::public.offer_status
    ) AS has_accepted_offer;
END;
$$;

REVOKE ALL ON FUNCTION app_private.lock_and_get_ride_request_for_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.lock_and_get_ride_request_for_offer(UUID) TO authenticated, service_role;

-- Harden existing trigger-only cross-table helpers against direct probing calls
CREATE OR REPLACE FUNCTION app_private.has_accepted_offer(p_ride_request_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() = 0 THEN
    RAISE EXCEPTION 'Internal trigger helper cannot be invoked directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = p_ride_request_id
      AND o.status = 'accepted'::public.offer_status
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.has_accepted_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.has_accepted_offer(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.is_rider_notified_and_approved(
  p_rider_id UUID,
  p_ride_request_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.pg_trigger_depth() = 0 THEN
    RAISE EXCEPTION 'Internal trigger helper cannot be invoked directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.profiles p
    INNER JOIN public.riders r ON r.profile_id = p.id
    INNER JOIN public.request_notifications rn
      ON rn.rider_id = r.profile_id
     AND rn.ride_request_id = p_ride_request_id
    WHERE p.id = p_rider_id
      AND p.role = 'rider'::public.app_role
      AND p.account_status = 'active'::public.account_status
      AND r.approval_status = 'approved'::public.rider_approval_status
      AND rn.status <> 'expired'::public.notification_status
      AND rn.expires_at > pg_catalog.now()
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.is_rider_notified_and_approved(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_rider_notified_and_approved(UUID, UUID) TO authenticated, service_role;

-- Hardened BEFORE INSERT trigger on public.offers (SECURITY INVOKER):
--   1. Verifies caller authorization before taking any row lock (prevents DoS/probing).
--   2. Acquires parent ride_requests SELECT ... FOR UPDATE lock via
--      app_private.lock_and_get_ride_request_for_offer() to serialize against
--      concurrent public.accept_ride_offer() transactions.
--   3. Validates status, expiry, matched_rider_id, accepted-offer state,
--      approved+notified rider, and parent counteroffer under the row lock
--      using null-safe comparisons.
CREATE OR REPLACE FUNCTION app_private.validate_offer_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_is_privileged BOOLEAN := app_private.is_privileged_or_admin();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_parent RECORD;
BEGIN
  IF NEW.ride_request_id IS NULL
     OR NEW.rider_id IS NULL
     OR NEW.actor_type IS NULL THEN
    RAISE EXCEPTION 'Offer requires ride_request_id, rider_id, and actor_type.'
      USING ERRCODE = '22023';
  END IF;

  -- Pre-lock checks for ordinary authenticated callers so unauthorized users
  -- cannot acquire FOR UPDATE locks on unrelated ride requests.
  IF NOT v_is_privileged THEN
    IF NEW.status IS DISTINCT FROM 'pending'::public.offer_status
       OR NEW.responded_at IS NOT NULL THEN
      RAISE EXCEPTION 'New offers must be inserted in pending status without responded_at.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.actor_type = 'customer'::public.offer_actor_type THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.ride_requests rr
        WHERE rr.id = NEW.ride_request_id
          AND rr.customer_id = app_private.current_customer_id()
      ) THEN
        RAISE EXCEPTION 'Only the owning customer may create customer offers for this ride request.'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.actor_type = 'rider'::public.offer_actor_type THEN
      IF NOT app_private.is_approved_rider()
         OR NEW.rider_id IS DISTINCT FROM auth.uid()
         OR NOT app_private.rider_has_request_access(NEW.ride_request_id) THEN
        RAISE EXCEPTION 'Only an approved and actively notified rider may create rider offers for this ride request.'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Unsupported offer actor type.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Acquire FOR UPDATE lock on parent ride_requests row (same lock order as accept_ride_offer)
  SELECT l.id, l.customer_id, l.status, l.matched_rider_id, l.expires_at, l.has_accepted_offer
  INTO v_request
  FROM app_private.lock_and_get_ride_request_for_offer(NEW.ride_request_id) l;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request does not exist.'
      USING ERRCODE = '22023';
  END IF;

  IF v_request.status IS NULL
     OR v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL
     OR v_request.expires_at IS NULL
     OR v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'Offers are only permitted on active, open or negotiating ride requests.'
      USING ERRCODE = '22023';
  END IF;

  IF v_request.has_accepted_offer THEN
    RAISE EXCEPTION 'An offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  -- Re-verify under the lock that the target rider is active, approved, and actively notified
  IF NOT app_private.is_rider_notified_and_approved(NEW.rider_id, NEW.ride_request_id) THEN
    RAISE EXCEPTION 'Offers may only target an approved rider who has an active notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  -- Validate counteroffer parent belongs to the same ride request & rider and opposite party
  IF NEW.parent_offer_id IS NOT NULL THEN
    SELECT o.id, o.ride_request_id, o.rider_id, o.actor_type, o.status
    INTO v_parent
    FROM public.offers o
    WHERE o.id = NEW.parent_offer_id;

    IF NOT FOUND
       OR v_parent.ride_request_id IS DISTINCT FROM NEW.ride_request_id
       OR v_parent.rider_id IS DISTINCT FROM NEW.rider_id
       OR v_parent.actor_type IS NOT DISTINCT FROM NEW.actor_type
       OR v_parent.status IS NULL
       OR v_parent.status NOT IN ('pending'::public.offer_status, 'countered'::public.offer_status) THEN
      RAISE EXCEPTION 'Counteroffer must reference an eligible counterparty offer on the same ride request and rider.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT v_is_privileged THEN
    IF NEW.expires_at IS NULL
       OR NEW.expires_at <= v_now
       OR NEW.expires_at > v_request.expires_at THEN
      RAISE EXCEPTION 'Offer expiry must be in the future and cannot exceed the ride request expiry.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Location & Fare-Guidance Validation Hardening (Correction E)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.validate_ride_request_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_pickup_zone_id UUID;
  v_pickup_pilot_area TEXT;
  v_dropoff_zone_id UUID;
  v_dropoff_pilot_area TEXT;
  v_min_fare INTEGER := NULL;
  v_rec_fare INTEGER := NULL;
  v_max_fare INTEGER := NULL;
  v_guidance_found BOOLEAN := FALSE;
BEGIN
  IF NEW.vehicle_type IS DISTINCT FROM 'okada' THEN
    RAISE EXCEPTION 'Phase 1 ride requests support okada only.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_landmark_id IS NULL OR NEW.dropoff_landmark_id IS NULL THEN
    RAISE EXCEPTION 'Pickup and dropoff landmarks are required.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_landmark_id IS NOT DISTINCT FROM NEW.dropoff_landmark_id THEN
    RAISE EXCEPTION 'Pickup and dropoff landmarks must be distinct.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.proposed_fare_ngn IS NULL OR NEW.proposed_fare_ngn <= 0 THEN
    RAISE EXCEPTION 'Proposed fare must be a positive NGN amount.'
      USING ERRCODE = '22023';
  END IF;

  -- Validate pickup landmark is administrator-verified and active inside an active zone
  SELECT l.zone_id, z.pilot_area_code
  INTO v_pickup_zone_id, v_pickup_pilot_area
  FROM public.landmarks l
  INNER JOIN public.zones z ON z.id = l.zone_id
  WHERE l.id = NEW.pickup_landmark_id
    AND l.is_verified = TRUE
    AND l.is_active = TRUE
    AND z.is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pickup landmark must be an active, administrator-verified landmark in an active zone.'
      USING ERRCODE = '22023';
  END IF;

  -- Validate dropoff landmark is administrator-verified and active inside an active zone
  SELECT l.zone_id, z.pilot_area_code
  INTO v_dropoff_zone_id, v_dropoff_pilot_area
  FROM public.landmarks l
  INNER JOIN public.zones z ON z.id = l.zone_id
  WHERE l.id = NEW.dropoff_landmark_id
    AND l.is_verified = TRUE
    AND l.is_active = TRUE
    AND z.is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dropoff landmark must be an active, administrator-verified landmark in an active zone.'
      USING ERRCODE = '22023';
  END IF;

  -- Null-safe pilot area and zone consistency checks (BEFORE INSERT runs before NOT NULL)
  IF v_pickup_pilot_area IS NULL
     OR v_dropoff_pilot_area IS NULL
     OR v_pickup_pilot_area IS DISTINCT FROM v_dropoff_pilot_area THEN
    RAISE EXCEPTION 'Pickup and dropoff landmarks must belong to the same active pilot area.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_zone_id IS DISTINCT FROM v_pickup_zone_id
     OR NEW.dropoff_zone_id IS DISTINCT FROM v_dropoff_zone_id
     OR NEW.pilot_area_code IS DISTINCT FROM v_pickup_pilot_area THEN
    RAISE EXCEPTION 'Supplied zones or pilot area do not match the verified landmark records.'
      USING ERRCODE = '22023';
  END IF;

  -- Resolve authoritative directional fare guidance (route price first, then zone price).
  -- Uses INTO STRICT (without LIMIT 1) so duplicate active records raise an explicit
  -- integrity error instead of silently picking an arbitrary row. Missing fare guidance
  -- cleanly resolves to NULL across all three guidance columns.
  BEGIN
    SELECT drp.min_fare_ngn, drp.recommended_fare_ngn, drp.max_fare_ngn
    INTO STRICT v_min_fare, v_rec_fare, v_max_fare
    FROM public.directional_route_prices drp
    WHERE drp.origin_landmark_id = NEW.pickup_landmark_id
      AND drp.destination_landmark_id = NEW.dropoff_landmark_id
      AND drp.is_active = TRUE;

    v_guidance_found := TRUE;
  EXCEPTION
    WHEN NO_DATA_FOUND THEN
      v_guidance_found := FALSE;
    WHEN TOO_MANY_ROWS THEN
      RAISE EXCEPTION 'Duplicate active directional route fare guidance detected for landmark pair.'
        USING ERRCODE = '21000';
  END;

  IF NOT v_guidance_found THEN
    BEGIN
      SELECT dzp.min_fare_ngn, dzp.recommended_fare_ngn, dzp.max_fare_ngn
      INTO STRICT v_min_fare, v_rec_fare, v_max_fare
      FROM public.directional_zone_prices dzp
      WHERE dzp.origin_zone_id = v_pickup_zone_id
        AND dzp.destination_zone_id = v_dropoff_zone_id
        AND dzp.is_active = TRUE;

      v_guidance_found := TRUE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        v_min_fare := NULL;
        v_rec_fare := NULL;
        v_max_fare := NULL;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Duplicate active directional zone fare guidance detected for zone pair.'
          USING ERRCODE = '21000';
    END;
  END IF;

  IF NOT app_private.is_privileged_or_admin() THEN
    -- Customers cannot spoof admin fare guidance, match state, cancellation, or unbounded expiry
    NEW.guidance_min_fare_ngn := v_min_fare;
    NEW.guidance_recommended_fare_ngn := v_rec_fare;
    NEW.guidance_max_fare_ngn := v_max_fare;

    IF NEW.status IS NULL
       OR NEW.status NOT IN ('draft'::public.ride_request_status, 'open'::public.ride_request_status) THEN
      RAISE EXCEPTION 'New ride requests must start in draft or open status.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.matched_rider_id IS NOT NULL
       OR NEW.agreed_fare_ngn IS NOT NULL
       OR NEW.customer_agreed_at IS NOT NULL
       OR NEW.rider_agreed_at IS NOT NULL
       OR NEW.cancelled_by_role IS NOT NULL
       OR NEW.cancellation_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Protected match, agreement, or cancellation fields cannot be supplied on creation.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.expires_at IS NULL
       OR NEW.expires_at <= v_now
       OR NEW.expires_at > v_now + INTERVAL '2 hours' THEN
      RAISE EXCEPTION 'Ride request expiry must be within 2 hours of creation.'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    -- Even privileged inserts default to authoritative fare guidance when omitted
    IF NEW.guidance_min_fare_ngn IS NULL
       AND NEW.guidance_recommended_fare_ngn IS NULL
       AND NEW.guidance_max_fare_ngn IS NULL THEN
      NEW.guidance_min_fare_ngn := v_min_fare;
      NEW.guidance_recommended_fare_ngn := v_rec_fare;
      NEW.guidance_max_fare_ngn := v_max_fare;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 5. Revoke Direct EXECUTE on All app_private Trigger Functions (Correction B/C)
-- -----------------------------------------------------------------------------

REVOKE ALL ON FUNCTION app_private.guard_profiles_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_customers_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_riders_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_request_notifications_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.validate_ride_request_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_ride_requests_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.validate_offer_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.guard_offers_update() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.validate_feedback_insert() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_private.prevent_immutable_row_mutation() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 6. RLS Policy Completeness & Cleanup (Correction C — NO CASCADE)
-- -----------------------------------------------------------------------------

-- 6a. Fix anon catalog/config read policies so anon never evaluates
--     public.is_active_admin() (revoked from anon in 0008). Active admins
--     continue reading all rows via the authenticated *_admin_write policies.
DROP POLICY IF EXISTS "zones_read_active" ON public.zones;
CREATE POLICY "zones_read_active"
  ON public.zones FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE);

DROP POLICY IF EXISTS "landmarks_read_verified_active" ON public.landmarks;
CREATE POLICY "landmarks_read_verified_active"
  ON public.landmarks FOR SELECT
  TO anon, authenticated
  USING (is_verified = TRUE AND is_active = TRUE);

DROP POLICY IF EXISTS "route_prices_read_active" ON public.directional_route_prices;
CREATE POLICY "route_prices_read_active"
  ON public.directional_route_prices FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE);

DROP POLICY IF EXISTS "zone_prices_read_active" ON public.directional_zone_prices;
CREATE POLICY "zone_prices_read_active"
  ON public.directional_zone_prices FOR SELECT
  TO anon, authenticated
  USING (is_active = TRUE);

DROP POLICY IF EXISTS "app_config_read_public" ON public.app_config;
CREATE POLICY "app_config_read_public"
  ON public.app_config FOR SELECT
  TO anon, authenticated
  USING (is_public = TRUE);

-- 6b. Replace overly broad FOR ALL admin policies on core identity and
--     marketplace tables with explicit command-scoped policies aligned 1:1
--     with 0008's minimal authenticated table grants (zero DELETE RLS policies,
--     and zero direct admin INSERT on profiles/customers/riders/offers/notifications).
DROP POLICY IF EXISTS "profiles_admin_manage_all" ON public.profiles;
CREATE POLICY "profiles_admin_update"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

DROP POLICY IF EXISTS "customers_admin_manage_all" ON public.customers;
CREATE POLICY "customers_admin_update"
  ON public.customers FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

DROP POLICY IF EXISTS "riders_admin_manage_all" ON public.riders;
CREATE POLICY "riders_admin_update"
  ON public.riders FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

DROP POLICY IF EXISTS "ride_requests_admin_all" ON public.ride_requests;
CREATE POLICY "ride_requests_admin_select"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (app_private.is_active_admin());

CREATE POLICY "ride_requests_admin_insert"
  ON public.ride_requests FOR INSERT
  TO authenticated
  WITH CHECK (app_private.is_active_admin());

CREATE POLICY "ride_requests_admin_update"
  ON public.ride_requests FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

DROP POLICY IF EXISTS "offers_admin_all" ON public.offers;
CREATE POLICY "offers_admin_select"
  ON public.offers FOR SELECT
  TO authenticated
  USING (app_private.is_active_admin());

-- 6c. Replace overly broad request_notifications_admin_all (FOR ALL) with explicit
--     SELECT and UPDATE policies aligned with authenticated table grants (no DELETE).
DROP POLICY IF EXISTS "request_notifications_admin_all" ON public.request_notifications;
CREATE POLICY "request_notifications_admin_select"
  ON public.request_notifications FOR SELECT
  TO authenticated
  USING (app_private.is_active_admin());

CREATE POLICY "request_notifications_admin_update"
  ON public.request_notifications FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

-- 6d. Tighten events_admin_insert_only so authenticated admins cannot spoof
--     customer or rider event attribution.
DROP POLICY IF EXISTS "events_admin_insert_only" ON public.events;
CREATE POLICY "events_admin_insert_only"
  ON public.events FOR INSERT
  TO authenticated
  WITH CHECK (
    app_private.is_active_admin()
    AND actor_role = 'admin'::public.app_role
    AND actor_user_id = auth.uid()
    AND actor_customer_id IS NULL
  );

-- 6e. Align ride_requests_customer_insert_own RLS directly with trigger invariants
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
    AND cancelled_by_role IS NULL
    AND cancellation_reason IS NULL
  );
