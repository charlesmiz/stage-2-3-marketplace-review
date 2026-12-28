import { NextResponse, type NextRequest } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
} from '@/lib/marketplace/geo';
import { resolveDirectionalFareGuidance } from '@/lib/marketplace/fares';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  LandmarkRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * POST /api/customer/fare-guidance
 * Authoritatively validates pickup coordinates (or fallback verified pickup landmark)
 * against active `public.zones` polygons on the server and returns directional fare
 * guidance (directional route price -> directional zone price -> null).
 */
export async function POST(request: NextRequest) {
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
      { error: 'Invalid fare guidance request.' },
      { status: 400 }
    );
  }

  const input = body as Record<string, unknown>;
  const rawDestinationId =
    typeof input.destinationLandmarkId === 'string' &&
    input.destinationLandmarkId.trim()
      ? input.destinationLandmarkId.trim()
      : typeof input.dropoffLandmarkId === 'string' &&
          input.dropoffLandmarkId.trim()
        ? input.dropoffLandmarkId.trim()
        : '';
  const destinationLandmarkId = rawDestinationId;
  const pickupLandmarkId =
    typeof input.pickupLandmarkId === 'string' && input.pickupLandmarkId.trim()
      ? input.pickupLandmarkId.trim()
      : null;
  const pickupLat =
    input.pickupLatitude !== undefined && input.pickupLatitude !== null
      ? Number(input.pickupLatitude)
      : null;
  const pickupLng =
    input.pickupLongitude !== undefined && input.pickupLongitude !== null
      ? Number(input.pickupLongitude)
      : null;

  if (!destinationLandmarkId) {
    return NextResponse.json(
      { error: 'Select a verified destination landmark first.' },
      { status: 400 }
    );
  }

  if (!pickupLandmarkId && !isValidCoordinatePair(pickupLat, pickupLng)) {
    return NextResponse.json(
      {
        error:
          'Provide valid pickup GPS coordinates or choose a verified pickup landmark.',
      },
      { status: 400 }
    );
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Marketplace service is not configured.' },
      { status: 503 }
    );
  }

  const [zonesRes, dropoffRes] = await Promise.all([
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

  let resolvedPickupZone: (typeof activeZones)[number] | null = null;
  let resolvedPickupLandmarkId: string | null = null;
  let resolvedPickupLabel = '';

  if (pickupLandmarkId) {
    if (pickupLandmarkId === destinationLandmarkId) {
      return NextResponse.json(
        { error: 'Pickup and destination landmarks must be different.' },
        { status: 400 }
      );
    }
    const { data: pickupLm } = await supabase
      .from('landmarks')
      .select('id, zone_id, name, is_verified, is_active')
      .eq('id', pickupLandmarkId)
      .eq('is_verified', true)
      .eq('is_active', true)
      .maybeSingle<
        Pick<LandmarkRecord, 'id' | 'zone_id' | 'name' | 'is_verified' | 'is_active'>
      >();

    if (!pickupLm) {
      return NextResponse.json(
        { error: 'Selected pickup landmark is not verified and active.' },
        { status: 404 }
      );
    }

    resolvedPickupZone =
      activeZones.find((z) => z.id === pickupLm.zone_id) ?? null;
    resolvedPickupLandmarkId = pickupLm.id;
    resolvedPickupLabel = pickupLm.name;
  } else {
    resolvedPickupZone = resolveActiveZoneForPoint(
      { latitude: pickupLat as number, longitude: pickupLng as number },
      activeZones
    );
    resolvedPickupLabel = resolvedPickupZone
      ? `${resolvedPickupZone.name} pickup`
      : '';
  }

  if (!resolvedPickupZone) {
    return NextResponse.json(
      {
        inServiceArea: false,
        error:
          'Your pickup location is outside active ZOGBEM service zones. Move the pin inside an active zone or pick a verified pickup landmark.',
      },
      { status: 422 }
    );
  }

  if (resolvedPickupZone.pilot_area_code !== dropoffZone.pilot_area_code) {
    return NextResponse.json(
      {
        inServiceArea: false,
        error:
          'Pickup and destination must be inside the same active pilot area.',
      },
      { status: 422 }
    );
  }

  const [config, routePricesRes, zonePricesRes] = await Promise.all([
    loadAuthoritativeMarketplaceConfig(supabase),
    resolvedPickupLandmarkId
      ? supabase
          .from('directional_route_prices')
          .select('*')
          .eq('origin_landmark_id', resolvedPickupLandmarkId)
          .eq('destination_landmark_id', destinationLandmarkId)
          .eq('is_active', true)
      : Promise.resolve({ data: [] }),
    supabase
      .from('directional_zone_prices')
      .select('*')
      .eq('origin_zone_id', resolvedPickupZone.id)
      .eq('destination_zone_id', dropoffZone.id)
      .eq('is_active', true),
  ]);

  const guidance = resolveDirectionalFareGuidance({
    originLandmarkId: resolvedPickupLandmarkId,
    destinationLandmarkId,
    originZoneId: resolvedPickupZone.id,
    destinationZoneId: dropoffZone.id,
    routePrices: (routePricesRes.data ?? []) as DirectionalRoutePriceRecord[],
    zonePrices: (zonePricesRes.data ?? []) as DirectionalZonePriceRecord[],
  });

  return NextResponse.json(
    {
      inServiceArea: true,
      pilotAreaCode: resolvedPickupZone.pilot_area_code,
      pickupZone: {
        id: resolvedPickupZone.id,
        code: resolvedPickupZone.code,
        name: resolvedPickupZone.name,
      },
      dropoffZone: {
        id: dropoffZone.id,
        code: dropoffZone.code,
        name: dropoffZone.name,
      },
      pickupAreaLabel: resolvedPickupLabel,
      guidance,
      fareGuidanceRequired: config.requireFareGuidanceForRequest,
    },
    { status: 200 }
  );
}
