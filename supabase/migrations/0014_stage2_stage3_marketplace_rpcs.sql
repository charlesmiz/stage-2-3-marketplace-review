-- =============================================================================
-- Migration 0014: Stage 2 & Stage 3 — Atomic Operational Marketplace RPCs
-- Purpose:
--   Hardened SECURITY DEFINER PostgreSQL RPCs enforcing server-authoritative
--   marketplace transitions, concurrency serialization, privacy boundaries,
--   and immutable audit/event logging:
--     1. public.set_rider_availability()       — Offline / Free / Busy + 30-min
--        server free_expires_at + fresh GPS / active zone / no active trip guards
--     2. public.refresh_rider_location()       — Foreground GPS updates with
--        out-of-area auto-unavailable enforcement
--     3. public.rider_accept_ride_request()    — Atomic FOR UPDATE acceptance of
--        customer's original fare (winner -> busy, competing offers declined)
--     4. public.accept_ride_offer()            — Updated atomic counteroffer
--        acceptance (also transitions winning rider to busy & guards active trip)
--     5. public.submit_rider_counteroffer()    — Atomic max-1 counteroffer per
--        rider with idempotency support
--     6. public.decline_ride_offer()           — Customer declines a counteroffer
--        WITHOUT cancelling the ride request
--     7. public.rider_decline_request()        — Rider declines notification
--        WITHOUT cancelling the ride request for other riders
--     8. public.transition_ride_lifecycle()    — Strict en_route -> arrived ->
--        start_trip -> complete_trip / pre-pickup cancel with fresh-GPS reset
--     9. public.admin_close_stuck_ride()       — Protected active-admin closure
--        requiring reason, releasing rider, logging to events & admin_audit_logs
--    10. public.process_marketplace_maintenance() — service_role-only idempotent
--        server-time expiry for rider Free, stale GPS, pending offers, requests
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. public.set_rider_availability()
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
  v_free_minutes INTEGER := 30;
  v_stale_minutes INTEGER := 10;
  v_effective_lat DOUBLE PRECISION;
  v_effective_lng DOUBLE PRECISION;
  v_effective_acc DOUBLE PRECISION;
  v_effective_zone_id UUID;
  v_effective_loc_updated TIMESTAMPTZ;
  v_has_active_trip BOOLEAN := FALSE;
  v_new_free_expires TIMESTAMPTZ := NULL;
  v_new_requires_fresh BOOLEAN;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_status IS NULL THEN
    RAISE EXCEPTION 'Target availability status is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Lock rider row to prevent races with concurrent matching acceptance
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
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Only active, administrator-approved riders may change availability.'
      USING ERRCODE = '42501';
  END IF;

  -- Load configurable operational windows (safe defaults 30m Free / 10m stale GPS)
  SELECT COALESCE((c.value #>> '{}')::INTEGER, 30)
  INTO v_free_minutes
  FROM public.app_config c
  WHERE c.key = 'rider_free_duration_minutes';
  v_free_minutes := GREATEST(5, LEAST(COALESCE(v_free_minutes, 30), 120));

  SELECT COALESCE((c.value #>> '{}')::INTEGER, 10)
  INTO v_stale_minutes
  FROM public.app_config c
  WHERE c.key = 'rider_location_stale_minutes';
  v_stale_minutes := GREATEST(2, LEAST(COALESCE(v_stale_minutes, 10), 60));

  -- Check if rider currently owns an active matched trip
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

  -- Resolve incoming GPS update if supplied
  IF (p_latitude IS NOT NULL AND p_longitude IS NULL)
     OR (p_latitude IS NULL AND p_longitude IS NOT NULL) THEN
    RAISE EXCEPTION 'Both latitude and longitude must be provided together.'
      USING ERRCODE = '22023';
  END IF;

  IF p_latitude IS NOT NULL THEN
    IF p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180 THEN
      RAISE EXCEPTION 'GPS coordinates are out of valid geographic bounds.'
        USING ERRCODE = '22023';
    END IF;
    IF p_accuracy_m IS NOT NULL AND p_accuracy_m < 0 THEN
      RAISE EXCEPTION 'GPS accuracy must be non-negative.'
        USING ERRCODE = '22023';
    END IF;

    IF p_zone_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.zones z
        WHERE z.id = p_zone_id
          AND z.is_active = TRUE
          AND z.pilot_area_code = v_rider.pilot_area_code
      ) THEN
        RAISE EXCEPTION 'Reported location zone is not an active zone in your assigned pilot area.'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    v_effective_lat := p_latitude;
    v_effective_lng := p_longitude;
    v_effective_acc := p_accuracy_m;
    v_effective_zone_id := CASE WHEN p_in_service_area THEN p_zone_id ELSE NULL END;
    v_effective_loc_updated := v_now;
    v_new_requires_fresh := FALSE;
  ELSE
    v_effective_lat := v_rider.current_latitude;
    v_effective_lng := v_rider.current_longitude;
    v_effective_acc := v_rider.location_accuracy_m;
    v_effective_zone_id := v_rider.location_zone_id;
    v_effective_loc_updated := v_rider.location_updated_at;
    v_new_requires_fresh := v_rider.requires_fresh_location_for_free;
  END IF;

  IF p_status = 'free'::public.rider_availability_status THEN
    IF v_rider.requires_fresh_location_for_free = TRUE AND p_latitude IS NULL THEN
      RAISE EXCEPTION 'Fresh GPS confirmation is required before becoming Free again after a completed or cancelled trip.'
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_lat IS NULL OR v_effective_lng IS NULL OR v_effective_loc_updated IS NULL THEN
      RAISE EXCEPTION 'A current GPS location inside an active service zone is required before becoming Free.'
        USING ERRCODE = '22023';
    END IF;

    IF v_effective_loc_updated < (v_now - pg_catalog.make_interval(mins => v_stale_minutes)) THEN
      RAISE EXCEPTION 'Your GPS location is older than % minutes. Refresh location before becoming Free.', v_stale_minutes
        USING ERRCODE = '22023';
    END IF;

    IF (p_latitude IS NOT NULL AND NOT p_in_service_area) OR v_effective_zone_id IS NULL THEN
      RAISE EXCEPTION 'Your current location is outside an active ZOGBEM service zone.'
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

-- -----------------------------------------------------------------------------
-- 2. public.refresh_rider_location()
-- -----------------------------------------------------------------------------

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
  v_next_status public.rider_availability_status;
  v_next_expires TIMESTAMPTZ;
  v_auto_unavailable BOOLEAN := FALSE;
BEGIN
  IF v_uid IS NULL OR NOT app_private.is_non_anonymous_authenticated() THEN
    RAISE EXCEPTION 'An authenticated non-anonymous rider session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_latitude IS NULL OR p_longitude IS NULL
     OR p_latitude < -90 OR p_latitude > 90
     OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Valid latitude and longitude coordinates are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_accuracy_m IS NOT NULL AND p_accuracy_m < 0 THEN
    RAISE EXCEPTION 'Location accuracy must be non-negative.'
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
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Only active, approved riders may refresh operational GPS location.'
      USING ERRCODE = '42501';
  END IF;

  IF p_in_service_area AND p_zone_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.zones z
      WHERE z.id = p_zone_id
        AND z.is_active = TRUE
        AND z.pilot_area_code = v_rider.pilot_area_code
    ) THEN
      p_in_service_area := FALSE;
      p_zone_id := NULL;
    END IF;
  ELSE
    p_zone_id := NULL;
  END IF;

  v_next_status := v_rider.availability_status;
  v_next_expires := v_rider.free_expires_at;

  -- Auto-expire overdue Free state on server clock
  IF v_next_status = 'free'::public.rider_availability_status
     AND (v_next_expires IS NULL OR v_next_expires <= v_now) THEN
    v_next_status := 'offline'::public.rider_availability_status;
    v_next_expires := NULL;
    v_auto_unavailable := TRUE;
  END IF;

  -- If rider moves outside active service zones while Free, automatically mark unavailable
  IF v_next_status = 'free'::public.rider_availability_status AND NOT p_in_service_area THEN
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
      location_zone_id = CASE WHEN p_in_service_area THEN p_zone_id ELSE NULL END,
      requires_fresh_location_for_free = FALSE,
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

-- -----------------------------------------------------------------------------
-- 3. public.rider_accept_ride_request()
--    Atomic FOR UPDATE acceptance of the customer's original proposed fare.
--    Serializes cleanly against concurrent rider_accept_ride_request() AND
--    accept_ride_offer() transactions by locking ride_requests first, then rider.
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
  v_rider RECORD;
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

  -- Lock parent ride_requests row FIRST (consistent lock order across all acceptance RPCs)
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

  IF EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.status = 'accepted'::public.offer_status
  ) THEN
    RAISE EXCEPTION 'Another offer has already been accepted for this ride request.'
      USING ERRCODE = '40001';
  END IF;

  -- Lock rider row to prevent a single rider from simultaneously accepting two requests
  SELECT r.*, p.role AS profile_role, p.account_status
  INTO v_rider
  FROM public.riders r
  INNER JOIN public.profiles p ON p.id = r.profile_id
  WHERE r.profile_id = v_uid
  FOR UPDATE;

  IF NOT FOUND
     OR v_rider.profile_role IS DISTINCT FROM 'rider'::public.app_role
     OR v_rider.account_status IS DISTINCT FROM 'active'::public.account_status
     OR v_rider.approval_status IS DISTINCT FROM 'approved'::public.rider_approval_status THEN
    RAISE EXCEPTION 'Only active, approved riders may accept ride requests.'
      USING ERRCODE = '42501';
  END IF;

  -- Verify rider was notified for this request and notification is unexpired
  IF NOT EXISTS (
    SELECT 1
    FROM public.request_notifications rn
    WHERE rn.ride_request_id = v_request.id
      AND rn.rider_id = v_uid
      AND rn.status <> 'expired'::public.notification_status
      AND rn.expires_at > v_now
  ) THEN
    RAISE EXCEPTION 'You do not have an active notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  -- Prevent rider from holding multiple concurrent active rides
  IF EXISTS (
    SELECT 1
    FROM public.ride_requests active_rr
    WHERE active_rr.matched_rider_id = v_uid
      AND active_rr.id <> v_request.id
      AND active_rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) THEN
    RAISE EXCEPTION 'Complete your current active trip before accepting another request.'
      USING ERRCODE = '40001';
  END IF;

  -- Create accepted offer record for audit & unique-acceptance constraint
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

  -- Close all competing pending offers on this ride request
  UPDATE public.offers
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND id <> v_offer_id
    AND status = 'pending'::public.offer_status;

  -- Transition ride request atomically to agreed
  UPDATE public.ride_requests
  SET status = 'agreed'::public.ride_request_status,
      matched_rider_id = v_uid,
      agreed_fare_ngn = v_request.proposed_fare_ngn,
      customer_agreed_at = v_request.created_at,
      rider_agreed_at = v_now,
      updated_at = v_now
  WHERE id = v_request.id;

  -- Winning rider automatically transitions to Busy (is_online = FALSE, free_expires_at = NULL)
  UPDATE public.riders
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE profile_id = v_uid;

  -- Mark winning notification responded and expire other pending notifications
  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND rider_id = v_uid;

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

-- -----------------------------------------------------------------------------
-- 4. Update public.accept_ride_offer() (Backward-compatible signature!)
--    Adds winning rider row lock, single-active-trip guard, automatic rider
--    transition to 'busy' (is_online = FALSE), and competing notification expiry.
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

  SELECT o.ride_request_id
  INTO v_ride_request_id
  FROM public.offers o
  WHERE o.id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Lock parent ride_request row FIRST to serialize all competing acceptances
  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = v_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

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

  -- Lock winning rider row to verify no concurrent active ride
  PERFORM 1
  FROM public.riders r
  WHERE r.profile_id = v_offer.rider_id
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM public.ride_requests active_rr
    WHERE active_rr.matched_rider_id = v_offer.rider_id
      AND active_rr.id <> v_request.id
      AND active_rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) THEN
    RAISE EXCEPTION 'This rider is currently busy on another active trip.'
      USING ERRCODE = '40001';
  END IF;

  IF v_offer.actor_type = 'rider'::public.offer_actor_type THEN
    v_customer_id := app_private.current_customer_id();
    IF v_customer_id IS NULL OR v_customer_id <> v_request.customer_id THEN
      RAISE EXCEPTION 'Only the customer who owns this ride request may accept a rider offer.'
        USING ERRCODE = '42501';
    END IF;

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

  -- Winning rider automatically becomes Busy
  UPDATE public.riders
  SET availability_status = 'busy'::public.rider_availability_status,
      is_online = FALSE,
      free_expires_at = NULL,
      last_seen_at = v_now,
      updated_at = v_now
  WHERE profile_id = v_offer.rider_id;

  UPDATE public.request_notifications
  SET status = 'responded'::public.notification_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND rider_id = v_offer.rider_id;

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

-- -----------------------------------------------------------------------------
-- 5. public.submit_rider_counteroffer()
--    Enforces maximum ONE counteroffer per rider per ride request with
--    idempotent retry handling.
-- -----------------------------------------------------------------------------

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

  -- Lock parent ride_request row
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

  IF NOT app_private.is_approved_rider() THEN
    RAISE EXCEPTION 'Only active, approved riders may submit counteroffers.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.request_notifications rn
    WHERE rn.ride_request_id = v_request.id
      AND rn.rider_id = v_uid
      AND rn.status <> 'expired'::public.notification_status
      AND rn.expires_at > v_now
  ) THEN
    RAISE EXCEPTION 'You do not have an active notification for this ride request.'
      USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.ride_requests active_rr
    WHERE active_rr.matched_rider_id = v_uid
      AND active_rr.status IN (
        'agreed'::public.ride_request_status,
        'rider_en_route'::public.ride_request_status,
        'in_progress'::public.ride_request_status
      )
  ) THEN
    RAISE EXCEPTION 'Complete your active trip before submitting counteroffers.'
      USING ERRCODE = '40001';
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
  WHERE ride_request_id = v_request.id
    AND rider_id = v_uid;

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

-- -----------------------------------------------------------------------------
-- 6. public.decline_ride_offer()
--    Customer declines a rider's counteroffer WITHOUT cancelling the request.
--    Other notified riders may continue responding while the request stays open.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.decline_ride_offer(p_offer_id UUID)
RETURNS TABLE (
  offer_id UUID,
  ride_request_id UUID,
  offer_status public.offer_status,
  ride_status public.ride_request_status
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_customer_id UUID := app_private.current_customer_id();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_ride_request_id UUID;
  v_request RECORD;
  v_offer RECORD;
  v_has_other_pending BOOLEAN := FALSE;
  v_next_ride_status public.ride_request_status;
BEGIN
  IF v_uid IS NULL OR v_customer_id IS NULL THEN
    RAISE EXCEPTION 'An active customer session is required to decline an offer.'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.ride_request_id
  INTO v_ride_request_id
  FROM public.offers o
  WHERE o.id = p_offer_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = v_ride_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_request.customer_id IS DISTINCT FROM v_customer_id THEN
    RAISE EXCEPTION 'Only the owning customer may decline offers on this ride request.'
      USING ERRCODE = '42501';
  END IF;

  SELECT o.*
  INTO v_offer
  FROM public.offers o
  WHERE o.id = p_offer_id
    AND o.ride_request_id = v_request.id
  FOR UPDATE;

  IF NOT FOUND OR v_offer.actor_type IS DISTINCT FROM 'rider'::public.offer_actor_type THEN
    RAISE EXCEPTION 'Rider counteroffer not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_offer.status <> 'pending'::public.offer_status THEN
    RAISE EXCEPTION 'This counteroffer is no longer pending.'
      USING ERRCODE = '40001';
  END IF;

  UPDATE public.offers
  SET status = 'declined'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE id = v_offer.id;

  SELECT EXISTS (
    SELECT 1
    FROM public.offers o
    WHERE o.ride_request_id = v_request.id
      AND o.id <> v_offer.id
      AND o.status = 'pending'::public.offer_status
      AND o.expires_at > v_now
  ) INTO v_has_other_pending;

  v_next_ride_status := v_request.status;
  IF v_request.status = 'negotiating'::public.ride_request_status AND NOT v_has_other_pending THEN
    v_next_ride_status := 'open'::public.ride_request_status;
    UPDATE public.ride_requests
    SET status = 'open'::public.ride_request_status,
        updated_at = v_now
    WHERE id = v_request.id;
  END IF;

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
    'customer'::public.app_role,
    v_uid,
    v_customer_id,
    'counteroffer_declined',
    pg_catalog.jsonb_build_object(
      'offer_id', v_offer.id,
      'rider_id', v_offer.rider_id,
      'request_remains_open', TRUE
    )
  );

  RETURN QUERY
  SELECT
    v_offer.id AS offer_id,
    v_request.id AS ride_request_id,
    'declined'::public.offer_status AS offer_status,
    v_next_ride_status AS ride_status;
END;
$$;

REVOKE ALL ON FUNCTION public.decline_ride_offer(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decline_ride_offer(UUID) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 7. public.rider_decline_request()
--    Rider declines their notification without cancelling the customer's request.
-- -----------------------------------------------------------------------------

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
    RAISE EXCEPTION 'An active, approved rider session is required.'
      USING ERRCODE = '42501';
  END IF;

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

  IF v_notif.status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status) THEN
    UPDATE public.request_notifications
    SET status = 'responded'::public.notification_status,
        responded_at = v_now,
        updated_at = v_now
    WHERE id = v_notif.id;
  END IF;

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
-- 8. public.transition_ride_lifecycle()
--    Enforces full post-agreement trip execution & pre-pickup cancellation rules:
--      - en_route: agreed -> rider_en_route (matched rider)
--      - arrived: agreed|rider_en_route -> rider_en_route with arrived_at (matched rider)
--      - start_trip: rider_en_route AND arrived_at IS NOT NULL -> in_progress (matched rider)
--      - complete_trip: in_progress -> completed (matched rider, explicit completion,
--          sets rider offline + requires_fresh_location_for_free = TRUE)
--      - cancel: customer (draft|open|negotiating|agreed|rider_en_route) OR
--          matched rider (agreed|rider_en_route) with mandatory reason;
--          REJECTED once in_progress! Releases matched rider with fresh-GPS reset.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.transition_ride_lifecycle(
  p_ride_request_id UUID,
  p_action TEXT,
  p_reason TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  status public.ride_request_status,
  rider_en_route_at TIMESTAMPTZ,
  arrived_at TIMESTAMPTZ,
  trip_started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancelled_by_role public.app_role,
  cancellation_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_customer_id UUID := app_private.current_customer_id();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_is_customer BOOLEAN := FALSE;
  v_is_matched_rider BOOLEAN := FALSE;
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(p_reason), '');
  v_actor_role public.app_role;
  v_event_type TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL OR p_action IS NULL THEN
    RAISE EXCEPTION 'Ride request ID and action are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  v_is_customer := (v_customer_id IS NOT NULL AND v_request.customer_id = v_customer_id);
  v_is_matched_rider := (app_private.is_approved_rider() AND v_request.matched_rider_id = v_uid);

  IF NOT v_is_customer AND NOT v_is_matched_rider THEN
    RAISE EXCEPTION 'You are not authorized to update this ride.'
      USING ERRCODE = '42501';
  END IF;

  IF p_action = 'en_route' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may mark heading to pickup.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'agreed'::public.ride_request_status THEN
      RAISE EXCEPTION 'Ride must be in agreed status to mark heading to pickup.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests
    SET status = 'rider_en_route'::public.ride_request_status,
        rider_en_route_at = COALESCE(rider_en_route_at, v_now),
        updated_at = v_now
    WHERE id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'rider_en_route';

  ELSIF p_action = 'arrived' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may mark arrival at pickup.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status NOT IN ('agreed'::public.ride_request_status, 'rider_en_route'::public.ride_request_status) THEN
      RAISE EXCEPTION 'Arrival can only be marked while agreed or heading to pickup.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests
    SET status = 'rider_en_route'::public.ride_request_status,
        rider_en_route_at = COALESCE(rider_en_route_at, v_now),
        arrived_at = COALESCE(arrived_at, v_now),
        updated_at = v_now
    WHERE id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'rider_arrived_at_pickup';

  ELSIF p_action = 'start_trip' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may start the trip.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'rider_en_route'::public.ride_request_status OR v_request.arrived_at IS NULL THEN
      RAISE EXCEPTION 'Mark arrival at pickup before starting the trip.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests
    SET status = 'in_progress'::public.ride_request_status,
        trip_started_at = v_now,
        updated_at = v_now
    WHERE id = v_request.id;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'trip_started';

  ELSIF p_action = 'complete_trip' THEN
    IF NOT v_is_matched_rider THEN
      RAISE EXCEPTION 'Only the matched rider may complete the trip.'
        USING ERRCODE = '42501';
    END IF;
    IF v_request.status <> 'in_progress'::public.ride_request_status THEN
      RAISE EXCEPTION 'Only an in-progress trip can be marked completed.'
        USING ERRCODE = '40001';
    END IF;

    UPDATE public.ride_requests
    SET status = 'completed'::public.ride_request_status,
        completed_at = v_now,
        updated_at = v_now
    WHERE id = v_request.id;

    -- Rider must confirm fresh GPS before becoming Free again
    UPDATE public.riders
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        requires_fresh_location_for_free = TRUE,
        last_seen_at = v_now,
        updated_at = v_now
    WHERE profile_id = v_uid;

    v_actor_role := 'rider'::public.app_role;
    v_event_type := 'trip_completed';

  ELSIF p_action = 'cancel' THEN
    IF v_request.status = 'in_progress'::public.ride_request_status THEN
      RAISE EXCEPTION 'Ordinary cancellation is not permitted once the trip is in progress. Submit a problem report for administrator review.'
        USING ERRCODE = '40001';
    END IF;

    IF v_request.status IN (
      'completed'::public.ride_request_status,
      'cancelled'::public.ride_request_status,
      'expired'::public.ride_request_status
    ) THEN
      RAISE EXCEPTION 'This ride is already in a terminal state (%).', v_request.status
        USING ERRCODE = '40001';
    END IF;

    IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 3 THEN
      RAISE EXCEPTION 'A cancellation reason is required.'
        USING ERRCODE = '22023';
    END IF;

    IF v_is_customer THEN
      v_actor_role := 'customer'::public.app_role;
    ELSIF v_is_matched_rider THEN
      IF v_request.status NOT IN ('agreed'::public.ride_request_status, 'rider_en_route'::public.ride_request_status) THEN
        RAISE EXCEPTION 'Riders may only cancel an agreed trip before pickup.'
          USING ERRCODE = '40001';
      END IF;
      v_actor_role := 'rider'::public.app_role;
    END IF;

    UPDATE public.ride_requests
    SET status = 'cancelled'::public.ride_request_status,
        cancelled_by_role = v_actor_role,
        cancellation_reason = pg_catalog.left(v_clean_reason, 300),
        cancelled_at = v_now,
        updated_at = v_now
    WHERE id = v_request.id;

    -- Close any remaining pending offers and notifications
    UPDATE public.offers
    SET status = 'declined'::public.offer_status,
        responded_at = v_now,
        updated_at = v_now
    WHERE ride_request_id = v_request.id
      AND status = 'pending'::public.offer_status;

    UPDATE public.request_notifications
    SET status = 'expired'::public.notification_status,
        updated_at = v_now
    WHERE ride_request_id = v_request.id
      AND status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

    -- Release matched rider from Busy back to Offline (requiring fresh GPS to go Free)
    IF v_request.matched_rider_id IS NOT NULL THEN
      UPDATE public.riders
      SET availability_status = 'offline'::public.rider_availability_status,
          is_online = FALSE,
          free_expires_at = NULL,
          requires_fresh_location_for_free = TRUE,
          last_seen_at = v_now,
          updated_at = v_now
      WHERE profile_id = v_request.matched_rider_id;
    END IF;

    v_event_type := CASE
      WHEN v_actor_role = 'customer'::public.app_role THEN 'ride_cancelled_by_customer'
      ELSE 'ride_cancelled_by_rider'
    END;

  ELSE
    RAISE EXCEPTION 'Unsupported ride lifecycle action: %', p_action
      USING ERRCODE = '22023';
  END IF;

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
    v_uid,
    CASE WHEN v_actor_role = 'customer'::public.app_role THEN v_customer_id ELSE NULL END,
    v_event_type,
    pg_catalog.jsonb_build_object(
      'action', p_action,
      'previous_status', v_request.status,
      'reason', v_clean_reason
    )
  );

  RETURN QUERY
  SELECT
    rr.id AS ride_request_id,
    rr.status,
    rr.rider_en_route_at,
    rr.arrived_at,
    rr.trip_started_at,
    rr.completed_at,
    rr.cancelled_at,
    rr.cancelled_by_role,
    rr.cancellation_reason
  FROM public.ride_requests rr
  WHERE rr.id = v_request.id;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_ride_lifecycle(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_ride_lifecycle(UUID, TEXT, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 9. public.admin_close_stuck_ride()
--    Protected active-administrator operational closure for stuck or disputed
--    trips. Mandatory reason (>= 10 chars), releases matched rider, writes
--    immutable entries to BOTH public.events and public.admin_audit_logs.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.admin_close_stuck_ride(
  p_ride_request_id UUID,
  p_target_status public.ride_request_status,
  p_reason TEXT,
  p_ip_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  ride_request_id UUID,
  previous_status public.ride_request_status,
  new_status public.ride_request_status,
  audit_log_id UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_now TIMESTAMPTZ := pg_catalog.now();
  v_request RECORD;
  v_clean_reason TEXT := NULLIF(pg_catalog.btrim(p_reason), '');
  v_audit_id UUID;
BEGIN
  IF v_admin_id IS NULL OR NOT app_private.is_active_admin() THEN
    RAISE EXCEPTION 'An active administrator session is required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_ride_request_id IS NULL THEN
    RAISE EXCEPTION 'Ride request ID is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_target_status NOT IN (
    'cancelled'::public.ride_request_status,
    'expired'::public.ride_request_status,
    'completed'::public.ride_request_status
  ) THEN
    RAISE EXCEPTION 'Admin closure target status must be cancelled, expired, or completed.'
      USING ERRCODE = '22023';
  END IF;

  IF v_clean_reason IS NULL OR pg_catalog.char_length(v_clean_reason) < 10 THEN
    RAISE EXCEPTION 'An administrative closure reason of at least 10 characters is required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT rr.*
  INTO v_request
  FROM public.ride_requests rr
  WHERE rr.id = p_ride_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ride request not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_request.status IN (
    'completed'::public.ride_request_status,
    'cancelled'::public.ride_request_status,
    'expired'::public.ride_request_status
  ) THEN
    RAISE EXCEPTION 'Ride request is already in terminal state (%).', v_request.status
      USING ERRCODE = '40001';
  END IF;

  IF p_target_status = 'completed'::public.ride_request_status
     AND v_request.status <> 'in_progress'::public.ride_request_status THEN
    RAISE EXCEPTION 'Admin completion is only valid for an in_progress trip.'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.ride_requests
  SET status = p_target_status,
      cancelled_by_role = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN 'admin'::public.app_role
        ELSE NULL
      END,
      cancellation_reason = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN pg_catalog.left(v_clean_reason, 300)
        ELSE cancellation_reason
      END,
      cancelled_at = CASE
        WHEN p_target_status = 'cancelled'::public.ride_request_status THEN v_now
        ELSE cancelled_at
      END,
      expired_at = CASE
        WHEN p_target_status = 'expired'::public.ride_request_status THEN v_now
        ELSE expired_at
      END,
      completed_at = CASE
        WHEN p_target_status = 'completed'::public.ride_request_status THEN v_now
        ELSE completed_at
      END,
      updated_at = v_now
  WHERE id = v_request.id;

  -- Close pending offers and notifications
  UPDATE public.offers
  SET status = 'expired'::public.offer_status,
      responded_at = v_now,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND status = 'pending'::public.offer_status;

  UPDATE public.request_notifications
  SET status = 'expired'::public.notification_status,
      updated_at = v_now
  WHERE ride_request_id = v_request.id
    AND status IN ('queued'::public.notification_status, 'sent'::public.notification_status, 'viewed'::public.notification_status);

  -- Release matched rider back to offline with fresh-GPS requirement
  IF v_request.matched_rider_id IS NOT NULL THEN
    UPDATE public.riders
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        requires_fresh_location_for_free = TRUE,
        updated_at = v_now
    WHERE profile_id = v_request.matched_rider_id;
  END IF;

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
    'admin'::public.app_role,
    v_admin_id,
    NULL,
    'admin_closed_ride',
    pg_catalog.jsonb_build_object(
      'previous_status', v_request.status,
      'new_status', p_target_status,
      'reason', v_clean_reason
    )
  );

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
    'ride_admin_close',
    'ride_requests',
    v_request.id::TEXT,
    pg_catalog.jsonb_build_object(
      'status', v_request.status,
      'matched_rider_id', v_request.matched_rider_id
    ),
    pg_catalog.jsonb_build_object(
      'status', p_target_status,
      'matched_rider_id', v_request.matched_rider_id
    ),
    v_clean_reason,
    NULLIF(pg_catalog.btrim(p_ip_hash), '')
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY
  SELECT v_request.id, v_request.status, p_target_status, v_audit_id;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_close_stuck_ride(UUID, public.ride_request_status, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_close_stuck_ride(UUID, public.ride_request_status, TEXT, TEXT) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 10. public.process_marketplace_maintenance() — service_role ONLY
--     Idempotent server-clock maintenance for:
--       * Expiring overdue Free riders (> 30 min free_expires_at)
--       * Marking Free riders with stale GPS (> 10 min) Offline
--       * Expiring overdue pending offers
--       * Expiring overdue open/negotiating ride requests & their notifications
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
  v_stale_minutes INTEGER := 10;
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

  SELECT COALESCE((c.value #>> '{}')::INTEGER, 10)
  INTO v_stale_minutes
  FROM public.app_config c
  WHERE c.key = 'rider_location_stale_minutes';
  v_stale_minutes := GREATEST(2, LEAST(COALESCE(v_stale_minutes, 10), 60));

  -- 1. Expire Free riders whose 30-minute availability window elapsed
  WITH updated AS (
    UPDATE public.riders
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        updated_at = v_now
    WHERE availability_status = 'free'::public.rider_availability_status
      AND (free_expires_at IS NULL OR free_expires_at <= v_now)
    RETURNING profile_id
  )
  SELECT pg_catalog.count(*)::INTEGER INTO v_expired_free FROM updated;

  -- 2. Mark Free riders with stale GPS (> 10 minutes) offline
  WITH updated_stale AS (
    UPDATE public.riders
    SET availability_status = 'offline'::public.rider_availability_status,
        is_online = FALSE,
        free_expires_at = NULL,
        updated_at = v_now
    WHERE availability_status = 'free'::public.rider_availability_status
      AND (
        location_updated_at IS NULL
        OR location_updated_at < (v_now - pg_catalog.make_interval(mins => v_stale_minutes))
      )
    RETURNING profile_id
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
