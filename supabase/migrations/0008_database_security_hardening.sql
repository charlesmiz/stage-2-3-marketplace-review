-- =============================================================================
-- Migration 0008: Stage 1.5B — Database Security Hardening
-- Purpose:
--   Remediate security findings B1–B11 additively without modifying 0001–0007:
--     B1  Ride request field & lifecycle integrity (no forged match/agreement)
--     B2  Notification ownership lock & expiry-enforced rider request access
--     B3  Offer integrity, single-accepted partial unique index, and atomic
--         mutual-agreement RPC (public.accept_ride_offer) with row locking
--     B4  Least-privilege table grants across all 15 active tables (including PUBLIC)
--     B5  Location & fare-guidance validation on ride_requests INSERT
--     B6  Profile & rider column protection triggers (role, status, approval)
--     B7  Safe public.profiles.role default ('customer' instead of 'rider')
--     B8  Hardened SECURITY DEFINER helpers (search_path = '', revoke PUBLIC/anon,
--         reject anonymous users for rider/admin, move private helpers to app_private)
--     B9  Verified customer profile updates (fix phone_verified = FALSE RLS bug)
--     B10 Feedback eligibility (completed rides, non-self subject, deduplication)
--     B11 Immutable append-only triggers on events, admin_audit_logs, feedback
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Harden Shared Timestamp Trigger & Private Auth Helpers (B8, B2)
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;

-- Detects non-anonymous authenticated Supabase Auth JWT
CREATE OR REPLACE FUNCTION app_private.is_non_anonymous_authenticated()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT auth.uid() IS NOT NULL
    AND COALESCE((auth.jwt() ->> 'is_anonymous')::BOOLEAN, FALSE) = FALSE;
$$;

REVOKE ALL ON FUNCTION app_private.is_non_anonymous_authenticated() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_non_anonymous_authenticated() TO authenticated, service_role;

-- Detects privileged database execution contexts (service_role, superuser, or BYPASSRLS
-- owner inside trusted SECURITY DEFINER functions) without trusting client-settable flags.
CREATE OR REPLACE FUNCTION app_private.is_privileged_db_context()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT current_user IN ('service_role', 'postgres', 'supabase_admin')
    OR pg_catalog.current_setting('role', true) = 'service_role'
    OR EXISTS (
      SELECT 1
      FROM pg_catalog.pg_roles r
      WHERE r.rolname = current_user
        AND (r.rolsuper OR r.rolbypassrls)
    );
$$;

REVOKE ALL ON FUNCTION app_private.is_privileged_db_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_privileged_db_context() TO authenticated, service_role;

-- Private hardened admin check: rejects anonymous Supabase Auth users
CREATE OR REPLACE FUNCTION app_private.is_active_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.is_non_anonymous_authenticated()
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role = 'admin'::public.app_role
        AND p.account_status = 'active'::public.account_status
    );
$$;

REVOKE ALL ON FUNCTION app_private.is_active_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_active_admin() TO authenticated, service_role;

-- Private hardened approved-rider check: rejects anonymous Supabase Auth users
CREATE OR REPLACE FUNCTION app_private.is_approved_rider()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.is_non_anonymous_authenticated()
    AND EXISTS (
      SELECT 1
      FROM public.profiles p
      INNER JOIN public.riders r ON r.profile_id = p.id
      WHERE p.id = auth.uid()
        AND p.role = 'rider'::public.app_role
        AND p.account_status = 'active'::public.account_status
        AND r.approval_status = 'approved'::public.rider_approval_status
    );
$$;

REVOKE ALL ON FUNCTION app_private.is_approved_rider() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_approved_rider() TO authenticated, service_role;

-- Combined helper used by guard triggers to distinguish trusted admin/service/RPC callers
CREATE OR REPLACE FUNCTION app_private.is_privileged_or_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT app_private.is_privileged_db_context()
    OR app_private.is_active_admin();
$$;

REVOKE ALL ON FUNCTION app_private.is_privileged_or_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_privileged_or_admin() TO authenticated, service_role;

-- Private rider-request authorization helper (B2, B8):
-- Requires active approved non-anonymous rider AND either matched_rider_id = auth.uid()
-- OR a non-expired notification in request_notifications.
CREATE OR REPLACE FUNCTION app_private.rider_has_request_access(p_ride_request_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.is_approved_rider() AND (
    EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = p_ride_request_id
        AND rr.matched_rider_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.request_notifications rn
      WHERE rn.ride_request_id = p_ride_request_id
        AND rn.rider_id = auth.uid()
        AND rn.status <> 'expired'::public.notification_status
        AND rn.expires_at > pg_catalog.now()
    )
  );
$$;

REVOKE ALL ON FUNCTION app_private.rider_has_request_access(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.rider_has_request_access(UUID) TO authenticated, service_role;

-- Harden public.is_active_admin() and public.is_approved_rider() in-place to preserve
-- existing 0005/0007 policy dependencies without CASCADE, while locking search_path
-- and revoking PUBLIC/anon EXECUTE.
CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.is_active_admin();
$$;

REVOKE ALL ON FUNCTION public.is_active_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_active_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.is_approved_rider()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.is_approved_rider();
$$;

REVOKE ALL ON FUNCTION public.is_approved_rider() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_approved_rider() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Safe Default Role on public.profiles (B7)
-- -----------------------------------------------------------------------------

ALTER TABLE public.profiles
  ALTER COLUMN role SET DEFAULT 'customer'::public.app_role;

-- -----------------------------------------------------------------------------
-- 3. Least-Privilege Table Grants Across All 15 Active Tables (B4)
--    Explicitly revokes inherited PUBLIC, anon, and authenticated grants
--    (eliminating TRUNCATE, REFERENCES, TRIGGER, and unnecessary write grants),
--    then grants exact minimal privileges per table while preserving service_role.
-- -----------------------------------------------------------------------------

REVOKE ALL ON TABLE
  public.profiles,
  public.invitations,
  public.riders,
  public.customers,
  public.zones,
  public.landmarks,
  public.directional_route_prices,
  public.directional_zone_prices,
  public.ride_requests,
  public.offers,
  public.request_notifications,
  public.events,
  public.feedback,
  public.admin_audit_logs,
  public.app_config
FROM PUBLIC, anon, authenticated;

-- Public read-only catalog & config tables (RLS still restricts to active/verified/public rows)
GRANT SELECT ON TABLE
  public.zones,
  public.landmarks,
  public.directional_route_prices,
  public.directional_zone_prices,
  public.app_config
TO anon;

-- Authenticated role minimal privileges (governed by forced RLS + guard triggers)
GRANT SELECT, UPDATE ON TABLE
  public.profiles,
  public.riders,
  public.customers,
  public.request_notifications
TO authenticated;

GRANT SELECT, INSERT, UPDATE ON TABLE
  public.invitations,
  public.zones,
  public.landmarks,
  public.directional_route_prices,
  public.directional_zone_prices,
  public.ride_requests,
  public.app_config
TO authenticated;

-- Offers: INSERT-only for authenticated users; state changes run via atomic RPC / service_role
GRANT SELECT, INSERT ON TABLE
  public.offers
TO authenticated;

-- Strictly append-only tables: SELECT + INSERT only (never UPDATE, DELETE, or TRUNCATE)
GRANT SELECT, INSERT ON TABLE
  public.events,
  public.feedback,
  public.admin_audit_logs
TO authenticated;

-- Preserve full service_role privileges for server-verified backend operations
GRANT ALL ON TABLE
  public.profiles,
  public.invitations,
  public.riders,
  public.customers,
  public.zones,
  public.landmarks,
  public.directional_route_prices,
  public.directional_zone_prices,
  public.ride_requests,
  public.offers,
  public.request_notifications,
  public.events,
  public.feedback,
  public.admin_audit_logs,
  public.app_config
TO service_role;

-- -----------------------------------------------------------------------------
-- 4. Integrity Constraints & Partial Unique Indexes (B1, B3, B5, B10)
-- -----------------------------------------------------------------------------

-- B3: Prevent multiple accepted offers for the same ride request
CREATE UNIQUE INDEX IF NOT EXISTS uq_offers_one_accepted_per_request
  ON public.offers (ride_request_id)
  WHERE status = 'accepted'::public.offer_status;

-- B10: Prevent duplicate feedback per (ride_request_id, author_role)
CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_one_per_request_author
  ON public.feedback (ride_request_id, author_role);

-- B1: Ensure cancellation attribution matches cancelled status
DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_cancellation_consistency CHECK (
      (status = 'cancelled'::public.ride_request_status AND cancelled_by_role IS NOT NULL)
      OR (status <> 'cancelled'::public.ride_request_status AND cancelled_by_role IS NULL)
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- B5: Ensure populated fare guidance bounds are ordered min <= recommended <= max
DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_guidance_fare_bounds CHECK (
      (
        guidance_min_fare_ngn IS NULL
        AND guidance_recommended_fare_ngn IS NULL
        AND guidance_max_fare_ngn IS NULL
      )
      OR (
        guidance_min_fare_ngn IS NOT NULL
        AND guidance_recommended_fare_ngn IS NOT NULL
        AND guidance_max_fare_ngn IS NOT NULL
        AND guidance_min_fare_ngn <= guidance_recommended_fare_ngn
        AND guidance_recommended_fare_ngn <= guidance_max_fare_ngn
      )
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- B3: Pending offers must not carry a forged responded_at timestamp
DO $$ BEGIN
  ALTER TABLE public.offers
    ADD CONSTRAINT chk_offer_response_consistency CHECK (
      (status = 'pending'::public.offer_status AND responded_at IS NULL)
      OR (status <> 'pending'::public.offer_status)
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Protection, Validation, Lifecycle & Immutability Triggers (B1–B3, B5–B6, B9–B11)
-- -----------------------------------------------------------------------------

-- 5a. profiles protection trigger (B6)
CREATE OR REPLACE FUNCTION app_private.guard_profiles_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  IF OLD.account_status <> 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive accounts cannot update profile details.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.role IS DISTINCT FROM OLD.role
     OR NEW.account_status IS DISTINCT FROM OLD.account_status
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected profile identity or privilege fields cannot be modified directly.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_protect_columns ON public.profiles;
CREATE TRIGGER trg_profiles_protect_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_profiles_update();

-- 5b. customers protection trigger (B6, B9)
-- Allows verified customers (phone_verified = TRUE) to update display_name without
-- losing verification, resets phone_verified = FALSE when contact_phone changes, and
-- blocks direct modification of phone_verified, is_guest, status, ownership, created_at.
CREATE OR REPLACE FUNCTION app_private.guard_customers_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  IF OLD.status <> 'active'::public.account_status THEN
    RAISE EXCEPTION 'Inactive customer accounts cannot be updated.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.is_guest IS DISTINCT FROM OLD.is_guest
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected customer ownership or account status fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.phone_verified IS DISTINCT FROM OLD.phone_verified THEN
    RAISE EXCEPTION 'Customers cannot directly modify phone verification status.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.contact_phone IS DISTINCT FROM OLD.contact_phone THEN
    NEW.phone_verified := FALSE;
  ELSE
    NEW.phone_verified := OLD.phone_verified;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_customers_protect_columns ON public.customers;
CREATE TRIGGER trg_customers_protect_columns
  BEFORE UPDATE ON public.customers
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_customers_update();

-- 5c. riders protection trigger (B6)
CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'rider'::public.app_role
      AND p.account_status = 'active'::public.account_status
  ) THEN
    RAISE EXCEPTION 'Active rider profile is required to update rider operational details.'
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

DROP TRIGGER IF EXISTS trg_riders_protect_columns ON public.riders;
CREATE TRIGGER trg_riders_protect_columns
  BEFORE UPDATE ON public.riders
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_riders_update();

-- 5d. request_notifications ownership & state guard (B2)
CREATE OR REPLACE FUNCTION app_private.guard_request_notifications_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.ride_request_id IS DISTINCT FROM OLD.ride_request_id
     OR NEW.rider_id IS DISTINCT FROM OLD.rider_id
     OR NEW.sent_at IS DISTINCT FROM OLD.sent_at
     OR NEW.responded_at IS DISTINCT FROM OLD.responded_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Notification ownership, ride link, and scheduling fields are immutable.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'expired'::public.notification_status
     OR OLD.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'Expired notifications cannot be updated.'
      USING ERRCODE = '42501';
  END IF;

  -- Riders may only acknowledge delivery (sent -> viewed) and record viewed_at once
  IF NOT (
    (OLD.status = 'sent'::public.notification_status AND NEW.status = 'viewed'::public.notification_status)
    OR (OLD.status = 'viewed'::public.notification_status AND NEW.status = 'viewed'::public.notification_status)
  ) THEN
    RAISE EXCEPTION 'Riders may only mark sent notifications as viewed.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.viewed_at IS NOT NULL AND NEW.viewed_at IS DISTINCT FROM OLD.viewed_at THEN
    RAISE EXCEPTION 'Notification viewed timestamp cannot be altered once set.'
      USING ERRCODE = '42501';
  END IF;

  NEW.viewed_at := COALESCE(OLD.viewed_at, pg_catalog.now());
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_request_notifications_protect_columns ON public.request_notifications;
CREATE TRIGGER trg_request_notifications_protect_columns
  BEFORE UPDATE ON public.request_notifications
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_request_notifications_update();

-- Narrow SECURITY DEFINER helpers for cross-table offer eligibility checks so
-- BEFORE INSERT triggers stay SECURITY INVOKER and preserve true caller identity.
CREATE OR REPLACE FUNCTION app_private.has_accepted_offer(p_ride_request_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = p_ride_request_id
      AND o.status = 'accepted'::public.offer_status
  );
$$;

REVOKE ALL ON FUNCTION app_private.has_accepted_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.has_accepted_offer(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.is_rider_notified_and_approved(
  p_rider_id UUID,
  p_ride_request_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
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
$$;

REVOKE ALL ON FUNCTION app_private.is_rider_notified_and_approved(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_rider_notified_and_approved(UUID, UUID) TO authenticated, service_role;

-- 5e. ride_requests INSERT validation & authoritative location/guidance resolution (B1, B5)
--     SECURITY INVOKER preserves true current_user so is_privileged_or_admin() is accurate.
CREATE OR REPLACE FUNCTION app_private.validate_ride_request_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_pickup_zone_id UUID;
  v_pickup_pilot_area TEXT;
  v_dropoff_zone_id UUID;
  v_dropoff_pilot_area TEXT;
  v_min_fare INTEGER;
  v_rec_fare INTEGER;
  v_max_fare INTEGER;
BEGIN
  -- Validate pickup landmark is verified and active inside an active zone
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

  -- Validate dropoff landmark is verified and active inside an active zone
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

  IF v_pickup_pilot_area <> v_dropoff_pilot_area THEN
    RAISE EXCEPTION 'Pickup and dropoff landmarks must belong to the same pilot area.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_zone_id <> v_pickup_zone_id
     OR NEW.dropoff_zone_id <> v_dropoff_zone_id
     OR NEW.pilot_area_code <> v_pickup_pilot_area THEN
    RAISE EXCEPTION 'Supplied zones or pilot area do not match the verified landmark records.'
      USING ERRCODE = '22023';
  END IF;

  -- Resolve authoritative directional fare guidance (route price first, then zone price)
  SELECT drp.min_fare_ngn, drp.recommended_fare_ngn, drp.max_fare_ngn
  INTO v_min_fare, v_rec_fare, v_max_fare
  FROM public.directional_route_prices drp
  WHERE drp.origin_landmark_id = NEW.pickup_landmark_id
    AND drp.destination_landmark_id = NEW.dropoff_landmark_id
    AND drp.is_active = TRUE
  LIMIT 1;

  IF NOT FOUND THEN
    SELECT dzp.min_fare_ngn, dzp.recommended_fare_ngn, dzp.max_fare_ngn
    INTO v_min_fare, v_rec_fare, v_max_fare
    FROM public.directional_zone_prices dzp
    WHERE dzp.origin_zone_id = v_pickup_zone_id
      AND dzp.destination_zone_id = v_dropoff_zone_id
      AND dzp.is_active = TRUE
    LIMIT 1;
  END IF;

  IF NOT app_private.is_privileged_or_admin() THEN
    -- Customers cannot spoof admin fare guidance, match state, cancellation, or unbounded expiry
    NEW.guidance_min_fare_ngn := v_min_fare;
    NEW.guidance_recommended_fare_ngn := v_rec_fare;
    NEW.guidance_max_fare_ngn := v_max_fare;

    IF NEW.status NOT IN ('draft'::public.ride_request_status, 'open'::public.ride_request_status) THEN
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

    IF NEW.expires_at <= pg_catalog.now()
       OR NEW.expires_at > pg_catalog.now() + INTERVAL '2 hours' THEN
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

DROP TRIGGER IF EXISTS trg_ride_requests_validate_insert ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_validate_insert
  BEFORE INSERT ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.validate_ride_request_insert();

-- 5f. ride_requests UPDATE lifecycle & protected-field guard (B1, B3)
CREATE OR REPLACE FUNCTION app_private.guard_ride_requests_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_valid_transition BOOLEAN := FALSE;
BEGIN
  -- Universal immutability of core identity fields
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core ride request identity fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

  -- Enforce strict lifecycle transition graph across all callers
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status IN (
      'completed'::public.ride_request_status,
      'cancelled'::public.ride_request_status,
      'expired'::public.ride_request_status
    ) THEN
      RAISE EXCEPTION 'Terminal ride request state (%) cannot transition to %.', OLD.status, NEW.status
        USING ERRCODE = '22023';
    END IF;

    v_valid_transition := (
      (OLD.status = 'draft'::public.ride_request_status
        AND NEW.status IN ('open'::public.ride_request_status, 'cancelled'::public.ride_request_status))
      OR (OLD.status = 'open'::public.ride_request_status
        AND NEW.status IN (
          'negotiating'::public.ride_request_status,
          'agreed'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
      OR (OLD.status = 'negotiating'::public.ride_request_status
        AND NEW.status IN (
          'agreed'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
      OR (OLD.status = 'agreed'::public.ride_request_status
        AND NEW.status IN ('rider_en_route'::public.ride_request_status, 'cancelled'::public.ride_request_status))
      OR (OLD.status = 'rider_en_route'::public.ride_request_status
        AND NEW.status IN ('in_progress'::public.ride_request_status, 'cancelled'::public.ride_request_status))
      OR (OLD.status = 'in_progress'::public.ride_request_status
        AND NEW.status IN ('completed'::public.ride_request_status, 'cancelled'::public.ride_request_status))
    );

    IF NOT v_valid_transition THEN
      RAISE EXCEPTION 'Invalid ride request status transition from % to %.', OLD.status, NEW.status
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Once mutually agreed, trip terms and agreement records are immutable
  IF OLD.status IN (
    'agreed'::public.ride_request_status,
    'rider_en_route'::public.ride_request_status,
    'in_progress'::public.ride_request_status,
    'completed'::public.ride_request_status
  ) THEN
    IF NEW.pickup_landmark_id IS DISTINCT FROM OLD.pickup_landmark_id
       OR NEW.dropoff_landmark_id IS DISTINCT FROM OLD.dropoff_landmark_id
       OR NEW.pickup_zone_id IS DISTINCT FROM OLD.pickup_zone_id
       OR NEW.dropoff_zone_id IS DISTINCT FROM OLD.dropoff_zone_id
       OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
       OR NEW.proposed_fare_ngn IS DISTINCT FROM OLD.proposed_fare_ngn
       OR NEW.guidance_min_fare_ngn IS DISTINCT FROM OLD.guidance_min_fare_ngn
       OR NEW.guidance_recommended_fare_ngn IS DISTINCT FROM OLD.guidance_recommended_fare_ngn
       OR NEW.guidance_max_fare_ngn IS DISTINCT FROM OLD.guidance_max_fare_ngn
       OR NEW.matched_rider_id IS DISTINCT FROM OLD.matched_rider_id
       OR NEW.agreed_fare_ngn IS DISTINCT FROM OLD.agreed_fare_ngn
       OR NEW.customer_agreed_at IS DISTINCT FROM OLD.customer_agreed_at
       OR NEW.rider_agreed_at IS DISTINCT FROM OLD.rider_agreed_at THEN
      RAISE EXCEPTION 'Agreed ride terms and mutual agreement timestamps are immutable.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Trusted DB/admin/RPC contexts pass after universal invariants
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  -- Direct customer UPDATE restrictions (B1):
  -- Customers cannot modify locations, guidance, expiry, match, or agreement fields.
  IF NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.pickup_landmark_id IS DISTINCT FROM OLD.pickup_landmark_id
     OR NEW.dropoff_landmark_id IS DISTINCT FROM OLD.dropoff_landmark_id
     OR NEW.pickup_zone_id IS DISTINCT FROM OLD.pickup_zone_id
     OR NEW.dropoff_zone_id IS DISTINCT FROM OLD.dropoff_zone_id
     OR NEW.guidance_min_fare_ngn IS DISTINCT FROM OLD.guidance_min_fare_ngn
     OR NEW.guidance_recommended_fare_ngn IS DISTINCT FROM OLD.guidance_recommended_fare_ngn
     OR NEW.guidance_max_fare_ngn IS DISTINCT FROM OLD.guidance_max_fare_ngn
     OR NEW.agreed_fare_ngn IS DISTINCT FROM OLD.agreed_fare_ngn
     OR NEW.matched_rider_id IS DISTINCT FROM OLD.matched_rider_id
     OR NEW.customer_agreed_at IS DISTINCT FROM OLD.customer_agreed_at
     OR NEW.rider_agreed_at IS DISTINCT FROM OLD.rider_agreed_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'Customers cannot directly modify protected ride request fields.'
      USING ERRCODE = '42501';
  END IF;

  -- Proposed fare may only be adjusted while still in draft
  IF NEW.proposed_fare_ngn IS DISTINCT FROM OLD.proposed_fare_ngn
     AND OLD.status <> 'draft'::public.ride_request_status THEN
    RAISE EXCEPTION 'Proposed fare cannot be modified after the request is published.'
      USING ERRCODE = '42501';
  END IF;

  -- Pickup/dropoff notes may only be edited while draft or open
  IF (NEW.pickup_note IS DISTINCT FROM OLD.pickup_note
      OR NEW.dropoff_note IS DISTINCT FROM OLD.dropoff_note)
     AND OLD.status NOT IN ('draft'::public.ride_request_status, 'open'::public.ride_request_status) THEN
    RAISE EXCEPTION 'Ride notes cannot be modified after negotiation begins.'
      USING ERRCODE = '42501';
  END IF;

  -- Allowed direct customer status changes: same status, draft -> open, or customer cancellation
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'draft'::public.ride_request_status
       AND NEW.status = 'open'::public.ride_request_status THEN
      IF NEW.cancelled_by_role IS NOT NULL OR NEW.cancellation_reason IS NOT NULL THEN
        RAISE EXCEPTION 'Opening a draft request cannot set cancellation fields.'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status = 'cancelled'::public.ride_request_status
          AND OLD.status IN (
            'draft'::public.ride_request_status,
            'open'::public.ride_request_status,
            'negotiating'::public.ride_request_status,
            'agreed'::public.ride_request_status
          ) THEN
      IF NEW.cancelled_by_role IS DISTINCT FROM 'customer'::public.app_role THEN
        RAISE EXCEPTION 'Customer cancellations must attribute cancelled_by_role = customer.'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Customers cannot directly transition ride requests to %.', NEW.status
        USING ERRCODE = '42501';
    END IF;
  ELSE
    -- If status did not change, cancellation fields cannot be altered
    IF NEW.cancelled_by_role IS DISTINCT FROM OLD.cancelled_by_role
       OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason THEN
      RAISE EXCEPTION 'Cancellation fields may only be set when cancelling a ride request.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ride_requests_lifecycle_guard ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_lifecycle_guard
  BEFORE UPDATE ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_ride_requests_update();

-- 5g. offers INSERT validation trigger (B3) — SECURITY INVOKER with narrow SECURITY DEFINER helpers
CREATE OR REPLACE FUNCTION app_private.validate_offer_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_request RECORD;
  v_parent RECORD;
BEGIN
  SELECT rr.id, rr.customer_id, rr.status, rr.matched_rider_id, rr.expires_at
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = NEW.ride_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request does not exist.'
      USING ERRCODE = '22023';
  END IF;

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL
     OR v_request.expires_at <= pg_catalog.now() THEN
    RAISE EXCEPTION 'Offers are only permitted on active, open or negotiating ride requests.'
      USING ERRCODE = '22023';
  END IF;

  IF app_private.has_accepted_offer(NEW.ride_request_id) THEN
    RAISE EXCEPTION 'An offer has already been accepted for this ride request.'
      USING ERRCODE = '22023';
  END IF;

  -- Target rider must be an active approved rider who legitimately received this request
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
       OR v_parent.ride_request_id <> NEW.ride_request_id
       OR v_parent.rider_id <> NEW.rider_id
       OR v_parent.actor_type = NEW.actor_type
       OR v_parent.status NOT IN ('pending'::public.offer_status, 'countered'::public.offer_status) THEN
      RAISE EXCEPTION 'Counteroffer must reference an eligible counterparty offer on the same ride request and rider.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT app_private.is_privileged_or_admin() THEN
    IF NEW.status <> 'pending'::public.offer_status
       OR NEW.responded_at IS NOT NULL THEN
      RAISE EXCEPTION 'New offers must be inserted in pending status without responded_at.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.expires_at <= pg_catalog.now()
       OR NEW.expires_at > v_request.expires_at THEN
      RAISE EXCEPTION 'Offer expiry must be in the future and cannot exceed the ride request expiry.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_offers_validate_insert ON public.offers;
CREATE TRIGGER trg_offers_validate_insert
  BEFORE INSERT ON public.offers
  FOR EACH ROW EXECUTE FUNCTION app_private.validate_offer_insert();

-- 5h. offers UPDATE lifecycle guard (B3)
CREATE OR REPLACE FUNCTION app_private.guard_offers_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NOT app_private.is_privileged_or_admin() THEN
    RAISE EXCEPTION 'Offers cannot be updated directly; use the authorized workflow RPC.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.ride_request_id IS DISTINCT FROM OLD.ride_request_id
     OR NEW.rider_id IS DISTINCT FROM OLD.rider_id
     OR NEW.actor_type IS DISTINCT FROM OLD.actor_type
     OR NEW.proposed_fare_ngn IS DISTINCT FROM OLD.proposed_fare_ngn
     OR NEW.note IS DISTINCT FROM OLD.note
     OR NEW.parent_offer_id IS DISTINCT FROM OLD.parent_offer_id
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core offer terms cannot be altered after creation.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status <> 'pending'::public.offer_status THEN
      RAISE EXCEPTION 'Offer state (%) is terminal and cannot transition to %.', OLD.status, NEW.status
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status NOT IN (
      'accepted'::public.offer_status,
      'declined'::public.offer_status,
      'countered'::public.offer_status,
      'withdrawn'::public.offer_status,
      'expired'::public.offer_status
    ) THEN
      RAISE EXCEPTION 'Invalid offer status transition to %.', NEW.status
        USING ERRCODE = '22023';
    END IF;

    IF NEW.status <> 'expired'::public.offer_status THEN
      NEW.responded_at := COALESCE(NEW.responded_at, pg_catalog.now());
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_offers_lifecycle_guard ON public.offers;
CREATE TRIGGER trg_offers_lifecycle_guard
  BEFORE UPDATE ON public.offers
  FOR EACH ROW EXECUTE FUNCTION app_private.guard_offers_update();

-- 5i. feedback eligibility validation trigger (B10) — SECURITY INVOKER
CREATE OR REPLACE FUNCTION app_private.validate_feedback_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_request RECORD;
BEGIN
  SELECT rr.id, rr.customer_id, rr.matched_rider_id, rr.status
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = NEW.ride_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Referenced ride request does not exist.'
      USING ERRCODE = '22023';
  END IF;

  IF v_request.status <> 'completed'::public.ride_request_status THEN
    RAISE EXCEPTION 'Feedback may only be submitted for completed rides.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.author_role = 'customer'::public.app_role THEN
    IF NEW.author_customer_id IS DISTINCT FROM v_request.customer_id
       OR NEW.author_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Customer feedback must be authored by the ride customer.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.subject_type = 'customer'::public.feedback_subject_type THEN
      RAISE EXCEPTION 'Customers cannot submit feedback targeting subject_type customer.'
        USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.author_role = 'rider'::public.app_role THEN
    IF v_request.matched_rider_id IS NULL
       OR NEW.author_user_id IS DISTINCT FROM v_request.matched_rider_id
       OR NEW.author_customer_id IS NOT NULL THEN
      RAISE EXCEPTION 'Rider feedback must be authored by the matched rider for this ride.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.subject_type = 'rider'::public.feedback_subject_type THEN
      RAISE EXCEPTION 'Riders cannot submit feedback targeting subject_type rider.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_feedback_validate_insert ON public.feedback;
CREATE TRIGGER trg_feedback_validate_insert
  BEFORE INSERT ON public.feedback
  FOR EACH ROW EXECUTE FUNCTION app_private.validate_feedback_insert();

-- 5j. Unconditional append-only immutability trigger for events, admin_audit_logs, feedback (B10, B11)
CREATE OR REPLACE FUNCTION app_private.prevent_immutable_row_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Rows in %.% are append-only and cannot be updated or deleted.', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_events_immutable ON public.events;
CREATE TRIGGER trg_events_immutable
  BEFORE UPDATE OR DELETE ON public.events
  FOR EACH ROW EXECUTE FUNCTION app_private.prevent_immutable_row_mutation();

DROP TRIGGER IF EXISTS trg_admin_audit_logs_immutable ON public.admin_audit_logs;
CREATE TRIGGER trg_admin_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON public.admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_private.prevent_immutable_row_mutation();

DROP TRIGGER IF EXISTS trg_feedback_immutable ON public.feedback;
CREATE TRIGGER trg_feedback_immutable
  BEFORE UPDATE OR DELETE ON public.feedback
  FOR EACH ROW EXECUTE FUNCTION app_private.prevent_immutable_row_mutation();

-- -----------------------------------------------------------------------------
-- 6. Atomic Mutual-Agreement Offer Acceptance RPC (B1, B3)
--    - Verifies authenticated actor & role via auth.uid() (never client JSON).
--    - Locks ride_requests row FIRST (SELECT ... FOR UPDATE), then target offer row,
--      serializing competing acceptances cleanly without deadlocks.
--    - Enforces counterparty acceptance: customers may ONLY accept 'rider' offers;
--      approved notified riders may ONLY accept 'customer' offers targeting them.
--    - Atomically accepts the offer, declines competing pending offers, transitions
--      ride_requests to 'agreed' with both agreement timestamps, updates notification,
--      and appends an immutable timeline event to public.events.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.accept_ride_offer(p_offer_id UUID)
RETURNS TABLE (
  ride_request_id UUID,
  offer_id UUID,
  matched_rider_id UUID,
  agreed_fare_ngn INTEGER,
  status public.ride_request_status,
  customer_agreed_at TIMESTAMPTZ,
  rider_agreed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_ride_request_id UUID;
  v_request RECORD;
  v_offer RECORD;
  v_customer_id UUID;
  v_actor_role public.app_role;
  v_actor_user_id UUID;
  v_actor_customer_id UUID;
  v_customer_agreed_at TIMESTAMPTZ;
  v_rider_agreed_at TIMESTAMPTZ;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to accept an offer.'
      USING ERRCODE = '42501';
  END IF;

  IF p_offer_id IS NULL THEN
    RAISE EXCEPTION 'Offer ID is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Resolve parent ride_request_id first so we lock parent before child consistently
  SELECT o.ride_request_id
  INTO v_ride_request_id
  FROM public.offers o
  WHERE o.id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Lock parent ride_request row to serialize all competing acceptances
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = v_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Re-read and lock the target offer row under the ride_request lock
  SELECT o.*
  INTO v_offer
  FROM public.offers o
  WHERE o.id = p_offer_id
    AND o.ride_request_id = v_request.id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found for ride request.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Verify ride request is still open/negotiating, unmatched, and unexpired
  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request is no longer available for offer acceptance.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Explicitly guard against any previously accepted offer on this ride
  IF EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  -- Verify target offer is still pending and unexpired
  IF v_offer.status <> 'pending'::public.offer_status THEN
    RAISE EXCEPTION 'This offer is no longer pending.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.expires_at <= v_now THEN
    RAISE EXCEPTION 'This offer has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Enforce strict counterparty mutual agreement:
  --   * Rider-authored offer -> ONLY the ride's owning customer may accept
  --   * Customer-authored offer -> ONLY the targeted approved notified rider may accept
  IF v_offer.actor_type = 'rider'::public.offer_actor_type THEN
    v_customer_id := app_private.current_customer_id();
    IF v_customer_id IS NULL OR v_customer_id <> v_request.customer_id THEN
      RAISE EXCEPTION 'Only the customer who owns this ride request may accept a rider offer.'
        USING ERRCODE = '42501';
    END IF;

    -- Re-verify the offering rider is still active, approved, and notified
    IF NOT EXISTS (
      SELECT 1
      FROM public.profiles p
      INNER JOIN public.riders r ON r.profile_id = p.id
      INNER JOIN public.request_notifications rn
        ON rn.rider_id = r.profile_id
       AND rn.ride_request_id = v_request.id
      WHERE p.id = v_offer.rider_id
        AND p.role = 'rider'::public.app_role
        AND p.account_status = 'active'::public.account_status
        AND r.approval_status = 'approved'::public.rider_approval_status
        AND rn.status <> 'expired'::public.notification_status
        AND rn.expires_at > v_now
    ) THEN
      RAISE EXCEPTION 'The rider associated with this offer is no longer eligible.'
        USING ERRCODE = '42501';
    END IF;

    v_actor_role := 'customer'::public.app_role;
    v_actor_user_id := v_uid;
    v_actor_customer_id := v_customer_id;
    v_rider_agreed_at := v_offer.created_at;
    v_customer_agreed_at := v_now;

  ELSIF v_offer.actor_type = 'customer'::public.offer_actor_type THEN
    IF NOT app_private.is_approved_rider()
       OR v_uid <> v_offer.rider_id
       OR NOT app_private.rider_has_request_access(v_request.id) THEN
      RAISE EXCEPTION 'Only the targeted, approved and notified rider may accept this customer offer.'
        USING ERRCODE = '42501';
    END IF;

    v_actor_role := 'rider'::public.app_role;
    v_actor_user_id := v_uid;
    v_actor_customer_id := NULL;
    v_customer_agreed_at := v_offer.created_at;
    v_rider_agreed_at := v_now;
  ELSE
    RAISE EXCEPTION 'Unsupported offer actor type.'
      USING ERRCODE = '22023';
  END IF;

  -- 1. Mark target offer accepted
  UPDATE public.offers
  SET status = 'accepted'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE id = v_offer.id;

  -- 2. Decline all competing pending offers on the same ride request
  UPDATE public.offers
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE public.offers.ride_request_id = v_request.id
    AND public.offers.id <> v_offer.id
    AND public.offers.status = 'pending'::public.offer_status;

  -- 3. Transition ride_request to agreed with both agreement timestamps
  UPDATE public.ride_requests
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_offer.rider_id,
      agreed_fare_ngn = v_offer.proposed_fare_ngn,
      customer_agreed_at = v_customer_agreed_at,
      rider_agreed_at = v_rider_agreed_at,
      updated_at = v_now
  WHERE id = v_request.id;

  -- 4. Mark matched rider notification as responded
  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = COALESCE(responded_at, v_now),
      updated_at = v_now
  WHERE public.request_notifications.ride_request_id = v_request.id
    AND public.request_notifications.rider_id = v_offer.rider_id;

  -- 5. Append immutable mutual-agreement event
  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    v_request.id,
    v_actor_role,
    v_actor_user_id,
    v_actor_customer_id,
    'offer_accepted_mutual_agreement',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer.id,
      'offer_actor_type', v_offer.actor_type,
      'matched_rider_id', v_offer.rider_id,
      'agreed_fare_ngn', v_offer.proposed_fare_ngn,
      'customer_agreed_at', v_customer_agreed_at,
      'rider_agreed_at', v_rider_agreed_at
    )
  );

  RETURN QUERY
  SELECT
    v_request.id AS ride_request_id,
    v_offer.id AS offer_id,
    v_offer.rider_id AS matched_rider_id,
    v_offer.proposed_fare_ngn AS agreed_fare_ngn,
    'agreed'::public.ride_request_status AS status,
    v_customer_agreed_at AS customer_agreed_at,
    v_rider_agreed_at AS rider_agreed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_ride_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_ride_offer(UUID) TO authenticated;

-- -----------------------------------------------------------------------------
-- 7. Tighten Affected RLS Policies & Remove Unnecessary Public Helper Exposure
-- -----------------------------------------------------------------------------

-- 7a. profiles (B6): require active account for own updates
DROP POLICY IF EXISTS "profiles_update_own_non_privileged" ON public.profiles;
CREATE POLICY "profiles_update_own_non_privileged"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (
    id = auth.uid()
    AND account_status = 'active'::public.account_status
  )
  WITH CHECK (
    id = auth.uid()
    AND account_status = 'active'::public.account_status
  );

-- 7b. customers (B9): remove phone_verified = FALSE restriction (enforced by trg_customers_protect_columns)
DROP POLICY IF EXISTS "customers_update_own" ON public.customers;
CREATE POLICY "customers_update_own"
  ON public.customers FOR UPDATE
  TO authenticated
  USING (id = app_private.current_customer_id())
  WITH CHECK (
    id = app_private.current_customer_id()
    AND profile_id = auth.uid()
    AND status = 'active'::public.account_status
  );

-- 7c. riders (B6): require active rider profile
DROP POLICY IF EXISTS "riders_update_own_operational" ON public.riders;
CREATE POLICY "riders_update_own_operational"
  ON public.riders FOR UPDATE
  TO authenticated
  USING (
    profile_id = auth.uid()
    AND app_private.is_non_anonymous_authenticated()
  )
  WITH CHECK (
    profile_id = auth.uid()
    AND app_private.is_non_anonymous_authenticated()
    AND vehicle_type = 'okada'
  );

-- 7d. ride_requests (B1, B2, B8)
DROP POLICY IF EXISTS "ride_requests_customer_update_own" ON public.ride_requests;
CREATE POLICY "ride_requests_customer_update_own"
  ON public.ride_requests FOR UPDATE
  TO authenticated
  USING (
    customer_id = app_private.current_customer_id()
    AND status IN (
      'draft'::public.ride_request_status,
      'open'::public.ride_request_status,
      'negotiating'::public.ride_request_status,
      'agreed'::public.ride_request_status
    )
  )
  WITH CHECK (
    customer_id = app_private.current_customer_id()
    AND vehicle_type = 'okada'
    AND status IN (
      'draft'::public.ride_request_status,
      'open'::public.ride_request_status,
      'cancelled'::public.ride_request_status
    )
  );

DROP POLICY IF EXISTS "ride_requests_rider_select_authorized" ON public.ride_requests;
CREATE POLICY "ride_requests_rider_select_authorized"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (app_private.rider_has_request_access(id));

-- 7e. offers (B3, B8)
DROP POLICY IF EXISTS "offers_customer_insert_own_requests" ON public.offers;
CREATE POLICY "offers_customer_insert_own_requests"
  ON public.offers FOR INSERT
  TO authenticated
  WITH CHECK (
    actor_type = 'customer'::public.offer_actor_type
    AND status = 'pending'::public.offer_status
    AND responded_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
        AND rr.status IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
        AND rr.matched_rider_id IS NULL
        AND rr.expires_at > pg_catalog.now()
    )
  );

DROP POLICY IF EXISTS "offers_rider_select_own" ON public.offers;
CREATE POLICY "offers_rider_select_own"
  ON public.offers FOR SELECT
  TO authenticated
  USING (
    app_private.is_approved_rider()
    AND rider_id = auth.uid()
    AND app_private.rider_has_request_access(ride_request_id)
  );

DROP POLICY IF EXISTS "offers_rider_insert_own" ON public.offers;
CREATE POLICY "offers_rider_insert_own"
  ON public.offers FOR INSERT
  TO authenticated
  WITH CHECK (
    app_private.is_approved_rider()
    AND actor_type = 'rider'::public.offer_actor_type
    AND rider_id = auth.uid()
    AND status = 'pending'::public.offer_status
    AND responded_at IS NULL
    AND app_private.rider_has_request_access(ride_request_id)
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = offers.ride_request_id
        AND rr.status IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
        AND rr.matched_rider_id IS NULL
        AND rr.expires_at > pg_catalog.now()
    )
  );

-- 7f. request_notifications (B2, B8)
DROP POLICY IF EXISTS "request_notifications_rider_select_own" ON public.request_notifications;
CREATE POLICY "request_notifications_rider_select_own"
  ON public.request_notifications FOR SELECT
  TO authenticated
  USING (
    app_private.is_approved_rider()
    AND rider_id = auth.uid()
  );

DROP POLICY IF EXISTS "request_notifications_rider_update_own" ON public.request_notifications;
CREATE POLICY "request_notifications_rider_update_own"
  ON public.request_notifications FOR UPDATE
  TO authenticated
  USING (
    app_private.is_approved_rider()
    AND rider_id = auth.uid()
    AND status = 'sent'::public.notification_status
    AND expires_at > pg_catalog.now()
  )
  WITH CHECK (
    app_private.is_approved_rider()
    AND rider_id = auth.uid()
    AND status = 'viewed'::public.notification_status
  );

-- 7g. events (B8)
DROP POLICY IF EXISTS "events_rider_select_authorized" ON public.events;
CREATE POLICY "events_rider_select_authorized"
  ON public.events FOR SELECT
  TO authenticated
  USING (app_private.rider_has_request_access(ride_request_id));

-- 7h. feedback (B10, B8)
DROP POLICY IF EXISTS "feedback_customer_insert_own" ON public.feedback;
CREATE POLICY "feedback_customer_insert_own"
  ON public.feedback FOR INSERT
  TO authenticated
  WITH CHECK (
    author_role = 'customer'::public.app_role
    AND author_customer_id = app_private.current_customer_id()
    AND author_user_id IS NULL
    AND subject_type <> 'customer'::public.feedback_subject_type
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = feedback.ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
        AND rr.status = 'completed'::public.ride_request_status
    )
  );

DROP POLICY IF EXISTS "feedback_rider_select_own" ON public.feedback;
CREATE POLICY "feedback_rider_select_own"
  ON public.feedback FOR SELECT
  TO authenticated
  USING (
    app_private.is_approved_rider()
    AND author_role = 'rider'::public.app_role
    AND author_user_id = auth.uid()
  );

DROP POLICY IF EXISTS "feedback_rider_insert_own" ON public.feedback;
CREATE POLICY "feedback_rider_insert_own"
  ON public.feedback FOR INSERT
  TO authenticated
  WITH CHECK (
    app_private.is_approved_rider()
    AND author_role = 'rider'::public.app_role
    AND author_user_id = auth.uid()
    AND author_customer_id IS NULL
    AND subject_type <> 'rider'::public.feedback_subject_type
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = feedback.ride_request_id
        AND rr.matched_rider_id = auth.uid()
        AND rr.status = 'completed'::public.ride_request_status
    )
  );

-- 7i. Drop unnecessary public helper functions cleanly (zero remaining dependents, NO CASCADE)
DROP FUNCTION IF EXISTS public.rider_has_request_access(UUID);
DROP FUNCTION IF EXISTS public.current_user_role();
