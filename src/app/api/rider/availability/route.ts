import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import {
  isRiderFreeExpired,
  isRiderLocationStale,
} from '@/lib/marketplace/matching';
import type { RiderAvailabilityStatus, ZoneRecord } from '@/types/database';

/**
 * GET /api/rider/availability
 * Returns the approved rider's authoritative server-time availability status,
 * 30-minute expiry timestamp, and foreground GPS freshness metadata.
 */
export async function GET() {
  const auth = await requireRiderSession({ requireApproved: true });
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const rider = auth.context.rider;
  if (!rider) {
    return NextResponse.json(
      { error: 'Rider profile not found.' },
      { status: 404 }
    );
  }

  const nowMs = Date.now();
  const freeExpired =
    rider.availability_status === 'free' &&
    isRiderFreeExpired(rider.free_expires_at, nowMs);
  const locationStale = isRiderLocationStale(rider.location_updated_at, nowMs);

  // If the server clock shows Free has expired or GPS went stale, enforce offline cleanly
  if (
    rider.availability_status === 'free' &&
    (freeExpired || locationStale)
  ) {
    const supabase = await createSupabaseServerClient();
    if (supabase) {
      await supabase.rpc('set_rider_availability', {
        p_status: 'offline',
      });
    }
    return NextResponse.json(
      {
        availabilityStatus: 'offline',
        isOnline: false,
        freeExpiresAt: null,
        locationUpdatedAt: rider.location_updated_at,
        locationZoneId: rider.location_zone_id,
        locationStale,
        requiresFreshLocationForFree: Boolean(
          rider.requires_fresh_location_for_free
        ),
        expiredReason: freeExpired
          ? '30-minute Free window expired. Confirm GPS and renew manually.'
          : 'GPS signal exceeded 10-minute freshness limit. Refresh location to go Free.',
      },
      { status: 200 }
    );
  }

  return NextResponse.json(
    {
      availabilityStatus: rider.availability_status ?? (rider.is_online ? 'free' : 'offline'),
      isOnline: Boolean(rider.is_online),
      freeExpiresAt: rider.free_expires_at ?? null,
      locationUpdatedAt: rider.location_updated_at ?? null,
      locationZoneId: rider.location_zone_id ?? null,
      locationStale,
      requiresFreshLocationForFree: Boolean(
        rider.requires_fresh_location_for_free
      ),
      expiredReason: null,
    },
    { status: 200 }
  );
}

/**
 * POST /api/rider/availability
 * Updates an approved rider's availability (`offline` | `free` | `busy`) or
 * manually renews a 30-minute Free window via `public.set_rider_availability`.
 * Validates GPS coordinates against active `public.zones` polygons on the server.
 */
export async function POST(request: NextRequest) {
  if (!verifyMutationOrigin(request)) {
    return NextResponse.json(
      { error: 'Invalid request origin.' },
      { status: 403 }
    );
  }

  const auth = await requireRiderSession({ requireApproved: true });
  if (!auth.ok) {
    return NextResponse.json({ error: auth.message }, { status: auth.status });
  }

  const rider = auth.context.rider;
  if (!rider) {
    return NextResponse.json(
      { error: 'Rider profile not found.' },
      { status: 404 }
    );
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
      { error: 'Invalid availability payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const targetStatus = input.status as RiderAvailabilityStatus;
  if (
    targetStatus !== 'offline' &&
    targetStatus !== 'free' &&
    targetStatus !== 'busy'
  ) {
    return NextResponse.json(
      { error: 'Status must be offline, free, or busy.' },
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

  const hasCoords =
    input.latitude !== undefined &&
    input.latitude !== null &&
    input.longitude !== undefined &&
    input.longitude !== null;

  let lat: number | null = null;
  let lng: number | null = null;
  let accuracyM: number | null = null;
  let matchedZoneId: string | null = null;
  let inServiceArea = false;

  if (hasCoords) {
    lat = Number(input.latitude);
    lng = Number(input.longitude);
    if (!isValidCoordinatePair(lat, lng)) {
      return NextResponse.json(
        { error: 'Valid GPS latitude and longitude coordinates are required.' },
        { status: 400 }
      );
    }
    if (
      input.accuracyMeters !== undefined &&
      input.accuracyMeters !== null &&
      Number.isFinite(Number(input.accuracyMeters)) &&
      Number(input.accuracyMeters) >= 0
    ) {
      accuracyM = Number(input.accuracyMeters);
    }

    const { data: zones } = await supabase
      .from('zones')
      .select('id, pilot_area_code, code, name, boundary_geojson, is_active')
      .eq('is_active', true)
      .eq('pilot_area_code', rider.pilot_area_code);

    const matchedZone = resolveActiveZoneForPoint(
      { latitude: lat, longitude: lng },
      (zones ?? []) as Pick<
        ZoneRecord,
        'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
      >[],
      rider.pilot_area_code
    );

    if (matchedZone) {
      matchedZoneId = matchedZone.id;
      inServiceArea = true;
    } else if (targetStatus === 'free') {
      return NextResponse.json(
        {
          error:
            'Your current GPS location is outside active ZOGBEM service zones. Move inside an active service zone to go Free.',
        },
        { status: 422 }
      );
    }
  }

  const { data, error } = await supabase.rpc('set_rider_availability', {
    p_status: targetStatus,
    p_latitude: lat,
    p_longitude: lng,
    p_accuracy_m: accuracyM,
    p_zone_id: matchedZoneId,
    p_in_service_area: inServiceArea,
  });

  if (error) {
    const status =
      error.code === '42501'
        ? 403
        : error.code === '40001'
          ? 409
          : 400;
    return NextResponse.json({ error: error.message }, { status });
  }

  const row = Array.isArray(data) ? data[0] : data;
  return NextResponse.json(
    {
      availabilityStatus: row?.availability_status ?? targetStatus,
      isOnline: Boolean(row?.is_online),
      freeExpiresAt: row?.free_expires_at ?? null,
      locationUpdatedAt: row?.location_updated_at ?? null,
      locationZoneId: row?.location_zone_id ?? null,
      requiresFreshLocationForFree: Boolean(
        row?.requires_fresh_location_for_free
      ),
    },
    { status: 200 }
  );
}
