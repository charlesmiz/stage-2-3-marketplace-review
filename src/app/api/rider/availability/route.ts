import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import { isRiderLocationStale } from '@/lib/marketplace/matching';
import {
  buildRiderAvailabilityResponse,
  type RiderAvailabilitySnapshot,
} from '@/lib/marketplace/rider-availability';
import type { RiderAvailabilityStatus, ZoneRecord } from '@/types/database';

function formatExpiredReason(
  code: string | null | undefined,
  freeMinutes: number,
  staleMinutes: number
): string | null {
  switch (code) {
    case 'free_window_expired':
      return `${freeMinutes}-minute Free window expired. Confirm GPS and renew manually.`;
    case 'stale_location':
      return `GPS signal exceeded ${staleMinutes}-minute freshness limit. Refresh location to go Free.`;
    case 'outside_service_zone':
      return 'Your last recorded GPS location is outside an active ZOGBEM service zone.';
    case 'verification_required':
      return 'Completed rider operational verification is required before going Free.';
    default:
      return null;
  }
}

/**
 * GET /api/rider/availability
 * Returns the approved & verified rider's authoritative server-time availability
 * status via `public.get_my_rider_availability()`, enforcing app_config Free expiry,
 * GPS staleness, and active service-zone containment atomically in PostgreSQL.
 */
export async function GET() {
  const auth = await requireRiderSession({ requireApproved: true });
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

  const { data, error } = await supabase.rpc('get_my_rider_availability');
  if (error) {
    const status =
      error.code === '42501' ? 403 : error.code === 'P0002' ? 404 : 400;
    return NextResponse.json({ error: error.message }, { status });
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    return NextResponse.json(
      { error: 'Rider availability record not found.' },
      { status: 404 }
    );
  }

  const freeMinutes = Number(row.free_duration_minutes ?? 30);
  const staleMinutes = Number(row.location_stale_minutes ?? 10);
  const expiredReason = formatExpiredReason(
    row.expired_reason as string | null,
    freeMinutes,
    staleMinutes
  );

  const snapshot: RiderAvailabilitySnapshot = {
    availabilityStatus: (row.availability_status ?? 'offline') as RiderAvailabilityStatus,
    isOnline: Boolean(row.is_online),
    freeExpiresAt: (row.free_expires_at as string | null) ?? null,
    locationUpdatedAt: (row.location_updated_at as string | null) ?? null,
    locationZoneId: (row.location_zone_id as string | null) ?? null,
    zoneName: (row.zone_name as string | null) ?? null,
    inServiceArea: Boolean(row.in_service_area),
    locationStale: Boolean(row.location_stale),
    requiresFreshLocationForFree: Boolean(row.requires_fresh_location_for_free),
    expiredReason,
    autoMarkedUnavailable: Boolean(expiredReason),
    freeDurationMinutes: freeMinutes,
    locationStaleMinutes: staleMinutes,
  };

  return NextResponse.json(buildRiderAvailabilityResponse(snapshot), {
    status: 200,
  });
}

/**
 * POST /api/rider/availability
 * Updates an approved & verified rider's availability (`offline` | `free` | `busy`)
 * via `public.set_rider_availability()`. The API provides early feedback, while
 * PostgreSQL remains strictly authoritative over zone polygon validation, expiry,
 * and eligibility (client zone/in_service_area flags are never trusted).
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

  const [config, zonesRes] = await Promise.all([
    loadAuthoritativeMarketplaceConfig(supabase),
    supabase
      .from('zones')
      .select('id, pilot_area_code, code, name, boundary_geojson, is_active')
      .eq('is_active', true)
      .eq('pilot_area_code', rider.pilot_area_code),
  ]);

  const activeZones = (zonesRes.data ?? []) as Pick<
    ZoneRecord,
    'id' | 'pilot_area_code' | 'code' | 'name' | 'boundary_geojson' | 'is_active'
  >[];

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

    const earlyMatchedZone = resolveActiveZoneForPoint(
      { latitude: lat, longitude: lng },
      activeZones,
      rider.pilot_area_code
    );

    if (!earlyMatchedZone && targetStatus === 'free') {
      return NextResponse.json(
        {
          error:
            'Your current GPS location is outside active ZOGBEM service zones. Move inside an active service zone to go Free.',
        },
        { status: 422 }
      );
    }
  }

  // PostgreSQL independently computes authoritative zone containment from lat/lng
  const { data, error } = await supabase.rpc('set_rider_availability', {
    p_status: targetStatus,
    p_latitude: lat,
    p_longitude: lng,
    p_accuracy_m: accuracyM,
    p_zone_id: null,
    p_in_service_area: false,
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
  const resolvedZoneId = (row?.location_zone_id as string | null) ?? null;
  const resolvedZone = resolvedZoneId
    ? activeZones.find((z) => z.id === resolvedZoneId) ?? null
    : null;
  const locationUpdatedAt = (row?.location_updated_at as string | null) ?? null;

  const snapshot: RiderAvailabilitySnapshot = {
    availabilityStatus: (row?.availability_status ?? targetStatus) as RiderAvailabilityStatus,
    isOnline: Boolean(row?.is_online),
    freeExpiresAt: (row?.free_expires_at as string | null) ?? null,
    locationUpdatedAt,
    locationZoneId: resolvedZoneId,
    zoneName: resolvedZone?.name ?? null,
    inServiceArea: Boolean(resolvedZoneId),
    locationStale: isRiderLocationStale(
      locationUpdatedAt,
      Date.now(),
      config.riderLocationStaleMinutes
    ),
    requiresFreshLocationForFree: Boolean(row?.requires_fresh_location_for_free),
    expiredReason: null,
    autoMarkedUnavailable: false,
    freeDurationMinutes: config.riderFreeDurationMinutes,
    locationStaleMinutes: config.riderLocationStaleMinutes,
  };

  return NextResponse.json(buildRiderAvailabilityResponse(snapshot), {
    status: 200,
  });
}
