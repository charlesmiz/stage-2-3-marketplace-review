/**
 * Deterministic geospatial utilities for ZOGBEM Stage 2 & Stage 3 operations.
 *
 * IMPORTANT:
 * - Distances are Haversine straight-line great-circle distances (NOT road routing).
 * - Service zone membership is evaluated exclusively against active public.zones
 *   boundary_geojson polygons (NEVER geo_wards reference polygons).
 */

const EARTH_RADIUS_KM = 6371.0088;
const BOUNDARY_EPSILON = 1e-10;

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface ActiveZoneBoundary {
  id: string;
  pilot_area_code: string;
  code: string;
  name: string;
  is_active: boolean;
  boundary_geojson: Record<string, unknown> | null;
}

export function isValidCoordinatePair(
  latitude: unknown,
  longitude: unknown
): boolean {
  return (
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

/**
 * Straight-line Haversine distance in kilometers between two WGS84 points.
 * Rounded only when displayed; returns raw km for matching comparisons.
 */
export function haversineDistanceKm(a: GeoPoint, b: GeoPoint): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);

  const h =
    sinDLat * sinDLat +
    Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  const clamped = Math.min(1, Math.max(0, h));
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(clamped));
}

export function haversineDistanceMeters(a: GeoPoint, b: GeoPoint): number {
  return haversineDistanceKm(a, b) * 1000;
}

export function roundApproxDistanceKm(km: number): number {
  if (!Number.isFinite(km) || km < 0) return 0;
  return Math.round(km * 10) / 10;
}

function isPointOnSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  const cross = (py - y1) * (x2 - x1) - (px - x1) * (y2 - y1);
  if (Math.abs(cross) > BOUNDARY_EPSILON) return false;
  const minX = Math.min(x1, x2) - BOUNDARY_EPSILON;
  const maxX = Math.max(x1, x2) + BOUNDARY_EPSILON;
  const minY = Math.min(y1, y2) - BOUNDARY_EPSILON;
  const maxY = Math.max(y1, y2) + BOUNDARY_EPSILON;
  return px >= minX && px <= maxX && py >= minY && py <= maxY;
}

/**
 * Deterministic ray-casting test for a GeoJSON LinearRing (`[lng, lat][]`).
 * Points lying directly on the polygon boundary count as inside.
 */
function isPointInRing(lng: number, lat: number, ring: unknown): boolean {
  if (!Array.isArray(ring) || ring.length < 3) return false;

  const coords: Array<[number, number]> = [];
  for (const pt of ring) {
    if (
      Array.isArray(pt) &&
      pt.length >= 2 &&
      typeof pt[0] === 'number' &&
      typeof pt[1] === 'number' &&
      Number.isFinite(pt[0]) &&
      Number.isFinite(pt[1])
    ) {
      coords.push([pt[0], pt[1]]);
    }
  }
  if (coords.length < 3) return false;

  let inside = false;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const [xi, yi] = coords[i];
    const [xj, yj] = coords[j];

    if (isPointOnSegment(lng, lat, xi, yi, xj, yj)) {
      return true;
    }

    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) {
      inside = !inside;
    }
  }
  return inside;
}

function isPointInPolygonRings(
  lng: number,
  lat: number,
  rings: unknown
): boolean {
  if (!Array.isArray(rings) || rings.length === 0) return false;
  if (!isPointInRing(lng, lat, rings[0])) return false;

  // Exclude points inside interior polygon holes
  for (let i = 1; i < rings.length; i++) {
    if (isPointInRing(lng, lat, rings[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Evaluates whether a (latitude, longitude) coordinate lies inside a GeoJSON
 * Polygon, MultiPolygon, Feature, or FeatureCollection geometry.
 */
export function isPointInGeoJsonPolygon(
  point: GeoPoint,
  geojson: Record<string, unknown> | null | undefined
): boolean {
  if (!geojson || !isValidCoordinatePair(point.latitude, point.longitude)) {
    return false;
  }

  const type = geojson.type;
  if (type === 'Feature' && geojson.geometry && typeof geojson.geometry === 'object') {
    return isPointInGeoJsonPolygon(
      point,
      geojson.geometry as Record<string, unknown>
    );
  }

  if (type === 'FeatureCollection' && Array.isArray(geojson.features)) {
    return geojson.features.some(
      (feature) =>
        feature &&
        typeof feature === 'object' &&
        isPointInGeoJsonPolygon(point, feature as Record<string, unknown>)
    );
  }

  if (type === 'Polygon') {
    return isPointInPolygonRings(
      point.longitude,
      point.latitude,
      geojson.coordinates
    );
  }

  if (type === 'MultiPolygon' && Array.isArray(geojson.coordinates)) {
    return geojson.coordinates.some((polygonRings) =>
      isPointInPolygonRings(point.longitude, point.latitude, polygonRings)
    );
  }

  return false;
}

/**
 * Resolves the authoritative active ZOGBEM service zone (`public.zones`)
 * containing a coordinate pair. Inactive zones or zones without boundaries are
 * never matched. Returns null when the coordinate is outside active service coverage.
 */
export function resolveActiveZoneForPoint<T extends ActiveZoneBoundary>(
  point: GeoPoint,
  zones: readonly T[],
  pilotAreaCode?: string | null
): T | null {
  if (!isValidCoordinatePair(point.latitude, point.longitude)) {
    return null;
  }

  const ordered = [...zones]
    .filter(
      (z) =>
        z.is_active &&
        z.boundary_geojson !== null &&
        (!pilotAreaCode || z.pilot_area_code === pilotAreaCode)
    )
    .sort((a, b) => a.code.localeCompare(b.code));

  for (const zone of ordered) {
    if (isPointInGeoJsonPolygon(point, zone.boundary_geojson)) {
      return zone;
    }
  }

  return null;
}

/**
 * Computes the simple centroid of a GeoJSON Polygon/MultiPolygon outer ring
 * for map centering when no GPS fix is available yet.
 */
export function computeGeoJsonCentroid(
  geojson: Record<string, unknown> | null | undefined
): GeoPoint | null {
  if (!geojson) return null;
  const type = geojson.type;
  if (type === 'Feature' && geojson.geometry && typeof geojson.geometry === 'object') {
    return computeGeoJsonCentroid(geojson.geometry as Record<string, unknown>);
  }

  let ring: unknown = null;
  if (type === 'Polygon' && Array.isArray(geojson.coordinates)) {
    ring = geojson.coordinates[0];
  } else if (
    type === 'MultiPolygon' &&
    Array.isArray(geojson.coordinates) &&
    Array.isArray(geojson.coordinates[0])
  ) {
    ring = geojson.coordinates[0][0];
  }

  if (!Array.isArray(ring) || ring.length === 0) return null;

  let sumLat = 0;
  let sumLng = 0;
  let count = 0;
  for (const pt of ring) {
    if (
      Array.isArray(pt) &&
      pt.length >= 2 &&
      typeof pt[0] === 'number' &&
      typeof pt[1] === 'number' &&
      Number.isFinite(pt[0]) &&
      Number.isFinite(pt[1])
    ) {
      sumLng += pt[0];
      sumLat += pt[1];
      count += 1;
    }
  }

  if (count === 0) return null;
  return {
    latitude: sumLat / count,
    longitude: sumLng / count,
  };
}
