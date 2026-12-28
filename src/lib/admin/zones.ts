import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { ZoneRecord } from '@/types/database';

/**
 * Authoritative initial pilot service area metadata (Batch 2A).
 * Map center is strictly an initial viewport focus, NEVER a polygon boundary vertex.
 */
export const INITIAL_PILOT_ZONE_PRESET = {
  name: 'Tanke Urban Core',
  code: 'tanke',
  pilotAreaCode: 'tanke-pilot-1',
  description:
    "ZOGBEM's initial Tanke urban-core pilot service area. Excludes the extended Tanke–Oke-Odo settlements.",
  viewportCenter: [8.4881, 4.6069] as readonly [number, number],
  viewportZoom: 15,
} as const;

export const MAX_ZONE_PAYLOAD_BYTES = 64 * 1024; // 64 KiB
export const MAX_POLYGON_VERTICES = 200;
export const MIN_POLYGON_VERTICES = 3;
const MIN_POLYGON_AREA_DEG2 = 1e-10;
const COORD_EPSILON = 1e-9;

export type GeoJsonPolygon = {
  type: 'Polygon';
  coordinates: [Array<[number, number]>];
};

export interface PolygonValidationResult {
  ok: boolean;
  polygon?: GeoJsonPolygon;
  vertexCount?: number;
  error?: string;
}

const ZONE_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{1,48}$/;
const PILOT_AREA_CODE_REGEX = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export const createZonePayloadSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(2, 'Zone name must be between 2 and 100 characters.')
      .max(100, 'Zone name must be between 2 and 100 characters.'),
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        ZONE_CODE_REGEX,
        'Zone code must be 2–49 characters using lowercase letters, numbers, hyphens, or underscores.'
      ),
    pilotAreaCode: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        PILOT_AREA_CODE_REGEX,
        'Pilot area code must be 2–64 characters using lowercase letters, numbers, hyphens, or underscores.'
      ),
    description: z
      .string()
      .trim()
      .max(500, 'Description must be 500 characters or fewer.')
      .nullable()
      .optional(),
    boundaryGeojson: z.unknown().nullable().optional(),
    wardIds: z
      .array(z.string().uuid('Invalid ward identifier.'))
      .max(20, 'A service zone can be linked to at most 20 reference wards.')
      .optional(),
    primaryWardId: z.string().uuid('Invalid primary ward identifier.').nullable().optional(),
    // Accepted only to be deliberately ignored — server ALWAYS forces is_active = false
    // and derives created_by_admin_id exclusively from the authenticated admin profile.
    isActive: z.unknown().optional(),
    is_active: z.unknown().optional(),
    createdByAdminId: z.unknown().optional(),
    created_by_admin_id: z.unknown().optional(),
  })
  .strict();

export const updateZoneDetailsPayloadSchema = z
  .object({
    action: z.literal('update').optional(),
    name: z
      .string()
      .trim()
      .min(2, 'Zone name must be between 2 and 100 characters.')
      .max(100, 'Zone name must be between 2 and 100 characters.')
      .optional(),
    code: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        ZONE_CODE_REGEX,
        'Zone code must be 2–49 characters using lowercase letters, numbers, hyphens, or underscores.'
      )
      .optional(),
    pilotAreaCode: z
      .string()
      .trim()
      .toLowerCase()
      .regex(
        PILOT_AREA_CODE_REGEX,
        'Pilot area code must be 2–64 characters using lowercase letters, numbers, hyphens, or underscores.'
      )
      .optional(),
    description: z
      .string()
      .trim()
      .max(500, 'Description must be 500 characters or fewer.')
      .nullable()
      .optional(),
    boundaryGeojson: z.unknown().nullable().optional(),
    wardIds: z
      .array(z.string().uuid('Invalid ward identifier.'))
      .max(20, 'A service zone can be linked to at most 20 reference wards.')
      .optional(),
    primaryWardId: z.string().uuid('Invalid primary ward identifier.').nullable().optional(),
    reason: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const activateZonePayloadSchema = z
  .object({
    action: z.literal('activate'),
    confirmActivation: z.boolean(),
    reason: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const deactivateZonePayloadSchema = z
  .object({
    action: z.literal('deactivate'),
    confirmDeactivation: z.boolean(),
    reason: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const zoneIdParamSchema = z.string().uuid('Invalid zone ID format.');

function pointsEqual(a: [number, number], b: [number, number]): boolean {
  return (
    Math.abs(a[0] - b[0]) <= COORD_EPSILON &&
    Math.abs(a[1] - b[1]) <= COORD_EPSILON
  );
}

function crossProduct(
  o: [number, number],
  a: [number, number],
  b: [number, number]
): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function onSegment(
  p: [number, number],
  q: [number, number],
  r: [number, number]
): boolean {
  return (
    q[0] <= Math.max(p[0], r[0]) + COORD_EPSILON &&
    q[0] >= Math.min(p[0], r[0]) - COORD_EPSILON &&
    q[1] <= Math.max(p[1], r[1]) + COORD_EPSILON &&
    q[1] >= Math.min(p[1], r[1]) - COORD_EPSILON
  );
}

function segmentsIntersect(
  p1: [number, number],
  p2: [number, number],
  q1: [number, number],
  q2: [number, number]
): boolean {
  const o1 = crossProduct(p1, p2, q1);
  const o2 = crossProduct(p1, p2, q2);
  const o3 = crossProduct(q1, q2, p1);
  const o4 = crossProduct(q1, q2, p2);

  const s1 = Math.abs(o1) <= COORD_EPSILON ? 0 : o1 > 0 ? 1 : -1;
  const s2 = Math.abs(o2) <= COORD_EPSILON ? 0 : o2 > 0 ? 1 : -1;
  const s3 = Math.abs(o3) <= COORD_EPSILON ? 0 : o3 > 0 ? 1 : -1;
  const s4 = Math.abs(o4) <= COORD_EPSILON ? 0 : o4 > 0 ? 1 : -1;

  if (s1 !== s2 && s3 !== s4) {
    return true;
  }
  if (s1 === 0 && onSegment(p1, q1, p2)) return true;
  if (s2 === 0 && onSegment(p1, q2, p2)) return true;
  if (s3 === 0 && onSegment(q1, p1, q2)) return true;
  if (s4 === 0 && onSegment(q1, p2, q2)) return true;

  return false;
}

function computePolygonSignedArea(openRing: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < openRing.length; i += 1) {
    const [x1, y1] = openRing[i];
    const [x2, y2] = openRing[(i + 1) % openRing.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

/**
 * Validates a standard GeoJSON Polygon geometry (coordinates in [longitude, latitude] order).
 * Enforces:
 * - Geometry type === 'Polygon'
 * - Single exterior linear ring (no arbitrary extraneous keys or invalid holes)
 * - At least 3 distinct vertices and at most MAX_POLYGON_VERTICES
 * - Proper closure (first position === last position)
 * - Finite WGS84 bounds (-180..180 lon, -90..90 lat)
 * - Non-zero enclosed area
 * - Non-self-intersecting boundary (no crossing/touching non-adjacent edges or repeated vertices)
 */
export function validateGeoJsonPolygon(raw: unknown): PolygonValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Boundary must be a GeoJSON Polygon object.' };
  }

  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  const allowedKeys = new Set(['type', 'coordinates']);
  for (const key of keys) {
    if (!allowedKeys.has(key)) {
      return {
        ok: false,
        error: `Unsupported GeoJSON property "${key}". Only "type" and "coordinates" are allowed.`,
      };
    }
  }

  if (record.type !== 'Polygon') {
    return {
      ok: false,
      error: 'Boundary GeoJSON geometry type must be "Polygon".',
    };
  }

  if (!Array.isArray(record.coordinates) || record.coordinates.length !== 1) {
    return {
      ok: false,
      error: 'Polygon coordinates must contain a single exterior ring.',
    };
  }

  const rawRing = record.coordinates[0];
  if (!Array.isArray(rawRing)) {
    return {
      ok: false,
      error: 'Polygon exterior ring must be an array of [longitude, latitude] coordinate pairs.',
    };
  }

  if (rawRing.length < MIN_POLYGON_VERTICES + 1) {
    return {
      ok: false,
      error:
        'Polygon exterior ring must contain at least 3 distinct vertices plus the closing vertex.',
    };
  }

  if (rawRing.length > MAX_POLYGON_VERTICES + 1) {
    return {
      ok: false,
      error: `Polygon exterior ring exceeds the maximum allowed ${MAX_POLYGON_VERTICES} vertices.`,
    };
  }

  const ring: Array<[number, number]> = [];
  for (let i = 0; i < rawRing.length; i += 1) {
    const pair = rawRing[i];
    if (!Array.isArray(pair) || pair.length !== 2) {
      return {
        ok: false,
        error: `Vertex ${i + 1} must be a [longitude, latitude] coordinate pair.`,
      };
    }
    const [lng, lat] = pair;
    if (
      typeof lng !== 'number' ||
      typeof lat !== 'number' ||
      !Number.isFinite(lng) ||
      !Number.isFinite(lat)
    ) {
      return {
        ok: false,
        error: `Vertex ${i + 1} must contain finite numeric coordinates.`,
      };
    }
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      return {
        ok: false,
        error: `Vertex ${i + 1} is outside valid WGS84 bounds (longitude -180..180, latitude -90..90).`,
      };
    }
    ring.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
  }

  const first = ring[0];
  const last = ring[ring.length - 1];
  if (!pointsEqual(first, last)) {
    return {
      ok: false,
      error: 'Polygon exterior ring must be closed (first and last coordinate must match).',
    };
  }

  // Exact closure after rounding
  const closedRing: Array<[number, number]> = [
    ...ring.slice(0, -1),
    [first[0], first[1]],
  ];
  const openRing = closedRing.slice(0, -1);

  if (openRing.length < MIN_POLYGON_VERTICES) {
    return {
      ok: false,
      error: 'Polygon must have at least 3 distinct vertices.',
    };
  }

  // Reject duplicate vertices anywhere in the open ring (catches collapsed/pinched rings)
  for (let i = 0; i < openRing.length; i += 1) {
    for (let j = i + 1; j < openRing.length; j += 1) {
      if (pointsEqual(openRing[i], openRing[j])) {
        return {
          ok: false,
          error:
            'Polygon contains duplicate vertices. Every vertex in the exterior ring must be distinct.',
        };
      }
    }
  }

  // Reject zero-area / collinear polygons
  const signedArea = computePolygonSignedArea(openRing);
  if (Math.abs(signedArea) <= MIN_POLYGON_AREA_DEG2) {
    return {
      ok: false,
      error: 'Polygon area cannot be zero. Draw a non-overlapping enclosed area.',
    };
  }

  // Reject self-intersecting edges
  const edgeCount = openRing.length;
  for (let i = 0; i < edgeCount; i += 1) {
    const a1 = openRing[i];
    const a2 = openRing[(i + 1) % edgeCount];
    for (let j = i + 1; j < edgeCount; j += 1) {
      // Skip adjacent edges (they naturally share a single vertex)
      if (j === i + 1 || (i === 0 && j === edgeCount - 1)) {
        continue;
      }
      const b1 = openRing[j];
      const b2 = openRing[(j + 1) % edgeCount];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        return {
          ok: false,
          error:
            'Polygon boundary edges cannot cross or self-intersect. Adjust vertices to form a simple boundary.',
        };
      }
    }
  }

  return {
    ok: true,
    polygon: {
      type: 'Polygon',
      coordinates: [closedRing],
    },
    vertexCount: openRing.length,
  };
}

/**
 * Converts Leaflet [latitude, longitude] vertices into a closed GeoJSON Polygon
 * ([longitude, latitude] coordinate order). Returns null if fewer than 3 vertices.
 */
export function latLngVerticesToGeoJsonPolygon(
  vertices: ReadonlyArray<readonly [number, number]>
): GeoJsonPolygon | null {
  if (vertices.length < MIN_POLYGON_VERTICES) {
    return null;
  }
  const ring: Array<[number, number]> = vertices.map(([lat, lng]) => [
    Number(lng.toFixed(6)),
    Number(lat.toFixed(6)),
  ]);
  ring.push([ring[0][0], ring[0][1]]);
  return {
    type: 'Polygon',
    coordinates: [ring],
  };
}

/**
 * Extracts open Leaflet [latitude, longitude] vertices from a GeoJSON Polygon
 * for rendering/editing on a Leaflet map.
 */
export function geoJsonPolygonToLatLngVertices(
  raw: Record<string, unknown> | null | undefined
): Array<[number, number]> {
  const result = validateGeoJsonPolygon(raw);
  if (!result.ok || !result.polygon) {
    return [];
  }
  const closedRing = result.polygon.coordinates[0];
  return closedRing.slice(0, -1).map(([lng, lat]) => [lat, lng]);
}

/**
 * Operational geofencing check: determines whether a WGS84 (lat, lng) coordinate
 * lies inside or on the boundary of a validated GeoJSON Polygon.
 */
export function isPointInsideGeoJsonPolygon(
  lat: number,
  lng: number,
  polygon: GeoJsonPolygon | Record<string, unknown> | null | undefined
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !polygon) {
    return false;
  }
  const check = validateGeoJsonPolygon(polygon);
  if (!check.ok || !check.polygon) {
    return false;
  }
  const ring = check.polygon.coordinates[0];
  const pt: [number, number] = [lng, lat];

  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i];
    const b = ring[j];
    // Boundary inclusive
    if (
      Math.abs(crossProduct(a, b, pt)) <= COORD_EPSILON &&
      onSegment(a, pt, b)
    ) {
      return true;
    }
    const intersects =
      a[1] > lat !== b[1] > lat &&
      lng < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0];
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Operational service-zone geofencing lookup: returns ONLY active ZOGBEM service
 * zones whose saved polygon contains the given (lat, lng) coordinate.
 * Inactive draft zones and administrative reference wards are never operational.
 */
export function findMatchingActiveZonesForPoint<
  T extends { id: string; isActive: boolean; boundaryGeojson: GeoJsonPolygon | null },
>(lat: number, lng: number, zones: readonly T[]): T[] {
  return zones.filter(
    (zone) =>
      zone.isActive === true &&
      zone.boundaryGeojson !== null &&
      isPointInsideGeoJsonPolygon(lat, lng, zone.boundaryGeojson)
  );
}

export interface ZoneWardAssociation {
  wardId: string;
  wardCode: string;
  wardName: string;
  lgaId: string | null;
  lgaName: string | null;
  stateId: string | null;
  stateName: string | null;
  isPrimary: boolean;
}

export interface AdminZoneSummary {
  id: string;
  code: string;
  pilotAreaCode: string;
  name: string;
  description: string | null;
  boundaryGeojson: GeoJsonPolygon | null;
  hasValidBoundary: boolean;
  vertexCount: number;
  isActive: boolean;
  linkedLandmarksCount: number;
  wardLinks: ZoneWardAssociation[];
  createdByAdminId: string;
  createdAt: string;
  updatedAt: string;
}

export function toAdminZoneSummary(
  zone: ZoneRecord,
  linkedLandmarksCount = 0,
  wardLinks: ZoneWardAssociation[] = []
): AdminZoneSummary {
  const validation = zone.boundary_geojson
    ? validateGeoJsonPolygon(zone.boundary_geojson)
    : { ok: false };

  return {
    id: zone.id,
    code: zone.code,
    pilotAreaCode: zone.pilot_area_code,
    name: zone.name,
    description: zone.description ?? null,
    boundaryGeojson: validation.ok && validation.polygon ? validation.polygon : null,
    hasValidBoundary: validation.ok,
    vertexCount: validation.vertexCount ?? 0,
    isActive: Boolean(zone.is_active),
    linkedLandmarksCount,
    wardLinks,
    createdByAdminId: zone.created_by_admin_id,
    createdAt: zone.created_at,
    updatedAt: zone.updated_at,
  };
}

export interface AdminZonesQueryClientLike {
  listZones: () => Promise<{ data: ZoneRecord[] | null; error: { message?: string; code?: string } | null }>;
  listLandmarkZoneIds: () => Promise<{ data: Array<{ zone_id: string }> | null; error: { message?: string } | null }>;
  listZoneWardLinks?: () => Promise<{
    data: Array<{ zoneId: string; ward: ZoneWardAssociation }> | null;
    error: { message?: string; code?: string } | null;
  }>;
  replaceZoneWardLinks?: (params: {
    zoneId: string;
    wardIds: string[];
    primaryWardId: string | null;
    adminProfileId: string;
  }) => Promise<{
    data: ZoneWardAssociation[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  getZoneById: (zoneId: string) => Promise<{ data: ZoneRecord | null; error: { message?: string; code?: string } | null }>;
  findZoneByCode: (code: string) => Promise<{ data: { id: string } | null; error: { message?: string; code?: string } | null }>;
  listActiveZones: () => Promise<{ data: Array<Pick<ZoneRecord, 'id' | 'code' | 'pilot_area_code'>> | null; error: { message?: string; code?: string } | null }>;
  insertZone: (payload: {
    pilot_area_code: string;
    code: string;
    name: string;
    description: string | null;
    boundary_geojson: GeoJsonPolygon | null;
    is_active: false;
    created_by_admin_id: string;
  }) => Promise<{ data: ZoneRecord | null; error: { message?: string; code?: string } | null }>;
  updateZone: (
    zoneId: string,
    payload: Partial<Pick<ZoneRecord, 'pilot_area_code' | 'code' | 'name' | 'description' | 'boundary_geojson' | 'is_active'>>
  ) => Promise<{ data: ZoneRecord | null; error: { message?: string; code?: string } | null }>;
  insertAuditLog: (entry: {
    admin_user_id: string;
    action: string;
    target_table: 'zones';
    target_id: string;
    before_state: Record<string, unknown> | null;
    after_state: Record<string, unknown> | null;
    reason: string | null;
  }) => Promise<{ error: { message?: string } | null }>;
}

function isMissingZoneWardsRelation(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const msg = (error.message ?? '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

/**
 * Wraps the authenticated administrator's ordinary session-bound Supabase client
 * (NEVER service_role) so PostgreSQL RLS policies remain in full effect.
 */
export function createAdminZonesStore(
  supabase: SupabaseClient
): AdminZonesQueryClientLike {
  return {
    async listZones() {
      const { data, error } = await supabase
        .from('zones')
        .select('*')
        .order('is_active', { ascending: false })
        .order('updated_at', { ascending: false });
      return { data: (data as ZoneRecord[] | null) ?? null, error };
    },
    async listLandmarkZoneIds() {
      const { data, error } = await supabase.from('landmarks').select('zone_id');
      return {
        data: (data as Array<{ zone_id: string }> | null) ?? null,
        error,
      };
    },
    async listZoneWardLinks() {
      const linksRes = await supabase
        .from('zone_wards')
        .select('zone_id, ward_id, is_primary');
      if (linksRes.error) {
        if (isMissingZoneWardsRelation(linksRes.error)) {
          return { data: [], error: null };
        }
        return { data: null, error: linksRes.error };
      }

      const rawLinks = (linksRes.data as Array<{
        zone_id: string;
        ward_id: string;
        is_primary: boolean;
      }> | null) ?? [];
      if (rawLinks.length === 0) {
        return { data: [], error: null };
      }

      const wardIds = Array.from(new Set(rawLinks.map((l) => l.ward_id)));
      const [wardsRes, lgasRes, statesRes] = await Promise.all([
        supabase
          .from('geo_wards')
          .select('id, lga_id, ward_code, name')
          .in('id', wardIds),
        supabase.from('geo_lgas').select('id, state_id, name'),
        supabase.from('geo_states').select('id, name'),
      ]);

      const wardMap = new Map<
        string,
        { id: string; lga_id: string; ward_code: string; name: string }
      >();
      for (const w of (wardsRes.data as Array<{
        id: string;
        lga_id: string;
        ward_code: string;
        name: string;
      }> | null) ?? []) {
        wardMap.set(w.id, w);
      }

      const lgaMap = new Map<string, { id: string; state_id: string; name: string }>();
      for (const l of (lgasRes.data as Array<{
        id: string;
        state_id: string;
        name: string;
      }> | null) ?? []) {
        lgaMap.set(l.id, l);
      }

      const stateMap = new Map<string, { id: string; name: string }>();
      for (const s of (statesRes.data as Array<{ id: string; name: string }> | null) ?? []) {
        stateMap.set(s.id, s);
      }

      const associations: Array<{ zoneId: string; ward: ZoneWardAssociation }> = [];
      for (const link of rawLinks) {
        const ward = wardMap.get(link.ward_id);
        if (!ward) continue;
        const lga = lgaMap.get(ward.lga_id);
        const state = lga ? stateMap.get(lga.state_id) : undefined;
        associations.push({
          zoneId: link.zone_id,
          ward: {
            wardId: ward.id,
            wardCode: ward.ward_code,
            wardName: ward.name,
            lgaId: lga?.id ?? null,
            lgaName: lga?.name ?? null,
            stateId: state?.id ?? null,
            stateName: state?.name ?? null,
            isPrimary: Boolean(link.is_primary),
          },
        });
      }

      return { data: associations, error: null };
    },
    async replaceZoneWardLinks({ zoneId, wardIds, primaryWardId, adminProfileId }) {
      const uniqueWardIds = Array.from(new Set(wardIds));
      const deleteRes = await supabase
        .from('zone_wards')
        .delete()
        .eq('zone_id', zoneId);
      if (deleteRes.error) {
        if (isMissingZoneWardsRelation(deleteRes.error)) {
          return { data: [], error: null };
        }
        return { data: null, error: deleteRes.error };
      }

      if (uniqueWardIds.length === 0) {
        return { data: [], error: null };
      }

      const resolvedPrimary =
        primaryWardId && uniqueWardIds.includes(primaryWardId)
          ? primaryWardId
          : uniqueWardIds[0];

      const rows = uniqueWardIds.map((wardId) => ({
        zone_id: zoneId,
        ward_id: wardId,
        is_primary: wardId === resolvedPrimary,
        created_by_admin_id: adminProfileId,
      }));

      const insertRes = await supabase.from('zone_wards').insert(rows);
      if (insertRes.error) {
        return { data: null, error: insertRes.error };
      }

      const refreshed = await this.listZoneWardLinks?.();
      const zoneAssociations = (refreshed?.data ?? [])
        .filter((item) => item.zoneId === zoneId)
        .map((item) => item.ward);
      return { data: zoneAssociations, error: null };
    },
    async getZoneById(zoneId: string) {
      const { data, error } = await supabase
        .from('zones')
        .select('*')
        .eq('id', zoneId)
        .maybeSingle<ZoneRecord>();
      return { data: data ?? null, error };
    },
    async findZoneByCode(code: string) {
      const { data, error } = await supabase
        .from('zones')
        .select('id')
        .eq('code', code)
        .maybeSingle<{ id: string }>();
      return { data: data ?? null, error };
    },
    async listActiveZones() {
      const { data, error } = await supabase
        .from('zones')
        .select('id, code, pilot_area_code')
        .eq('is_active', true);
      return {
        data:
          (data as Array<Pick<ZoneRecord, 'id' | 'code' | 'pilot_area_code'>> | null) ??
          null,
        error,
      };
    },
    async insertZone(payload) {
      const { data, error } = await supabase
        .from('zones')
        .insert(payload)
        .select('*')
        .single<ZoneRecord>();
      return { data: data ?? null, error };
    },
    async updateZone(zoneId, payload) {
      const { data, error } = await supabase
        .from('zones')
        .update(payload)
        .eq('id', zoneId)
        .select('*')
        .single<ZoneRecord>();
      return { data: data ?? null, error };
    },
    async insertAuditLog(entry) {
      const { error } = await supabase.from('admin_audit_logs').insert(entry);
      return { error };
    },
  };
}

function summarizeZoneForAudit(zone: ZoneRecord): Record<string, unknown> {
  const boundaryCheck = zone.boundary_geojson
    ? validateGeoJsonPolygon(zone.boundary_geojson)
    : { ok: false };
  return {
    id: zone.id,
    code: zone.code,
    pilot_area_code: zone.pilot_area_code,
    name: zone.name,
    description: zone.description,
    is_active: zone.is_active,
    has_valid_boundary: boundaryCheck.ok,
    vertex_count: boundaryCheck.vertexCount ?? 0,
  };
}

export type ZoneServiceResult<T> =
  | ({ ok: true; status: number } & T)
  | { ok: false; status: number; code: string; error: string };

export async function listAdminZonesWithStore(
  store: AdminZonesQueryClientLike
): Promise<ZoneServiceResult<{ zones: AdminZoneSummary[] }>> {
  const [zonesRes, landmarksRes, wardLinksRes] = await Promise.all([
    store.listZones(),
    store.listLandmarkZoneIds(),
    store.listZoneWardLinks ? store.listZoneWardLinks() : Promise.resolve({ data: [], error: null }),
  ]);

  if (zonesRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to load service zones right now.',
    };
  }

  const landmarkCounts = new Map<string, number>();
  if (!landmarksRes.error && landmarksRes.data) {
    for (const row of landmarksRes.data) {
      if (row.zone_id) {
        landmarkCounts.set(row.zone_id, (landmarkCounts.get(row.zone_id) ?? 0) + 1);
      }
    }
  }

  const wardLinksByZone = new Map<string, ZoneWardAssociation[]>();
  if (!wardLinksRes.error && wardLinksRes.data) {
    for (const item of wardLinksRes.data) {
      const existingList = wardLinksByZone.get(item.zoneId) ?? [];
      existingList.push(item.ward);
      wardLinksByZone.set(item.zoneId, existingList);
    }
  }

  const zones = (zonesRes.data ?? []).map((zone) => {
    const links = (wardLinksByZone.get(zone.id) ?? []).sort((a, b) => {
      if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
      return a.wardName.localeCompare(b.wardName);
    });
    return toAdminZoneSummary(zone, landmarkCounts.get(zone.id) ?? 0, links);
  });

  return { ok: true, status: 200, zones };
}

export async function createAdminZoneWithStore(
  store: AdminZonesQueryClientLike,
  adminProfileId: string,
  rawBody: unknown
): Promise<ZoneServiceResult<{ zone: AdminZoneSummary }>> {
  const parsed = createZonePayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isUnrecognized = firstIssue?.code === 'unrecognized_keys';
    return {
      ok: false,
      status: 400,
      code: isUnrecognized ? 'unrecognized_fields' : 'invalid_payload',
      error: isUnrecognized
        ? 'Unrecognized or protected fields (such as is_active or created_by_admin_id) are not permitted when creating a zone.'
        : firstIssue?.message || 'Please complete all required zone fields.',
    };
  }

  let validatedBoundary: GeoJsonPolygon | null = null;
  if (
    parsed.data.boundaryGeojson !== undefined &&
    parsed.data.boundaryGeojson !== null
  ) {
    const boundaryResult = validateGeoJsonPolygon(parsed.data.boundaryGeojson);
    if (!boundaryResult.ok || !boundaryResult.polygon) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_boundary_geojson',
        error: boundaryResult.error || 'Invalid GeoJSON Polygon boundary.',
      };
    }
    validatedBoundary = boundaryResult.polygon;
  }

  const duplicateCheck = await store.findZoneByCode(parsed.data.code);
  if (duplicateCheck.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to verify zone code uniqueness right now.',
    };
  }
  if (duplicateCheck.data) {
    return {
      ok: false,
      status: 409,
      code: 'duplicate_zone_code',
      error: `Zone code "${parsed.data.code}" already exists. Choose a unique zone code.`,
    };
  }

  const created = await store.insertZone({
    pilot_area_code: parsed.data.pilotAreaCode,
    code: parsed.data.code,
    name: parsed.data.name,
    description:
      parsed.data.description && parsed.data.description.length > 0
        ? parsed.data.description
        : null,
    boundary_geojson: validatedBoundary,
    is_active: false,
    created_by_admin_id: adminProfileId,
  });

  if (created.error || !created.data) {
    if (
      created.error?.code === '23505' ||
      (created.error?.message ?? '').toLowerCase().includes('duplicate key')
    ) {
      return {
        ok: false,
        status: 409,
        code: 'duplicate_zone_code',
        error: `Zone code "${parsed.data.code}" already exists.`,
      };
    }
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to create service zone draft right now.',
    };
  }

  let wardLinks: ZoneWardAssociation[] = [];
  if (
    parsed.data.wardIds &&
    parsed.data.wardIds.length > 0 &&
    store.replaceZoneWardLinks
  ) {
    const linkRes = await store.replaceZoneWardLinks({
      zoneId: created.data.id,
      wardIds: parsed.data.wardIds,
      primaryWardId: parsed.data.primaryWardId ?? parsed.data.wardIds[0] ?? null,
      adminProfileId,
    });
    if (linkRes.error) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_ward_links',
        error: 'The service zone draft was created, but one or more selected reference wards could not be linked.',
      };
    }
    wardLinks = linkRes.data ?? [];
  }

  await store.insertAuditLog({
    admin_user_id: adminProfileId,
    action: 'zone_draft_created',
    target_table: 'zones',
    target_id: created.data.id,
    before_state: null,
    after_state: {
      ...summarizeZoneForAudit(created.data),
      ward_ids: parsed.data.wardIds ?? [],
    },
    reason: null,
  });

  return {
    ok: true,
    status: 201,
    zone: toAdminZoneSummary(created.data, 0, wardLinks),
  };
}

export async function patchAdminZoneWithStore(
  store: AdminZonesQueryClientLike,
  adminProfileId: string,
  zoneId: string,
  rawBody: unknown
): Promise<
  ZoneServiceResult<{
    zone: AdminZoneSummary;
    remainingActiveZonesCount?: number;
    distinctActivePilotAreas?: string[];
  }>
> {
  const idCheck = zoneIdParamSchema.safeParse(zoneId);
  if (!idCheck.success) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_zone_id',
      error: 'Invalid service zone identifier.',
    };
  }

  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_payload',
      error: 'Request body must be a JSON object.',
    };
  }

  const actionField = (rawBody as Record<string, unknown>).action;

  // Fetch current authoritative zone state
  const existingRes = await store.getZoneById(idCheck.data);
  if (existingRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to load the target service zone.',
    };
  }
  const existing = existingRes.data;
  if (!existing) {
    return {
      ok: false,
      status: 404,
      code: 'zone_not_found',
      error: 'Service zone not found.',
    };
  }

  // 1. Deliberate Activation Path
  if (actionField === 'activate') {
    const parsed = activateZonePayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_payload',
        error:
          'Activation requires an explicit confirmation flag and accepts no extra zone mutation fields.',
      };
    }

    if (parsed.data.confirmActivation !== true) {
      return {
        ok: false,
        status: 400,
        code: 'activation_confirmation_required',
        error:
          'Explicit activation confirmation is required before making a service zone live for rider registration.',
      };
    }

    // Re-validate the saved boundary on the server before activation
    const savedBoundaryValidation = validateGeoJsonPolygon(
      existing.boundary_geojson
    );
    if (!savedBoundaryValidation.ok) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_saved_boundary',
        error: `Cannot activate zone without a valid saved boundary polygon: ${savedBoundaryValidation.error}`,
      };
    }

    // Multi-pilot area support (Batch 2B):
    // Multiple service zones may share a pilot_area_code, AND multiple distinct
    // pilot_area_code values may be independently active simultaneously.
    // Rider registration (Migration 0011 + /api/pilot-areas) already resolves single vs.
    // multiple active pilot areas cleanly.
    const activeZonesRes = await store.listActiveZones();
    if (activeZonesRes.error) {
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to inspect active service zones right now.',
      };
    }

    const computeDistinctActivePilotAreas = (includeExisting: boolean): string[] => {
      const codes = new Set<string>();
      for (const z of activeZonesRes.data ?? []) {
        codes.add(z.pilot_area_code);
      }
      if (includeExisting) {
        codes.add(existing.pilot_area_code);
      }
      return Array.from(codes).sort();
    };

    if (existing.is_active) {
      return {
        ok: true,
        status: 200,
        zone: toAdminZoneSummary(existing),
        distinctActivePilotAreas: computeDistinctActivePilotAreas(true),
      };
    }

    const updatedRes = await store.updateZone(existing.id, { is_active: true });
    if (updatedRes.error || !updatedRes.data) {
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to activate service zone right now.',
      };
    }

    const distinctActivePilotAreas = computeDistinctActivePilotAreas(true);

    await store.insertAuditLog({
      admin_user_id: adminProfileId,
      action: 'zone_activated',
      target_table: 'zones',
      target_id: existing.id,
      before_state: summarizeZoneForAudit(existing),
      after_state: {
        ...summarizeZoneForAudit(updatedRes.data),
        distinct_active_pilot_areas: distinctActivePilotAreas,
      },
      reason: parsed.data.reason ?? null,
    });

    return {
      ok: true,
      status: 200,
      zone: toAdminZoneSummary(updatedRes.data),
      distinctActivePilotAreas,
    };
  }

  // 2. Deliberate Deactivation Path
  if (actionField === 'deactivate') {
    const parsed = deactivateZonePayloadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_payload',
        error:
          'Deactivation requires an explicit confirmation flag and accepts no extra zone mutation fields.',
      };
    }

    if (parsed.data.confirmDeactivation !== true) {
      return {
        ok: false,
        status: 400,
        code: 'deactivation_confirmation_required',
        error: 'Explicit confirmation is required before deactivating a service zone.',
      };
    }

    const updatedRes = await store.updateZone(existing.id, { is_active: false });
    if (updatedRes.error || !updatedRes.data) {
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to deactivate service zone right now.',
      };
    }

    const activeZonesRes = await store.listActiveZones();
    const remainingActiveZonesCount = activeZonesRes.error
      ? undefined
      : (activeZonesRes.data ?? []).filter((z) => z.id !== existing.id).length;

    await store.insertAuditLog({
      admin_user_id: adminProfileId,
      action: 'zone_deactivated',
      target_table: 'zones',
      target_id: existing.id,
      before_state: summarizeZoneForAudit(existing),
      after_state: summarizeZoneForAudit(updatedRes.data),
      reason: parsed.data.reason ?? null,
    });

    return {
      ok: true,
      status: 200,
      zone: toAdminZoneSummary(updatedRes.data),
      remainingActiveZonesCount,
    };
  }

  // 3. Edit Details / Update Boundary Path
  const parsed = updateZoneDetailsPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isUnrecognized = firstIssue?.code === 'unrecognized_keys';
    return {
      ok: false,
      status: 400,
      code: isUnrecognized ? 'unrecognized_fields' : 'invalid_payload',
      error: isUnrecognized
        ? 'Unrecognized or protected fields are not permitted. Use dedicated activate/deactivate actions to change active status.'
        : firstIssue?.message || 'Invalid service zone update payload.',
    };
  }

  const data = parsed.data;
  const updatePayload: Partial<
    Pick<
      ZoneRecord,
      'pilot_area_code' | 'code' | 'name' | 'description' | 'boundary_geojson'
    >
  > = {};

  // Active zones cannot change code or pilot_area_code without deactivating first
  if (
    existing.is_active &&
    ((data.code !== undefined && data.code !== existing.code) ||
      (data.pilotAreaCode !== undefined &&
        data.pilotAreaCode !== existing.pilot_area_code))
  ) {
    return {
      ok: false,
      status: 409,
      code: 'active_zone_identity_locked',
      error:
        'An active zone cannot change its zone code or pilot area code. Deactivate the zone first.',
    };
  }

  if (data.code !== undefined && data.code !== existing.code) {
    const dup = await store.findZoneByCode(data.code);
    if (dup.error) {
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to verify zone code uniqueness right now.',
      };
    }
    if (dup.data && dup.data.id !== existing.id) {
      return {
        ok: false,
        status: 409,
        code: 'duplicate_zone_code',
        error: `Zone code "${data.code}" already exists.`,
      };
    }
    updatePayload.code = data.code;
  }

  if (
    data.pilotAreaCode !== undefined &&
    data.pilotAreaCode !== existing.pilot_area_code
  ) {
    updatePayload.pilot_area_code = data.pilotAreaCode;
  }

  if (data.name !== undefined) {
    updatePayload.name = data.name;
  }

  if (data.description !== undefined) {
    updatePayload.description =
      data.description && data.description.length > 0 ? data.description : null;
  }

  if (data.boundaryGeojson !== undefined) {
    if (data.boundaryGeojson === null) {
      if (existing.is_active) {
        return {
          ok: false,
          status: 409,
          code: 'active_zone_requires_boundary',
          error:
            'Cannot clear the boundary of an active zone. Deactivate the zone first.',
        };
      }
      updatePayload.boundary_geojson = null;
    } else {
      const boundaryResult = validateGeoJsonPolygon(data.boundaryGeojson);
      if (!boundaryResult.ok || !boundaryResult.polygon) {
        return {
          ok: false,
          status: 400,
          code: 'invalid_boundary_geojson',
          error: boundaryResult.error || 'Invalid GeoJSON Polygon boundary.',
        };
      }
      updatePayload.boundary_geojson = boundaryResult.polygon;
    }
  }

  const hasZoneFieldChanges = Object.keys(updatePayload).length > 0;
  const hasWardLinkChanges = data.wardIds !== undefined;

  if (!hasZoneFieldChanges && !hasWardLinkChanges) {
    return {
      ok: false,
      status: 400,
      code: 'no_changes',
      error: 'Provide at least one zone field, ward association, or boundary update.',
    };
  }

  let savedZoneRecord: ZoneRecord = existing;
  if (hasZoneFieldChanges) {
    const updatedRes = await store.updateZone(existing.id, updatePayload);
    if (updatedRes.error || !updatedRes.data) {
      if (
        updatedRes.error?.code === '23505' ||
        (updatedRes.error?.message ?? '').toLowerCase().includes('duplicate key')
      ) {
        return {
          ok: false,
          status: 409,
          code: 'duplicate_zone_code',
          error: 'That zone code is already in use.',
        };
      }
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to save service zone changes right now.',
      };
    }
    savedZoneRecord = updatedRes.data;
  }

  let updatedWardLinks: ZoneWardAssociation[] = [];
  if (hasWardLinkChanges && store.replaceZoneWardLinks) {
    const linkRes = await store.replaceZoneWardLinks({
      zoneId: existing.id,
      wardIds: data.wardIds ?? [],
      primaryWardId: data.primaryWardId ?? data.wardIds?.[0] ?? null,
      adminProfileId,
    });
    if (linkRes.error) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_ward_links',
        error: 'Unable to update reference ward associations for this service zone.',
      };
    }
    updatedWardLinks = linkRes.data ?? [];
  } else if (store.listZoneWardLinks) {
    const existingLinksRes = await store.listZoneWardLinks();
    if (!existingLinksRes.error && existingLinksRes.data) {
      updatedWardLinks = existingLinksRes.data
        .filter((item) => item.zoneId === existing.id)
        .map((item) => item.ward);
    }
  }

  const auditAction =
    !hasWardLinkChanges &&
    data.boundaryGeojson !== undefined &&
    Object.keys(updatePayload).length === 1
      ? 'zone_boundary_updated'
      : 'zone_updated';

  await store.insertAuditLog({
    admin_user_id: adminProfileId,
    action: auditAction,
    target_table: 'zones',
    target_id: existing.id,
    before_state: summarizeZoneForAudit(existing),
    after_state: {
      ...summarizeZoneForAudit(savedZoneRecord),
      ...(hasWardLinkChanges ? { ward_ids: data.wardIds ?? [] } : {}),
    },
    reason: data.reason ?? null,
  });

  return {
    ok: true,
    status: 200,
    zone: toAdminZoneSummary(savedZoneRecord, 0, updatedWardLinks),
  };
}
