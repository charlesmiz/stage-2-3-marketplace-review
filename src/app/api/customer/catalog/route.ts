import { NextResponse } from 'next/server';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { computeGeoJsonCentroid } from '@/lib/marketplace/geo';
import type { LandmarkRecord, ZoneRecord } from '@/types/database';

/**
 * GET /api/customer/catalog
 * Returns active pilot areas, active service zones (with polygons & centroids),
 * and administrator-verified active landmarks for customer discovery.
 * Uses anon/session Supabase client (RLS enforced; zero service_role).
 */
export async function GET() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Marketplace catalog service is not configured.' },
      { status: 503 }
    );
  }

  const [zonesRes, landmarksRes] = await Promise.all([
    supabase
      .from('zones')
      .select('id, pilot_area_code, code, name, description, boundary_geojson, is_active')
      .eq('is_active', true)
      .order('name', { ascending: true }),
    supabase
      .from('landmarks')
      .select(
        'id, zone_id, name, slug, landmark_type, address_note, latitude, longitude, is_verified, is_active'
      )
      .eq('is_verified', true)
      .eq('is_active', true)
      .order('name', { ascending: true }),
  ]);

  if (zonesRes.error || landmarksRes.error) {
    return NextResponse.json(
      { error: 'Unable to load active service zones and verified destinations.' },
      { status: 500 }
    );
  }

  const zones = ((zonesRes.data ?? []) as Pick<
    ZoneRecord,
    'id' | 'pilot_area_code' | 'code' | 'name' | 'description' | 'boundary_geojson' | 'is_active'
  >[]).map((z) => ({
    id: z.id,
    pilotAreaCode: z.pilot_area_code,
    code: z.code,
    name: z.name,
    description: z.description,
    boundaryGeoJson: z.boundary_geojson,
    centroid: computeGeoJsonCentroid(z.boundary_geojson),
  }));

  const activeZoneMap = new Map(zones.map((z) => [z.id, z]));

  const destinations = ((landmarksRes.data ?? []) as Pick<
    LandmarkRecord,
    | 'id'
    | 'zone_id'
    | 'name'
    | 'slug'
    | 'landmark_type'
    | 'address_note'
    | 'latitude'
    | 'longitude'
    | 'is_verified'
    | 'is_active'
  >[])
    .filter((lm) => activeZoneMap.has(lm.zone_id))
    .map((lm) => {
      const zone = activeZoneMap.get(lm.zone_id)!;
      return {
        id: lm.id,
        name: lm.name,
        slug: lm.slug,
        zoneId: lm.zone_id,
        zoneName: zone.name,
        pilotAreaCode: zone.pilotAreaCode,
        landmarkType: lm.landmark_type,
        addressNote: lm.address_note,
        latitude: Number(lm.latitude),
        longitude: Number(lm.longitude),
      };
    });

  const pilotAreas = Array.from(new Set(zones.map((z) => z.pilotAreaCode)));

  return NextResponse.json(
    {
      pilotAreas,
      zones,
      destinations,
    },
    { status: 200 }
  );
}
