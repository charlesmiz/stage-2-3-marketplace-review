-- =============================================================================
-- Migration 0015: Stage 2 & Stage 3 Security Remediation & Operational Hardening
-- Purpose:
--   Forward-only PostgreSQL security remediation preserving migrations 0001–0014
--   verbatim. Enforces all Stage 2 & Stage 3 marketplace security invariants at
--   the PostgreSQL boundary:
--     1. Authoritative app_config helpers & require_fare_guidance_for_request
--        default (ON CONFLICT DO NOTHING).
--     2. Pure-PL/pgSQL GeoJSON Point-in-Polygon geometry engine in app_private
--        (Polygon, MultiPolygon, Feature, FeatureCollection, boundary-inclusive,
--        interior ring holes) — requires no extra extension beyond pgcrypto.
--     3. Authoritative GPS & service-zone validation in set_rider_availability(),
--        refresh_rider_location(), and new get_my_rider_availability() RPC
--        (ignores client-supplied p_zone_id and p_in_service_area).
--     4. Authoritative coordinate-based customer pickup polygon validation and
--        directional fare-guidance enforcement in validate_ride_request_insert().
--     5. Completed operational verification enforcement in is_approved_rider()
--        (no legacy exemption; legacy rows preserved untouched).
--     6. Database-level pre-agreement pickup privacy: tightens direct rider
--        SELECT RLS on ride_requests to post-agreement matched rides ONLY and
--        provides narrowly scoped SECURITY DEFINER RPC get_rider_incoming_requests().
--     7. Consistent FOR UPDATE locking order & full live rider eligibility +
--        notification-status revalidation across rider_accept_ride_request(),
--        submit_rider_counteroffer(), accept_ride_offer(), rider_decline_request().
--     8. Atomic one-batch-per-stage matching dispatch locks
--        (ride_request_stage_dispatches + claim/complete RPCs).
--     9. Partial unique index preventing duplicate active customer ride requests
--        (with non-destructive pre-check reporting any historical duplicates).
--    10. Problem-report privacy (column-level SELECT excluding admin_notes,
--        resolved_by_admin_id, resolved_at; revoked direct UPDATE) + SECURITY
--        DEFINER admin_list_trip_problem_reports() & atomic audited
--        admin_update_trip_problem_report().
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Operational Config Additions & Safe Bounded Config Readers
-- -----------------------------------------------------------------------------

INSERT INTO public.app_config (key, value, description, is_public)
VALUES (
  'require_fare_guidance_for_request',
  'true'::jsonb,
  'When true, customer ride requests require an active directional route or zone fare guidance record.',
  TRUE
)
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION app_private.get_config_int(
  p_key TEXT,
  p_default INTEGER,
  p_min INTEGER,
  p_max INTEGER
)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raw TEXT;
  v_val INTEGER;
BEGIN
  SELECT c.value #>> '{}'
  INTO v_raw
  FROM public.app_config c
  WHERE c.key = p_key;

  IF v_raw IS NULL THEN
    RETURN p_default;
  END IF;

  v_val := v_raw::INTEGER;
  RETURN GREATEST(p_min, LEAST(v_val, p_max));
EXCEPTION
  WHEN OTHERS THEN
    RETURN p_default;
END;
$$;

REVOKE ALL ON FUNCTION app_private.get_config_int(TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.get_config_bool(
  p_key TEXT,
  p_default BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_raw TEXT;
BEGIN
  SELECT pg_catalog.lower(pg_catalog.btrim(c.value #>> '{}'))
  INTO v_raw
  FROM public.app_config c
  WHERE c.key = p_key;

  IF v_raw IS NULL THEN
    RETURN p_default;
  END IF;

  IF v_raw IN ('true', 't', '1', 'yes') THEN
    RETURN TRUE;
  ELSIF v_raw IN ('false', 'f', '0', 'no') THEN
    RETURN FALSE;
  END IF;

  RETURN p_default;
EXCEPTION
  WHEN OTHERS THEN
    RETURN p_default;
END;
$$;

REVOKE ALL ON FUNCTION app_private.get_config_bool(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;

-- Narrow, parameterless policy reader for SECURITY INVOKER ride_requests insert
-- trigger. Keeps generic get_config_int/get_config_bool strictly revoked from
-- authenticated/anon so non-public app_config keys cannot be probed.
CREATE OR REPLACE FUNCTION app_private.get_ride_request_insert_policy()
RETURNS TABLE (
  require_fare_guidance BOOLEAN,
  request_expiry_seconds INTEGER
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    app_private.get_config_bool('require_fare_guidance_for_request', TRUE),
    app_private.get_config_int('request_expiry_seconds', 180, 60, 1800);
$$;

REVOKE ALL ON FUNCTION app_private.get_ride_request_insert_policy() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.get_ride_request_insert_policy() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Pure-PL/pgSQL Authoritative GeoJSON Geometry Engine (No PostGIS Assumed)
--    Evaluates WGS84 (latitude, longitude) against active public.zones
--    boundary_geojson polygons with support for Polygon, MultiPolygon,
--    Feature, FeatureCollection, boundary-on-segment, and interior holes.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.is_valid_coordinate_pair(
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT
    p_latitude IS NOT NULL
    AND p_longitude IS NOT NULL
    AND p_latitude = p_latitude
    AND p_longitude = p_longitude
    AND p_latitude <> 'Infinity'::DOUBLE PRECISION
    AND p_latitude <> '-Infinity'::DOUBLE PRECISION
    AND p_longitude <> 'Infinity'::DOUBLE PRECISION
    AND p_longitude <> '-Infinity'::DOUBLE PRECISION
    AND p_latitude >= -90.0 AND p_latitude <= 90.0
    AND p_longitude >= -180.0 AND p_longitude <= 180.0;
$$;

-- Pure stateless coordinate bounds check (reads zero tables); granted to
-- authenticated so SECURITY INVOKER validate_ride_request_insert() can invoke it.
REVOKE ALL ON FUNCTION app_private.is_valid_coordinate_pair(DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_valid_coordinate_pair(DOUBLE PRECISION, DOUBLE PRECISION) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.is_point_on_segment(
  p_px DOUBLE PRECISION,
  p_py DOUBLE PRECISION,
  p_x1 DOUBLE PRECISION,
  p_y1 DOUBLE PRECISION,
  p_x2 DOUBLE PRECISION,
  p_y2 DOUBLE PRECISION
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_eps CONSTANT DOUBLE PRECISION := 1e-10;
  v_cross DOUBLE PRECISION;
BEGIN
  v_cross := (p_py - p_y1) * (p_x2 - p_x1) - (p_px - p_x1) * (p_y2 - p_y1);
  IF pg_catalog.abs(v_cross) > v_eps THEN
    RETURN FALSE;
  END IF;

  RETURN p_px >= LEAST(p_x1, p_x2) - v_eps
     AND p_px <= GREATEST(p_x1, p_x2) + v_eps
     AND p_py >= LEAST(p_y1, p_y2) - v_eps
     AND p_py <= GREATEST(p_y1, p_y2) + v_eps;
END;
$$;

REVOKE ALL ON FUNCTION app_private.is_point_on_segment(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.is_point_in_ring(
  p_lng DOUBLE PRECISION,
  p_lat DOUBLE PRECISION,
  p_ring JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_raw_len INTEGER;
  v_xs DOUBLE PRECISION[] := ARRAY[]::DOUBLE PRECISION[];
  v_ys DOUBLE PRECISION[] := ARRAY[]::DOUBLE PRECISION[];
  v_elem JSONB;
  v_x DOUBLE PRECISION;
  v_y DOUBLE PRECISION;
  v_n INTEGER;
  v_i INTEGER;
  v_j INTEGER;
  v_xi DOUBLE PRECISION;
  v_yi DOUBLE PRECISION;
  v_xj DOUBLE PRECISION;
  v_yj DOUBLE PRECISION;
  v_inside BOOLEAN := FALSE;
BEGIN
  IF p_ring IS NULL OR pg_catalog.jsonb_typeof(p_ring) <> 'array' THEN
    RETURN FALSE;
  END IF;

  v_raw_len := pg_catalog.jsonb_array_length(p_ring);
  IF v_raw_len < 3 THEN
    RETURN FALSE;
  END IF;

  FOR v_i IN 0..(v_raw_len - 1) LOOP
    v_elem := p_ring -> v_i;
    IF pg_catalog.jsonb_typeof(v_elem) = 'array'
       AND pg_catalog.jsonb_array_length(v_elem) >= 2
       AND pg_catalog.jsonb_typeof(v_elem -> 0) = 'number'
       AND pg_catalog.jsonb_typeof(v_elem -> 1) = 'number' THEN
      v_x := (v_elem ->> 0)::DOUBLE PRECISION;
      v_y := (v_elem ->> 1)::DOUBLE PRECISION;
      IF app_private.is_valid_coordinate_pair(v_y, v_x) THEN
        v_xs := pg_catalog.array_append(v_xs, v_x);
        v_ys := pg_catalog.array_append(v_ys, v_y);
      END IF;
    END IF;
  END LOOP;

  v_n := COALESCE(pg_catalog.array_length(v_xs, 1), 0);
  IF v_n < 3 THEN
    RETURN FALSE;
  END IF;

  v_j := v_n;
  FOR v_i IN 1..v_n LOOP
    v_xi := v_xs[v_i];
    v_yi := v_ys[v_i];
    v_xj := v_xs[v_j];
    v_yj := v_ys[v_j];

    IF app_private.is_point_on_segment(p_lng, p_lat, v_xi, v_yi, v_xj, v_yj) THEN
      RETURN TRUE;
    END IF;

    IF ((v_yi > p_lat) <> (v_yj > p_lat))
       AND (p_lng < ((v_xj - v_xi) * (p_lat - v_yi)) / (v_yj - v_yi) + v_xi) THEN
      v_inside := NOT v_inside;
    END IF;

    v_j := v_i;
  END LOOP;

  RETURN v_inside;
EXCEPTION
  WHEN OTHERS THEN
    RETURN FALSE;
END;
$$;

REVOKE ALL ON FUNCTION app_private.is_point_in_ring(DOUBLE PRECISION, DOUBLE PRECISION, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.is_point_in_polygon_rings(
  p_lng DOUBLE PRECISION,
  p_lat DOUBLE PRECISION,
  p_rings JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_ring_count INTEGER;
  v_idx INTEGER;
BEGIN
  IF p_rings IS NULL OR pg_catalog.jsonb_typeof(p_rings) <> 'array' THEN
    RETURN FALSE;
  END IF;

  v_ring_count := pg_catalog.jsonb_array_length(p_rings);
  IF v_ring_count = 0 THEN
    RETURN FALSE;
  END IF;

  -- Must lie inside or on the exterior ring
  IF NOT app_private.is_point_in_ring(p_lng, p_lat, p_rings -> 0) THEN
    RETURN FALSE;
  END IF;

  -- Exclude points inside any interior polygon hole
  IF v_ring_count > 1 THEN
    FOR v_idx IN 1..(v_ring_count - 1) LOOP
      IF app_private.is_point_in_ring(p_lng, p_lat, p_rings -> v_idx) THEN
        RETURN FALSE;
      END IF;
    END LOOP;
  END IF;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION app_private.is_point_in_polygon_rings(DOUBLE PRECISION, DOUBLE PRECISION, JSONB) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.is_point_in_geojson_polygon(
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_geojson JSONB
)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_type TEXT;
  v_coords JSONB;
  v_features JSONB;
  v_len INTEGER;
  v_idx INTEGER;
BEGIN
  IF p_geojson IS NULL
     OR pg_catalog.jsonb_typeof(p_geojson) <> 'object'
     OR NOT app_private.is_valid_coordinate_pair(p_latitude, p_longitude) THEN
    RETURN FALSE;
  END IF;

  v_type := p_geojson ->> 'type';

  IF v_type = 'Feature' THEN
    RETURN app_private.is_point_in_geojson_polygon(p_latitude, p_longitude, p_geojson -> 'geometry');
  ELSIF v_type = 'FeatureCollection' THEN
    v_features := p_geojson -> 'features';
    IF v_features IS NULL OR pg_catalog.jsonb_typeof(v_features) <> 'array' THEN
      RETURN FALSE;
    END IF;
    v_len := pg_catalog.jsonb_array_length(v_features);
    FOR v_idx IN 0..(v_len - 1) LOOP
      IF app_private.is_point_in_geojson_polygon(p_latitude, p_longitude, v_features -> v_idx) THEN
        RETURN TRUE;
      END IF;
    END LOOP;
    RETURN FALSE;
  ELSIF v_type = 'Polygon' THEN
    RETURN app_private.is_point_in_polygon_rings(p_longitude, p_latitude, p_geojson -> 'coordinates');
  ELSIF v_type = 'MultiPolygon' THEN
    v_coords := p_geojson -> 'coordinates';
    IF v_coords IS NULL OR pg_catalog.jsonb_typeof(v_coords) <> 'array' THEN
      RETURN FALSE;
    END IF;
    v_len := pg_catalog.jsonb_array_length(v_coords);
    FOR v_idx IN 0..(v_len - 1) LOOP
      IF app_private.is_point_in_polygon_rings(p_longitude, p_latitude, v_coords -> v_idx) THEN
        RETURN TRUE;
      END IF;
    END LOOP;
    RETURN FALSE;
  END IF;

  RETURN FALSE;
END;
$$;

-- Pure stateless GeoJSON polygon check (reads zero tables). Marked SECURITY
-- DEFINER so internal sub-helpers (is_point_on_segment, is_point_in_ring,
-- is_point_in_polygon_rings) remain strictly revoked from authenticated/anon.
REVOKE ALL ON FUNCTION app_private.is_point_in_geojson_polygon(DOUBLE PRECISION, DOUBLE PRECISION, JSONB) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_private.is_point_in_geojson_polygon(DOUBLE PRECISION, DOUBLE PRECISION, JSONB) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.resolve_active_zone_for_point(
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_pilot_area_code TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone RECORD;
BEGIN
  IF NOT app_private.is_valid_coordinate_pair(p_latitude, p_longitude) THEN
    RETURN NULL;
  END IF;

  FOR v_zone IN
    SELECT z.id, z.boundary_geojson
    FROM public.zones z
    WHERE z.is_active = TRUE
      AND z.boundary_geojson IS NOT NULL
      AND (p_pilot_area_code IS NULL OR z.pilot_area_code = p_pilot_area_code)
    ORDER BY z.code ASC, z.id ASC
  LOOP
    IF app_private.is_point_in_geojson_polygon(p_latitude, p_longitude, v_zone.boundary_geojson) THEN
      RETURN v_zone.id;
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION app_private.resolve_active_zone_for_point(DOUBLE PRECISION, DOUBLE PRECISION, TEXT) FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. Enforce Completed Operational Verification in PostgreSQL (Section 3.D)
--    No legacy exemption: riders must have active profile, approved status,
--    verification_status = 'verified', contact/identity/eligibility timestamps,
--    and legacy_verification_review_required = FALSE.
--    Legacy rows are preserved untouched in the database.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_private.is_rider_verified_and_approved(p_rider_id UUID)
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
    WHERE p.id = p_rider_id
      AND p.role = 'rider'::public.app_role
      AND p.account_status = 'active'::public.account_status
      AND r.approval_status = 'approved'::public.rider_approval_status
      AND r.verification_status = 'verified'::public.rider_verification_status
      AND r.contact_verified_at IS NOT NULL
      AND r.identity_verified_at IS NOT NULL
      AND r.eligibility_verified_at IS NOT NULL
      AND r.legacy_verification_review_required = FALSE
  );
$$;

REVOKE ALL ON FUNCTION app_private.is_rider_verified_and_approved(UUID) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app_private.is_approved_rider()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    app_private.is_non_anonymous_authenticated()
    AND app_private.is_rider_verified_and_approved(auth.uid());
$$;

REVOKE ALL ON FUNCTION app_private.is_approved_rider() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.is_approved_rider() TO authenticated, service_role;

-- Live operational marketplace eligibility assertion for acceptance/counteroffer RPCs
CREATE OR REPLACE FUNCTION app_private.assert_rider_live_marketplace_eligibility(
  p_rider_id UUID,
  p_pilot_area_code TEXT,
  p_now TIMESTAMPTZ,
  p_exclude_ride_request_id UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rider RECORD;
  v_stale_minutes INTEGER;
  v_resolved_zone_id UUID;
BEGIN
  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders r
  INNER JOIN public.profiles p ON p.id = r.profile_id
  WHERE r.profile_id = p_rider_id;

  IF NOT FOUND
     OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status THEN
    RAISE EXCEPTION 'Rider account is not active.'
      USING ERRCODE = '42501';
  END IF;

  IF v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status
     OR v_rider.verification_status IS DISTINCT FROM 'verified'::public.rider_verification_status
     OR v_rider.contact_verified_at IS NULL
     OR v_rider.identity_verified_at IS NULL
     OR v_rider.eligibility_verified_at IS NULL
     OR v_rider.legacy_verification_review_required = TRUE THEN
    RAISE EXCEPTION 'Rider must complete administrator approval and full operational verification before accepting rides.'
      USING ERRCODE = '42501';
  END IF;

  IF p_pilot_area_code IS NULL OR v_rider.pilot_area_code IS DISTINCT FROM p_pilot_area_code THEN
    RAISE EXCEPTION 'Rider is not assigned to the ride request pilot operating area.'
      USING ERRCODE = '42501';
  END IF;

  IF v_rider.availability_status IS DISTINCT FROM 'free'::public.rider_availability_status
     OR v_rider.free_expires_at IS NULL
     OR v_rider.free_expires_at <= p_now THEN
    RAISE EXCEPTION 'Rider is not currently Free with an active availability window.'
      USING ERRCODE = '40001';
  END IF;

  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 10, 2, 60);

  IF v_rider.location_updated_at IS NULL
     OR v_rider.location_updated_at < (p_now - pg_catalog.make_interval(mins => v_stale_minutes)) THEN
    RAISE EXCEPTION 'Rider GPS location is stale. Refresh GPS inside an active service zone before responding.'
      USING ERRCODE = '40001';
  END IF;

  v_resolved_zone_id := app_private.resolve_active_zone_for_point(
    v_rider.current_latitude,
    v_rider.current_longitude,
    v_rider.pilot_area_code
  );

  IF v_resolved_zone_id IS NULL THEN
    RAISE EXCEPTION 'Rider current GPS location is outside an active service zone.'
      USING ERRCODE = '40001';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ride_requests active_rr
    WHERE active_rr.matched_rider_id = p_rider_id
      AND (p_exclude_ride_request_id IS NULL OR active_rr.id <> p_exclude_ride_request_id)
      AND active_rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) THEN
    RAISE EXCEPTION 'Rider already has an active matched trip in progress.'
      USING ERRCODE = '40001';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_private.assert_rider_live_marketplace_eligibility(UUID, TEXT, TIMESTAMPTZ, UUID) FROM PUBLIC, anon, authenticated;

-- Update guard_riders_update() to also enforce completed operational verification
-- whenever availability_status <> 'offline' or is_online = TRUE
CREATE OR REPLACE FUNCTION app_private.guard_riders_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  -- Universal invariants enforced even for privileged callers
  IF (NEW.is_online = TRUE OR NEW.availability_status <> 'offline'::public.rider_availability_status)
     AND (
       NEW.approval_status <> 'approved'::public.rider_approval_status
       OR NEW.verification_status <> 'verified'::public.rider_verification_status
       OR NEW.contact_verified_at IS NULL
       OR NEW.identity_verified_at IS NULL
       OR NEW.eligibility_verified_at IS NULL
       OR NEW.legacy_verification_review_required = TRUE
     ) THEN
    RAISE EXCEPTION 'Only approved, fully verified riders may be set Free or Busy.'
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

  -- OLD.profile_id = auth.uid() and non-anonymous session are already verified
  -- above; call app_private.is_approved_rider() (SECURITY DEFINER, granted to
  -- authenticated) so is_rider_verified_and_approved(UUID) stays strictly revoked.
  IF NOT app_private.is_approved_rider() THEN
    RAISE EXCEPTION 'Operational updates require an approved, fully verified rider account.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.guard_riders_update() FROM PUBLIC, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 4. Authoritative GPS & Service-Zone Validation in Rider Availability &
--    Location RPCs (Section 3.A & 6.B)
--    Client-supplied p_zone_id and p_in_service_area are NEVER trusted.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_rider_availability(
  p_status public.rider_availability_status,
  p_latitude DOUBLE PRECISION DEFAULT NULL,
  p_longitude DOUBLE PRECISION DEFAULT NULL,
  p_accuracy_m DOUBLE PRECISION DEFAULT NULL,
  p_zone_id UUID DEFAULT NULL,
  p_in_service_area BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  profile_id UUID,
  availability_status public.rider_availability_status,
  is_online BOOLEAN,
  free_expires_at TIMESTAMPTZ,
  location_updated_at TIMESTAMPTZ,
  location_zone_id UUID,
  requires_fresh_location_for_free BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_rider RECORD;
  v_free_minutes INTEGER;
  v_stale_minutes INTEGER;
  v_effective_lat DOUBLE PRECISION;
  v_effective_lng DOUBLE PRECISION;
  v_effective_acc DOUBLE PRECISION;
  v_effective_zone_id UUID;
  v_effective_loc_updated TIMESTAMPTZ;
  v_has_active_trip BOOLEAN := FALSE;
  v_new_free_expires TIMESTAMPTZ := NULL;
  v_new_requires_fresh BOOLEAN;
BEGIN
  -- p_zone_id and p_in_service_area are intentionally ignored as security inputs;
  -- geographic eligibility is always derived authoritatively from public.zones.boundary_geojson.
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_status IS NULL THEN
    RAISE EXCEPTION 'Target availability status is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders r
  INNER JOIN public.profiles p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status
     OR v_rider.verification_status IS DISTINCT FROM 'verified'::public.rider_verification_status
     OR v_rider.contact_verified_at IS NULL
     OR v_rider.identity_verified_at IS NULL
     OR v_rider.eligibility_verified_at IS NULL
     OR v_rider.legacy_verification_review_required = TRUE THEN
    RAISE EXCEPTION 'Only active, approved, and fully verified riders may change availability.'
      USING ERRCODE = '42501';
  END IF;

  v_free_minutes := app_private.get_config_int('rider_free_duration_minutes', 30, 5, 120);
  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 10, 2, 60);

  SELECT EXISTS (
    SELECT 1
    FROM public.ride_requests rr
    WHERE rr.matched_rider_id = v_uid
      AND rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) INTO v_has_active_trip;

  IF p_status = 'free'::public.rider_availability_status AND v_has_active_trip THEN
    RAISE EXCEPTION 'You cannot switch to Free while an active matched trip is underway.'
      USING ERRCODE = '40001';
  END IF;

  IF (p_latitude IS NOT NULL AND p_longitude IS NULL)
     OR (p_latitude IS NULL AND p_longitude IS NOT NULL) THEN
    RAISE EXCEPTION 'Both latitude and longitude must be provided together.'
      USING ERRCODE = '22023';
  END IF;

  IF p_latitude IS NOT NULL THEN
    IF NOT app_private.is_valid_coordinate_pair(p_latitude, p_longitude) THEN
      RAISE EXCEPTION 'GPS coordinates are invalid or out of valid geographic bounds.'
        USING ERRCODE = '22023';
    END IF;
    IF p_accuracy_m IS NOT NULL AND (p_accuracy_m < 0 OR p_accuracy_m <> p_accuracy_m OR p_accuracy_m = 'Infinity'::DOUBLE PRECISION) THEN
      RAISE EXCEPTION 'GPS accuracy must be a finite non-negative number.'
        USING ERRCODE = '22023';
    END IF;

    v_effective_lat := p_latitude;
    v_effective_lng := p_longitude;
    v_effective_acc := p_accuracy_m;
    v_effective_zone_id := app_private.resolve_active_zone_for_point(
      p_latitude,
      p_longitude,
      v_rider.pilot_area_code
    );
    v_effective_loc_updated := v_now;
    v_new_requires_fresh := CASE
      WHEN v_effective_zone_id IS NOT NULL THEN FALSE
      ELSE v_rider.requires_fresh_location_for_free
    END;
  ELSE
    v_effective_lat := v_rider.current_latitude;
    v_effective_lng := v_rider.current_longitude;
    v_effective_acc := v_rider.location_accuracy_m;
    v_effective_loc_updated := v_rider.location_updated_at;
    v_effective_zone_id := CASE
      WHEN app_private.is_valid_coordinate_pair(v_rider.current_latitude, v_rider.current_longitude) THEN
        app_private.resolve_active_zone_for_point(
          v_rider.current_latitude,
          v_rider.current_longitude,
          v_rider.pilot_area_code
        )
      ELSE NULL
    END;
    v_new_requires_fresh := v_rider.requires_fresh_location_for_free;
  END IF;

  IF p_status = 'free'::public.rider_availability_status THEN
    IF v_rider.requires_fresh_location_for_free = TRUE AND p_latitude IS NULL THEN
      RAISE EXCEPTION 'Fresh GPS confirmation is required before becoming Free again after a completed or cancelled trip.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT app_private.is_valid_coordinate_pair(v_effective_lat, v_effective_lng)
       OR v_effective_loc_updated IS NULL THEN
      RAISE EXCEPTION 'A current GPS location inside an active service zone is required before becoming Free.'
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_loc_updated < (v_now - pg_catalog.make_interval(mins => v_stale_minutes)) THEN
      RAISE EXCEPTION 'Your GPS location is older than % minutes. Refresh location before becoming Free.', v_stale_minutes
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_zone_id IS NULL THEN
      RAISE EXCEPTION 'Your current GPS coordinates are outside active ZOGBEM service coverage for your assigned pilot area.'
        USING ERRCODE = '22023';
    END IF;

    v_new_free_expires := v_now + pg_catalog.make_interval(mins => v_free_minutes);
    v_new_requires_fresh := FALSE;
  ELSE
    v_new_free_expires := NULL;
  END IF;

  UPDATE public.riders r
  SET availability_status = p_status,
      is_online = (p_status = 'free'::public.rider_availability_status),
      free_expires_at = v_new_free_expires,
      current_latitude = v_effective_lat,
      current_longitude = v_effective_lng,
      location_accuracy_m = v_effective_acc,
      location_updated_at = v_effective_loc_updated,
      location_zone_id = v_effective_zone_id,
      requires_fresh_location_for_free = v_new_requires_fresh,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE r.profile_id = v_uid;

  RETURN QUERY
  SELECT
    r.profile_id,
    r.availability_status,
    r.is_online,
    r.free_expires_at,
    r.location_updated_at,
    r.location_zone_id,
    r.requires_fresh_location_for_free
  FROM public.riders r
  WHERE r.profile_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.set_rider_availability(public.rider_availability_status, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_rider_availability(public.rider_availability_status, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.refresh_rider_location(
  p_latitude DOUBLE PRECISION,
  p_longitude DOUBLE PRECISION,
  p_accuracy_m DOUBLE PRECISION DEFAULT NULL,
  p_zone_id UUID DEFAULT NULL,
  p_in_service_area BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  profile_id UUID,
  availability_status public.rider_availability_status,
  is_online BOOLEAN,
  free_expires_at TIMESTAMPTZ,
  location_updated_at TIMESTAMPTZ,
  location_zone_id UUID,
  auto_marked_unavailable BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_rider RECORD;
  v_resolved_zone_id UUID;
  v_next_status public.rider_availability_status;
  v_next_expires TIMESTAMPTZ;
  v_auto_unavailable BOOLEAN := FALSE;
BEGIN
  -- p_zone_id and p_in_service_area are intentionally ignored; zone containment is
  -- authoritatively verified against active public.zones.boundary_geojson polygons.
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT app_private.is_valid_coordinate_pair(p_latitude, p_longitude) THEN
    RAISE EXCEPTION 'Valid finite latitude and longitude coordinates are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_accuracy_m IS NOT NULL AND (p_accuracy_m < 0 OR p_accuracy_m <> p_accuracy_m OR p_accuracy_m = 'Infinity'::DOUBLE PRECISION) THEN
    RAISE EXCEPTION 'Location accuracy must be a finite non-negative number.'
      USING ERRCODE = '22023';
  END IF;

  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders r
  INNER JOIN public.profiles p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status
     OR v_rider.verification_status IS DISTINCT FROM 'verified'::public.rider_verification_status
     OR v_rider.contact_verified_at IS NULL
     OR v_rider.identity_verified_at IS NULL
     OR v_rider.eligibility_verified_at IS NULL
     OR v_rider.legacy_verification_review_required = TRUE THEN
    RAISE EXCEPTION 'Only active, approved, and fully verified riders may refresh operational GPS location.'
      USING ERRCODE = '42501';
  END IF;

  v_resolved_zone_id := app_private.resolve_active_zone_for_point(
    p_latitude,
    p_longitude,
    v_rider.pilot_area_code
  );

  v_next_status := v_rider.availability_status;
  v_next_expires := v_rider.free_expires_at;

  -- Auto-expire overdue Free state on server clock
  IF v_next_status = 'free'::public.rider_availability_status
     AND (v_next_expires IS NULL OR v_next_expires <= v_now) THEN
    v_next_status := 'offline'::public.rider_availability_status;
    v_next_expires := NULL;
    v_auto_unavailable := TRUE;
  END IF;

  -- Automatically mark Free rider Offline if refreshed GPS is outside active coverage
  IF v_next_status = 'free'::public.rider_availability_status AND v_resolved_zone_id IS NULL THEN
    v_next_status := 'offline'::public.rider_availability_status;
    v_next_expires := NULL;
    v_auto_unavailable := TRUE;
  END IF;

  UPDATE public.riders r
  SET availability_status = v_next_status,
      is_online = (v_next_status = 'free'::public.rider_availability_status),
      free_expires_at = v_next_expires,
      current_latitude = p_latitude,
      current_longitude = p_longitude,
      location_accuracy_m = p_accuracy_m,
      location_updated_at = v_now,
      location_zone_id = v_resolved_zone_id,
      requires_fresh_location_for_free = CASE
        WHEN v_resolved_zone_id IS NOT NULL THEN FALSE
        ELSE r.requires_fresh_location_for_free
      END,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE r.profile_id = v_uid;

  RETURN QUERY
  SELECT
    r.profile_id,
    r.availability_status,
    r.is_online,
    r.free_expires_at,
    r.location_updated_at,
    r.location_zone_id,
    v_auto_unavailable AS auto_marked_unavailable
  FROM public.riders r
  WHERE r.profile_id = v_uid;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_rider_location(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_rider_location(DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, UUID, BOOLEAN) TO authenticated, service_role;

-- Server-authoritative availability reader for GET /api/rider/availability
-- Enforces Free expiry, stale GPS, and active zone membership atomically on read.
CREATE OR REPLACE FUNCTION public.get_my_rider_availability()
RETURNS TABLE (
  profile_id UUID,
  availability_status public.rider_availability_status,
  is_online BOOLEAN,
  free_expires_at TIMESTAMPTZ,
  location_updated_at TIMESTAMPTZ,
  location_zone_id UUID,
  zone_name TEXT,
  in_service_area BOOLEAN,
  location_stale BOOLEAN,
  requires_fresh_location_for_free BOOLEAN,
  expired_reason TEXT,
  free_duration_minutes INTEGER,
  location_stale_minutes INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_rider RECORD;
  v_free_minutes INTEGER;
  v_stale_minutes INTEGER;
  v_resolved_zone_id UUID := NULL;
  v_zone_name TEXT := NULL;
  v_is_stale BOOLEAN := TRUE;
  v_expired_reason TEXT := NULL;
  v_next_status public.rider_availability_status;
  v_next_expires TIMESTAMPTZ;
  v_verified BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  v_free_minutes := app_private.get_config_int('rider_free_duration_minutes', 30, 5, 120);
  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 10, 2, 60);

  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders r
  INNER JOIN public.profiles p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role THEN
    RAISE EXCEPTION 'Rider profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_verified := (
    v_rider.account_status = 'active'::public.account_status
    AND v_rider.approval_status = 'approved'::public.rider_approval_status
    AND v_rider.verification_status = 'verified'::public.rider_verification_status
    AND v_rider.contact_verified_at IS NOT NULL
    AND v_rider.identity_verified_at IS NOT NULL
    AND v_rider.eligibility_verified_at IS NOT NULL
    AND v_rider.legacy_verification_review_required = FALSE
  );

  IF app_private.is_valid_coordinate_pair(v_rider.current_latitude, v_rider.current_longitude) THEN
    v_resolved_zone_id := app_private.resolve_active_zone_for_point(
      v_rider.current_latitude,
      v_rider.current_longitude,
      v_rider.pilot_area_code
    );
  END IF;

  IF v_resolved_zone_id IS NOT NULL THEN
    SELECT z.name INTO v_zone_name FROM public.zones z WHERE z.id = v_resolved_zone_id;
  END IF;

  v_is_stale := (
    v_rider.location_updated_at IS NULL
    OR v_rider.location_updated_at < (v_now - pg_catalog.make_interval(mins => v_stale_minutes))
  );

  v_next_status := v_rider.availability_status;
  v_next_expires := v_rider.free_expires_at;

  IF v_next_status = 'free'::public.rider_availability_status THEN
    IF NOT v_verified THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'verification_required';
    ELSIF v_next_expires IS NULL OR v_next_expires <= v_now THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'free_window_expired';
    ELSIF v_is_stale THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'stale_location';
    ELSIF v_resolved_zone_id IS NULL THEN
      v_next_status := 'offline'::public.rider_availability_status;
      v_next_expires := NULL;
      v_expired_reason := 'outside_service_zone';
    END IF;
  END IF;

  IF v_next_status IS DISTINCT FROM v_rider.availability_status
     OR v_next_expires IS DISTINCT FROM v_rider.free_expires_at
     OR v_resolved_zone_id IS DISTINCT FROM v_rider.location_zone_id THEN
    UPDATE public.riders
    SET availability_status = v_next_status,
        is_online = (v_next_status = 'free'::public.rider_availability_status),
        free_expires_at = v_next_expires,
        location_zone_id = v_resolved_zone_id,
        updated_at = v_now
    WHERE public.riders.profile_id = v_uid;
  END IF;

  RETURN QUERY
  SELECT
    v_uid,
    v_next_status,
    (v_next_status = 'free'::public.rider_availability_status),
    v_next_expires,
    v_rider.location_updated_at,
    v_resolved_zone_id,
    v_zone_name,
    (v_resolved_zone_id IS NOT NULL),
    v_is_stale,
    v_rider.requires_fresh_location_for_free,
    v_expired_reason,
    v_free_minutes,
    v_stale_minutes;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_rider_availability() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_rider_availability() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Authoritative Coordinate Pickup Polygon Validation & Fare-Guidance
--    Enforcement in app_private.validate_ride_request_insert() (Sections 3.B & 4)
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
  v_pickup_boundary JSONB;
  v_dropoff_zone_id UUID;
  v_dropoff_pilot_area TEXT;
  v_min_fare INTEGER := NULL;
  v_rec_fare INTEGER := NULL;
  v_max_fare INTEGER := NULL;
  v_guidance_found BOOLEAN := FALSE;
  v_require_guidance BOOLEAN := TRUE;
  v_expiry_seconds INTEGER := 180;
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

  -- Validate pickup: either verified landmark OR coordinate pair proven inside exact active pickup_zone_id polygon
  IF NEW.pickup_landmark_id IS NOT NULL THEN
    SELECT l.zone_id, z.pilot_area_code, z.boundary_geojson
    INTO v_pickup_zone_id, v_pickup_pilot_area, v_pickup_boundary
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

    -- If coordinates were also supplied alongside a landmark, verify they are valid
    IF (NEW.pickup_latitude IS NOT NULL OR NEW.pickup_longitude IS NOT NULL)
       AND NOT app_private.is_valid_coordinate_pair(NEW.pickup_latitude, NEW.pickup_longitude) THEN
      RAISE EXCEPTION 'Pickup coordinates must be finite and within valid geographic bounds.'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    IF NOT app_private.is_valid_coordinate_pair(NEW.pickup_latitude, NEW.pickup_longitude) THEN
      RAISE EXCEPTION 'Coordinate-based pickup requires valid finite latitude and longitude coordinates.'
        USING ERRCODE = '22023';
    END IF;

    IF NEW.pickup_zone_id IS NULL THEN
      RAISE EXCEPTION 'Coordinate-based pickup must reference an active pickup zone.'
        USING ERRCODE = '22023';
    END IF;

    SELECT z.id, z.pilot_area_code, z.boundary_geojson
    INTO v_pickup_zone_id, v_pickup_pilot_area, v_pickup_boundary
    FROM public.zones z
    WHERE z.id = NEW.pickup_zone_id
      AND z.is_active = TRUE;

    IF NOT FOUND OR v_pickup_boundary IS NULL THEN
      RAISE EXCEPTION 'Coordinate-based pickup must belong to an active service zone with a defined boundary polygon.'
        USING ERRCODE = '22023';
    END IF;

    IF NOT app_private.is_point_in_geojson_polygon(
      NEW.pickup_latitude,
      NEW.pickup_longitude,
      v_pickup_boundary
    ) THEN
      RAISE EXCEPTION 'Pickup coordinates do not fall inside the boundary polygon of the specified active pickup zone.'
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
  --   2) Directional zone price fallback (strictly pickup_zone -> dropoff_zone; never reversed)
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
        v_guidance_found := FALSE;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Duplicate active directional zone fare guidance detected for zone pair.'
          USING ERRCODE = '21000';
    END;
  END IF;

  -- Read only the two public ride-request policy knobs via narrow SECURITY
  -- DEFINER helper (keeps generic get_config_bool/get_config_int revoked).
  SELECT p.require_fare_guidance, p.request_expiry_seconds
  INTO v_require_guidance, v_expiry_seconds
  FROM app_private.get_ride_request_insert_policy() p;

  v_require_guidance := COALESCE(v_require_guidance, TRUE);
  v_expiry_seconds := COALESCE(v_expiry_seconds, 180);

  IF v_require_guidance AND NOT v_guidance_found THEN
    RAISE EXCEPTION 'Active directional fare guidance is required before creating a ride request for this route or zone pair.'
      USING ERRCODE = '22023';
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
       OR NEW.expires_at > v_now + GREATEST(INTERVAL '5 minutes', pg_catalog.make_interval(secs => v_expiry_seconds + 60)) THEN
      RAISE EXCEPTION 'Ride request expiry exceeds the configured operational request window.'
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

-- -----------------------------------------------------------------------------
-- 6. Prevent Duplicate Active Customer Ride Requests (Section 6.A)
--    Non-destructive pre-check reports any historical duplicates without
--    silently deleting or cancelling existing rows.
-- -----------------------------------------------------------------------------

DO $$
DECLARE
  v_duplicate_customers INTEGER := 0;
BEGIN
  SELECT pg_catalog.count(*)::INTEGER
  INTO v_duplicate_customers
  FROM (
    SELECT rr.customer_id
    FROM public.ride_requests rr
    WHERE rr.status IN (
      'open'::public.ride_request_status,
      'negotiating'::public.ride_request_status,
      'agreed'::public.ride_request_status,
      'rider_en_route'::public.ride_request_status,
      'in_progress'::public.ride_request_status
    )
    GROUP BY rr.customer_id
    HAVING pg_catalog.count(*) > 1
  ) dup;

  IF v_duplicate_customers > 0 THEN
    RAISE EXCEPTION 'Migration 0015 aborted safely: % customer(s) currently have multiple active ride requests (open/negotiating/agreed/rider_en_route/in_progress). Resolve or close duplicate active requests via admin workflow before applying unique constraint uq_ride_requests_one_active_per_customer.', v_duplicate_customers;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_ride_requests_one_active_per_customer
  ON public.ride_requests (customer_id)
  WHERE status IN (
    'open'::public.ride_request_status,
    'negotiating'::public.ride_request_status,
    'agreed'::public.ride_request_status,
    'rider_en_route'::public.ride_request_status,
    'in_progress'::public.ride_request_status
  );

-- -----------------------------------------------------------------------------
-- 7. Database-Level Pre-Agreement Pickup Privacy (Section 3.C)
--    Restricts direct rider SELECT on public.ride_requests strictly to
--    post-agreement matched rides. Pre-agreement notified riders MUST use
--    public.get_rider_incoming_requests(), which omits exact pickup
--    coordinates, pickup_accuracy_m, pickup_note, pickup_landmark_id, and
--    customer identity/contact fields.
-- -----------------------------------------------------------------------------

DROP POLICY IF EXISTS "ride_requests_rider_select_authorized" ON public.ride_requests;
CREATE POLICY "ride_requests_rider_select_authorized"
  ON public.ride_requests FOR SELECT
  TO authenticated
  USING (
    app_private.is_approved_rider()
    AND matched_rider_id = auth.uid()
    AND status IN (
      'agreed'::public.ride_request_status,
      'rider_en_route'::public.ride_request_status,
      'in_progress'::public.ride_request_status,
      'completed'::public.ride_request_status,
      'cancelled'::public.ride_request_status
    )
  );

CREATE OR REPLACE FUNCTION public.get_rider_incoming_requests()
RETURNS TABLE (
  notification_id UUID,
  ride_request_id UUID,
  notification_status public.notification_status,
  distance_km DOUBLE PRECISION,
  matching_stage SMALLINT,
  search_radius_m INTEGER,
  notification_expires_at TIMESTAMPTZ,
  request_status public.ride_request_status,
  pickup_zone_id UUID,
  pickup_zone_name TEXT,
  pickup_area_label TEXT,
  dropoff_landmark_id UUID,
  dropoff_landmark_name TEXT,
  dropoff_zone_id UUID,
  dropoff_zone_name TEXT,
  dropoff_note TEXT,
  proposed_fare_ngn INTEGER,
  guidance_min_fare_ngn INTEGER,
  guidance_recommended_fare_ngn INTEGER,
  guidance_max_fare_ngn INTEGER,
  request_expires_at TIMESTAMPTZ,
  request_created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_approved_rider() THEN
    RAISE EXCEPTION 'Only active, approved, and fully verified riders may view incoming ride requests.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    rn.id AS notification_id,
    rr.id AS ride_request_id,
    rn.status AS notification_status,
    rn.distance_km,
    rn.matching_stage,
    rn.search_radius_m,
    rn.expires_at AS notification_expires_at,
    rr.status AS request_status,
    rr.pickup_zone_id,
    pz.name AS pickup_zone_name,
    COALESCE(NULLIF(pg_catalog.btrim(pz.name), '') || ' area', 'Pickup area') AS pickup_area_label,
    rr.dropoff_landmark_id,
    dl.name AS dropoff_landmark_name,
    rr.dropoff_zone_id,
    dz.name AS dropoff_zone_name,
    rr.dropoff_note,
    rr.proposed_fare_ngn,
    rr.guidance_min_fare_ngn,
    rr.guidance_recommended_fare_ngn,
    rr.guidance_max_fare_ngn,
    rr.expires_at AS request_expires_at,
    rr.created_at AS request_created_at
  FROM public.request_notifications rn
  INNER JOIN public.ride_requests rr ON rr.id = rn.ride_request_id
  INNER JOIN public.zones pz ON pz.id = rr.pickup_zone_id
  INNER JOIN public.zones dz ON dz.id = rr.dropoff_zone_id
  INNER JOIN public.landmarks dl ON dl.id = rr.dropoff_landmark_id
  WHERE rn.rider_id = v_uid
    AND rn.status IN (
      'sent'::public.notification_status,
      'viewed'::public.notification_status,
      'responded'::public.notification_status
    )
    AND rn.expires_at > v_now
    AND rr.status IN (
      'open'::public.ride_request_status,
      'negotiating'::public.ride_request_status
    )
    AND rr.matched_rider_id IS NULL
    AND rr.expires_at > v_now
  ORDER BY rn.created_at DESC
  LIMIT 25;
END;
$$;

REVOKE ALL ON FUNCTION public.get_rider_incoming_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_rider_incoming_requests() TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 8. Revalidate Full Rider Eligibility & Notification Status Inside Acceptance,
--    Counteroffer, and Decline RPCs with Consistent Lock Ordering (Section 3.E)
--    Lock order: ride_requests -> riders -> request_notifications -> offers
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rider_accept_ride_request(
  p_ride_request_id UUID,
  p_idempotency_key TEXT DEFAULT NULL
)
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
  v_request RECORD;
  v_notif RECORD;
  v_offer_id UUID;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL THEN
    RAISE EXCEPTION 'Ride request ID is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 1: ride_requests
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent replay check: if this same rider already won this ride, return cleanly
  IF v_request.matched_rider_id = v_uid
     AND v_request.status IN (
       'agreed'::public.ride_request_status,
       'rider_en_route'::public.ride_request_status,
       'in_progress'::public.ride_request_status
     ) THEN
    SELECT o.id
    INTO v_offer_id
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.rider_id = v_uid
      AND o.status = 'accepted'::public.offer_status
    LIMIT 1;

    RETURN QUERY
    SELECT
      v_request.id,
      v_offer_id,
      v_request.matched_rider_id,
      v_request.agreed_fare_ngn,
      v_request.status,
      v_request.customer_agreed_at,
      v_request.rider_agreed_at;
    RETURN;
  END IF;

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request has already been taken or is no longer open.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 2: riders
  PERFORM 1
  FROM public.riders r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  PERFORM app_private.assert_rider_live_marketplace_eligibility(
    v_uid,
    v_request.pilot_area_code,
    v_now,
    v_request.id
  );

  -- Lock 3: request_notifications (must be active sent/viewed and unexpired)
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
     OR v_notif.expires_at <= v_now THEN
    RAISE EXCEPTION 'You do not have an active, unresponded notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock 4: check existing accepted offers
  IF EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.offers (
    ride_request_id,
    rider_id,
    actor_type,
    offer_kind,
    proposed_fare_ngn,
    note,
    status,
    idempotency_key,
    expires_at,
    responded_at
  )
  VALUES (
    v_request.id,
    v_uid,
    'rider'::public.offer_actor_type,
    'accept_original',
    v_request.proposed_fare_ngn,
    'Accepted customer proposed fare.',
    'accepted'::public.offer_status,
    NULLIF(pg_catalog.btrim(p_idempotency_key), ''),
    v_request.expires_at,
    v_now
  )
  RETURNING id INTO v_offer_id;

  UPDATE public.offers
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND id <> v_offer_id
    AND status = 'pending'::public.offer_status;

  UPDATE public.ride_requests
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_uid,
      agreed_fare_ngn = v_request.proposed_fare_ngn,
      customer_agreed_at = v_request.created_at,
      rider_agreed_at = v_now,
      updated_at = v_now
  WHERE id = v_request.id;

  UPDATE public.riders
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE profile_id = v_uid;

  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE id = v_notif.id;

  UPDATE public.request_notifications
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND rider_id <> v_uid
    AND status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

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
    'rider'::public.app_role,
    v_uid,
    NULL,
    'fare_agreed_original',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer_id,
      'matched_rider_id', v_uid,
      'agreed_fare_ngn', v_request.proposed_fare_ngn
    )
  );

  RETURN QUERY
  SELECT
    v_request.id AS ride_request_id,
    v_offer_id AS offer_id,
    v_uid AS matched_rider_id,
    v_request.proposed_fare_ngn AS agreed_fare_ngn,
    'agreed'::public.ride_request_status AS status,
    v_request.created_at AS customer_agreed_at,
    v_now AS rider_agreed_at;
END;
$$;

REVOKE ALL ON FUNCTION public.rider_accept_ride_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rider_accept_ride_request(UUID, TEXT) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_rider_counteroffer(
  p_ride_request_id UUID,
  p_proposed_fare_ngn INTEGER,
  p_note TEXT DEFAULT NULL,
  p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE (
  offer_id UUID,
  ride_request_id UUID,
  rider_id UUID,
  proposed_fare_ngn INTEGER,
  status public.offer_status,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_notif RECORD;
  v_existing RECORD;
  v_clean_note TEXT := NULLIF(pg_catalog.btrim(p_note), '');
  v_clean_idem TEXT := NULLIF(pg_catalog.btrim(p_idempotency_key), '');
  v_offer RECORD;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL THEN
    RAISE EXCEPTION 'Ride request ID is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_proposed_fare_ngn IS NULL OR p_proposed_fare_ngn < 50 OR p_proposed_fare_ngn > 100000 THEN
    RAISE EXCEPTION 'Counteroffer fare must be a whole-naira amount between 50 and 100,000 NGN.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_note IS NOT NULL AND pg_catalog.char_length(v_clean_note) > 250 THEN
    RAISE EXCEPTION 'Counteroffer note cannot exceed 250 characters.'
      USING ERRCODE = '22001';
  END IF;

  -- Lock 1: ride_requests
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Idempotent replay check
  IF v_clean_idem IS NOT NULL THEN
    SELECT o.id, o.ride_request_id, o.rider_id, o.proposed_fare_ngn, o.status, o.expires_at, o.created_at
    INTO v_existing
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.rider_id = v_uid
      AND o.idempotency_key = v_clean_idem
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY
      SELECT v_existing.id, v_existing.ride_request_id, v_existing.rider_id,
             v_existing.proposed_fare_ngn, v_existing.status, v_existing.expires_at, v_existing.created_at;
      RETURN;
    END IF;
  END IF;

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request is no longer accepting counteroffers.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock 2: riders
  PERFORM 1
  FROM public.riders r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  PERFORM app_private.assert_rider_live_marketplace_eligibility(
    v_uid,
    v_request.pilot_area_code,
    v_now,
    v_request.id
  );

  -- Lock 3: request_notifications (must be active sent/viewed and unexpired)
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
     OR v_notif.expires_at <= v_now THEN
    RAISE EXCEPTION 'You do not have an active, unresponded notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.rider_id = v_uid
      AND o.actor_type = 'rider'::public.offer_actor_type
      AND o.offer_kind = 'counteroffer'
  ) THEN
    RAISE EXCEPTION 'Each rider may submit at most one counteroffer per ride request.'
      USING ERRCODE = '40001';
  END IF;

  INSERT INTO public.offers (
    ride_request_id,
    rider_id,
    actor_type,
    offer_kind,
    proposed_fare_ngn,
    note,
    status,
    idempotency_key,
    expires_at
  )
  VALUES (
    v_request.id,
    v_uid,
    'rider'::public.offer_actor_type,
    'counteroffer',
    p_proposed_fare_ngn,
    v_clean_note,
    'pending'::public.offer_status,
    v_clean_idem,
    v_request.expires_at
  )
  RETURNING id, public.offers.ride_request_id, public.offers.rider_id,
            public.offers.proposed_fare_ngn, public.offers.status,
            public.offers.expires_at, public.offers.created_at
  INTO v_offer;

  IF v_request.status = 'open'::public.ride_request_status THEN
    UPDATE public.ride_requests
    SET status = 'negotiating'::public.ride_request_status,
        updated_at = v_now
    WHERE id = v_request.id;
  END IF;

  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = COALESCE(responded_at, v_now),
      updated_at = v_now
  WHERE id = v_notif.id;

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
    'rider'::public.app_role,
    v_uid,
    NULL,
    'rider_counteroffer_submitted',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer.id,
      'rider_id', v_uid,
      'proposed_fare_ngn', p_proposed_fare_ngn
    )
  );

  RETURN QUERY
  SELECT v_offer.id, v_offer.ride_request_id, v_offer.rider_id,
         v_offer.proposed_fare_ngn, v_offer.status, v_offer.expires_at, v_offer.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_rider_counteroffer(UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_rider_counteroffer(UUID, INTEGER, TEXT, TEXT) TO authenticated, service_role;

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
  v_offer_rider_id UUID;
  v_request RECORD;
  v_notif RECORD;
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

  SELECT o.ride_request_id, o.rider_id
  INTO v_ride_request_id, v_offer_rider_id
  FROM public.offers o
  WHERE o.id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Consistent Lock 1: ride_requests
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = v_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Consistent Lock 2: riders
  PERFORM 1
  FROM public.riders r
  WHERE r.profile_id = v_offer_rider_id
  FOR UPDATE;

  -- Consistent Lock 3: request_notifications
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = v_request.id
    AND rn.rider_id = v_offer_rider_id
  FOR UPDATE;

  -- Consistent Lock 4: offers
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

  IF v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL THEN
    RAISE EXCEPTION 'This ride request is no longer available for offer acceptance.'
      USING ERRCODE = '40001';
  END IF;

  IF v_request.expires_at <= v_now THEN
    RAISE EXCEPTION 'This ride request has expired.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.status <> 'pending'::public.offer_status THEN
    RAISE EXCEPTION 'This offer is no longer pending.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.expires_at <= v_now THEN
    RAISE EXCEPTION 'This offer has expired.'
      USING ERRCODE = '22023';
  END IF;

  -- Full live rider eligibility revalidation (active, approved, verified, Free,
  -- unexpired Free window, fresh GPS, inside active zone polygon, same pilot area,
  -- no active matched trip)
  PERFORM app_private.assert_rider_live_marketplace_eligibility(
    v_offer.rider_id,
    v_request.pilot_area_code,
    v_now,
    v_request.id
  );

  IF v_offer.actor_type = 'rider'::public.offer_actor_type THEN
    v_customer_id := app_private.current_customer_id();
    IF v_customer_id IS NULL OR v_customer_id <> v_request.customer_id THEN
      RAISE EXCEPTION 'Only the customer who owns this ride request may accept a rider offer.'
        USING ERRCODE = '42501';
    END IF;

    -- Rider's notification was marked responded when submitting their pending counteroffer
    IF v_notif.id IS NULL
       OR v_notif.status NOT IN (
         'sent'::public.notification_status,
         'viewed'::public.notification_status,
         'responded'::public.notification_status
       )
       OR v_notif.expires_at <= v_now THEN
      RAISE EXCEPTION 'The rider notification associated with this offer has expired.'
        USING ERRCODE = '42501';
    END IF;

    v_actor_role := 'customer'::public.app_role;
    v_actor_user_id := v_uid;
    v_actor_customer_id := v_customer_id;
    v_rider_agreed_at := v_offer.created_at;
    v_customer_agreed_at := v_now;

  ELSIF v_offer.actor_type = 'customer'::public.offer_actor_type THEN
    IF v_uid IS DISTINCT FROM v_offer.rider_id
       OR NOT app_private.is_approved_rider() THEN
      RAISE EXCEPTION 'Only the targeted, approved and fully verified rider may accept this customer offer.'
        USING ERRCODE = '42501';
    END IF;

    IF v_notif.id IS NULL
       OR v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
       OR v_notif.expires_at <= v_now THEN
      RAISE EXCEPTION 'You do not have an active, unresponded notification for this ride request.'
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

  UPDATE public.offers
  SET status = 'accepted'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE id = v_offer.id;

  UPDATE public.offers
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND id <> v_offer.id
    AND status = 'pending'::public.offer_status;

  UPDATE public.ride_requests
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_offer.rider_id,
      agreed_fare_ngn = v_offer.proposed_fare_ngn,
      customer_agreed_at = v_customer_agreed_at,
      rider_agreed_at = v_rider_agreed_at,
      updated_at = v_now
  WHERE id = v_request.id;

  UPDATE public.riders
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE profile_id = v_offer.rider_id;

  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = COALESCE(responded_at, v_now),
      updated_at = v_now
  WHERE id = v_notif.id;

  UPDATE public.request_notifications
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND rider_id <> v_offer.rider_id
    AND status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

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
    'offer_accepted',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer.id,
      'matched_rider_id', v_offer.rider_id,
      'agreed_fare_ngn', v_offer.proposed_fare_ngn,
      'accepted_by', v_actor_role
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
GRANT EXECUTE ON FUNCTION public.accept_ride_offer(UUID) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.rider_decline_request(
  p_ride_request_id UUID,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  rider_id UUID,
  notification_status public.notification_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_notif RECORD;
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(p_reason), '');
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_approved_rider() THEN
    RAISE EXCEPTION 'An active, approved, and fully verified rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  -- Lock 1: ride_requests
  PERFORM 1
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Lock 2: riders
  PERFORM 1
  FROM public.riders r
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  -- Lock 3: request_notifications
  SELECT rn.*
  INTO v_notif
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = p_ride_request_id
    AND rn.rider_id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No notification found for this ride request.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_notif.status NOT IN ('sent'::public.notification_status, 'viewed'::public.notification_status)
     OR v_notif.expires_at <= v_now THEN
    RAISE EXCEPTION 'This notification has already been responded to or has expired.'
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE id = v_notif.id;

  INSERT INTO public.events (
    ride_request_id,
    actor_role,
    actor_user_id,
    actor_customer_id,
    event_type,
    payload
  )
  VALUES (
    p_ride_request_id,
    'rider'::public.app_role,
    v_uid,
    NULL,
    'rider_declined_request',
    pg_catalog.jsonb_build_object(
      'rider_id', v_uid,
      'reason', COALESCE(pg_catalog.left(v_clean_reason, 200), 'declined')
    )
  );

  RETURN QUERY
  SELECT
    p_ride_request_id,
    v_uid,
    'responded'::public.notification_status;
END;
$$;

REVOKE ALL ON FUNCTION public.rider_decline_request(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rider_decline_request(UUID, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 9. Atomic One-Batch-Per-Stage Matching Dispatch Claims with Fenced Ownership
--    Guarantees at most ONE notification batch per (ride_request_id, stage),
--    fences notification writes and completion with a per-claim UUID token so
--    reclaimed stale workers can never write notifications or alter a newer
--    worker's claim, and enforces the configured per-stage batch cap (default 5)
--    inside PostgreSQL under row-level locking.
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ride_request_stage_dispatches (
  ride_request_id UUID NOT NULL REFERENCES public.ride_requests(id) ON DELETE CASCADE,
  matching_stage SMALLINT NOT NULL CHECK (matching_stage BETWEEN 1 AND 3),
  search_radius_m INTEGER NOT NULL CHECK (search_radius_m > 0),
  status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'completed')),
  claim_token UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  claim_generation INTEGER NOT NULL DEFAULT 1 CHECK (claim_generation >= 1),
  notified_count INTEGER NOT NULL DEFAULT 0 CHECK (notified_count >= 0),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (ride_request_id, matching_stage)
);

-- Idempotent column backfill in case an earlier staging draft created the table
ALTER TABLE public.ride_request_stage_dispatches
  ADD COLUMN IF NOT EXISTS claim_token UUID NOT NULL DEFAULT pg_catalog.gen_random_uuid();
ALTER TABLE public.ride_request_stage_dispatches
  ADD COLUMN IF NOT EXISTS claim_generation INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.ride_request_stage_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_request_stage_dispatches FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ride_request_stage_dispatches FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ride_request_stage_dispatches TO service_role;

-- Drop prior signatures cleanly if re-applying on an isolated staging DB
DROP FUNCTION IF EXISTS public.claim_matching_stage_dispatch(UUID, SMALLINT, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.write_matching_stage_notifications(UUID, SMALLINT, UUID, INTEGER, JSONB, INTEGER);
DROP FUNCTION IF EXISTS public.complete_matching_stage_dispatch(UUID, SMALLINT, INTEGER, BOOLEAN);
DROP FUNCTION IF EXISTS public.complete_matching_stage_dispatch(UUID, SMALLINT, UUID, INTEGER, BOOLEAN);

CREATE OR REPLACE FUNCTION public.claim_matching_stage_dispatch(
  p_ride_request_id UUID,
  p_matching_stage SMALLINT,
  p_search_radius_m INTEGER,
  p_stale_claim_seconds INTEGER DEFAULT 30
)
RETURNS TABLE (
  claimed BOOLEAN,
  current_status TEXT,
  claim_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_existing RECORD;
  v_claim_token UUID;
  v_inserted_token UUID;
  v_stale_secs INTEGER := GREATEST(10, LEAST(COALESCE(p_stale_claim_seconds, 30), 300));
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Matching stage dispatch claims require a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL OR p_matching_stage NOT BETWEEN 1 AND 3 OR p_search_radius_m IS NULL OR p_search_radius_m <= 0 THEN
    RAISE EXCEPTION 'Invalid matching stage claim parameters.'
      USING ERRCODE = '22023';
  END IF;

  SELECT rr.id, rr.status, rr.matched_rider_id, rr.expires_at, rr.matching_stage, rr.search_radius_m
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL
     OR v_request.expires_at <= v_now THEN
    RETURN QUERY SELECT FALSE, 'not_open'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  v_claim_token := pg_catalog.gen_random_uuid();

  INSERT INTO public.ride_request_stage_dispatches (
    ride_request_id,
    matching_stage,
    search_radius_m,
    status,
    claim_token,
    claim_generation,
    claimed_at
  )
  VALUES (
    p_ride_request_id,
    p_matching_stage,
    p_search_radius_m,
    'claimed',
    v_claim_token,
    1,
    v_now
  )
  ON CONFLICT (ride_request_id, matching_stage) DO NOTHING
  RETURNING public.ride_request_stage_dispatches.claim_token INTO v_inserted_token;

  IF v_inserted_token IS NOT NULL THEN
    UPDATE public.ride_requests
    SET matching_stage = GREATEST(matching_stage, p_matching_stage),
        search_radius_m = GREATEST(search_radius_m, p_search_radius_m),
        updated_at = v_now
    WHERE id = p_ride_request_id;

    RETURN QUERY SELECT TRUE, 'claimed'::TEXT, v_inserted_token;
    RETURN;
  END IF;

  SELECT d.*
  INTO v_existing
  FROM public.ride_request_stage_dispatches d
  WHERE d.ride_request_id = p_ride_request_id
    AND d.matching_stage = p_matching_stage
  FOR UPDATE;

  IF v_existing.status = 'claimed'
     AND v_existing.claimed_at <= (v_now - pg_catalog.make_interval(secs => v_stale_secs)) THEN
    -- Rotate claim_token and increment claim_generation so the stale worker's
    -- previous token is immediately invalidated for both notification writes
    -- and completion/release calls.
    v_claim_token := pg_catalog.gen_random_uuid();

    UPDATE public.ride_request_stage_dispatches
    SET claim_token = v_claim_token,
        claim_generation = claim_generation + 1,
        claimed_at = v_now,
        search_radius_m = p_search_radius_m
    WHERE ride_request_id = p_ride_request_id
      AND matching_stage = p_matching_stage;

    UPDATE public.ride_requests
    SET matching_stage = GREATEST(matching_stage, p_matching_stage),
        search_radius_m = GREATEST(search_radius_m, p_search_radius_m),
        updated_at = v_now
    WHERE id = p_ride_request_id;

    RETURN QUERY SELECT TRUE, 'reclaimed'::TEXT, v_claim_token;
    RETURN;
  END IF;

  RETURN QUERY SELECT FALSE, v_existing.status, NULL::UUID;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_matching_stage_dispatch(UUID, SMALLINT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_matching_stage_dispatch(UUID, SMALLINT, INTEGER, INTEGER) TO service_role;

-- Fenced notification writer: validates the caller's current claim_token under
-- row-level locking and enforces the per-stage batch limit (default 5 from
-- app_config.matching_batch_size) across all notifications for this stage.
CREATE OR REPLACE FUNCTION public.write_matching_stage_notifications(
  p_ride_request_id UUID,
  p_matching_stage SMALLINT,
  p_claim_token UUID,
  p_search_radius_m INTEGER,
  p_notifications JSONB,
  p_max_batch_size INTEGER DEFAULT NULL
)
RETURNS TABLE (
  applied BOOLEAN,
  inserted_count INTEGER,
  notified_rider_ids UUID[],
  reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_claim RECORD;
  v_config_batch_size INTEGER;
  v_batch_limit INTEGER;
  v_existing_stage_count INTEGER := 0;
  v_remaining_slots INTEGER := 0;
  v_item JSONB;
  v_rider_id UUID;
  v_distance_km DOUBLE PRECISION;
  v_sent_at TIMESTAMPTZ;
  v_expires_at TIMESTAMPTZ;
  v_inserted_rider_id UUID;
  v_inserted_ids UUID[] := ARRAY[]::UUID[];
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Writing matching stage notifications requires a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL
     OR p_matching_stage NOT BETWEEN 1 AND 3
     OR p_claim_token IS NULL
     OR p_search_radius_m IS NULL
     OR p_search_radius_m <= 0 THEN
    RETURN QUERY SELECT FALSE, 0, ARRAY[]::UUID[], 'invalid_parameters'::TEXT;
    RETURN;
  END IF;

  -- Lock ride_requests first to match canonical locking order
  SELECT rr.id, rr.status, rr.matched_rider_id, rr.expires_at
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_request.status NOT IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
     OR v_request.matched_rider_id IS NOT NULL
     OR v_request.expires_at <= v_now THEN
    RETURN QUERY SELECT FALSE, 0, ARRAY[]::UUID[], 'request_not_open'::TEXT;
    RETURN;
  END IF;

  -- Lock and verify active fenced claim ownership
  SELECT d.*
  INTO v_claim
  FROM public.ride_request_stage_dispatches d
  WHERE d.ride_request_id = p_ride_request_id
    AND d.matching_stage = p_matching_stage
  FOR UPDATE;

  IF NOT FOUND
     OR v_claim.status <> 'claimed'
     OR v_claim.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN QUERY SELECT FALSE, 0, ARRAY[]::UUID[], 'claim_ownership_lost'::TEXT;
    RETURN;
  END IF;

  v_config_batch_size := app_private.get_config_int('matching_batch_size', 5, 1, 20);
  IF p_max_batch_size IS NOT NULL AND p_max_batch_size > 0 THEN
    v_batch_limit := LEAST(v_config_batch_size, p_max_batch_size);
  ELSE
    v_batch_limit := v_config_batch_size;
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_existing_stage_count
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = p_ride_request_id
    AND rn.matching_stage = p_matching_stage;

  v_remaining_slots := GREATEST(0, v_batch_limit - v_existing_stage_count);

  IF v_remaining_slots > 0
     AND p_notifications IS NOT NULL
     AND pg_catalog.jsonb_typeof(p_notifications) = 'array' THEN
    FOR v_item IN
      SELECT elem
      FROM pg_catalog.jsonb_array_elements(p_notifications) AS elem
    LOOP
      EXIT WHEN COALESCE(pg_catalog.array_length(v_inserted_ids, 1), 0) >= v_remaining_slots;

      IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
        CONTINUE;
      END IF;

      BEGIN
        v_rider_id := (v_item ->> 'rider_id')::UUID;
      EXCEPTION
        WHEN OTHERS THEN
          CONTINUE;
      END;

      IF v_rider_id IS NULL THEN
        CONTINUE;
      END IF;

      BEGIN
        v_distance_km := COALESCE((v_item ->> 'distance_km')::DOUBLE PRECISION, 0);
      EXCEPTION
        WHEN OTHERS THEN
          v_distance_km := 0;
      END;

      BEGIN
        v_sent_at := COALESCE((v_item ->> 'sent_at')::TIMESTAMPTZ, v_now);
      EXCEPTION
        WHEN OTHERS THEN
          v_sent_at := v_now;
      END;

      BEGIN
        v_expires_at := COALESCE((v_item ->> 'expires_at')::TIMESTAMPTZ, v_request.expires_at);
      EXCEPTION
        WHEN OTHERS THEN
          v_expires_at := v_request.expires_at;
      END;

      v_inserted_rider_id := NULL;
      INSERT INTO public.request_notifications (
        ride_request_id,
        rider_id,
        status,
        distance_km,
        matching_stage,
        search_radius_m,
        sent_at,
        expires_at
      )
      VALUES (
        p_ride_request_id,
        v_rider_id,
        'sent'::public.notification_status,
        v_distance_km,
        p_matching_stage,
        p_search_radius_m,
        v_sent_at,
        v_expires_at
      )
      ON CONFLICT (ride_request_id, rider_id) DO NOTHING
      RETURNING rider_id INTO v_inserted_rider_id;

      IF v_inserted_rider_id IS NOT NULL THEN
        v_inserted_ids := pg_catalog.array_append(v_inserted_ids, v_inserted_rider_id);
      END IF;
    END LOOP;
  END IF;

  UPDATE public.ride_request_stage_dispatches
  SET notified_count = v_existing_stage_count + COALESCE(pg_catalog.array_length(v_inserted_ids, 1), 0)
  WHERE ride_request_id = p_ride_request_id
    AND matching_stage = p_matching_stage
    AND claim_token = p_claim_token;

  RETURN QUERY SELECT
    TRUE,
    COALESCE(pg_catalog.array_length(v_inserted_ids, 1), 0),
    v_inserted_ids,
    'ok'::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.write_matching_stage_notifications(UUID, SMALLINT, UUID, INTEGER, JSONB, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_matching_stage_notifications(UUID, SMALLINT, UUID, INTEGER, JSONB, INTEGER) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_matching_stage_dispatch(
  p_ride_request_id UUID,
  p_matching_stage SMALLINT,
  p_claim_token UUID,
  p_notified_count INTEGER DEFAULT 0,
  p_failed BOOLEAN DEFAULT FALSE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request_id UUID;
  v_claim RECORD;
  v_stage_notif_count INTEGER := 0;
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Completing matching stage dispatches requires a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL
     OR p_matching_stage NOT BETWEEN 1 AND 3
     OR p_claim_token IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Canonical lock order: ride_requests -> ride_request_stage_dispatches.
  -- Matches claim_matching_stage_dispatch() and write_matching_stage_notifications()
  -- to prevent AB-BA deadlocks during concurrent stale-claim reclamation and completion.
  SELECT rr.id
  INTO v_request_id
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- Lock and strictly verify current claim_token ownership so a stale worker
  -- can never delete, release, or mark complete a reclaimed/newer claim.
  SELECT d.*
  INTO v_claim
  FROM public.ride_request_stage_dispatches d
  WHERE d.ride_request_id = p_ride_request_id
    AND d.matching_stage = p_matching_stage
  FOR UPDATE;

  IF NOT FOUND
     OR v_claim.status <> 'claimed'
     OR v_claim.claim_token IS DISTINCT FROM p_claim_token THEN
    RETURN FALSE;
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_stage_notif_count
  FROM public.request_notifications rn
  WHERE rn.ride_request_id = p_ride_request_id
    AND rn.matching_stage = p_matching_stage;

  IF p_failed = TRUE AND v_stage_notif_count = 0 AND COALESCE(p_notified_count, 0) = 0 THEN
    DELETE FROM public.ride_request_stage_dispatches
    WHERE ride_request_id = p_ride_request_id
      AND matching_stage = p_matching_stage
      AND status = 'claimed'
      AND claim_token = p_claim_token;
    RETURN FALSE;
  END IF;

  UPDATE public.ride_request_stage_dispatches
  SET status = 'completed',
      notified_count = GREATEST(v_stage_notif_count, COALESCE(p_notified_count, 0)),
      completed_at = v_now
  WHERE ride_request_id = p_ride_request_id
    AND matching_stage = p_matching_stage
    AND status = 'claimed'
    AND claim_token = p_claim_token;

  UPDATE public.ride_requests
  SET last_dispatched_at = v_now,
      updated_at = v_now
  WHERE id = p_ride_request_id;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_matching_stage_dispatch(UUID, SMALLINT, UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_matching_stage_dispatch(UUID, SMALLINT, UUID, INTEGER, BOOLEAN) TO service_role;

-- -----------------------------------------------------------------------------
-- 10. Problem-Report Privacy & Atomic Admin Auditing (Section 7)
--     Reporters cannot read admin_notes, resolved_by_admin_id, or resolved_at
--     via direct table queries. Admins read full reports and update reports
--     atomically with admin_audit_logs via SECURITY DEFINER RPCs.
-- -----------------------------------------------------------------------------

REVOKE ALL ON TABLE public.trip_problem_reports FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  ride_request_id,
  reporter_role,
  reporter_customer_id,
  reporter_user_id,
  category,
  description,
  status,
  created_at,
  updated_at
) ON TABLE public.trip_problem_reports TO authenticated;

GRANT INSERT (
  ride_request_id,
  reporter_role,
  reporter_customer_id,
  reporter_user_id,
  category,
  description,
  status
) ON TABLE public.trip_problem_reports TO authenticated;

GRANT ALL ON TABLE public.trip_problem_reports TO service_role;

CREATE OR REPLACE FUNCTION public.admin_list_trip_problem_reports(
  p_limit INTEGER DEFAULT 80
)
RETURNS TABLE (
  id UUID,
  ride_request_id UUID,
  reporter_role public.app_role,
  reporter_customer_id UUID,
  reporter_user_id UUID,
  category TEXT,
  description TEXT,
  status public.trip_problem_report_status,
  admin_notes TEXT,
  resolved_by_admin_id UUID,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_limit, 80), 200));
BEGIN
  IF auth.uid() IS NULL OR NOT app_private.is_active_admin() THEN
    RAISE EXCEPTION 'An active administrator session is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.id,
    r.ride_request_id,
    r.reporter_role,
    r.reporter_customer_id,
    r.reporter_user_id,
    r.category,
    r.description,
    r.status,
    r.admin_notes,
    r.resolved_by_admin_id,
    r.resolved_at,
    r.created_at,
    r.updated_at
  FROM public.trip_problem_reports r
  ORDER BY r.created_at DESC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_trip_problem_reports(INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_trip_problem_reports(INTEGER) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_update_trip_problem_report(
  p_report_id UUID,
  p_status public.trip_problem_report_status,
  p_admin_notes TEXT DEFAULT NULL,
  p_ip_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  ride_request_id UUID,
  status public.trip_problem_report_status,
  admin_notes TEXT,
  resolved_by_admin_id UUID,
  resolved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  audit_log_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_existing RECORD;
  v_clean_notes TEXT := NULLIF(pg_catalog.btrim(p_admin_notes), '');
  v_resolved_by UUID;
  v_resolved_at TIMESTAMPTZ;
  v_audit_id UUID;
BEGIN
  IF v_admin_id IS NULL OR NOT app_private.is_active_admin() THEN
    RAISE EXCEPTION 'An active administrator session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_report_id IS NULL OR p_status IS NULL THEN
    RAISE EXCEPTION 'Report ID and target status are required.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_notes IS NOT NULL AND pg_catalog.char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'Admin notes cannot exceed 1000 characters.'
      USING ERRCODE = '22001';
  END IF;

  SELECT r.*
  INTO v_existing
  FROM public.trip_problem_reports r
  WHERE r.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Problem report not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF p_status = 'resolved'::public.trip_problem_report_status THEN
    v_resolved_by := v_admin_id;
    v_resolved_at := v_now;
  ELSE
    v_resolved_by := NULL;
    v_resolved_at := NULL;
  END IF;

  UPDATE public.trip_problem_reports r
  SET status = p_status,
      admin_notes = v_clean_notes,
      resolved_by_admin_id = v_resolved_by,
      resolved_at = v_resolved_at,
      updated_at = v_now
  WHERE r.id = p_report_id;

  -- Atomic audit log in the same transaction; any failure rolls back the report update
  INSERT INTO public.admin_audit_logs (
    admin_user_id,
    action,
    target_table,
    target_id,
    before_state,
    after_state,
    reason,
    ip_hash
  )
  VALUES (
    v_admin_id,
    'trip_problem_report_updated',
    'trip_problem_reports',
    p_report_id::TEXT,
    pg_catalog.jsonb_build_object(
      'status', v_existing.status,
      'admin_notes', v_existing.admin_notes,
      'resolved_by_admin_id', v_existing.resolved_by_admin_id,
      'resolved_at', v_existing.resolved_at
    ),
    pg_catalog.jsonb_build_object(
      'status', p_status,
      'admin_notes', v_clean_notes,
      'resolved_by_admin_id', v_resolved_by,
      'resolved_at', v_resolved_at
    ),
    COALESCE(v_clean_notes, 'Updated trip problem report status to ' || p_status::TEXT),
    NULLIF(pg_catalog.btrim(p_ip_hash), '')
  )
  RETURNING public.admin_audit_logs.id INTO v_audit_id;

  RETURN QUERY
  SELECT
    r.id,
    r.ride_request_id,
    r.status,
    r.admin_notes,
    r.resolved_by_admin_id,
    r.resolved_at,
    r.updated_at,
    v_audit_id AS audit_log_id
  FROM public.trip_problem_reports r
  WHERE r.id = p_report_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_trip_problem_report(UUID, public.trip_problem_report_status, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_trip_problem_report(UUID, public.trip_problem_report_status, TEXT, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 11. Hardened public.process_marketplace_maintenance() — service_role ONLY
--     Uses bounded app_config reader and also clears Free riders who lose
--     operational verification or active-zone coverage.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.process_marketplace_maintenance()
RETURNS TABLE (
  expired_free_riders INTEGER,
  expired_stale_riders INTEGER,
  expired_offers INTEGER,
  expired_requests INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_stale_minutes INTEGER;
  v_expired_free INTEGER := 0;
  v_expired_stale INTEGER := 0;
  v_expired_offers INTEGER := 0;
  v_expired_requests INTEGER := 0;
  v_req_id UUID;
BEGIN
  IF NOT app_private.is_privileged_db_context() THEN
    RAISE EXCEPTION 'Marketplace maintenance may only run in a privileged server context.'
      USING ERRCODE = '42501';
  END IF;

  v_stale_minutes := app_private.get_config_int('rider_location_stale_minutes', 10, 2, 60);

  -- 1. Expire Free riders whose availability window elapsed or who lost operational verification
  WITH updated AS (
    UPDATE public.riders r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        updated_at = v_now
    WHERE r.availability_status = 'free'::public.rider_availability_status
      AND (
        r.free_expires_at IS NULL
        OR r.free_expires_at <= v_now
        OR NOT app_private.is_rider_verified_and_approved(r.profile_id)
      )
    RETURNING r.profile_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_free FROM updated;

  -- 2. Mark Free riders with stale GPS or outside active service coverage offline
  WITH updated_stale AS (
    UPDATE public.riders r
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        location_zone_id = CASE
          WHEN app_private.is_valid_coordinate_pair(r.current_latitude, r.current_longitude) THEN
            app_private.resolve_active_zone_for_point(r.current_latitude, r.current_longitude, r.pilot_area_code)
          ELSE NULL
        END,
        updated_at = v_now
    WHERE r.availability_status = 'free'::public.rider_availability_status
      AND (
        r.location_updated_at IS NULL
        OR r.location_updated_at < (v_now - pg_catalog.make_interval(mins => v_stale_minutes))
        OR app_private.resolve_active_zone_for_point(r.current_latitude, r.current_longitude, r.pilot_area_code) IS NULL
      )
    RETURNING r.profile_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_stale FROM updated_stale;

  -- 3. Expire overdue pending offers
  WITH updated_offers AS (
    UPDATE public.offers
    SET status = 'expired'::public.offer_status,
        updated_at = v_now
    WHERE status = 'pending'::public.offer_status
      AND expires_at <= v_now
    RETURNING id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_offers FROM updated_offers;

  -- 4. Expire overdue unmatched ride requests and their notifications
  FOR v_req_id IN
    SELECT rr.id
    FROM public.ride_requests rr
    WHERE rr.status IN ('open'::public.ride_request_status, 'negotiating'::public.ride_request_status)
      AND rr.matched_rider_id IS NULL
      AND rr.expires_at <= v_now
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.ride_requests
    SET status = 'expired'::public.ride_request_status,
        expired_at = v_now,
        updated_at = v_now
    WHERE id = v_req_id;

    UPDATE public.offers
    SET status = 'expired'::public.offer_status,
        updated_at = v_now
    WHERE ride_request_id = v_req_id
      AND status = 'pending'::public.offer_status;

    UPDATE public.request_notifications
    SET status = 'expired'::public.notification_status,
        updated_at = v_now
    WHERE ride_request_id = v_req_id
      AND status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

    INSERT INTO public.events (
      ride_request_id,
      actor_role,
      actor_user_id,
      actor_customer_id,
      event_type,
      payload
    )
    VALUES (
      v_req_id,
      'admin'::public.app_role,
      NULL,
      NULL,
      'request_expired',
      pg_catalog.jsonb_build_object('reason', 'server_expiry_window_elapsed')
    );

    v_expired_requests := v_expired_requests + 1;
  END LOOP;

  RETURN QUERY
  SELECT v_expired_free, v_expired_stale, v_expired_offers, v_expired_requests;
END;
$$;

REVOKE ALL ON FUNCTION public.process_marketplace_maintenance() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.process_marketplace_maintenance() TO service_role;
