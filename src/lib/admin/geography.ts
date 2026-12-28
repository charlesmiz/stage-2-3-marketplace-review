import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type {
  GeoDatasetRecord,
  GeoLgaRecord,
  GeoStateRecord,
  GeoWardRecord,
} from '@/types/database';
import {
  MAX_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  type GeoJsonPolygon,
  validateGeoJsonPolygon,
} from '@/lib/admin/zones';

/**
 * Authoritative GRID3 dataset defaults for Nigerian operational ward boundaries.
 * Operational reference boundaries ONLY — never legally certified cadastral boundaries,
 * and never automatically ZOGBEM service zones.
 */
export const GRID3_WARDS_V4_DATASET_DEFAULTS = {
  datasetKey: 'grid3-nga-operational-wards-v4.0',
  datasetName: 'GRID3 NGA - Operational Wards v4.0',
  datasetVersion: 'v4.0 (October 2026)',
  sourceName: 'GRID3 / CIESIN Columbia University',
  sourceUrl:
    'https://data.grid3.org/datasets/GRID3::grid3-nga-operational-wards-v4-0/about',
  attribution:
    'Center for International Earth Science Information Network (CIESIN), Columbia University (2026). GRID3 NGA - Operational Wards v4.0. DOI: 10.7916/3v3g-f998.',
  licenseOrDisclaimer:
    'Operational reference boundaries only; not legally certified cadastral boundaries.',
} as const;

export const MAX_GEO_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_GEO_IMPORT_FEATURES = 2000;
export const MAX_REFERENCE_RING_VERTICES = 4000;
export const MIN_CIRCLE_RADIUS_METERS = 100;
export const MAX_CIRCLE_RADIUS_METERS = 25_000;
export const DEFAULT_CIRCLE_STEPS = 32;

const COORD_EPSILON = 1e-9;
const MIN_POLYGON_AREA_DEG2 = 1e-10;
const EARTH_RADIUS_METERS = 6_371_008.8;

export type GeoJsonMultiPolygon = {
  type: 'MultiPolygon';
  coordinates: Array<Array<Array<[number, number]>>>;
};

export type ReferenceWardGeometry = GeoJsonPolygon | GeoJsonMultiPolygon;

export type BoundingBox = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]

export interface ReferenceGeometryValidationResult {
  ok: boolean;
  geometry?: ReferenceWardGeometry;
  bbox?: BoundingBox;
  polygonCount?: number;
  error?: string;
}

export interface WardPolygonExtractionResult {
  ok: boolean;
  polygon?: GeoJsonPolygon;
  wasMultiPolygon: boolean;
  wasSimplified: boolean;
  originalVertexCount: number;
  error?: string;
}

export interface CirclePolygonResult {
  ok: boolean;
  polygon?: GeoJsonPolygon;
  error?: string;
}

export interface ParsedStateImport {
  stateCode: string;
  name: string;
  sourceIdentifier: string | null;
}

export interface ParsedLgaImport {
  lgaCode: string;
  stateCode: string;
  name: string;
  sourceIdentifier: string | null;
}

export interface ParsedWardImport {
  featureIndex: number;
  wardCode: string;
  lgaCode: string;
  stateCode: string;
  name: string;
  inecWardCode: string | null;
  sourceIdentifier: string | null;
  boundaryGeojson: ReferenceWardGeometry;
  bbox: BoundingBox;
  sourceProperties: Record<string, unknown>;
}

export interface GeoImportValidationError {
  featureIndex: number | null;
  wardCode: string | null;
  message: string;
}

export interface GeoImportPreviewSummary {
  valid: boolean;
  totalFeatures: number;
  validFeatureCount: number;
  invalidFeatureCount: number;
  states: ParsedStateImport[];
  lgas: ParsedLgaImport[];
  wards: ParsedWardImport[];
  duplicateWardCodes: string[];
  errors: GeoImportValidationError[];
}

export interface AdminGeoDatasetSummary {
  id: string;
  datasetKey: string;
  datasetName: string;
  datasetVersion: string;
  sourceName: string;
  sourceUrl: string | null;
  attribution: string;
  licenseOrDisclaimer: string;
  lastImportedAt: string;
}

export interface AdminGeoStateSummary {
  id: string;
  countryCode: 'NG';
  stateCode: string;
  name: string;
  sourceDatasetId: string | null;
}

export interface AdminGeoLgaSummary {
  id: string;
  stateId: string;
  lgaCode: string;
  name: string;
  sourceDatasetId: string | null;
}

export interface AdminGeoWardSummary {
  id: string;
  lgaId: string;
  stateId: string | null;
  lgaName: string | null;
  stateName: string | null;
  wardCode: string;
  name: string;
  inecWardCode: string | null;
  boundaryGeojson: ReferenceWardGeometry;
  bbox: BoundingBox | null;
  sourceDatasetId: string | null;
  importedAt: string;
}

export interface AdminGeographyCatalogueResponse {
  migrationReady: boolean;
  datasets: AdminGeoDatasetSummary[];
  states: AdminGeoStateSummary[];
  lgas: AdminGeoLgaSummary[];
  wards: AdminGeoWardSummary[];
}

export interface GeoImportCommitCounts {
  datasetKey: string;
  statesCreated: number;
  statesUpdated: number;
  lgasCreated: number;
  lgasUpdated: number;
  wardsCreated: number;
  wardsUpdated: number;
  totalWardsProcessed: number;
}

export type GeographyServiceResult<T> =
  | ({ ok: true; status: number } & T)
  | { ok: false; status: number; code: string; error: string; preview?: GeoImportPreviewSummary };

const DATASET_KEY_REGEX = /^[a-z0-9][a-z0-9._-]{1,100}$/;

export const datasetMetadataSchema = z.object({
  datasetKey: z
    .string()
    .trim()
    .toLowerCase()
    .regex(
      DATASET_KEY_REGEX,
      'Dataset key must be 2–101 lowercase alphanumeric characters, dots, hyphens, or underscores.'
    )
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.datasetKey),
  datasetName: z
    .string()
    .trim()
    .min(2, 'Dataset name must be between 2 and 180 characters.')
    .max(180, 'Dataset name must be between 2 and 180 characters.')
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.datasetName),
  datasetVersion: z
    .string()
    .trim()
    .min(1, 'Dataset version is required.')
    .max(80, 'Dataset version must be 80 characters or fewer.')
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.datasetVersion),
  sourceName: z
    .string()
    .trim()
    .min(2, 'Source name must be between 2 and 180 characters.')
    .max(180, 'Source name must be between 2 and 180 characters.')
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.sourceName),
  sourceUrl: z
    .string()
    .trim()
    .url('Source URL must be a valid HTTP(S) URL.')
    .max(500)
    .nullable()
    .optional()
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.sourceUrl),
  attribution: z
    .string()
    .trim()
    .min(2, 'Attribution is required.')
    .max(500, 'Attribution must be 500 characters or fewer.')
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.attribution),
  licenseOrDisclaimer: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .default(GRID3_WARDS_V4_DATASET_DEFAULTS.licenseOrDisclaimer),
});

export const geographyImportRequestSchema = z
  .object({
    mode: z.enum(['preview', 'commit']),
    confirmImport: z.boolean().optional(),
    dataset: datasetMetadataSchema.optional(),
    geojson: z.unknown(),
  })
  .strict();

/**
 * Detects PostgreSQL/PostgREST errors indicating Migration 0012 has not yet been
 * applied to the connected Supabase database so Batch 2A continues working cleanly.
 */
export function isMissingGeoCatalogueError(
  error: { code?: string; message?: string } | null | undefined
): boolean {
  if (!error) return false;
  const code = (error.code ?? '').toUpperCase();
  const message = (error.message ?? '').toLowerCase();
  if (code === '42P01' || code === 'PGRST205') {
    return true;
  }
  return (
    message.includes('does not exist') ||
    message.includes('could not find the table') ||
    message.includes('schema cache')
  );
}

function pointsEqual(a: [number, number], b: [number, number]): boolean {
  return (
    Math.abs(a[0] - b[0]) <= COORD_EPSILON &&
    Math.abs(a[1] - b[1]) <= COORD_EPSILON
  );
}

function computeSignedArea(openRing: Array<[number, number]>): number {
  let sum = 0;
  for (let i = 0; i < openRing.length; i += 1) {
    const [x1, y1] = openRing[i];
    const [x2, y2] = openRing[(i + 1) % openRing.length];
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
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

  if (s1 !== s2 && s3 !== s4) return true;
  if (s1 === 0 && onSegment(p1, q1, p2)) return true;
  if (s2 === 0 && onSegment(p1, q2, p2)) return true;
  if (s3 === 0 && onSegment(q1, p1, q2)) return true;
  if (s4 === 0 && onSegment(q1, p2, q2)) return true;
  return false;
}

function validateLinearRing(
  rawRing: unknown,
  label: string
): { ok: true; closedRing: Array<[number, number]>; area: number; bbox: BoundingBox } | { ok: false; error: string } {
  if (!Array.isArray(rawRing)) {
    return { ok: false, error: `${label} must be an array of [longitude, latitude] coordinate pairs.` };
  }
  if (rawRing.length < MIN_POLYGON_VERTICES + 1) {
    return {
      ok: false,
      error: `${label} must contain at least 3 distinct vertices plus a closing coordinate.`,
    };
  }
  if (rawRing.length > MAX_REFERENCE_RING_VERTICES + 1) {
    return {
      ok: false,
      error: `${label} exceeds the ${MAX_REFERENCE_RING_VERTICES} vertex limit per ring.`,
    };
  }

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const rawPoints: Array<[number, number]> = [];

  for (let i = 0; i < rawRing.length; i += 1) {
    const pair = rawRing[i];
    if (!Array.isArray(pair) || pair.length < 2) {
      return { ok: false, error: `${label} coordinate ${i + 1} must be a [longitude, latitude] pair.` };
    }
    const lng = pair[0];
    const lat = pair[1];
    if (
      typeof lng !== 'number' ||
      typeof lat !== 'number' ||
      !Number.isFinite(lng) ||
      !Number.isFinite(lat)
    ) {
      return { ok: false, error: `${label} coordinate ${i + 1} must contain finite numeric values.` };
    }
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      return { ok: false, error: `${label} coordinate ${i + 1} is outside valid WGS84 bounds.` };
    }
    const rounded: [number, number] = [Number(lng.toFixed(6)), Number(lat.toFixed(6))];
    rawPoints.push(rounded);
    if (rounded[0] < minLng) minLng = rounded[0];
    if (rounded[1] < minLat) minLat = rounded[1];
    if (rounded[0] > maxLng) maxLng = rounded[0];
    if (rounded[1] > maxLat) maxLat = rounded[1];
  }

  if (!pointsEqual(rawPoints[0], rawPoints[rawPoints.length - 1])) {
    return {
      ok: false,
      error: `${label} must be closed (first and last coordinate must match).`,
    };
  }

  // Deduplicate strictly consecutive duplicate points that sometimes appear in shapefile exports
  const dedupOpen: Array<[number, number]> = [];
  for (let i = 0; i < rawPoints.length - 1; i += 1) {
    const pt = rawPoints[i];
    if (dedupOpen.length === 0 || !pointsEqual(dedupOpen[dedupOpen.length - 1], pt)) {
      dedupOpen.push(pt);
    }
  }
  if (dedupOpen.length > 1 && pointsEqual(dedupOpen[0], dedupOpen[dedupOpen.length - 1])) {
    dedupOpen.pop();
  }

  if (dedupOpen.length < MIN_POLYGON_VERTICES) {
    return {
      ok: false,
      error: `${label} must have at least 3 distinct vertices.`,
    };
  }

  const area = Math.abs(computeSignedArea(dedupOpen));
  if (area <= MIN_POLYGON_AREA_DEG2) {
    return {
      ok: false,
      error: `${label} has zero enclosed area.`,
    };
  }

  // Self-intersection guard for rings up to 600 vertices (keeps O(n^2) instantaneous during 2000-feature imports)
  if (dedupOpen.length <= 600) {
    const n = dedupOpen.length;
    for (let i = 0; i < n; i += 1) {
      const a1 = dedupOpen[i];
      const a2 = dedupOpen[(i + 1) % n];
      for (let j = i + 1; j < n; j += 1) {
        if (j === i + 1 || (i === 0 && j === n - 1)) continue;
        const b1 = dedupOpen[j];
        const b2 = dedupOpen[(j + 1) % n];
        if (segmentsIntersect(a1, a2, b1, b2)) {
          return {
            ok: false,
            error: `${label} boundary edges self-intersect.`,
          };
        }
      }
    }
  }

  const closedRing: Array<[number, number]> = [
    ...dedupOpen,
    [dedupOpen[0][0], dedupOpen[0][1]],
  ];

  return {
    ok: true,
    closedRing,
    area,
    bbox: [minLng, minLat, maxLng, maxLat],
  };
}

function mergeBboxes(a: BoundingBox | null, b: BoundingBox): BoundingBox {
  if (!a) return [...b] as BoundingBox;
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.max(a[2], b[2]),
    Math.max(a[3], b[3]),
  ];
}

/**
 * Validates reference ward GeoJSON geometry (supports Polygon and MultiPolygon).
 * Never mutates operational `public.zones`.
 */
export function validateReferenceWardGeometry(
  raw: unknown
): ReferenceGeometryValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Ward geometry must be a GeoJSON Polygon or MultiPolygon object.' };
  }
  const record = raw as Record<string, unknown>;
  const type = record.type;

  if (type === 'Polygon') {
    if (!Array.isArray(record.coordinates) || record.coordinates.length === 0) {
      return { ok: false, error: 'Polygon coordinates must contain at least an exterior ring.' };
    }
    const exterior = validateLinearRing(record.coordinates[0], 'Polygon exterior ring');
    if (!exterior.ok) {
      return { ok: false, error: exterior.error };
    }
    return {
      ok: true,
      geometry: {
        type: 'Polygon',
        coordinates: [exterior.closedRing],
      },
      bbox: exterior.bbox,
      polygonCount: 1,
    };
  }

  if (type === 'MultiPolygon') {
    if (!Array.isArray(record.coordinates) || record.coordinates.length === 0) {
      return { ok: false, error: 'MultiPolygon coordinates must contain at least one polygon.' };
    }
    if (record.coordinates.length > 64) {
      return { ok: false, error: 'MultiPolygon exceeds the maximum of 64 component polygons.' };
    }
    const validatedPolygons: Array<Array<Array<[number, number]>>> = [];
    let combinedBbox: BoundingBox | null = null;
    for (let i = 0; i < record.coordinates.length; i += 1) {
      const poly = record.coordinates[i];
      if (!Array.isArray(poly) || poly.length === 0) {
        return { ok: false, error: `MultiPolygon part ${i + 1} must contain an exterior ring.` };
      }
      const exterior = validateLinearRing(poly[0], `MultiPolygon part ${i + 1}`);
      if (!exterior.ok) {
        return { ok: false, error: exterior.error };
      }
      validatedPolygons.push([exterior.closedRing]);
      combinedBbox = mergeBboxes(combinedBbox, exterior.bbox);
    }
    return {
      ok: true,
      geometry: {
        type: 'MultiPolygon',
        coordinates: validatedPolygons,
      },
      bbox: combinedBbox ?? [0, 0, 0, 0],
      polygonCount: validatedPolygons.length,
    };
  }

  return {
    ok: false,
    error: `Unsupported ward geometry type "${String(type)}". Only GeoJSON Polygon and MultiPolygon are supported.`,
  };
}

function perpendicularDistance(
  point: [number, number],
  lineStart: [number, number],
  lineEnd: [number, number]
): number {
  const dx = lineEnd[0] - lineStart[0];
  const dy = lineEnd[1] - lineStart[1];
  if (Math.abs(dx) <= COORD_EPSILON && Math.abs(dy) <= COORD_EPSILON) {
    return Math.hypot(point[0] - lineStart[0], point[1] - lineStart[1]);
  }
  const num = Math.abs(
    dy * point[0] - dx * point[1] + lineEnd[0] * lineStart[1] - lineEnd[1] * lineStart[0]
  );
  return num / Math.hypot(dx, dy);
}

function douglasPeucker(
  points: Array<[number, number]>,
  epsilon: number
): Array<[number, number]> {
  if (points.length <= 2) return points;
  let maxDist = 0;
  let index = 0;
  const end = points.length - 1;
  for (let i = 1; i < end; i += 1) {
    const d = perpendicularDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = douglasPeucker(points.slice(0, index + 1), epsilon);
    const right = douglasPeucker(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[end]];
}

function simplifyRingToVertexBudget(
  closedRing: Array<[number, number]>,
  maxVertices: number
): Array<[number, number]> {
  const open = closedRing.slice(0, -1);
  if (open.length <= maxVertices) {
    return closedRing;
  }

  // Incrementally increase tolerance until vertex budget is met and polygon stays valid
  let tolerance = 0.00005;
  let candidate = open;
  for (let attempt = 0; attempt < 25 && candidate.length > maxVertices; attempt += 1) {
    const simplified = douglasPeucker([...open, open[0]], tolerance);
    const nextOpen = simplified.slice(0, -1);
    if (nextOpen.length >= MIN_POLYGON_VERTICES) {
      candidate = nextOpen;
    }
    tolerance *= 1.5;
  }

  // Fallback uniform stride if still above budget
  if (candidate.length > maxVertices) {
    const step = candidate.length / maxVertices;
    const sampled: Array<[number, number]> = [];
    for (let i = 0; i < maxVertices; i += 1) {
      sampled.push(candidate[Math.floor(i * step)]);
    }
    candidate = sampled;
  }

  return [...candidate, [candidate[0][0], candidate[0][1]]];
}

/**
 * Extracts a single editable GeoJSON Polygon suitable for a ZOGBEM service-zone draft
 * from an imported reference ward geometry (selecting the largest exterior ring when
 * the ward is a MultiPolygon and simplifying gently if vertex count exceeds the manual editor cap).
 */
export function extractPrimaryPolygonFromWardGeometry(
  geometry: ReferenceWardGeometry
): WardPolygonExtractionResult {
  const validation = validateReferenceWardGeometry(geometry);
  if (!validation.ok || !validation.geometry) {
    return {
      ok: false,
      wasMultiPolygon: false,
      wasSimplified: false,
      originalVertexCount: 0,
      error: validation.error ?? 'Invalid ward geometry.',
    };
  }

  let primaryRing: Array<[number, number]>;
  let wasMultiPolygon = false;

  if (validation.geometry.type === 'Polygon') {
    primaryRing = validation.geometry.coordinates[0];
  } else {
    wasMultiPolygon = validation.geometry.coordinates.length > 1;
    let bestRing = validation.geometry.coordinates[0][0];
    let bestArea = -1;
    for (const part of validation.geometry.coordinates) {
      const ring = part[0];
      const area = Math.abs(computeSignedArea(ring.slice(0, -1)));
      if (area > bestArea) {
        bestArea = area;
        bestRing = ring;
      }
    }
    primaryRing = bestRing;
  }

  const originalVertexCount = Math.max(0, primaryRing.length - 1);
  let wasSimplified = false;
  let workingRing = primaryRing;

  if (originalVertexCount > MAX_POLYGON_VERTICES) {
    workingRing = simplifyRingToVertexBudget(primaryRing, Math.min(120, MAX_POLYGON_VERTICES));
    wasSimplified = true;
  }

  const strictCheck = validateGeoJsonPolygon({
    type: 'Polygon',
    coordinates: [workingRing],
  });

  if (!strictCheck.ok || !strictCheck.polygon) {
    return {
      ok: false,
      wasMultiPolygon,
      wasSimplified,
      originalVertexCount,
      error:
        strictCheck.error ??
        'Unable to convert this ward boundary into a simple service-zone polygon.',
    };
  }

  return {
    ok: true,
    polygon: strictCheck.polygon,
    wasMultiPolygon,
    wasSimplified,
    originalVertexCount,
  };
}

/**
 * Converts a ReferenceWardGeometry (Polygon or MultiPolygon in [lng, lat])
 * into Leaflet [lat, lng] polygon rings for map display.
 */
export function referenceWardGeometryToLeafletPolygons(
  geometry: ReferenceWardGeometry | Record<string, unknown> | null | undefined
): Array<Array<[number, number]>> {
  const validation = validateReferenceWardGeometry(geometry);
  if (!validation.ok || !validation.geometry) {
    return [];
  }
  if (validation.geometry.type === 'Polygon') {
    return [
      validation.geometry.coordinates[0]
        .slice(0, -1)
        .map(([lng, lat]) => [lat, lng] as [number, number]),
    ];
  }
  return validation.geometry.coordinates.map((part) =>
    part[0].slice(0, -1).map(([lng, lat]) => [lat, lng] as [number, number])
  );
}

/**
 * Computes the center of a bounding box as [lat, lng] for Leaflet map framing.
 */
export function bboxToLeafletCenter(bbox: BoundingBox | null): [number, number] | null {
  if (!bbox) return null;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  if (
    !Number.isFinite(minLng) ||
    !Number.isFinite(minLat) ||
    !Number.isFinite(maxLng) ||
    !Number.isFinite(maxLat)
  ) {
    return null;
  }
  return [
    Number(((minLat + maxLat) / 2).toFixed(6)),
    Number(((minLng + maxLng) / 2).toFixed(6)),
  ];
}

/**
 * Option C — Centre & Radius helper:
 * Generates a valid, closed, non-self-intersecting GeoJSON Polygon approximating
 * a circle on WGS84 around (centerLat, centerLng) with radiusMeters.
 * Administrators can then refine vertices on the map before saving/activating.
 */
export function createCirclePolygonFromCenterAndRadius(params: {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  steps?: number;
}): CirclePolygonResult {
  const { centerLat, centerLng, radiusMeters } = params;
  const steps = Math.max(12, Math.min(64, Math.floor(params.steps ?? DEFAULT_CIRCLE_STEPS)));

  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng)) {
    return { ok: false, error: 'Center latitude and longitude must be finite numbers.' };
  }
  if (centerLat < -85 || centerLat > 85 || centerLng < -180 || centerLng > 180) {
    return { ok: false, error: 'Center coordinates are outside valid map bounds.' };
  }
  if (!Number.isFinite(radiusMeters)) {
    return { ok: false, error: 'Radius must be a valid number in metres.' };
  }
  if (radiusMeters < MIN_CIRCLE_RADIUS_METERS || radiusMeters > MAX_CIRCLE_RADIUS_METERS) {
    return {
      ok: false,
      error: `Radius must be between ${MIN_CIRCLE_RADIUS_METERS} m and ${MAX_CIRCLE_RADIUS_METERS.toLocaleString()} m.`,
    };
  }

  const latRad = (centerLat * Math.PI) / 180;
  const lngRad = (centerLng * Math.PI) / 180;
  const angularDistance = radiusMeters / EARTH_RADIUS_METERS;

  const ring: Array<[number, number]> = [];
  for (let i = 0; i < steps; i += 1) {
    const bearing = (2 * Math.PI * i) / steps;
    const destLatRad = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing)
    );
    const destLngRad =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(destLatRad)
      );

    let destLng = (destLngRad * 180) / Math.PI;
    if (destLng > 180) destLng -= 360;
    if (destLng < -180) destLng += 360;
    const destLat = (destLatRad * 180) / Math.PI;

    ring.push([Number(destLng.toFixed(6)), Number(destLat.toFixed(6))]);
  }
  ring.push([ring[0][0], ring[0][1]]);

  const validated = validateGeoJsonPolygon({
    type: 'Polygon',
    coordinates: [ring],
  });
  if (!validated.ok || !validated.polygon) {
    return {
      ok: false,
      error: validated.error ?? 'Generated circle polygon failed boundary validation.',
    };
  }

  return { ok: true, polygon: validated.polygon };
}

function readCaseInsensitiveString(
  props: Record<string, unknown>,
  candidates: readonly string[]
): string | null {
  const lowerMap = new Map<string, unknown>();
  for (const [key, value] of Object.entries(props)) {
    lowerMap.set(key.toLowerCase(), value);
  }
  for (const candidate of candidates) {
    const raw = lowerMap.get(candidate.toLowerCase());
    if (typeof raw === 'string' && raw.trim().length > 0) {
      return raw.trim();
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return String(raw);
    }
  }
  return null;
}

function sanitizeSourceProperties(
  props: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let count = 0;
  for (const [k, v] of Object.entries(props)) {
    if (count >= 40) break;
    if (
      typeof v === 'string' ||
      typeof v === 'number' ||
      typeof v === 'boolean' ||
      v === null
    ) {
      out[k.slice(0, 64)] = typeof v === 'string' ? v.slice(0, 240) : v;
      count += 1;
    }
  }
  return out;
}

/**
 * Parses and validates a GeoJSON FeatureCollection matching GRID3 NGA Operational Wards
 * v4.0 (or compatible Nigerian administrative ward GeoJSON) without writing to the database.
 */
export function parseAndValidateWardFeatureCollection(
  rawJson: unknown
): GeoImportPreviewSummary {
  const errors: GeoImportValidationError[] = [];
  const statesByCode = new Map<string, ParsedStateImport>();
  const lgasByCode = new Map<string, ParsedLgaImport>();
  const wards: ParsedWardImport[] = [];
  const seenWardCodes = new Set<string>();
  const duplicateWardCodesSet = new Set<string>();

  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return {
      valid: false,
      totalFeatures: 0,
      validFeatureCount: 0,
      invalidFeatureCount: 0,
      states: [],
      lgas: [],
      wards: [],
      duplicateWardCodes: [],
      errors: [
        {
          featureIndex: null,
          wardCode: null,
          message: 'Uploaded file must be a GeoJSON FeatureCollection object.',
        },
      ],
    };
  }

  const fc = rawJson as Record<string, unknown>;
  if (fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) {
    return {
      valid: false,
      totalFeatures: 0,
      validFeatureCount: 0,
      invalidFeatureCount: 0,
      states: [],
      lgas: [],
      wards: [],
      duplicateWardCodes: [],
      errors: [
        {
          featureIndex: null,
          wardCode: null,
          message:
            'GeoJSON root must have "type": "FeatureCollection" and a "features" array.',
        },
      ],
    };
  }

  const features = fc.features;
  if (features.length === 0) {
    return {
      valid: false,
      totalFeatures: 0,
      validFeatureCount: 0,
      invalidFeatureCount: 0,
      states: [],
      lgas: [],
      wards: [],
      duplicateWardCodes: [],
      errors: [
        {
          featureIndex: null,
          wardCode: null,
          message: 'GeoJSON FeatureCollection contains zero features.',
        },
      ],
    };
  }

  if (features.length > MAX_GEO_IMPORT_FEATURES) {
    return {
      valid: false,
      totalFeatures: features.length,
      validFeatureCount: 0,
      invalidFeatureCount: features.length,
      states: [],
      lgas: [],
      wards: [],
      duplicateWardCodes: [],
      errors: [
        {
          featureIndex: null,
          wardCode: null,
          message: `FeatureCollection has ${features.length} features, exceeding the single-import limit of ${MAX_GEO_IMPORT_FEATURES}. Filter by state before importing.`,
        },
      ],
    };
  }

  for (let i = 0; i < features.length; i += 1) {
    const rawFeature = features[i];
    if (!rawFeature || typeof rawFeature !== 'object' || Array.isArray(rawFeature)) {
      errors.push({
        featureIndex: i,
        wardCode: null,
        message: `Feature #${i + 1} is not a valid GeoJSON Feature object.`,
      });
      continue;
    }

    const feature = rawFeature as Record<string, unknown>;
    if (feature.type !== 'Feature') {
      errors.push({
        featureIndex: i,
        wardCode: null,
        message: `Feature #${i + 1} must have "type": "Feature".`,
      });
      continue;
    }

    const props =
      feature.properties &&
      typeof feature.properties === 'object' &&
      !Array.isArray(feature.properties)
        ? (feature.properties as Record<string, unknown>)
        : null;

    if (!props) {
      errors.push({
        featureIndex: i,
        wardCode: null,
        message: `Feature #${i + 1} is missing its properties object.`,
      });
      continue;
    }

    const stateCode = readCaseInsensitiveString(props, [
      'statecode',
      'state_code',
      'stat_code',
      'adm1_pcode',
    ]);
    const stateName = readCaseInsensitiveString(props, [
      'statename',
      'state_name',
      'state',
      'adm1_en',
    ]);
    const lgaCode = readCaseInsensitiveString(props, [
      'lgacode',
      'lga_code',
      'adm2_pcode',
    ]);
    const lgaName = readCaseInsensitiveString(props, [
      'lganame',
      'lga_name',
      'lga',
      'adm2_en',
    ]);
    const wardCode = readCaseInsensitiveString(props, [
      'wardcode',
      'ward_code',
      'adm3_pcode',
    ]);
    const wardName = readCaseInsensitiveString(props, [
      'wardname',
      'ward_name',
      'ward',
      'adm3_en',
    ]);
    const inecWardCode = readCaseInsensitiveString(props, [
      'inec_ward_code',
      'inec_code',
      'ineccode',
    ]);
    const sourceIdentifier = readCaseInsensitiveString(props, [
      'globalid',
      'objectid',
      'fid',
      'id',
    ]);

    if (!stateCode || !stateName || !lgaCode || !lgaName || !wardCode || !wardName) {
      const missing: string[] = [];
      if (!stateCode) missing.push('statecode');
      if (!stateName) missing.push('statename');
      if (!lgaCode) missing.push('lgacode');
      if (!lgaName) missing.push('lganame');
      if (!wardCode) missing.push('wardcode');
      if (!wardName) missing.push('wardname');
      errors.push({
        featureIndex: i,
        wardCode,
        message: `Feature #${i + 1} is missing required attributes: ${missing.join(', ')}.`,
      });
      continue;
    }

    const normalizedStateCode = stateCode.toUpperCase();
    const normalizedLgaCode = lgaCode.toUpperCase();
    const normalizedWardCode = wardCode.toUpperCase();

    if (seenWardCodes.has(normalizedWardCode)) {
      duplicateWardCodesSet.add(normalizedWardCode);
      errors.push({
        featureIndex: i,
        wardCode: normalizedWardCode,
        message: `Duplicate ward code "${normalizedWardCode}" found in feature #${i + 1}.`,
      });
      continue;
    }

    const geometryValidation = validateReferenceWardGeometry(feature.geometry);
    if (!geometryValidation.ok || !geometryValidation.geometry || !geometryValidation.bbox) {
      errors.push({
        featureIndex: i,
        wardCode: normalizedWardCode,
        message: `Feature #${i + 1} (${wardName} / ${normalizedWardCode}) has invalid geometry: ${geometryValidation.error}`,
      });
      continue;
    }

    seenWardCodes.add(normalizedWardCode);

    if (!statesByCode.has(normalizedStateCode)) {
      statesByCode.set(normalizedStateCode, {
        stateCode: normalizedStateCode,
        name: stateName,
        sourceIdentifier: normalizedStateCode,
      });
    }

    if (!lgasByCode.has(normalizedLgaCode)) {
      lgasByCode.set(normalizedLgaCode, {
        lgaCode: normalizedLgaCode,
        stateCode: normalizedStateCode,
        name: lgaName,
        sourceIdentifier: normalizedLgaCode,
      });
    }

    wards.push({
      featureIndex: i,
      wardCode: normalizedWardCode,
      lgaCode: normalizedLgaCode,
      stateCode: normalizedStateCode,
      name: wardName,
      inecWardCode,
      sourceIdentifier,
      boundaryGeojson: geometryValidation.geometry,
      bbox: geometryValidation.bbox,
      sourceProperties: sanitizeSourceProperties(props),
    });
  }

  const duplicateWardCodes = Array.from(duplicateWardCodesSet);
  const invalidFeatureCount = features.length - wards.length;

  return {
    valid: errors.length === 0 && wards.length > 0,
    totalFeatures: features.length,
    validFeatureCount: wards.length,
    invalidFeatureCount,
    states: Array.from(statesByCode.values()).sort((a, b) => a.name.localeCompare(b.name)),
    lgas: Array.from(lgasByCode.values()).sort((a, b) => a.name.localeCompare(b.name)),
    wards: wards.sort((a, b) => a.name.localeCompare(b.name)),
    duplicateWardCodes,
    errors,
  };
}

export interface AdminGeographyStoreLike {
  listDatasets: () => Promise<{
    data: GeoDatasetRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listStates: () => Promise<{
    data: GeoStateRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listLgas: (stateId?: string) => Promise<{
    data: GeoLgaRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listWards: (filters?: { lgaId?: string; search?: string }) => Promise<{
    data: GeoWardRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  upsertDataset: (payload: {
    dataset_key: string;
    dataset_name: string;
    dataset_version: string;
    source_name: string;
    source_url: string | null;
    attribution: string;
    license_or_disclaimer: string;
    last_imported_by_admin_id: string;
    last_imported_at: string;
  }) => Promise<{
    data: GeoDatasetRecord | null;
    error: { message?: string; code?: string } | null;
  }>;
  listStateCodes: () => Promise<{
    data: Array<{ id: string; state_code: string }> | null;
    error: { message?: string; code?: string } | null;
  }>;
  upsertStates: (
    rows: Array<{
      country_code: 'NG';
      state_code: string;
      name: string;
      source_dataset_id: string;
      source_identifier: string | null;
    }>
  ) => Promise<{
    data: GeoStateRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listLgaCodes: () => Promise<{
    data: Array<{ id: string; lga_code: string }> | null;
    error: { message?: string; code?: string } | null;
  }>;
  upsertLgas: (
    rows: Array<{
      state_id: string;
      lga_code: string;
      name: string;
      source_dataset_id: string;
      source_identifier: string | null;
    }>
  ) => Promise<{
    data: GeoLgaRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listWardCodes: () => Promise<{
    data: Array<{ id: string; ward_code: string }> | null;
    error: { message?: string; code?: string } | null;
  }>;
  upsertWards: (
    rows: Array<{
      lga_id: string;
      ward_code: string;
      name: string;
      inec_ward_code: string | null;
      boundary_geojson: ReferenceWardGeometry;
      bbox_min_lng: number;
      bbox_min_lat: number;
      bbox_max_lng: number;
      bbox_max_lat: number;
      source_dataset_id: string;
      source_identifier: string | null;
      source_properties: Record<string, unknown>;
      imported_by_admin_id: string;
      imported_at: string;
    }>
  ) => Promise<{
    data: GeoWardRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  insertAuditLog: (entry: {
    admin_user_id: string;
    action: string;
    target_table: 'geo_datasets';
    target_id: string;
    before_state: Record<string, unknown> | null;
    after_state: Record<string, unknown> | null;
    reason: string | null;
  }) => Promise<{ error: { message?: string } | null }>;
}

/**
 * Wraps the authenticated administrator's ordinary session-bound Supabase client
 * (NEVER service_role) so Migration 0012 RLS policies are enforced directly.
 */
export function createAdminGeographyStore(
  supabase: SupabaseClient
): AdminGeographyStoreLike {
  return {
    async listDatasets() {
      const { data, error } = await supabase
        .from('geo_datasets')
        .select('*')
        .order('last_imported_at', { ascending: false });
      return { data: (data as GeoDatasetRecord[] | null) ?? null, error };
    },
    async listStates() {
      const { data, error } = await supabase
        .from('geo_states')
        .select('*')
        .order('name', { ascending: true });
      return { data: (data as GeoStateRecord[] | null) ?? null, error };
    },
    async listLgas(stateId?: string) {
      let query = supabase.from('geo_lgas').select('*').order('name', { ascending: true });
      if (stateId) {
        query = query.eq('state_id', stateId);
      }
      const { data, error } = await query;
      return { data: (data as GeoLgaRecord[] | null) ?? null, error };
    },
    async listWards(filters?: { lgaId?: string; search?: string }) {
      let query = supabase.from('geo_wards').select('*').order('name', { ascending: true });
      if (filters?.lgaId) {
        query = query.eq('lga_id', filters.lgaId);
      }
      const { data, error } = await query;
      let rows = (data as GeoWardRecord[] | null) ?? null;
      if (rows && filters?.search && filters.search.trim().length > 0) {
        const needle = filters.search.trim().toLowerCase();
        rows = rows.filter(
          (w) =>
            w.name.toLowerCase().includes(needle) ||
            w.ward_code.toLowerCase().includes(needle) ||
            (w.inec_ward_code ?? '').toLowerCase().includes(needle)
        );
      }
      return { data: rows, error };
    },
    async upsertDataset(payload) {
      const { data, error } = await supabase
        .from('geo_datasets')
        .upsert(payload, { onConflict: 'dataset_key' })
        .select('*')
        .single<GeoDatasetRecord>();
      return { data: data ?? null, error };
    },
    async listStateCodes() {
      const { data, error } = await supabase
        .from('geo_states')
        .select('id, state_code');
      return {
        data: (data as Array<{ id: string; state_code: string }> | null) ?? null,
        error,
      };
    },
    async upsertStates(rows) {
      const { data, error } = await supabase
        .from('geo_states')
        .upsert(rows, { onConflict: 'state_code' })
        .select('*');
      return { data: (data as GeoStateRecord[] | null) ?? null, error };
    },
    async listLgaCodes() {
      const { data, error } = await supabase
        .from('geo_lgas')
        .select('id, lga_code');
      return {
        data: (data as Array<{ id: string; lga_code: string }> | null) ?? null,
        error,
      };
    },
    async upsertLgas(rows) {
      const { data, error } = await supabase
        .from('geo_lgas')
        .upsert(rows, { onConflict: 'lga_code' })
        .select('*');
      return { data: (data as GeoLgaRecord[] | null) ?? null, error };
    },
    async listWardCodes() {
      const { data, error } = await supabase
        .from('geo_wards')
        .select('id, ward_code');
      return {
        data: (data as Array<{ id: string; ward_code: string }> | null) ?? null,
        error,
      };
    },
    async upsertWards(rows) {
      const { data, error } = await supabase
        .from('geo_wards')
        .upsert(rows, { onConflict: 'ward_code' })
        .select('*');
      return { data: (data as GeoWardRecord[] | null) ?? null, error };
    },
    async insertAuditLog(entry) {
      const { error } = await supabase.from('admin_audit_logs').insert(entry);
      return { error };
    },
  };
}

export async function listGeographyCatalogueWithStore(
  store: AdminGeographyStoreLike,
  filters?: { stateId?: string; lgaId?: string; search?: string }
): Promise<GeographyServiceResult<AdminGeographyCatalogueResponse>> {
  const [datasetsRes, statesRes, lgasRes, wardsRes] = await Promise.all([
    store.listDatasets(),
    store.listStates(),
    store.listLgas(filters?.stateId),
    store.listWards({ lgaId: filters?.lgaId, search: filters?.search }),
  ]);

  const firstError =
    datasetsRes.error ?? statesRes.error ?? lgasRes.error ?? wardsRes.error;
  if (firstError) {
    if (isMissingGeoCatalogueError(firstError)) {
      return {
        ok: true,
        status: 200,
        migrationReady: false,
        datasets: [],
        states: [],
        lgas: [],
        wards: [],
      };
    }
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to load the geographical reference catalogue right now.',
    };
  }

  const stateMap = new Map<string, GeoStateRecord>();
  for (const s of statesRes.data ?? []) {
    stateMap.set(s.id, s);
  }
  const lgaMap = new Map<string, GeoLgaRecord>();
  for (const l of lgasRes.data ?? []) {
    lgaMap.set(l.id, l);
  }

  const datasets: AdminGeoDatasetSummary[] = (datasetsRes.data ?? []).map((d) => ({
    id: d.id,
    datasetKey: d.dataset_key,
    datasetName: d.dataset_name,
    datasetVersion: d.dataset_version,
    sourceName: d.source_name,
    sourceUrl: d.source_url,
    attribution: d.attribution,
    licenseOrDisclaimer: d.license_or_disclaimer,
    lastImportedAt: d.last_imported_at,
  }));

  const states: AdminGeoStateSummary[] = (statesRes.data ?? []).map((s) => ({
    id: s.id,
    countryCode: s.country_code,
    stateCode: s.state_code,
    name: s.name,
    sourceDatasetId: s.source_dataset_id,
  }));

  const lgas: AdminGeoLgaSummary[] = (lgasRes.data ?? []).map((l) => ({
    id: l.id,
    stateId: l.state_id,
    lgaCode: l.lga_code,
    name: l.name,
    sourceDatasetId: l.source_dataset_id,
  }));

  const wards: AdminGeoWardSummary[] = [];
  for (const w of wardsRes.data ?? []) {
    const lga = lgaMap.get(w.lga_id);
    // When filtered by stateId without lgaId, restrict wards to LGAs inside that state
    if (filters?.stateId && !lga) {
      continue;
    }
    const state = lga ? stateMap.get(lga.state_id) : undefined;
    const geomCheck = validateReferenceWardGeometry(w.boundary_geojson);
    if (!geomCheck.ok || !geomCheck.geometry) {
      continue;
    }
    const bbox: BoundingBox | null =
      typeof w.bbox_min_lng === 'number' &&
      typeof w.bbox_min_lat === 'number' &&
      typeof w.bbox_max_lng === 'number' &&
      typeof w.bbox_max_lat === 'number'
        ? [w.bbox_min_lng, w.bbox_min_lat, w.bbox_max_lng, w.bbox_max_lat]
        : geomCheck.bbox ?? null;

    wards.push({
      id: w.id,
      lgaId: w.lga_id,
      stateId: lga?.state_id ?? null,
      lgaName: lga?.name ?? null,
      stateName: state?.name ?? null,
      wardCode: w.ward_code,
      name: w.name,
      inecWardCode: w.inec_ward_code,
      boundaryGeojson: geomCheck.geometry,
      bbox,
      sourceDatasetId: w.source_dataset_id,
      importedAt: w.imported_at,
    });
  }

  return {
    ok: true,
    status: 200,
    migrationReady: true,
    datasets,
    states,
    lgas,
    wards,
  };
}

/**
 * Handles both Preview (zero DB writes) and Commit (idempotent upsert by stable codes,
 * never touching public.zones, with full admin audit logging) for geographical imports.
 */
export async function importGeographyCatalogueWithStore(
  store: AdminGeographyStoreLike,
  adminProfileId: string,
  rawPayload: unknown
): Promise<
  GeographyServiceResult<{
    mode: 'preview' | 'commit';
    preview: GeoImportPreviewSummary;
    commitResult?: GeoImportCommitCounts;
  }>
> {
  const parsedRequest = geographyImportRequestSchema.safeParse(rawPayload);
  if (!parsedRequest.success) {
    const firstIssue = parsedRequest.error.issues[0];
    return {
      ok: false,
      status: 400,
      code: 'invalid_payload',
      error: firstIssue?.message || 'Invalid geographical import request payload.',
    };
  }

  const datasetMeta = datasetMetadataSchema.parse(parsedRequest.data.dataset ?? {});
  const preview = parseAndValidateWardFeatureCollection(parsedRequest.data.geojson);

  // Preview mode performs zero database writes
  if (parsedRequest.data.mode === 'preview') {
    return {
      ok: true,
      status: 200,
      mode: 'preview',
      preview,
    };
  }

  // Commit mode requires explicit confirmation and zero validation errors
  if (parsedRequest.data.confirmImport !== true) {
    return {
      ok: false,
      status: 400,
      code: 'import_confirmation_required',
      error: 'Review the import preview and explicitly confirm before committing reference geography.',
      preview,
    };
  }

  if (!preview.valid) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_geojson_dataset',
      error:
        preview.errors[0]?.message ||
        'The uploaded GeoJSON dataset contains validation errors and cannot be imported.',
      preview,
    };
  }

  const nowIso = new Date().toISOString();

  // 1. Upsert dataset provenance record
  const datasetRes = await store.upsertDataset({
    dataset_key: datasetMeta.datasetKey,
    dataset_name: datasetMeta.datasetName,
    dataset_version: datasetMeta.datasetVersion,
    source_name: datasetMeta.sourceName,
    source_url: datasetMeta.sourceUrl ?? null,
    attribution: datasetMeta.attribution,
    license_or_disclaimer: datasetMeta.licenseOrDisclaimer,
    last_imported_by_admin_id: adminProfileId,
    last_imported_at: nowIso,
  });

  if (datasetRes.error || !datasetRes.data) {
    if (isMissingGeoCatalogueError(datasetRes.error)) {
      return {
        ok: false,
        status: 503,
        code: 'migration_0012_required',
        error:
          'Geographical catalogue tables are not yet available in Supabase. Apply Migration 0012 before importing reference geography.',
      };
    }
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to record geographical dataset metadata right now.',
    };
  }

  const datasetId = datasetRes.data.id;

  // 2. Idempotently upsert states by state_code
  const existingStatesRes = await store.listStateCodes();
  if (existingStatesRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to inspect existing reference states before import.',
    };
  }
  const existingStateCodes = new Set(
    (existingStatesRes.data ?? []).map((s) => s.state_code.toUpperCase())
  );

  const upsertedStatesRes = await store.upsertStates(
    preview.states.map((s) => ({
      country_code: 'NG' as const,
      state_code: s.stateCode,
      name: s.name,
      source_dataset_id: datasetId,
      source_identifier: s.sourceIdentifier,
    }))
  );
  if (upsertedStatesRes.error || !upsertedStatesRes.data) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to save reference states.',
    };
  }

  const stateIdByCode = new Map<string, string>();
  for (const s of upsertedStatesRes.data) {
    stateIdByCode.set(s.state_code.toUpperCase(), s.id);
  }
  const statesUpdated = preview.states.filter((s) =>
    existingStateCodes.has(s.stateCode)
  ).length;
  const statesCreated = preview.states.length - statesUpdated;

  // 3. Idempotently upsert LGAs by lga_code
  const existingLgasRes = await store.listLgaCodes();
  if (existingLgasRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to inspect existing reference LGAs before import.',
    };
  }
  const existingLgaCodes = new Set(
    (existingLgasRes.data ?? []).map((l) => l.lga_code.toUpperCase())
  );

  const lgaRows = preview.lgas.map((l) => {
    const stateId = stateIdByCode.get(l.stateCode);
    if (!stateId) {
      throw new Error(`Missing state_id for state_code ${l.stateCode}`);
    }
    return {
      state_id: stateId,
      lga_code: l.lgaCode,
      name: l.name,
      source_dataset_id: datasetId,
      source_identifier: l.sourceIdentifier,
    };
  });

  const upsertedLgasRes = await store.upsertLgas(lgaRows);
  if (upsertedLgasRes.error || !upsertedLgasRes.data) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to save reference LGAs.',
    };
  }

  const lgaIdByCode = new Map<string, string>();
  for (const l of upsertedLgasRes.data) {
    lgaIdByCode.set(l.lga_code.toUpperCase(), l.id);
  }
  const lgasUpdated = preview.lgas.filter((l) =>
    existingLgaCodes.has(l.lgaCode)
  ).length;
  const lgasCreated = preview.lgas.length - lgasUpdated;

  // 4. Idempotently upsert wards by ward_code (in chunks of 200 to keep payload sizes safe)
  const existingWardsRes = await store.listWardCodes();
  if (existingWardsRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'database_error',
      error: 'Unable to inspect existing reference wards before import.',
    };
  }
  const existingWardCodes = new Set(
    (existingWardsRes.data ?? []).map((w) => w.ward_code.toUpperCase())
  );

  const CHUNK_SIZE = 200;
  for (let start = 0; start < preview.wards.length; start += CHUNK_SIZE) {
    const batch = preview.wards.slice(start, start + CHUNK_SIZE).map((w) => {
      const lgaId = lgaIdByCode.get(w.lgaCode);
      if (!lgaId) {
        throw new Error(`Missing lga_id for lga_code ${w.lgaCode}`);
      }
      return {
        lga_id: lgaId,
        ward_code: w.wardCode,
        name: w.name,
        inec_ward_code: w.inecWardCode,
        boundary_geojson: w.boundaryGeojson,
        bbox_min_lng: w.bbox[0],
        bbox_min_lat: w.bbox[1],
        bbox_max_lng: w.bbox[2],
        bbox_max_lat: w.bbox[3],
        source_dataset_id: datasetId,
        source_identifier: w.sourceIdentifier,
        source_properties: w.sourceProperties,
        imported_by_admin_id: adminProfileId,
        imported_at: nowIso,
      };
    });

    const upsertBatchRes = await store.upsertWards(batch);
    if (upsertBatchRes.error) {
      return {
        ok: false,
        status: 500,
        code: 'database_error',
        error: 'Unable to save reference ward boundaries during import.',
      };
    }
  }

  const wardsUpdated = preview.wards.filter((w) =>
    existingWardCodes.has(w.wardCode)
  ).length;
  const wardsCreated = preview.wards.length - wardsUpdated;

  const commitResult: GeoImportCommitCounts = {
    datasetKey: datasetMeta.datasetKey,
    statesCreated,
    statesUpdated,
    lgasCreated,
    lgasUpdated,
    wardsCreated,
    wardsUpdated,
    totalWardsProcessed: preview.wards.length,
  };

  // 5. Audit log entry (reference import NEVER modifies public.zones)
  await store.insertAuditLog({
    admin_user_id: adminProfileId,
    action: 'geography_reference_imported',
    target_table: 'geo_datasets',
    target_id: datasetId,
    before_state: null,
    after_state: {
      dataset_key: datasetMeta.datasetKey,
      dataset_name: datasetMeta.datasetName,
      dataset_version: datasetMeta.datasetVersion,
      source_name: datasetMeta.sourceName,
      states_created: statesCreated,
      states_updated: statesUpdated,
      lgas_created: lgasCreated,
      lgas_updated: lgasUpdated,
      wards_created: wardsCreated,
      wards_updated: wardsUpdated,
      total_wards_processed: preview.wards.length,
    },
    reason: null,
  });

  return {
    ok: true,
    status: 200,
    mode: 'commit',
    preview,
    commitResult,
  };
}
