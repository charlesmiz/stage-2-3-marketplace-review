import { NextResponse, type NextRequest } from 'next/server';
import { requireCustomerSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import {
  resolveDirectionalFareGuidance,
  validateWholeNairaFare,
} from '@/lib/marketplace/fares';
import { dispatchMatchingBatchForRequest } from '@/lib/marketplace/dispatcher';
import { loadCustomerRidesBundle } from '@/lib/marketplace/customer-views';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  LandmarkRecord,
  RideRequestRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * GET /api/customer/requests
 * Returns the authenticated customer's active ride and personal ride history.
 */
export async function GET() {
  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  const bundle = await loadCustomerRidesBundle(
    supabase,
    auth.customer.customerId
  );

  // Opportunistically advance stage/expiry if the customer's own active request is searching.
  // Atomic PostgreSQL stage-claim RPC ensures at most one batch per stage even under concurrent polling.
  if (
    bundle.activeRide &&
    (bundle.activeRide.status === 'open' ||
      bundle.activeRide.status === 'negotiating')
  ) {
    try {
      await dispatchMatchingBatchForRequest(bundle.activeRide.id);
      const refreshed = await loadCustomerRidesBundle(
        supabase,
        auth.customer.customerId
      );
      return NextResponse.json(refreshed, { status: 200 });
    } catch {
      // Return current bundle cleanly if service-role dispatch is unavailable
    }
  }

  return NextResponse.json(bundle, { status: 200 });
}

/**
 * POST /api/customer/requests
 * Creates a server-validated ride request (coordinate pickup inside an active
 * `public.zones` polygon OR verified pickup landmark), enforces authoritative
 * directional fare-guidance availability when configured, enforces one active
 * request per customer (409 on conflict), and dispatches Stage 1 matching.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireCustomerSession();
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Malformed JSON request body.' },
      { status: 400 }
    );
  }

  if (!body || typeof body !== 'object') {
    return NextResponse.json(
      { error: 'Invalid ride request payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const destinationLandmarkId =
    typeof input.destinationLandmarkId === 'string'
      ? input.destinationLandmarkId.trim()
      : '';
  const pickupLandmarkId =
    typeof input.pickupLandmarkId === 'string' && input.pickupLandmarkId.trim()
      ? input.pickupLandmarkId.trim()
      : null;
  const pickupLatitude =
    input.pickupLatitude !== undefined && input.pickupLatitude !== null
      ? Number(input.pickupLatitude)
      : null;
  const pickupLongitude =
    input.pickupLongitude !== undefined && input.pickupLongitude !== null
      ? Number(input.pickupLongitude)
      : null;
  const pickupAccuracyM =
    input.pickupAccuracyM !== undefined &&
    input.pickupAccuracyM !== null &&
    Number.isFinite(Number(input.pickupAccuracyM)) &&
    Number(input.pickupAccuracyM) >= 0
      ? Number(input.pickupAccuracyM)
      : null;
  const pickupNote =
    typeof input.pickupNote === 'string' && input.pickupNote.trim()
      ? input.pickupNote.trim().slice(0, 300)
      : null;
  const dropoffNote =
    typeof input.dropoffNote === 'string' && input.dropoffNote.trim()
      ? input.dropoffNote.trim().slice(0, 300)
      : null;
  const customerDisplayName =
    typeof input.customerDisplayName === 'string' &&
    input.customerDisplayName.trim()
      ? input.customerDisplayName.trim().slice(0, 80)
      : null;
  const customerPhone =
    typeof input.customerPhone === 'string' && input.customerPhone.trim()
      ? input.customerPhone.trim().slice(0, 25)
      : null;

  const fareCheck = validateWholeNairaFare(
    input.proposedFareNgn,
    'Proposed fare'
  );
  if (!fareCheck.ok) {
    return NextResponse.json({ error: fareCheck.error }, { status: 400 });
  }

  if (!destinationLandmarkId) {
    return NextResponse.json(
      { error: 'Select a verified destination landmark.' },
      { status: 400 }
    );
  }

  if (
    !pickupLandmarkId &&
    !isValidCoordinatePair(pickupLatitude, pickupLongitude)
  ) {
    return NextResponse.json(
      {
        error:
          'Provide GPS/pin pickup coordinates or select a verified pickup landmark.',
      },
      { status: 400 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Supabase client is unavailable.' },
      { status: 503 }
    );
  }

  // Prevent duplicate simultaneous active ride requests for the same customer
  // (also enforced atomically at the DB boundary via uq_ride_requests_one_active_per_customer)
  const [config, existingActiveRes, zonesRes, dropoffRes] = await Promise.all([
    loadAuthoritativeMarketplaceConfig(supabase),
    supabase
      .from('ride_requests')
      .select('id, status')
      .eq('customer_id', auth.customer.customerId)
      .in('status', [
        'open',
        'negotiating',
        'agreed',
        'rider_en_route',
        'in_progress',
      ])
      .limit(1),
    supabase
      .from('zones')
      .select('id, pilot_area_code, code, name, boundary_geojson, is_active')
      .eq('is_active', true),
    supabase
      .from('landmarks')
      .select('id, zone_id, name, latitude, longitude, is_verified, is_active')
      .eq('id', destinationLandmarkId)
      .eq('is_verified', true)
      .eq('is_active', true)
      .maybeSingle<
        Pick<
          LandmarkRecord,
          | 'id'
          | 'zone_id'
          | 'name'
          | 'latitude'
          | 'longitude'
          | 'is_verified'
          | 'is_active'
        >
      >(),
  ]);

  if (existingActiveRes.data && existingActiveRes.data.length > 0) {
    return NextResponse.json(
      {
        error:
          'You already have an active ride request. Complete or cancel it before creating another.',
        activeRideId: existingActiveRes.data[0].id,
      },
      { status: 409 }
    );
  }

  // Persist optional customer contact updates so matched rider receives valid phone after agreement
  if (customerDisplayName || customerPhone) {
    await supabase.rpc('ensure_customer_profile', {
      p_display_name: customerDisplayName,
      p_contact_phone: customerPhone,
    });
  }

  if (zonesRes.error || !dropoffRes.data) {
    return NextResponse.json(
      { error: 'Selected destination is not an active verified landmark.' },
      { status: 404 }
    );
  }

  const activeZones = (zonesRes.data ?? []) as Pick<
    ZoneRecord,
    'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
  >[];
  const dropoffZone = activeZones.find((z) => z.id === dropoffRes.data!.zone_id);
  if (!dropoffZone) {
    return NextResponse.json(
      { error: 'Destination zone is not currently active.' },
      { status: 400 }
    );
  }

  let pickupZone: (typeof activeZones)[number] | null = null;
  let finalPickupLat = pickupLatitude;
  let finalPickupLng = pickupLongitude;
  let pickupAreaLabel = '';

  if (pickupLandmarkId) {
    if (pickupLandmarkId === destinationLandmarkId) {
      return NextResponse.json(
        { error: 'Pickup and destination landmarks must be distinct.' },
        { status: 400 }
      );
    }
    const { data: pickupLm } = await supabase
      .from('landmarks')
      .select('id, zone_id, name, latitude, longitude, is_verified, is_active')
      .eq('id', pickupLandmarkId)
      .eq('is_verified', true)
      .eq('is_active', true)
      .maybeSingle<
        Pick<
          LandmarkRecord,
          | 'id'
          | 'zone_id'
          | 'name'
          | 'latitude'
          | 'longitude'
          | 'is_verified'
          | 'is_active'
        >
      >();

    if (!pickupLm) {
      return NextResponse.json(
        { error: 'Selected pickup landmark is not verified and active.' },
        { status: 404 }
      );
    }

    pickupZone = activeZones.find((z) => z.id === pickupLm.zone_id) ?? null;
    finalPickupLat = Number(pickupLm.latitude);
    finalPickupLng = Number(pickupLm.longitude);
    // Keep pre-agreement area label general (zone-level) so exact pickup landmark is withheld until agreement
    pickupAreaLabel = pickupZone ? `${pickupZone.name} area` : 'Pickup area';
  } else {
    pickupZone = resolveActiveZoneForPoint(
      {
        latitude: pickupLatitude as number,
        longitude: pickupLongitude as number,
      },
      activeZones
    );
    pickupAreaLabel = pickupZone ? `${pickupZone.name} area` : '';
  }

  if (!pickupZone) {
    return NextResponse.json(
      {
        error:
          'Pickup location is outside active ZOGBEM service zones. Move the pin inside an active zone or select a verified pickup landmark.',
      },
      { status: 422 }
    );
  }

  if (pickupZone.pilot_area_code !== dropoffZone.pilot_area_code) {
    return NextResponse.json(
      {
        error:
          'Pickup and destination must belong to the same active pilot area.',
      },
      { status: 422 }
    );
  }

  // Enforce directional fare guidance availability (route first -> zone fallback; never reversed)
  const [routePricesRes, zonePricesRes] = await Promise.all([
    pickupLandmarkId
      ? supabase
          .from('directional_route_prices')
          .select('*')
          .eq('origin_landmark_id', pickupLandmarkId)
          .eq('destination_landmark_id', destinationLandmarkId)
          .eq('is_active', true)
      : Promise.resolve({ data: [] }),
    supabase
      .from('directional_zone_prices')
      .select('*')
      .eq('origin_zone_id', pickupZone.id)
      .eq('destination_zone_id', dropoffZone.id)
      .eq('is_active', true),
  ]);

  const guidance = resolveDirectionalFareGuidance({
    originLandmarkId: pickupLandmarkId,
    destinationLandmarkId,
    originZoneId: pickupZone.id,
    destinationZoneId: dropoffZone.id,
    routePrices: (routePricesRes.data ?? []) as DirectionalRoutePriceRecord[],
    zonePrices: (zonePricesRes.data ?? []) as DirectionalZonePriceRecord[],
  });

  if (config.requireFareGuidanceForRequest && !guidance) {
    return NextResponse.json(
      {
        error:
          'Active directional fare guidance is not yet configured for this route or zone pair. Choose another supported destination or contact ZOGBEM operations.',
        code: 'fare_guidance_required',
      },
      { status: 422 }
    );
  }

  const expiresAt = new Date(
    Date.now() + config.requestExpirySeconds * 1000
  ).toISOString();

  // Insert strictly through session-bound client so RLS & validate_ride_request_insert() enforce all DB invariants
  const { data: created, error: insertError } = await supabase
    .from('ride_requests')
    .insert({
      customer_id: auth.customer.customerId,
      pilot_area_code: pickupZone.pilot_area_code,
      vehicle_type: 'okada',
      pickup_landmark_id: pickupLandmarkId,
      dropoff_landmark_id: destinationLandmarkId,
      pickup_zone_id: pickupZone.id,
      dropoff_zone_id: dropoffZone.id,
      pickup_latitude: finalPickupLat,
      pickup_longitude: finalPickupLng,
      pickup_accuracy_m: pickupAccuracyM,
      pickup_area_label: pickupAreaLabel.slice(0, 160),
      pickup_note: pickupNote,
      dropoff_note: dropoffNote,
      proposed_fare_ngn: fareCheck.value,
      status: 'open',
      search_radius_m: config.matchingRadiusStagesM[0],
      matching_stage: 1,
      expires_at: expiresAt,
    })
    .select('*')
    .single<RideRequestRecord>();

  if (insertError || !created) {
    if (insertError?.code === '23505') {
      return NextResponse.json(
        {
          error:
            'You already have an active ride request. Complete or cancel it before creating another.',
          code: 'duplicate_active_request',
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        error:
          insertError?.message ||
          'Unable to create ride request. Ensure migrations 0013–0015 are applied.',
      },
      { status: 400 }
    );
  }

  // Trigger Stage 1 nearby rider matching immediately
  let dispatchSummary = {
    stage: 1,
    radiusMeters: config.matchingRadiusStagesM[0],
    notifiedCount: 0,
  };
  try {
    const dispatched = await dispatchMatchingBatchForRequest(
      created.id,
      new Date(),
      config
    );
    dispatchSummary = {
      stage: dispatched.stage,
      radiusMeters: dispatched.radiusMeters,
      notifiedCount: dispatched.notifiedCount,
    };
  } catch {
    // Request remains open even if service-role dispatch key is absent in local dev
  }

  const bundle = await loadCustomerRidesBundle(
    supabase,
    auth.customer.customerId
  );

  return NextResponse.json(
    {
      rideRequestId: created.id,
      activeRide: bundle.activeRide,
      history: bundle.history,
      dispatch: dispatchSummary,
    },
    { status: 201 }
  );
}
