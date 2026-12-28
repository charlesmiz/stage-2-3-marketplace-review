-- =============================================================================
-- Migration 0013: Stage 2 & Stage 3 — Operational Marketplace Schema
-- Purpose:
--   Additive schema, constraints, indexes, RLS policies, and updated guard
--   triggers for Stage 2 Core Operations and Stage 3 Operational Marketplace:
--     1. Rider availability model (offline / free / busy), 30-minute server
--        free_expires_at, foreground GPS coordinates + accuracy + freshness,
--        post-trip fresh-GPS requirement, and legacy is_online synchronization.
--     2. Coordinate-based customer pickup (GPS / draggable pin) alongside
--        verified landmark fallback, matching radius/stage tracking, and full
--        trip lifecycle timestamps (en_route, arrived, started, completed,
--        cancelled, expired).
--     3. Offers kind & idempotency support + database-enforced max 1 counteroffer
--        per rider per ride request.
--     4. Request notification straight-line distance & matching batch metadata.
--     5. Private trip_problem_reports table for in-progress & post-trip incident
--        reporting with FORCE RLS and admin review controls.
--     6. Operational marketplace defaults in public.app_config (ON CONFLICT DO NOTHING).
--
-- IMPORTANT:
--   - Additive only; historical migrations 0001–0012 are preserved verbatim.
--   - Does NOT weaken RLS, FORCE RLS, least-privilege grants, or guard triggers.
--   - Does NOT fabricate landmarks, coordinates, fares, riders, or ride requests.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Rider Availability Enum & Operational Location Columns on public.riders
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE public.rider_availability_status AS ENUM (
    'offline',
    'free',
    'busy'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS availability_status public.rider_availability_status NOT NULL DEFAULT 'offline'::public.rider_availability_status,
  ADD COLUMN IF NOT EXISTS free_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS current_latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS current_longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS location_accuracy_m DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS location_zone_id UUID REFERENCES public.zones(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS requires_fresh_location_for_free BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill existing rider rows safely to keep availability_status and is_online consistent
UPDATE public.riders
SET availability_status = CASE
      WHEN is_online = TRUE AND approval_status = 'approved'::public.rider_approval_status
        THEN 'free'::public.rider_availability_status
      ELSE 'offline'::public.rider_availability_status
    END,
    is_online = CASE
      WHEN is_online = TRUE AND approval_status = 'approved'::public.rider_approval_status
        THEN TRUE
      ELSE FALSE
    END,
    free_expires_at = CASE
      WHEN is_online = TRUE AND approval_status = 'approved'::public.rider_approval_status
        THEN COALESCE(free_expires_at, pg_catalog.now() + INTERVAL '30 minutes')
      ELSE NULL
    END;

DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_riders_availability_requires_approved CHECK (
      availability_status = 'offline'::public.rider_availability_status
      OR approval_status = 'approved'::public.rider_approval_status
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_riders_is_online_matches_availability CHECK (
      is_online = (availability_status = 'free'::public.rider_availability_status)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_riders_location_pair CHECK (
      (current_latitude IS NULL AND current_longitude IS NULL)
      OR (
        current_latitude IS NOT NULL
        AND current_longitude IS NOT NULL
        AND current_latitude >= -90 AND current_latitude <= 90
        AND current_longitude >= -180 AND current_longitude <= 180
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.riders
    ADD CONSTRAINT chk_riders_location_accuracy_non_negative CHECK (
      location_accuracy_m IS NULL OR location_accuracy_m >= 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_riders_matching_eligible
  ON public.riders (pilot_area_code, availability_status, approval_status, free_expires_at, location_updated_at)
  WHERE availability_status = 'free'::public.rider_availability_status
    AND approval_status = 'approved'::public.rider_approval_status;

CREATE INDEX IF NOT EXISTS idx_riders_free_expiry
  ON public.riders (free_expires_at)
  WHERE availability_status = 'free'::public.rider_availability_status;

-- -----------------------------------------------------------------------------
-- 2. Coordinate Pickup, Matching State & Lifecycle Timestamps on ride_requests
-- -----------------------------------------------------------------------------

ALTER TABLE public.ride_requests
  ALTER COLUMN pickup_landmark_id DROP NOT NULL;

ALTER TABLE public.ride_requests
  ADD COLUMN IF NOT EXISTS pickup_latitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_longitude DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_accuracy_m DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS pickup_area_label TEXT,
  ADD COLUMN IF NOT EXISTS search_radius_m INTEGER NOT NULL DEFAULT 1000,
  ADD COLUMN IF NOT EXISTS matching_stage SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_dispatched_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rider_en_route_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trip_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;

-- Replace strict NOT NULL distinct-landmark constraint to allow coordinate-based pickup
ALTER TABLE public.ride_requests
  DROP CONSTRAINT IF EXISTS chk_ride_distinct_landmarks;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_distinct_landmarks CHECK (
      pickup_landmark_id IS NULL OR pickup_landmark_id <> dropoff_landmark_id
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_pickup_location_present CHECK (
      pickup_landmark_id IS NOT NULL
      OR (pickup_latitude IS NOT NULL AND pickup_longitude IS NOT NULL)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_pickup_coords_valid CHECK (
      (pickup_latitude IS NULL AND pickup_longitude IS NULL)
      OR (
        pickup_latitude IS NOT NULL
        AND pickup_longitude IS NOT NULL
        AND pickup_latitude >= -90 AND pickup_latitude <= 90
        AND pickup_longitude >= -180 AND pickup_longitude <= 180
      )
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_pickup_accuracy_non_negative CHECK (
      pickup_accuracy_m IS NULL OR pickup_accuracy_m >= 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_pickup_area_label_length CHECK (
      pickup_area_label IS NULL OR pg_catalog.char_length(pickup_area_label) <= 160
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.ride_requests
    ADD CONSTRAINT chk_ride_matching_stage CHECK (
      matching_stage BETWEEN 1 AND 3 AND search_radius_m > 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_ride_requests_open_matching
  ON public.ride_requests (status, matching_stage, expires_at, created_at)
  WHERE status IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status);

CREATE INDEX IF NOT EXISTS idx_ride_requests_active_rider
  ON public.ride_requests (matched_rider_id, status)
  WHERE matched_rider_id IS NOT NULL
    AND status IN (
      'agreed'::public.ride_request_status,
      'rider_en_route'::public.ride_request_status,
      'in_progress'::public.ride_request_status
    );

-- -----------------------------------------------------------------------------
-- 3. Offers Counteroffer Cap & Idempotency Support
-- -----------------------------------------------------------------------------

ALTER TABLE public.offers
  ADD COLUMN IF NOT EXISTS offer_kind TEXT NOT NULL DEFAULT 'counteroffer',
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

DO $$ BEGIN
  ALTER TABLE public.offers
    ADD CONSTRAINT chk_offers_offer_kind CHECK (
      offer_kind IN ('accept_original', 'counteroffer', 'customer_proposal')
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.offers
    ADD CONSTRAINT chk_offers_idempotency_key_length CHECK (
      idempotency_key IS NULL
      OR (pg_catalog.char_length(idempotency_key) >= 4 AND pg_catalog.char_length(idempotency_key) <= 128)
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Database-enforced maximum of ONE rider counteroffer per ride request per rider
CREATE UNIQUE INDEX IF NOT EXISTS uq_offers_one_counteroffer_per_rider_request
  ON public.offers (ride_request_id, rider_id)
  WHERE actor_type = 'rider'::public.offer_actor_type
    AND offer_kind = 'counteroffer';

-- Prevent duplicate submissions on network retries / double-clicks
CREATE UNIQUE INDEX IF NOT EXISTS uq_offers_idempotency
  ON public.offers (ride_request_id, rider_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 4. Request Notification Distance & Batch Metadata
-- -----------------------------------------------------------------------------

ALTER TABLE public.request_notifications
  ADD COLUMN IF NOT EXISTS distance_km DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS matching_stage SMALLINT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS search_radius_m INTEGER NOT NULL DEFAULT 1000;

DO $$ BEGIN
  ALTER TABLE public.request_notifications
    ADD CONSTRAINT chk_request_notifications_distance_non_negative CHECK (
      distance_km IS NULL OR distance_km >= 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE public.request_notifications
    ADD CONSTRAINT chk_request_notifications_matching_stage CHECK (
      matching_stage BETWEEN 1 AND 3 AND search_radius_m > 0
    );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Private Trip Problem / Incident Reports Table
--    Supports reporting during in_progress trips and post-trip (completed,
--    cancelled, expired). Kept strictly private to reporter and active admins.
-- -----------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE public.trip_problem_report_status AS ENUM (
    'open',
    'reviewing',
    'resolved'
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.trip_problem_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  reporter_role public.app_role NOT NULL
    CHECK (reporter_role IN ('customer'::public.app_role, 'rider'::public.app_role)),
  reporter_customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  reporter_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'safety_concern',
      'fare_dispute',
      'pickup_issue',
      'route_issue',
      'rider_no_show',
      'customer_no_show',
      'stuck_trip',
      'other'
    )
  ),
  description TEXT NOT NULL CHECK (
    pg_catalog.char_length(pg_catalog.btrim(description)) BETWEEN 5 AND 1000
  ),
  status public.trip_problem_report_status NOT NULL DEFAULT 'open'::public.trip_problem_report_status,
  admin_notes TEXT CHECK (admin_notes IS NULL OR pg_catalog.char_length(admin_notes) <= 1000),
  resolved_by_admin_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT chk_trip_problem_reporter_identity CHECK (
    (reporter_role = 'customer'::public.app_role AND reporter_customer_id IS NOT NULL AND reporter_user_id IS NULL)
    OR (reporter_role = 'rider'::public.app_role AND reporter_user_id IS NOT NULL AND reporter_customer_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_trip_problem_reports_ride
  ON public.trip_problem_reports (ride_request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trip_problem_reports_status
  ON public.trip_problem_reports (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_trip_problem_reports_updated_at ON public.trip_problem_reports;
CREATE TRIGGER trg_trip_problem_reports_updated_at
  BEFORE UPDATE ON public.trip_problem_reports
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.trip_problem_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trip_problem_reports FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.trip_problem_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.trip_problem_reports TO authenticated;
GRANT ALL ON TABLE public.trip_problem_reports TO service_role;

DROP POLICY IF EXISTS "trip_problem_reports_customer_select_own" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_customer_select_own"
  ON public.trip_problem_reports FOR SELECT
  TO authenticated
  USING (
    reporter_role = 'customer'::public.app_role
    AND reporter_customer_id = app_private.current_customer_id()
  );

DROP POLICY IF EXISTS "trip_problem_reports_rider_select_own" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_rider_select_own"
  ON public.trip_problem_reports FOR SELECT
  TO authenticated
  USING (
    reporter_role = 'rider'::public.app_role
    AND reporter_user_id = auth.uid()
    AND app_private.is_non_anonymous_authenticated()
  );

DROP POLICY IF EXISTS "trip_problem_reports_customer_insert_own" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_customer_insert_own"
  ON public.trip_problem_reports FOR INSERT
  TO authenticated
  WITH CHECK (
    reporter_role = 'customer'::public.app_role
    AND reporter_customer_id = app_private.current_customer_id()
    AND reporter_user_id IS NULL
    AND status = 'open'::public.trip_problem_report_status
    AND admin_notes IS NULL
    AND resolved_by_admin_id IS NULL
    AND resolved_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = ride_request_id
        AND rr.customer_id = app_private.current_customer_id()
        AND rr.status IN (
          'agreed'::public.ride_request_status,
          'rider_en_route'::public.ride_request_status,
          'in_progress'::public.ride_request_status,
          'completed'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        )
    )
  );

DROP POLICY IF EXISTS "trip_problem_reports_rider_insert_own" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_rider_insert_own"
  ON public.trip_problem_reports FOR INSERT
  TO authenticated
  WITH CHECK (
    reporter_role = 'rider'::public.app_role
    AND reporter_user_id = auth.uid()
    AND reporter_customer_id IS NULL
    AND app_private.is_approved_rider()
    AND status = 'open'::public.trip_problem_report_status
    AND admin_notes IS NULL
    AND resolved_by_admin_id IS NULL
    AND resolved_at IS NULL
    AND EXISTS (
      SELECT 1
      FROM public.ride_requests rr
      WHERE rr.id = ride_request_id
        AND rr.matched_rider_id = auth.uid()
        AND rr.status IN (
          'agreed'::public.ride_request_status,
          'rider_en_route'::public.ride_request_status,
          'in_progress'::public.ride_request_status,
          'completed'::public.ride_request_status,
          'cancelled'::public.ride_request_status
        )
    )
  );

DROP POLICY IF EXISTS "trip_problem_reports_admin_select" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_admin_select"
  ON public.trip_problem_reports FOR SELECT
  TO authenticated
  USING (app_private.is_active_admin());

DROP POLICY IF EXISTS "trip_problem_reports_admin_update" ON public.trip_problem_reports;
CREATE POLICY "trip_problem_reports_admin_update"
  ON public.trip_problem_reports FOR UPDATE
  TO authenticated
  USING (app_private.is_active_admin())
  WITH CHECK (app_private.is_active_admin());

-- -----------------------------------------------------------------------------
-- 6. Operational Marketplace Defaults in public.app_config (Idempotent)
-- -----------------------------------------------------------------------------

INSERT INTO public.app_config (key, value, description, is_public)
VALUES
  ('rider_free_duration_minutes', '30'::jsonb, 'Server-enforced duration in minutes before a Free rider automatically becomes Offline.', TRUE),
  ('rider_location_stale_minutes', '10'::jsonb, 'Maximum age in minutes for a rider foreground GPS update to remain eligible for matching.', TRUE),
  ('matching_radius_stages_m', '[1000, 1500, 2000]'::jsonb, 'Straight-line Haversine matching expansion radii in meters (1.0 km, 1.5 km, 2.0 km).', TRUE),
  ('matching_stage_intervals_s', '[0, 60, 120]'::jsonb, 'Elapsed seconds after request creation when each matching radius stage activates.', TRUE),
  ('matching_batch_size', '5'::jsonb, 'Maximum number of newly eligible riders notified per matching batch.', FALSE),
  ('request_expiry_seconds', '180'::jsonb, 'Server-enforced seconds before an unmatched open/negotiating ride request expires.', TRUE)
ON CONFLICT (key) DO NOTHING;

-- -----------------------------------------------------------------------------
-- 7. Updated Guard & Validation Triggers (Preserving All 0008/0009/0011 Guards)
-- -----------------------------------------------------------------------------

-- 7a. app_private.guard_riders_update()
--     Locks all new availability & GPS columns against direct client edits so
--     riders must use set_rider_availability() and refresh_rider_location() RPCs.
CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  -- Universal invariants enforced even for privileged callers
  IF (NEW.is_online = TRUE OR NEW.availability_status <> 'offline'::public.rider_availability_status)
     AND NEW.approval_status <> 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Only approved riders may be set Free or Busy.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.is_online IS DISTINCT FROM (NEW.availability_status = 'free'::public.rider_availability_status) THEN
    RAISE EXCEPTION 'Rider is_online flag must stay synchronized with availability_status = free.'
      USING ERRCODE = '22023';
  END IF;

  IF app_private.is_privileged_db_context() THEN
    RETURN NEW;
  END IF;

  IF NOT app_private.is_non_anonymous_authenticated()
     OR NEW.profile_id IS DISTINCT FROM auth.uid()
     OR OLD.profile_id IS DISTINCT FROM auth.uid()
     OR NOT EXISTS (
       SELECT 1
       FROM public.profiles p
       WHERE p.id = auth.uid()
         AND p.role = 'rider'::public.app_role
         AND p.account_status = 'active'::public.account_status
     ) THEN
    RAISE EXCEPTION 'Direct updates to rider records require an active non-anonymous rider session on your own record.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.profile_id IS DISTINCT FROM OLD.profile_id
     OR NEW.invitation_id IS DISTINCT FROM OLD.invitation_id
     OR NEW.registration_source IS DISTINCT FROM OLD.registration_source
     OR NEW.approval_status IS DISTINCT FROM OLD.approval_status
     OR NEW.approved_by_admin_id IS DISTINCT FROM OLD.approved_by_admin_id
     OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
     OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason
     OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.plate_number IS DISTINCT FROM OLD.plate_number
     OR NEW.bike_model IS DISTINCT FROM OLD.bike_model
     OR NEW.bike_color IS DISTINCT FROM OLD.bike_color
     OR NEW.contact_verification_channel IS DISTINCT FROM OLD.contact_verification_channel
     OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
     OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
     OR NEW.contact_verified_at IS DISTINCT FROM OLD.contact_verified_at
     OR NEW.verification_status IS DISTINCT FROM OLD.verification_status
     OR NEW.identity_verified_at IS DISTINCT FROM OLD.identity_verified_at
     OR NEW.eligibility_verified_at IS DISTINCT FROM OLD.eligibility_verified_at
     OR NEW.verified_by_admin_id IS DISTINCT FROM OLD.verified_by_admin_id
     OR NEW.verified_at IS DISTINCT FROM OLD.verified_at
     OR NEW.verification_notes IS DISTINCT FROM OLD.verification_notes
     OR NEW.application_submitted_at IS DISTINCT FROM OLD.application_submitted_at
     OR NEW.legacy_verification_review_required IS DISTINCT FROM OLD.legacy_verification_review_required
     OR NEW.availability_status IS DISTINCT FROM OLD.availability_status
     OR NEW.free_expires_at IS DISTINCT FROM OLD.free_expires_at
     OR NEW.is_online IS DISTINCT FROM OLD.is_online
     OR NEW.current_latitude IS DISTINCT FROM OLD.current_latitude
     OR NEW.current_longitude IS DISTINCT FROM OLD.current_longitude
     OR NEW.location_accuracy_m IS DISTINCT FROM OLD.location_accuracy_m
     OR NEW.location_updated_at IS DISTINCT FROM OLD.location_updated_at
     OR NEW.location_zone_id IS DISTINCT FROM OLD.location_zone_id
     OR NEW.requires_fresh_location_for_free IS DISTINCT FROM OLD.requires_fresh_location_for_free
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Protected rider approval, verification, identity, availability, or location fields must be updated via authorized workflows.'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.approval_status <> 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Operational updates require an approved rider account.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_riders_update() FROM PUBLIC, anon, authenticated;

-- 7b. app_private.validate_ride_request_insert()
--     Supports BOTH coordinate-based pickup (pickup_landmark_id IS NULL with
--     validated pickup_latitude/pickup_longitude inside an active pickup_zone_id)
--     AND verified-landmark pickup, while computing authoritative directional fare
--     guidance (route first when pickup_landmark_id is set, then zone fallback).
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

  IF NEW.dropoff_landmark_id IS NULL THEN
    RAISE EXCEPTION 'A verified destination landmark is required.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_landmark_id IS NULL
     AND (NEW.pickup_latitude IS NULL OR NEW.pickup_longitude IS NULL) THEN
    RAISE EXCEPTION 'Either a verified pickup landmark or pickup GPS coordinates are required.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_landmark_id IS NOT NULL
     AND NEW.pickup_landmark_id IS NOT DISTINCT FROM NEW.dropoff_landmark_id THEN
    RAISE EXCEPTION 'Pickup and dropoff landmarks must be distinct.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.proposed_fare_ngn IS NULL OR NEW.proposed_fare_ngn <= 0 THEN
    RAISE EXCEPTION 'Proposed fare must be a positive whole-naira amount.'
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

  -- Validate pickup: either verified landmark OR validated active zone with coordinates
  IF NEW.pickup_landmark_id IS NOT NULL THEN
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
  ELSE
    SELECT z.id, z.pilot_area_code
    INTO v_pickup_zone_id, v_pickup_pilot_area
    FROM public.zones z
    WHERE z.id = NEW.pickup_zone_id
      AND z.is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Coordinate-based pickup must belong to an active service zone.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_pickup_pilot_area IS NULL
     OR v_dropoff_pilot_area IS NULL
     OR v_pickup_pilot_area IS DISTINCT FROM v_dropoff_pilot_area THEN
    RAISE EXCEPTION 'Pickup and dropoff locations must belong to the same active pilot area.'
      USING ERRCODE = '22023';
  END IF;

  IF NEW.pickup_zone_id IS DISTINCT FROM v_pickup_zone_id
     OR NEW.dropoff_zone_id IS DISTINCT FROM v_dropoff_zone_id
     OR NEW.pilot_area_code IS DISTINCT FROM v_pickup_pilot_area THEN
    RAISE EXCEPTION 'Supplied zones or pilot area do not match the authoritative service zone records.'
      USING ERRCODE = '22023';
  END IF;

  -- Authoritative directional fare guidance lookup:
  --   1) Directional route price (when pickup_landmark_id is provided)
  --   2) Directional zone price fallback
  --   3) NULL when unconfigured
  IF NEW.pickup_landmark_id IS NOT NULL THEN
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
  END IF;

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
       OR NEW.cancellation_reason IS NOT NULL
       OR NEW.rider_en_route_at IS NOT NULL
       OR NEW.arrived_at IS NOT NULL
       OR NEW.trip_started_at IS NOT NULL
       OR NEW.completed_at IS NOT NULL
       OR NEW.cancelled_at IS NOT NULL
       OR NEW.expired_at IS NOT NULL THEN
      RAISE EXCEPTION 'Protected match, agreement, lifecycle, or cancellation fields cannot be supplied on creation.'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.expires_at IS NULL
       OR NEW.expires_at <= v_now
       OR NEW.expires_at > v_now + INTERVAL '2 hours' THEN
      RAISE EXCEPTION 'Ride request expiry must be within 2 hours of creation.'
        USING ERRCODE = '22023';
    END IF;
  ELSE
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

REVOKE ALL ON FUNCTION app_private.validate_ride_request_insert() FROM PUBLIC, anon, authenticated;

-- 7c. app_private.guard_ride_requests_update()
--     Preserves all 0008 protections, enforces arrived_at before in_progress,
--     allows negotiating -> open when all counteroffers are declined without
--     cancelling the request, allows pre-pickup cancellation up to rider_en_route,
--     and blocks ordinary cancellation once in_progress.
CREATE OR REPLACE FUNCTION app_private.guard_ride_requests_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_valid_transition BOOLEAN := FALSE;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.vehicle_type IS DISTINCT FROM OLD.vehicle_type
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Core ride request identity fields cannot be modified.'
      USING ERRCODE = '42501';
  END IF;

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
          'open'::public.ride_request_status,
          'agreed'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
      OR (OLD.status = 'agreed'::public.ride_request_status
        AND NEW.status IN (
          'rider_en_route'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
      OR (OLD.status = 'rider_en_route'::public.ride_request_status
        AND NEW.status IN (
          'in_progress'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
      OR (OLD.status = 'in_progress'::public.ride_request_status
        AND NEW.status IN (
          'completed'::public.ride_request_status,
          'cancelled'::public.ride_request_status,
          'expired'::public.ride_request_status
        ))
    );

    IF NOT v_valid_transition THEN
      RAISE EXCEPTION 'Invalid ride request status transition from % to %.', OLD.status, NEW.status
        USING ERRCODE = '22023';
    END IF;

    -- Starting a trip requires arrival at pickup to be recorded first
    IF NEW.status = 'in_progress'::public.ride_request_status
       AND NEW.arrived_at IS NULL THEN
      RAISE EXCEPTION 'Trip cannot start before rider arrival at pickup is recorded.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Once mutually agreed, trip terms and coordinates are immutable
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
       OR NEW.pickup_latitude IS DISTINCT FROM OLD.pickup_latitude
       OR NEW.pickup_longitude IS DISTINCT FROM OLD.pickup_longitude
       OR NEW.pickup_accuracy_m IS DISTINCT FROM OLD.pickup_accuracy_m
       OR NEW.pickup_area_label IS DISTINCT FROM OLD.pickup_area_label
       OR NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
       OR NEW.proposed_fare_ngn IS DISTINCT FROM OLD.proposed_fare_ngn
       OR NEW.guidance_min_fare_ngn IS DISTINCT FROM OLD.guidance_min_fare_ngn
       OR NEW.guidance_recommended_fare_ngn IS DISTINCT FROM OLD.guidance_recommended_fare_ngn
       OR NEW.guidance_max_fare_ngn IS DISTINCT FROM OLD.guidance_max_fare_ngn
       OR NEW.matched_rider_id IS DISTINCT FROM OLD.matched_rider_id
       OR NEW.agreed_fare_ngn IS DISTINCT FROM OLD.agreed_fare_ngn
       OR NEW.customer_agreed_at IS DISTINCT FROM OLD.customer_agreed_at
       OR NEW.rider_agreed_at IS DISTINCT FROM OLD.rider_agreed_at THEN
      RAISE EXCEPTION 'Agreed ride terms, pickup coordinates, and mutual agreement timestamps are immutable.'
        USING ERRCODE = '42501';
    END IF;

    IF OLD.arrived_at IS NOT NULL AND NEW.arrived_at IS DISTINCT FROM OLD.arrived_at THEN
      RAISE EXCEPTION 'Arrival timestamp cannot be altered once recorded.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Trusted DB/admin/RPC contexts pass after universal invariants
  IF app_private.is_privileged_or_admin() THEN
    RETURN NEW;
  END IF;

  -- Direct customer UPDATE restrictions
  IF NEW.pilot_area_code IS DISTINCT FROM OLD.pilot_area_code
     OR NEW.pickup_landmark_id IS DISTINCT FROM OLD.pickup_landmark_id
     OR NEW.dropoff_landmark_id IS DISTINCT FROM OLD.dropoff_landmark_id
     OR NEW.pickup_zone_id IS DISTINCT FROM OLD.pickup_zone_id
     OR NEW.dropoff_zone_id IS DISTINCT FROM OLD.dropoff_zone_id
     OR NEW.pickup_latitude IS DISTINCT FROM OLD.pickup_latitude
     OR NEW.pickup_longitude IS DISTINCT FROM OLD.pickup_longitude
     OR NEW.pickup_accuracy_m IS DISTINCT FROM OLD.pickup_accuracy_m
     OR NEW.pickup_area_label IS DISTINCT FROM OLD.pickup_area_label
     OR NEW.guidance_min_fare_ngn IS DISTINCT FROM OLD.guidance_min_fare_ngn
     OR NEW.guidance_recommended_fare_ngn IS DISTINCT FROM OLD.guidance_recommended_fare_ngn
     OR NEW.guidance_max_fare_ngn IS DISTINCT FROM OLD.guidance_max_fare_ngn
     OR NEW.agreed_fare_ngn IS DISTINCT FROM OLD.agreed_fare_ngn
     OR NEW.matched_rider_id IS DISTINCT FROM OLD.matched_rider_id
     OR NEW.customer_agreed_at IS DISTINCT FROM OLD.customer_agreed_at
     OR NEW.rider_agreed_at IS DISTINCT FROM OLD.rider_agreed_at
     OR NEW.search_radius_m IS DISTINCT FROM OLD.search_radius_m
     OR NEW.matching_stage IS DISTINCT FROM OLD.matching_stage
     OR NEW.last_dispatched_at IS DISTINCT FROM OLD.last_dispatched_at
     OR NEW.rider_en_route_at IS DISTINCT FROM OLD.rider_en_route_at
     OR NEW.arrived_at IS DISTINCT FROM OLD.arrived_at
     OR NEW.trip_started_at IS DISTINCT FROM OLD.trip_started_at
     OR NEW.completed_at IS DISTINCT FROM OLD.completed_at
     OR NEW.expired_at IS DISTINCT FROM OLD.expired_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'Customers cannot directly modify protected ride request fields.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.proposed_fare_ngn IS DISTINCT FROM OLD.proposed_fare_ngn
     AND OLD.status <> 'draft'::public.ride_request_status THEN
    RAISE EXCEPTION 'Proposed fare cannot be modified after the request is published.'
      USING ERRCODE = '42501';
  END IF;

  IF (NEW.pickup_note IS DISTINCT FROM OLD.pickup_note
      OR NEW.dropoff_note IS DISTINCT FROM OLD.dropoff_note)
     AND OLD.status NOT IN ('draft'::public.ride_request_status, 'open'::public.ride_request_status) THEN
    RAISE EXCEPTION 'Ride notes cannot be modified after negotiation begins.'
      USING ERRCODE = '42501';
  END IF;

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
            'agreed'::public.ride_request_status,
            'rider_en_route'::public.ride_request_status
          ) THEN
      IF NEW.cancelled_by_role IS DISTINCT FROM 'customer'::public.app_role THEN
        RAISE EXCEPTION 'Customer cancellations must attribute cancelled_by_role = customer.'
          USING ERRCODE = '42501';
      END IF;
      NEW.cancelled_at := COALESCE(NEW.cancelled_at, pg_catalog.now());
    ELSE
      RAISE EXCEPTION 'Customers cannot directly transition ride requests to %.', NEW.status
        USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NEW.cancelled_by_role IS DISTINCT FROM OLD.cancelled_by_role
       OR NEW.cancellation_reason IS DISTINCT FROM OLD.cancellation_reason
       OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at THEN
      RAISE EXCEPTION 'Cancellation fields may only be set when cancelling a ride request.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_ride_requests_update() FROM PUBLIC, anon, authenticated;
