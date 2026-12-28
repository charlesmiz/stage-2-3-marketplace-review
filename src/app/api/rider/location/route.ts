import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import { isValidCoordinatePair } from '@/lib/marketplace/geo';
import {
  buildRiderAvailabilityResponse,
  type RiderAvailabilitySnapshot,
} from '@/lib/marketplace/rider-availability';
import type { RiderAvailabilityStatus, ZoneRecord } from '@/types/database';

/**
 * POST /api/rider/location
 * Foreground GPS refresh endpoint called while the approved & verified rider app
 * is open. PostgreSQL authoritatively verifies active `public.zones` polygon
 * containment and auto-marks a Free rider Offline if outside active coverage.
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
      { error: 'Invalid location payload.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const lat = Number(input.latitude);
  const lng = Number(input.longitude);
  const accuracyM =
    input.accuracyMeters !== undefined &&
    input.accuracyMeters !== null &&
    Number.isFinite(Number(input.accuracyMeters)) &&
    Number(input.accuracyMeters) >= 0
      ? Number(input.accuracyMeters)
      : null;

  if (!isValidCoordinatePair(lat, lng)) {
    return NextResponse.json(
      { error: 'Valid GPS latitude and longitude coordinates are required.' },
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

  // PostgreSQL independently computes authoritative zone containment from lat/lng
  const [rpcRes, config, zonesRes] = await Promise.all([
    supabase.rpc('refresh_rider_location', {
      p_latitude: lat,
      p_longitude: lng,
      p_accuracy_m: accuracyM,
      p_zone_id: null,
      p_in_service_area: false,
    }),
    loadAuthoritativeMarketplaceConfig(supabase),
    supabase
      .from('zones')
      .select('id, name')
      .eq('is_active', true)
      .eq('pilot_area_code', rider.pilot_area_code),
  ]);

  if (rpcRes.error) {
    return NextResponse.json(
      { error: rpcRes.error.message },
      { status: rpcRes.error.code === '42501' ? 403 : 400 }
    );
  }

  const row = Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data;
  const resolvedZoneId = (row?.location_zone_id as string | null) ?? null;
  const zones = (zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[];
  const resolvedZone = resolvedZoneId
    ? zones.find((z) => z.id === resolvedZoneId) ?? null
    : null;
  const inServiceArea = Boolean(resolvedZoneId);
  const autoMarkedUnavailable = Boolean(row?.auto_marked_unavailable);

  const snapshot: RiderAvailabilitySnapshot = {
    availabilityStatus: (row?.availability_status ?? 'offline') as RiderAvailabilityStatus,
    isOnline: Boolean(row?.is_online),
    freeExpiresAt: (row?.free_expires_at as string | null) ?? null,
    locationUpdatedAt: (row?.location_updated_at as string | null) ?? null,
    locationZoneId: resolvedZoneId,
    zoneName: resolvedZone?.name ?? null,
    inServiceArea,
    locationStale: false,
    requiresFreshLocationForFree: !inServiceArea
      ? Boolean(rider.requires_fresh_location_for_free)
      : false,
    expiredReason: autoMarkedUnavailable
      ? inServiceArea
        ? `${config.riderFreeDurationMinutes}-minute Free window expired. Renew Free manually.`
        : 'Moved outside active ZOGBEM service zones. Marked Offline automatically.'
      : null,
    autoMarkedUnavailable,
    freeDurationMinutes: config.riderFreeDurationMinutes,
    locationStaleMinutes: config.riderLocationStaleMinutes,
  };

  return NextResponse.json(buildRiderAvailabilityResponse(snapshot), {
    status: 200,
  });
}
