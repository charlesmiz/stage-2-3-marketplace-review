import { NextResponse, type NextRequest } from 'next/server';
import { requireRiderSession } from '@/lib/auth/server-auth';
import { verifyMutationOrigin } from '@/lib/auth/csrf';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import type { ZoneRecord } from '@/types/database';

/**
 * POST /api/rider/location
 * Foreground GPS refresh endpoint called while the approved rider app is open
 * (every 60–120 seconds when Free, or manually on demand). Validates against
 * active `public.zones` polygons and auto-marks the rider unavailable if outside
 * service coverage.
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

  const { data, error } = await supabase.rpc('refresh_rider_location', {
    p_latitude: lat,
    p_longitude: lng,
    p_accuracy_m: accuracyM,
    p_zone_id: matchedZone?.id ?? null,
    p_in_service_area: Boolean(matchedZone),
  });

  if (error) {
    return NextResponse.json(
      { error: error.message },
      { status: error.code === '42501' ? 403 : 400 }
    );
  }

  const row = Array.isArray(data) ? data[0] : data;
  return NextResponse.json(
    {
      availabilityStatus: row?.availability_status ?? 'offline',
      isOnline: Boolean(row?.is_online),
      freeExpiresAt: row?.free_expires_at ?? null,
      locationUpdatedAt: row?.location_updated_at ?? null,
      locationZoneId: row?.location_zone_id ?? null,
      zoneName: matchedZone?.name ?? null,
      inServiceArea: Boolean(matchedZone),
      autoMarkedUnavailable: Boolean(row?.auto_marked_unavailable),
    },
    { status: 200 }
  );
}
