/**
 * ZOGBEM STAGE 2 & STAGE 3 AUTOMATED TEST SUITE
 *
 * Covers:
 * 1. Unit tests: Haversine straight-line geometry, active zone polygon resolution
 *    (Polygon, MultiPolygon, holes, inactive exclusion), directional fare guidance
 *    (A->B != B->A, route > zone > null), fare band validation, rider eligibility,
 *    30-min Free expiry, 10-min stale-location threshold, matching stage schedule
 *    (1km@0s -> 1.5km@60s -> 2km@120s -> expire@180s), batched selection (max 5, zero dupes),
 *    ordered trip lifecycle, mandatory arrival before start, pre-pickup vs in_progress cancel,
 *    feedback/problem-report rules, and constant-time CRON_SECRET verification.
 * 2. Security & Authorization tests: Pre-agreement rider projection strips exact pickup coords,
 *    pickup note, customer name, and phone; post-agreement unlocks ONLY to matched rider;
 *    customer matched-rider projection unlocks ONLY post-agreement; static scans for zero
 *    service-role/cron secret leakage in client code, zero /admin links in customer/rider/public UI,
 *    and SQL migration RLS / FOR UPDATE / REVOKE invariants.
 * 3. Concurrency & Integration simulations: Two riders racing to accept the same request
 *    (single winner, second gets conflict, winner set busy, competing offers declined &
 *    competing notifications expired), customer accept vs decline counteroffer (decline keeps
 *    search open!), idempotent counteroffer retry, multi-stage expansion without duplicates,
 *    server-side expiry without an open browser, and customer/rider history isolation.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  computeGeoJsonCentroid,
  haversineDistanceKm,
  haversineDistanceMeters,
  isPointInGeoJsonPolygon,
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
  roundApproxDistanceKm,
  type ActiveZoneBoundary,
} from '@/lib/marketplace/geo';
import {
  resolveDirectionalFareGuidance,
  validateFareBand,
  validateWholeNairaFare,
} from '@/lib/marketplace/fares';
import {
  evaluateMatchingStageForTime,
  evaluateRiderMatchingEligibility,
  hasCompletedOperationalVerification,
  isRiderFreeExpired,
  isRiderLocationStale,
  MATCHING_BATCH_SIZE,
  MATCHING_STAGE_SCHEDULE,
  REQUEST_EXPIRY_SECONDS,
  RIDER_FREE_DURATION_MINUTES,
  RIDER_LOCATION_STALE_MINUTES,
  selectNextRiderBatch,
  type MatchingRiderCandidate,
} from '@/lib/marketplace/matching';
import {
  buildMatchingStageSchedule,
  DEFAULT_MARKETPLACE_CONFIG,
  parseMarketplaceConfig,
} from '@/lib/marketplace/config';
import { buildFailClosedMatchingCandidates } from '@/lib/marketplace/dispatcher';
import {
  buildRiderAvailabilityResponse,
  parseRiderAvailabilityFromPayload,
} from '@/lib/marketplace/rider-availability';
import {
  extractFirstName,
  isPostAgreementStatus,
  projectMatchedRiderForCustomer,
  projectRiderRequestPreAgreement,
  projectRiderRidePostAgreement,
  type RiderProjectionSource,
} from '@/lib/marketplace/projections';
import {
  canCustomerCancelRide,
  canRiderCancelRide,
  canSubmitFeedback,
  canSubmitProblemReport,
  validateLifecycleAction,
  validateProblemReportPayload,
} from '@/lib/marketplace/trip-rules';
import { verifyCronAuthorization } from '@/lib/marketplace/cron-auth';
import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
  OfferStatus,
  RideRequestStatus,
} from '@/types/database';

const ROOT = process.cwd();

function collectTsFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, acc);
    } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
      acc.push(full);
    }
  }
  return acc;
}

// ============================================================================
// 1. UNIT TESTS — GEOMETRY & ACTIVE ZONE POLYGONS
// ============================================================================

const TEST_SQUARE_POLYGON = {
  type: 'Polygon',
  coordinates: [
    [
      [4.54, 8.48],
      [4.56, 8.48],
      [4.56, 8.50],
      [4.54, 8.50],
      [4.54, 8.48],
    ],
  ],
};

const TEST_POLYGON_WITH_HOLE = {
  type: 'Polygon',
  coordinates: [
    [
      [4.50, 8.45],
      [4.60, 8.45],
      [4.60, 8.55],
      [4.50, 8.55],
      [4.50, 8.45],
    ],
    [
      [4.54, 8.49],
      [4.56, 8.49],
      [4.56, 8.51],
      [4.54, 8.51],
      [4.54, 8.49],
    ],
  ],
};

const TEST_MULTIPOLYGON = {
  type: 'MultiPolygon',
  coordinates: [
    [
      [
        [4.51, 8.46],
        [4.52, 8.46],
        [4.52, 8.47],
        [4.51, 8.47],
        [4.51, 8.46],
      ],
    ],
    [
      [
        [4.58, 8.52],
        [4.59, 8.52],
        [4.59, 8.53],
        [4.58, 8.53],
        [4.58, 8.52],
      ],
    ],
  ],
};

test('Geo: Haversine straight-line distance computes accurate great-circle distance', () => {
  const origin = { latitude: 8.49, longitude: 4.55 };
  // ~1 degree latitude ≈ 111.195 km, so 0.009 deg ≈ 1.00 km
  const northOneKm = { latitude: 8.499, longitude: 4.55 };

  assert.equal(haversineDistanceKm(origin, origin), 0);
  const km = haversineDistanceKm(origin, northOneKm);
  assert.ok(km > 0.99 && km < 1.01, `Expected ~1.0 km, got ${km}`);
  assert.equal(haversineDistanceMeters(origin, northOneKm), km * 1000);
  assert.equal(roundApproxDistanceKm(1.26), 1.3);
  assert.equal(roundApproxDistanceKm(-5), 0);
  assert.equal(isValidCoordinatePair(8.49, 4.55), true);
  assert.equal(isValidCoordinatePair(95, 4.55), false);
  assert.equal(isValidCoordinatePair(NaN, 4.55), false);
});

test('Geo: Point-in-polygon handles Polygon, boundary, interior holes, MultiPolygon, and Feature wrapper', () => {
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.49, longitude: 4.55 }, TEST_SQUARE_POLYGON),
    true
  );
  // Boundary edge counts as inside
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.48, longitude: 4.55 }, TEST_SQUARE_POLYGON),
    true
  );
  // Outside
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.52, longitude: 4.55 }, TEST_SQUARE_POLYGON),
    false
  );
  // Polygon with hole: outer ring inside, hole excluded
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.47, longitude: 4.52 }, TEST_POLYGON_WITH_HOLE),
    true
  );
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.50, longitude: 4.55 }, TEST_POLYGON_WITH_HOLE),
    false
  );
  // MultiPolygon second sub-polygon
  assert.equal(
    isPointInGeoJsonPolygon({ latitude: 8.525, longitude: 4.585 }, TEST_MULTIPOLYGON),
    true
  );
  // Feature wrapper
  assert.equal(
    isPointInGeoJsonPolygon(
      { latitude: 8.49, longitude: 4.55 },
      { type: 'Feature', geometry: TEST_SQUARE_POLYGON, properties: {} }
    ),
    true
  );

  const centroid = computeGeoJsonCentroid(TEST_SQUARE_POLYGON);
  assert.ok(centroid);
  assert.ok(Math.abs(centroid.latitude - 8.488) < 0.01);
  assert.ok(Math.abs(centroid.longitude - 4.548) < 0.01);
});

test('Geo: resolveActiveZoneForPoint strictly uses active public.zones and excludes inactive zones', () => {
  const zones: ActiveZoneBoundary[] = [
    {
      id: 'zone-inactive',
      pilot_area_code: 'ilorin_pilot',
      code: 'ZONE-A',
      name: 'Inactive Zone',
      is_active: false,
      boundary_geojson: TEST_SQUARE_POLYGON,
    },
    {
      id: 'zone-active',
      pilot_area_code: 'ilorin_pilot',
      code: 'ZONE-B',
      name: 'Active Pilot Zone',
      is_active: true,
      boundary_geojson: TEST_SQUARE_POLYGON,
    },
  ];

  const matched = resolveActiveZoneForPoint(
    { latitude: 8.49, longitude: 4.55 },
    zones,
    'ilorin_pilot'
  );
  assert.equal(matched?.id, 'zone-active');

  const outside = resolveActiveZoneForPoint(
    { latitude: 8.60, longitude: 4.70 },
    zones,
    'ilorin_pilot'
  );
  assert.equal(outside, null);

  const wrongPilot = resolveActiveZoneForPoint(
    { latitude: 8.49, longitude: 4.55 },
    zones,
    'other_pilot'
  );
  assert.equal(wrongPilot, null);
});

// ============================================================================
// 2. UNIT TESTS — DIRECTIONAL FARE GUIDANCE & VALIDATION
// ============================================================================

test('Fares: Directional guidance enforces A->B != B->A, route precedence over zone, same-zone fallback, and null when unconfigured', () => {
  const routePrices: DirectionalRoutePriceRecord[] = [
    {
      id: 'rp-ab',
      origin_landmark_id: 'lm-a',
      destination_landmark_id: 'lm-b',
      min_fare_ngn: 300,
      recommended_fare_ngn: 400,
      max_fare_ngn: 500,
      currency: 'NGN',
      is_active: true,
      updated_by_admin_id: 'admin-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'rp-ba-inactive',
      origin_landmark_id: 'lm-b',
      destination_landmark_id: 'lm-a',
      min_fare_ngn: 900,
      recommended_fare_ngn: 950,
      max_fare_ngn: 1000,
      currency: 'NGN',
      is_active: false,
      updated_by_admin_id: 'admin-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ];

  const zonePrices: DirectionalZonePriceRecord[] = [
    {
      id: 'zp-12',
      origin_zone_id: 'z-1',
      destination_zone_id: 'z-2',
      min_fare_ngn: 250,
      recommended_fare_ngn: 350,
      max_fare_ngn: 450,
      currency: 'NGN',
      is_active: true,
      updated_by_admin_id: 'admin-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 'zp-same',
      origin_zone_id: 'z-1',
      destination_zone_id: 'z-1',
      min_fare_ngn: 150,
      recommended_fare_ngn: 200,
      max_fare_ngn: 250,
      currency: 'NGN',
      is_active: true,
      updated_by_admin_id: 'admin-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ];

  // 1. Exact directional route A -> B takes priority over zone Z1 -> Z2
  const ab = resolveDirectionalFareGuidance({
    originLandmarkId: 'lm-a',
    destinationLandmarkId: 'lm-b',
    originZoneId: 'z-1',
    destinationZoneId: 'z-2',
    routePrices,
    zonePrices,
  });
  assert.equal(ab.source, 'directional_route');
  assert.equal(ab.pricingId, 'rp-ab');
  assert.equal(ab.recommendedFareNgn, 400);

  // 2. Reverse direction B -> A (Z2 -> Z1) NEVER falls back to A -> B or Z1 -> Z2; inactive route ignored
  const ba = resolveDirectionalFareGuidance({
    originLandmarkId: 'lm-b',
    destinationLandmarkId: 'lm-a',
    originZoneId: 'z-2',
    destinationZoneId: 'z-1',
    routePrices,
    zonePrices,
  });
  assert.equal(ba.source, 'none');
  assert.equal(ba.recommendedFareNgn, null);

  // 3. Coordinate-based pickup (no originLandmarkId) falls back to active directional zone fare
  const coordFallback = resolveDirectionalFareGuidance({
    originLandmarkId: null,
    destinationLandmarkId: 'lm-b',
    originZoneId: 'z-1',
    destinationZoneId: 'z-2',
    routePrices,
    zonePrices,
  });
  assert.equal(coordFallback.source, 'directional_zone');
  assert.equal(coordFallback.pricingId, 'zp-12');
  assert.equal(coordFallback.recommendedFareNgn, 350);

  // 4. Same-zone directional zone fare (Z1 -> Z1) works cleanly
  const sameZone = resolveDirectionalFareGuidance({
    originLandmarkId: null,
    destinationLandmarkId: 'lm-a',
    originZoneId: 'z-1',
    destinationZoneId: 'z-1',
    routePrices,
    zonePrices,
  });
  assert.equal(sameZone.source, 'directional_zone');
  assert.equal(sameZone.pricingId, 'zp-same');
});

test('Fares: Whole-naira and fare-band validation rejects decimals, out-of-range, and inverted bands', () => {
  assert.deepEqual(validateWholeNairaFare(500), { ok: true, value: 500 });
  assert.equal(validateWholeNairaFare(499.5).ok, false);
  assert.equal(validateWholeNairaFare(20).ok, false);
  assert.equal(validateWholeNairaFare(150000).ok, false);
  assert.equal(validateWholeNairaFare('').ok, false);

  assert.equal(
    validateFareBand({ minFareNgn: 300, recommendedFareNgn: 400, maxFareNgn: 500 }).ok,
    true
  );
  assert.equal(
    validateFareBand({ minFareNgn: 500, recommendedFareNgn: 400, maxFareNgn: 600 }).ok,
    false
  );
  assert.equal(
    validateFareBand({ minFareNgn: 300, recommendedFareNgn: 600, maxFareNgn: 500 }).ok,
    false
  );
});

// ============================================================================
// 3. UNIT TESTS — RIDER ELIGIBILITY, AVAILABILITY & MATCHING SCHEDULE
// ============================================================================

function makeEligibleRider(
  overrides: Partial<MatchingRiderCandidate> = {}
): MatchingRiderCandidate {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  return {
    profileId: 'rider-1',
    pilotAreaCode: 'ilorin_pilot',
    accountStatus: 'active',
    approvalStatus: 'approved',
    verificationStatus: 'verified',
    legacyVerificationReviewRequired: false,
    availabilityStatus: 'free',
    freeExpiresAt: new Date(now + 20 * 60 * 1000).toISOString(),
    currentLatitude: 8.491,
    currentLongitude: 4.55,
    locationUpdatedAt: new Date(now - 2 * 60 * 1000).toISOString(),
    locationZoneId: 'zone-1',
    hasActiveTrip: false,
    ...overrides,
  };
}

test('Matching: Constants and 3-stage radius expansion + 180s expiry schedule match spec', () => {
  assert.equal(MATCHING_BATCH_SIZE, 5);
  assert.equal(REQUEST_EXPIRY_SECONDS, 180);
  assert.equal(RIDER_FREE_DURATION_MINUTES, 30);
  assert.equal(RIDER_LOCATION_STALE_MINUTES, 10);
  assert.deepEqual(
    MATCHING_STAGE_SCHEDULE.map((s) => [s.stage, s.elapsedSeconds, s.radiusMeters]),
    [
      [1, 0, 1000],
      [2, 60, 1500],
      [3, 120, 2000],
    ]
  );

  const created = '2026-06-01T12:00:00.000Z';
  const expires = '2026-06-01T12:03:00.000Z';
  const t0 = Date.parse(created);

  assert.deepEqual(
    evaluateMatchingStageForTime({ createdAtIso: created, expiresAtIso: expires, nowMs: t0 }),
    { expired: false, stage: 1, radiusMeters: 1000 }
  );
  assert.deepEqual(
    evaluateMatchingStageForTime({
      createdAtIso: created,
      expiresAtIso: expires,
      nowMs: t0 + 60_000,
    }),
    { expired: false, stage: 2, radiusMeters: 1500 }
  );
  assert.deepEqual(
    evaluateMatchingStageForTime({
      createdAtIso: created,
      expiresAtIso: expires,
      nowMs: t0 + 120_000,
    }),
    { expired: false, stage: 3, radiusMeters: 2000 }
  );
  assert.deepEqual(
    evaluateMatchingStageForTime({
      createdAtIso: created,
      expiresAtIso: expires,
      nowMs: t0 + 180_000,
    }),
    { expired: true, stage: 3, radiusMeters: 2000 }
  );
});

test('Matching: Rider eligibility enforces approval, verification, Free status, 30m expiry, 10m staleness, active trip, and active zone', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  assert.deepEqual(
    evaluateRiderMatchingEligibility(makeEligibleRider(), 'ilorin_pilot', now),
    { eligible: true }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ accountStatus: 'suspended' }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'inactive_account' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ approvalStatus: 'pending_approval' }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'not_approved' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ verificationStatus: 'pending_review' }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'not_verified' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ availabilityStatus: 'busy' }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'not_free' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ freeExpiresAt: new Date(now - 1000).toISOString() }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'free_expired' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ hasActiveTrip: true }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'has_active_trip' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({
        locationUpdatedAt: new Date(now - 11 * 60 * 1000).toISOString(),
      }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'stale_location' }
  );
  assert.deepEqual(
    evaluateRiderMatchingEligibility(
      makeEligibleRider({ locationZoneId: null }),
      'ilorin_pilot',
      now
    ),
    { eligible: false, reason: 'outside_service_zone' }
  );

  assert.equal(isRiderFreeExpired(null, now), true);
  assert.equal(isRiderLocationStale(null, now), true);
});

test('Matching: selectNextRiderBatch sorts by nearest Haversine distance, caps at 5, and never duplicates notified riders', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  const pickup = { latitude: 8.49, longitude: 4.55 };

  // 7 riders within 1km (0.001 deg lat ≈ 111m each) + 1 rider at 1.4km (stage 2) + 1 rider at 1.9km (stage 3)
  const candidates: MatchingRiderCandidate[] = [
    makeEligibleRider({ profileId: 'r-far-stage3', currentLatitude: 8.507, currentLongitude: 4.55 }), // ~1.89 km
    makeEligibleRider({ profileId: 'r-mid-stage2', currentLatitude: 8.5025, currentLongitude: 4.55 }), // ~1.39 km
    makeEligibleRider({ profileId: 'r-07', currentLatitude: 8.497, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-01', currentLatitude: 8.491, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-04', currentLatitude: 8.494, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-02', currentLatitude: 8.492, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-06', currentLatitude: 8.496, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-03', currentLatitude: 8.493, currentLongitude: 4.55 }),
    makeEligibleRider({ profileId: 'r-05', currentLatitude: 8.495, currentLongitude: 4.55 }),
  ];

  const notified = new Set<string>();

  // Stage 1 (1.0 km): selects nearest 5 riders
  const batch1 = selectNextRiderBatch({
    pickupPoint: pickup,
    pilotAreaCode: 'ilorin_pilot',
    radiusMeters: 1000,
    candidates,
    alreadyNotifiedRiderIds: notified,
    nowMs: now,
  });
  assert.deepEqual(
    batch1.map((m) => m.riderId),
    ['r-01', 'r-02', 'r-03', 'r-04', 'r-05']
  );
  batch1.forEach((m) => notified.add(m.riderId));

  // Stage 2 (1.5 km): skips r-01..r-05, notifies remaining 1km riders + 1.39km rider (zero duplicates)
  const batch2 = selectNextRiderBatch({
    pickupPoint: pickup,
    pilotAreaCode: 'ilorin_pilot',
    radiusMeters: 1500,
    candidates,
    alreadyNotifiedRiderIds: notified,
    nowMs: now,
  });
  assert.deepEqual(
    batch2.map((m) => m.riderId),
    ['r-06', 'r-07', 'r-mid-stage2']
  );
  batch2.forEach((m) => notified.add(m.riderId));

  // Stage 3 (2.0 km): notifies only r-far-stage3
  const batch3 = selectNextRiderBatch({
    pickupPoint: pickup,
    pilotAreaCode: 'ilorin_pilot',
    radiusMeters: 2000,
    candidates,
    alreadyNotifiedRiderIds: notified,
    nowMs: now,
  });
  assert.deepEqual(
    batch3.map((m) => m.riderId),
    ['r-far-stage3']
  );
});

// ============================================================================
// 4. UNIT TESTS — LIFECYCLE, CANCELLATION, FEEDBACK, REPORTS, CRON AUTH
// ============================================================================

test('Lifecycle: Ordered transitions require arrival before trip start and block ordinary cancellation once in_progress', () => {
  // Agreed -> en_route
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'agreed',
      arrivedAt: null,
      action: 'en_route',
    }).ok,
    true
  );

  // Cannot start trip without arrivedAt
  const startWithoutArrival = validateLifecycleAction({
    actorRole: 'rider',
    currentStatus: 'rider_en_route',
    arrivedAt: null,
    action: 'start_trip',
  });
  assert.equal(startWithoutArrival.ok, false);

  // Arrived -> start_trip -> complete_trip succeeds
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'rider_en_route',
      arrivedAt: null,
      action: 'arrived',
    }).ok,
    true
  );
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'rider_en_route',
      arrivedAt: '2026-06-01T12:05:00Z',
      action: 'start_trip',
    }).ok,
    true
  );
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'in_progress',
      arrivedAt: '2026-06-01T12:05:00Z',
      action: 'complete_trip',
    }).ok,
    true
  );

  // Customer cannot advance rider execution steps
  assert.equal(
    validateLifecycleAction({
      actorRole: 'customer',
      currentStatus: 'agreed',
      arrivedAt: null,
      action: 'en_route',
    }).ok,
    false
  );

  // Pre-pickup cancellation requires written reason
  assert.equal(
    validateLifecycleAction({
      actorRole: 'customer',
      currentStatus: 'open',
      arrivedAt: null,
      action: 'cancel',
      reason: '',
    }).ok,
    false
  );
  assert.equal(
    validateLifecycleAction({
      actorRole: 'customer',
      currentStatus: 'rider_en_route',
      arrivedAt: null,
      action: 'cancel',
      reason: 'Change of plans',
    }).ok,
    true
  );
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'agreed',
      arrivedAt: null,
      action: 'cancel',
      reason: 'Flat tyre before reaching pickup',
    }).ok,
    true
  );

  // Ordinary cancellation BLOCKED for both customer and rider once in_progress
  assert.equal(
    validateLifecycleAction({
      actorRole: 'customer',
      currentStatus: 'in_progress',
      arrivedAt: '2026-06-01T12:05:00Z',
      action: 'cancel',
      reason: 'Want to stop',
    }).ok,
    false
  );
  assert.equal(
    validateLifecycleAction({
      actorRole: 'rider',
      currentStatus: 'in_progress',
      arrivedAt: '2026-06-01T12:05:00Z',
      action: 'cancel',
      reason: 'Want to stop',
    }).ok,
    false
  );

  assert.equal(canCustomerCancelRide('in_progress'), false);
  assert.equal(canRiderCancelRide('in_progress'), false);
  assert.equal(canSubmitFeedback('completed'), true);
  assert.equal(canSubmitFeedback('in_progress'), false);
  assert.equal(canSubmitProblemReport('in_progress'), true);
  assert.equal(canSubmitProblemReport('completed'), true);
  assert.equal(canSubmitProblemReport('open'), false);

  assert.equal(
    validateProblemReportPayload({
      category: 'fare_dispute',
      description: 'Rider requested higher cash fare than agreed.',
    }).ok,
    true
  );
  assert.equal(
    validateProblemReportPayload({
      category: 'invalid_category',
      description: 'Valid length description here.',
    }).ok,
    false
  );
  assert.equal(
    validateProblemReportPayload({
      category: 'safety_concern',
      description: 'abc',
    }).ok,
    false
  );
});

test('Security: CRON_SECRET timing-safe verification rejects missing, short, malformed, and mismatched headers', () => {
  const validSecret = 'zogbem-prod-cron-secret-2026-xyz';
  assert.equal(verifyCronAuthorization(`Bearer ${validSecret}`, validSecret), true);
  assert.equal(verifyCronAuthorization(`Bearer wrong-secret-value-here`, validSecret), false);
  assert.equal(verifyCronAuthorization(validSecret, validSecret), false);
  assert.equal(verifyCronAuthorization(null, validSecret), false);
  assert.equal(verifyCronAuthorization('Bearer short', 'short'), false);
  assert.equal(verifyCronAuthorization('Bearer something', ''), false);
});

// ============================================================================
// 5. SECURITY & PRIVACY PROJECTION TESTS
// ============================================================================

const SAMPLE_PROJECTION_SOURCE: RiderProjectionSource = {
  id: 'req-1',
  status: 'open',
  matchedRiderId: null,
  pickupAreaLabel: 'Tanke Tippa Garage Area',
  pickupZoneName: 'Tanke Zone',
  pickupLandmarkName: 'Tanke Junction',
  pickupLatitude: 8.481234,
  pickupLongitude: 4.598765,
  pickupAccuracyMeters: 12,
  pickupNote: 'Standing beside the blue pharmacy gate wearing a white shirt',
  dropoffLandmarkName: 'Unilorin Main Gate',
  dropoffZoneName: 'Unilorin Zone',
  dropoffLatitude: 8.4799,
  dropoffLongitude: 4.6742,
  dropoffNote: null,
  proposedFareNgn: 400,
  agreedFareNgn: null,
  guidanceMinFareNgn: 350,
  guidanceRecommendedFareNgn: 400,
  guidanceMaxFareNgn: 500,
  searchRadiusMeters: 1000,
  matchingStage: 1,
  expiresAt: '2026-06-01T12:03:00Z',
  createdAt: '2026-06-01T12:00:00Z',
  customerDisplayName: 'Amina Abdullahi',
  customerPhone: '+2348012345678',
  customerAgreedAt: null,
  riderAgreedAt: null,
  riderEnRouteAt: null,
  arrivedAt: null,
  tripStartedAt: null,
  completedAt: null,
  cancelledAt: null,
  cancellationReason: null,
};

test('Privacy: Pre-agreement rider projection strips exact pickup coords, pickup note, customer name, and phone', () => {
  const preView = projectRiderRequestPreAgreement({
    source: SAMPLE_PROJECTION_SOURCE,
    approxDistanceKm: 0.74,
    myOffer: null,
    hasCounteroffered: false,
  }) as unknown as Record<string, unknown>;

  assert.equal(preView.pickupAreaLabel, 'Tanke Tippa Garage Area');
  assert.equal(preView.approxDistanceKm, 0.7);
  assert.equal('pickupLatitude' in preView, false);
  assert.equal('pickupLongitude' in preView, false);
  assert.equal('pickupNote' in preView, false);
  assert.equal('customerDisplayName' in preView, false);
  assert.equal('customerPhone' in preView, false);

  // JSON serialization check ensures zero sensitive leakage
  const serialized = JSON.stringify(preView);
  assert.equal(serialized.includes('8.481234'), false);
  assert.equal(serialized.includes('4.598765'), false);
  assert.equal(serialized.includes('pharmacy'), false);
  assert.equal(serialized.includes('Amina'), false);
  assert.equal(serialized.includes('2348012345678'), false);
});

test('Privacy: Post-agreement projection unlocks ONLY to matched rider and ONLY post-agreement', () => {
  // Pre-agreement returns null even if rider ID is supplied
  assert.equal(
    projectRiderRidePostAgreement({
      source: SAMPLE_PROJECTION_SOURCE,
      requestingRiderId: 'rider-A',
      hasSubmittedFeedback: false,
    }),
    null
  );

  const agreedSource: RiderProjectionSource = {
    ...SAMPLE_PROJECTION_SOURCE,
    status: 'agreed',
    matchedRiderId: 'rider-A',
    agreedFareNgn: 450,
  };

  // Unmatched rider-B gets null
  assert.equal(
    projectRiderRidePostAgreement({
      source: agreedSource,
      requestingRiderId: 'rider-B',
      hasSubmittedFeedback: false,
    }),
    null
  );

  // Matched rider-A unlocks exact coordinates, pickup note, and customer phone
  const unlocked = projectRiderRidePostAgreement({
    source: agreedSource,
    requestingRiderId: 'rider-A',
    hasSubmittedFeedback: false,
  });
  assert.ok(unlocked);
  assert.equal(unlocked.pickupLatitude, 8.481234);
  assert.equal(unlocked.pickupLongitude, 4.598765);
  assert.equal(unlocked.pickupNote, SAMPLE_PROJECTION_SOURCE.pickupNote);
  assert.equal(unlocked.customerPhone, '+2348012345678');
  assert.equal(unlocked.agreedFareNgn, 450);
});

test('Privacy: Customer matched-rider projection unlocks rider phone and plate ONLY post-agreement', () => {
  assert.equal(isPostAgreementStatus('open'), false);
  assert.equal(isPostAgreementStatus('negotiating'), false);
  assert.equal(isPostAgreementStatus('agreed'), true);
  assert.equal(extractFirstName('Ibrahim Sulaiman'), 'Ibrahim');

  assert.equal(
    projectMatchedRiderForCustomer({
      rideStatus: 'negotiating',
      matchedRiderId: 'rider-A',
      riderFullName: 'Ibrahim Sulaiman',
      riderPhone: '+2348099999999',
      plateNumber: 'ILR-442-QA',
      bikeModel: 'Bajaj Boxer',
      bikeColor: 'Red',
    }),
    null
  );

  const unlocked = projectMatchedRiderForCustomer({
    rideStatus: 'agreed',
    matchedRiderId: 'rider-A',
    riderFullName: 'Ibrahim Sulaiman',
    riderPhone: '+2348099999999',
    plateNumber: 'ILR-442-QA',
    bikeModel: 'Bajaj Boxer',
    bikeColor: 'Red',
  });
  assert.deepEqual(unlocked, {
    firstName: 'Ibrahim',
    plateNumber: 'ILR-442-QA',
    bikeModel: 'Bajaj Boxer',
    bikeColor: 'Red',
    phone: '+2348099999999',
  });
});

test('Security Static Scan: Client components never reference SUPABASE_SERVICE_ROLE_KEY or CRON_SECRET and public/customer/rider UI have zero /admin links', () => {
  const clientFiles = collectTsFiles(path.join(ROOT, 'src/components'));
  for (const filePath of clientFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.doesNotMatch(
      content,
      /SUPABASE_SERVICE_ROLE_KEY|CRON_SECRET/,
      `Server secret referenced in client component: ${filePath}`
    );
  }

  const nonAdminDirs = [
    path.join(ROOT, 'src/components/customer'),
    path.join(ROOT, 'src/components/rider'),
    path.join(ROOT, 'src/components/public'),
  ];
  for (const dir of nonAdminDirs) {
    for (const filePath of collectTsFiles(dir)) {
      const content = fs.readFileSync(filePath, 'utf8');
      assert.doesNotMatch(
        content,
        /href\s*=\s*["']\/admin/,
        `Forbidden /admin link in ${filePath}`
      );
    }
  }
});

test('Security Static Scan: Migrations 0013 & 0014 enforce FORCE RLS, FOR UPDATE locks, REVOKE PUBLIC/anon, and single counteroffer uniqueness', () => {
  const sql0013 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/0013_stage2_stage3_marketplace_schema.sql'),
    'utf8'
  );
  const sql0014 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/0014_stage2_stage3_marketplace_rpcs.sql'),
    'utf8'
  );

  // 0013 checks
  assert.match(sql0013, /ALTER TABLE public\.trip_problem_reports ENABLE ROW LEVEL SECURITY/);
  assert.match(sql0013, /ALTER TABLE public\.trip_problem_reports FORCE ROW LEVEL SECURITY/);
  assert.match(sql0013, /uq_offers_one_counteroffer_per_rider_request/);
  assert.match(sql0013, /requires_fresh_location_for_free/);

  // 0014 checks: atomic FOR UPDATE locks + REVOKE ALL FROM PUBLIC, anon
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.rider_accept_ride_request[\s\S]*?FOR UPDATE/);
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.accept_ride_offer[\s\S]*?FOR UPDATE/);
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.submit_rider_counteroffer/);
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.decline_ride_offer/);
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.transition_ride_lifecycle/);
  assert.match(sql0014, /CREATE OR REPLACE FUNCTION public\.process_marketplace_maintenance/);
  assert.match(sql0014, /REVOKE ALL ON FUNCTION public\.rider_accept_ride_request[\s\S]*?FROM PUBLIC, anon/);
  assert.match(sql0014, /REVOKE ALL ON FUNCTION public\.accept_ride_offer[\s\S]*?FROM PUBLIC, anon/);
  assert.match(sql0014, /REVOKE ALL ON FUNCTION public\.process_marketplace_maintenance[\s\S]*?FROM PUBLIC, anon/);
});

// ============================================================================
// 6. CONCURRENCY & END-TO-END MARKETPLACE INTEGRATION SIMULATIONS
// ============================================================================

interface SimRideRequest {
  id: string;
  customerId: string;
  status: RideRequestStatus;
  proposedFareNgn: number;
  agreedFareNgn: number | null;
  matchedRiderId: string | null;
  createdAtIso: string;
  expiresAtIso: string;
  matchingStage: number;
  searchRadiusMeters: number;
  arrivedAt: string | null;
}

interface SimRider {
  id: string;
  availabilityStatus: 'offline' | 'free' | 'busy';
  isOnline: boolean;
  requiresFreshLocationForFree: boolean;
}

interface SimOffer {
  id: string;
  requestId: string;
  riderId: string;
  offerKind: 'accept_original' | 'counteroffer';
  proposedFareNgn: number;
  status: OfferStatus;
  idempotencyKey: string | null;
}

interface SimNotification {
  requestId: string;
  riderId: string;
  status: 'pending' | 'accepted' | 'declined' | 'expired';
}

/**
 * Deterministic in-memory mirror of Migration 0014's transactional PostgreSQL
 * semantics (row-level serialization, atomic single winner, busy transition,
 * competing offer/notification cleanup, idempotency, and counteroffer decline).
 */
class AtomicMarketplaceSimulator {
  requests = new Map<string, SimRideRequest>();
  riders = new Map<string, SimRider>();
  offers: SimOffer[] = [];
  notifications: SimNotification[] = [];
  private seq = 0;

  riderAcceptOriginal(requestId: string, riderId: string): { ok: true } | { ok: false; code: number } {
    const req = this.requests.get(requestId);
    const rider = this.riders.get(riderId);
    if (!req || !rider) return { ok: false, code: 404 };
    if (req.status !== 'open' && req.status !== 'negotiating') {
      return { ok: false, code: 409 };
    }
    const notif = this.notifications.find(
      (n) => n.requestId === requestId && n.riderId === riderId
    );
    if (notif && notif.status !== 'pending') {
      return { ok: false, code: 403 };
    }
    if (rider.availabilityStatus !== 'free') {
      return { ok: false, code: 409 };
    }

    req.status = 'agreed';
    req.matchedRiderId = riderId;
    req.agreedFareNgn = req.proposedFareNgn;

    rider.availabilityStatus = 'busy';
    rider.isOnline = false;

    for (const offer of this.offers) {
      if (offer.requestId === requestId && offer.status === 'pending') {
        offer.status = 'declined';
      }
    }
    for (const notif of this.notifications) {
      if (notif.requestId === requestId) {
        notif.status = notif.riderId === riderId ? 'accepted' : 'expired';
      }
    }
    return { ok: true };
  }

  riderSubmitCounteroffer(
    requestId: string,
    riderId: string,
    fareNgn: number,
    idempotencyKey: string | null
  ): { ok: true; offer: SimOffer; deduplicated: boolean } | { ok: false; code: number } {
    const req = this.requests.get(requestId);
    if (!req || (req.status !== 'open' && req.status !== 'negotiating')) {
      return { ok: false, code: 409 };
    }
    if (idempotencyKey) {
      const existingByKey = this.offers.find(
        (o) =>
          o.requestId === requestId &&
          o.riderId === riderId &&
          o.idempotencyKey === idempotencyKey
      );
      if (existingByKey) {
        return { ok: true, offer: existingByKey, deduplicated: true };
      }
    }
    const alreadyCountered = this.offers.some(
      (o) =>
        o.requestId === requestId &&
        o.riderId === riderId &&
        o.offerKind === 'counteroffer'
    );
    if (alreadyCountered) {
      return { ok: false, code: 409 };
    }

    const offer: SimOffer = {
      id: `offer-${++this.seq}`,
      requestId,
      riderId,
      offerKind: 'counteroffer',
      proposedFareNgn: fareNgn,
      status: 'pending',
      idempotencyKey,
    };
    this.offers.push(offer);
    req.status = 'negotiating';
    return { ok: true, offer, deduplicated: false };
  }

  customerDeclineCounteroffer(offerId: string, customerId: string): { ok: true } | { ok: false; code: number } {
    const offer = this.offers.find((o) => o.id === offerId);
    if (!offer || offer.status !== 'pending') return { ok: false, code: 409 };
    const req = this.requests.get(offer.requestId);
    if (!req || req.customerId !== customerId) return { ok: false, code: 403 };

    offer.status = 'declined';
    // CRITICAL INVARIANT: Declining a rider counteroffer NEVER cancels the ride request!
    const stillHasPending = this.offers.some(
      (o) => o.requestId === req.id && o.status === 'pending'
    );
    req.status = stillHasPending ? 'negotiating' : 'open';
    return { ok: true };
  }

  customerAcceptCounteroffer(offerId: string, customerId: string): { ok: true } | { ok: false; code: number } {
    const offer = this.offers.find((o) => o.id === offerId);
    if (!offer || offer.status !== 'pending') return { ok: false, code: 409 };
    const req = this.requests.get(offer.requestId);
    if (!req || req.customerId !== customerId) return { ok: false, code: 403 };
    if (req.status !== 'open' && req.status !== 'negotiating') return { ok: false, code: 409 };
    const rider = this.riders.get(offer.riderId);
    if (!rider || rider.availabilityStatus !== 'free') return { ok: false, code: 409 };

    offer.status = 'accepted';
    req.status = 'agreed';
    req.matchedRiderId = offer.riderId;
    req.agreedFareNgn = offer.proposedFareNgn;

    rider.availabilityStatus = 'busy';
    rider.isOnline = false;

    for (const other of this.offers) {
      if (other.requestId === req.id && other.id !== offer.id && other.status === 'pending') {
        other.status = 'declined';
      }
    }
    for (const notif of this.notifications) {
      if (notif.requestId === req.id) {
        notif.status = notif.riderId === offer.riderId ? 'accepted' : 'expired';
      }
    }
    return { ok: true };
  }
}

test('Concurrency: Two riders racing to accept the same request produces exactly one winner, busy transition, and competing cleanup', () => {
  const sim = new AtomicMarketplaceSimulator();
  sim.riders.set('rider-1', {
    id: 'rider-1',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });
  sim.riders.set('rider-2', {
    id: 'rider-2',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });
  sim.requests.set('req-race', {
    id: 'req-race',
    customerId: 'cust-1',
    status: 'open',
    proposedFareNgn: 400,
    agreedFareNgn: null,
    matchedRiderId: null,
    createdAtIso: '2026-06-01T12:00:00Z',
    expiresAtIso: '2026-06-01T12:03:00Z',
    matchingStage: 1,
    searchRadiusMeters: 1000,
    arrivedAt: null,
  });
  sim.notifications.push(
    { requestId: 'req-race', riderId: 'rider-1', status: 'pending' },
    { requestId: 'req-race', riderId: 'rider-2', status: 'pending' }
  );

  // Rider-2 already submitted a pending counteroffer before Rider-1 accepts original fare
  const cOffer = sim.riderSubmitCounteroffer('req-race', 'rider-2', 500, 'idem-r2');
  assert.equal(cOffer.ok, true);

  const first = sim.riderAcceptOriginal('req-race', 'rider-1');
  const second = sim.riderAcceptOriginal('req-race', 'rider-2');

  assert.deepEqual(first, { ok: true });
  assert.deepEqual(second, { ok: false, code: 409 });

  const req = sim.requests.get('req-race')!;
  assert.equal(req.status, 'agreed');
  assert.equal(req.matchedRiderId, 'rider-1');
  assert.equal(req.agreedFareNgn, 400);

  // Winner transitions to busy (is_online = false); loser stays free
  assert.equal(sim.riders.get('rider-1')!.availabilityStatus, 'busy');
  assert.equal(sim.riders.get('rider-1')!.isOnline, false);
  assert.equal(sim.riders.get('rider-2')!.availabilityStatus, 'free');

  // Competing offer declined & competing notification expired
  assert.equal(sim.offers[0].status, 'declined');
  assert.equal(
    sim.notifications.find((n) => n.riderId === 'rider-1')!.status,
    'accepted'
  );
  assert.equal(
    sim.notifications.find((n) => n.riderId === 'rider-2')!.status,
    'expired'
  );
});

test('Integration: Counteroffer idempotency, max-1 rule, customer decline keeps request open, and customer accept creates single agreement', () => {
  const sim = new AtomicMarketplaceSimulator();
  sim.riders.set('rider-1', {
    id: 'rider-1',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });
  sim.riders.set('rider-2', {
    id: 'rider-2',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });
  sim.requests.set('req-neg', {
    id: 'req-neg',
    customerId: 'cust-1',
    status: 'open',
    proposedFareNgn: 300,
    agreedFareNgn: null,
    matchedRiderId: null,
    createdAtIso: '2026-06-01T12:00:00Z',
    expiresAtIso: '2026-06-01T12:03:00Z',
    matchingStage: 1,
    searchRadiusMeters: 1000,
    arrivedAt: null,
  });

  // Rider 1 submits counteroffer; retry with same idempotencyKey deduplicates cleanly
  const first = sim.riderSubmitCounteroffer('req-neg', 'rider-1', 450, 'key-1');
  assert.equal(first.ok, true);
  const retry = sim.riderSubmitCounteroffer('req-neg', 'rider-1', 450, 'key-1');
  assert.equal(retry.ok, true);
  if (first.ok && retry.ok) {
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.offer.id, first.offer.id);
  }

  // Second distinct counteroffer from same rider is rejected (max 1 per rider per request)
  const secondFromSameRider = sim.riderSubmitCounteroffer('req-neg', 'rider-1', 400, 'key-2');
  assert.deepEqual(secondFromSameRider, { ok: false, code: 409 });

  // Customer declines Rider 1's counteroffer -> ride request MUST stay open (NOT cancelled!)
  assert.ok(first.ok);
  const declineRes = sim.customerDeclineCounteroffer(first.offer.id, 'cust-1');
  assert.deepEqual(declineRes, { ok: true });
  assert.equal(sim.offers[0].status, 'declined');
  assert.equal(sim.requests.get('req-neg')!.status, 'open');

  // Rider 2 submits counteroffer at ₦350 -> customer accepts -> atomic agreement
  const r2Offer = sim.riderSubmitCounteroffer('req-neg', 'rider-2', 350, 'key-r2');
  assert.ok(r2Offer.ok);
  const acceptRes = sim.customerAcceptCounteroffer(r2Offer.offer.id, 'cust-1');
  assert.deepEqual(acceptRes, { ok: true });

  const req = sim.requests.get('req-neg')!;
  assert.equal(req.status, 'agreed');
  assert.equal(req.matchedRiderId, 'rider-2');
  assert.equal(req.agreedFareNgn, 350);
  assert.equal(sim.riders.get('rider-2')!.availabilityStatus, 'busy');
});

test('Integration: Server-side expiry transitions unmatched request after 180s without any browser open', () => {
  const created = '2026-06-01T12:00:00.000Z';
  const expires = '2026-06-01T12:03:00.000Z';
  const stageBeforeExpiry = evaluateMatchingStageForTime({
    createdAtIso: created,
    expiresAtIso: expires,
    nowMs: Date.parse('2026-06-01T12:02:59.000Z'),
  });
  assert.equal(stageBeforeExpiry.expired, false);
  assert.equal(stageBeforeExpiry.stage, 3);

  const stageAtExpiry = evaluateMatchingStageForTime({
    createdAtIso: created,
    expiresAtIso: expires,
    nowMs: Date.parse('2026-06-01T12:03:00.000Z'),
  });
  assert.equal(stageAtExpiry.expired, true);
});

// ============================================================================
// 4. REMEDIATION UNIT TESTS — AUTHORITATIVE APP_CONFIG, VERIFICATION,
//    FAIL-CLOSED MATCHING CANDIDATES, & RIDER AVAILABILITY CONTRACT
// ============================================================================

test('Unit (Remediation): parseMarketplaceConfig honors authoritative app_config values and safely bounds malformed inputs', () => {
  const defaults = parseMarketplaceConfig([]);
  assert.deepEqual(defaults, DEFAULT_MARKETPLACE_CONFIG);
  assert.equal(defaults.requireFareGuidanceForRequest, true);
  assert.equal(defaults.matchingBatchSize, 5);
  assert.equal(defaults.requestExpirySeconds, 180);
  assert.deepEqual(defaults.matchingRadiusStagesM, [1000, 1500, 2000]);

  // Valid custom configuration from app_config
  const custom = parseMarketplaceConfig([
    { key: 'matching_batch_size', value: 3 },
    { key: 'matching_radius_stages_m', value: [800, 1400, 2500] },
    { key: 'matching_stage_intervals_s', value: [0, 45, 90] },
    { key: 'request_expiry_seconds', value: 240 },
    { key: 'rider_free_duration_minutes', value: 45 },
    { key: 'rider_location_stale_minutes', value: 15 },
    { key: 'require_fare_guidance_for_request', value: false },
  ]);
  assert.equal(custom.matchingBatchSize, 3);
  assert.deepEqual(custom.matchingRadiusStagesM, [800, 1400, 2500]);
  assert.deepEqual(custom.matchingStageIntervalsS, [0, 45, 90]);
  assert.equal(custom.requestExpirySeconds, 240);
  assert.equal(custom.riderFreeDurationMinutes, 45);
  assert.equal(custom.riderLocationStaleMinutes, 15);
  assert.equal(custom.requireFareGuidanceForRequest, false);

  const customSchedule = buildMatchingStageSchedule(custom);
  assert.deepEqual(customSchedule, [
    { stage: 1, elapsedSeconds: 0, radiusMeters: 800 },
    { stage: 2, elapsedSeconds: 45, radiusMeters: 1400 },
    { stage: 3, elapsedSeconds: 90, radiusMeters: 2500 },
  ]);

  // Custom schedule drives evaluateMatchingStageForTime and selectNextRiderBatch
  const evalStage2 = evaluateMatchingStageForTime({
    createdAtIso: '2026-06-01T12:00:00.000Z',
    expiresAtIso: '2026-06-01T12:04:00.000Z',
    nowMs: Date.parse('2026-06-01T12:00:50.000Z'),
    config: custom,
  });
  assert.equal(evalStage2.expired, false);
  assert.equal(evalStage2.stage, 2);
  assert.equal(evalStage2.radiusMeters, 1400);

  // Malformed or out-of-bounds values clamp or fall back safely
  const malformed = parseMarketplaceConfig([
    { key: 'matching_batch_size', value: 'bad-int' },
    { key: 'matching_radius_stages_m', value: ['bad', null] },
    { key: 'matching_stage_intervals_s', value: 'not-an-array' },
    { key: 'request_expiry_seconds', value: 'bad-int' },
    { key: 'rider_free_duration_minutes', value: 'bad-int' },
    { key: 'rider_location_stale_minutes', value: 'bad-int' },
    { key: 'require_fare_guidance_for_request', value: 'invalid' },
  ]);
  assert.equal(malformed.matchingBatchSize, DEFAULT_MARKETPLACE_CONFIG.matchingBatchSize);
  assert.deepEqual(
    malformed.matchingRadiusStagesM,
    DEFAULT_MARKETPLACE_CONFIG.matchingRadiusStagesM
  );
  assert.deepEqual(
    malformed.matchingStageIntervalsS,
    DEFAULT_MARKETPLACE_CONFIG.matchingStageIntervalsS
  );
  assert.equal(
    malformed.requestExpirySeconds,
    DEFAULT_MARKETPLACE_CONFIG.requestExpirySeconds
  );
  assert.equal(
    malformed.riderFreeDurationMinutes,
    DEFAULT_MARKETPLACE_CONFIG.riderFreeDurationMinutes
  );
  assert.equal(
    malformed.riderLocationStaleMinutes,
    DEFAULT_MARKETPLACE_CONFIG.riderLocationStaleMinutes
  );
  assert.equal(malformed.requireFareGuidanceForRequest, true);

  // Out-of-range numeric values are clamped strictly within operational bounds
  const clamped = parseMarketplaceConfig([
    { key: 'matching_batch_size', value: -999 },
    { key: 'request_expiry_seconds', value: 999999 },
    { key: 'rider_free_duration_minutes', value: 0 },
    { key: 'rider_location_stale_minutes', value: 500 },
  ]);
  assert.equal(clamped.matchingBatchSize, 1);
  assert.equal(clamped.requestExpirySeconds, 1800);
  assert.equal(clamped.riderFreeDurationMinutes, 5);
  assert.equal(clamped.riderLocationStaleMinutes, 60);
});

test('Unit (Remediation): Completed operational verification removes legacy exemption and enforces all three timestamps when present', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  const fullVerified = {
    approvalStatus: 'approved' as const,
    verificationStatus: 'verified' as const,
    legacyVerificationReviewRequired: false,
    contactVerifiedAt: '2026-05-01T10:00:00Z',
    identityVerifiedAt: '2026-05-01T10:05:00Z',
    eligibilityVerifiedAt: '2026-05-01T10:10:00Z',
  };
  assert.equal(hasCompletedOperationalVerification(fullVerified), true);

  // Legacy-exempt rider MUST now be rejected
  assert.equal(
    hasCompletedOperationalVerification({
      ...fullVerified,
      legacyVerificationReviewRequired: true,
    }),
    false
  );
  // Missing any verification timestamp MUST be rejected
  assert.equal(
    hasCompletedOperationalVerification({
      ...fullVerified,
      contactVerifiedAt: null,
    }),
    false
  );
  assert.equal(
    hasCompletedOperationalVerification({
      ...fullVerified,
      identityVerifiedAt: null,
    }),
    false
  );
  assert.equal(
    hasCompletedOperationalVerification({
      ...fullVerified,
      eligibilityVerifiedAt: null,
    }),
    false
  );
  // Unverified status MUST be rejected even if approved
  assert.equal(
    hasCompletedOperationalVerification({
      ...fullVerified,
      verificationStatus: 'pending_review',
    }),
    false
  );

  // Matching eligibility rejects legacy-review-required rider
  const legacyCandidate = makeEligibleRider({
    legacyVerificationReviewRequired: true,
  });
  const res = evaluateRiderMatchingEligibility(legacyCandidate, 'ilorin_pilot', now);
  assert.equal(res.eligible, false);
  assert.equal(res.reason, 'not_verified');
});

test('Unit (Remediation): Fail-closed matching candidate loader aborts on query errors, defaults missing profiles to suspended, and independently validates zone polygons', () => {
  const activeZones: ActiveZoneBoundary[] = [
    {
      id: 'zone-tanke',
      code: 'tanke',
      name: 'Tanke',
      pilot_area_code: 'ilorin_pilot',
      is_active: true,
      boundary_geojson: TEST_SQUARE_POLYGON,
    },
  ];

  // Any query error -> fail closed (ok: false, candidates: [])
  assert.equal(
    buildFailClosedMatchingCandidates({
      pilotAreaCode: 'ilorin_pilot',
      ridersRows: [],
      ridersError: { message: 'db timeout' },
      activeRidesRows: [],
      activeRidesError: null,
      zonesRows: activeZones,
      zonesError: null,
    }).ok,
    false
  );
  assert.equal(
    buildFailClosedMatchingCandidates({
      pilotAreaCode: 'ilorin_pilot',
      ridersRows: [],
      ridersError: null,
      activeRidesRows: null,
      activeRidesError: { message: 'active rides error' },
      zonesRows: activeZones,
      zonesError: null,
    }).ok,
    false
  );
  assert.equal(
    buildFailClosedMatchingCandidates({
      pilotAreaCode: 'ilorin_pilot',
      ridersRows: [],
      ridersError: null,
      activeRidesRows: [],
      activeRidesError: null,
      zonesRows: null,
      zonesError: { message: 'zones error' },
    }).ok,
    false
  );

  // Missing profile relation defaults to 'suspended' (NEVER 'active')
  // Spoofed location_zone_id with outside coordinates resolves locationZoneId: null
  const loaded = buildFailClosedMatchingCandidates({
    pilotAreaCode: 'ilorin_pilot',
    ridersError: null,
    activeRidesError: null,
    zonesError: null,
    zonesRows: activeZones,
    activeRidesRows: [{ matched_rider_id: 'rider-busy' }],
    ridersRows: [
      {
        profile_id: 'rider-missing-profile',
        pilot_area_code: 'ilorin_pilot',
        approval_status: 'approved',
        verification_status: 'verified',
        legacy_verification_review_required: false,
        contact_verified_at: '2026-05-01T10:00:00Z',
        identity_verified_at: '2026-05-01T10:00:00Z',
        eligibility_verified_at: '2026-05-01T10:00:00Z',
        availability_status: 'free',
        free_expires_at: '2026-06-01T12:30:00Z',
        current_latitude: 8.5,
        current_longitude: 4.5,
        location_updated_at: '2026-06-01T11:59:00Z',
        location_zone_id: 'zone-tanke',
        requires_fresh_location_for_free: false,
        profiles: null,
      },
      {
        profile_id: 'rider-outside-polygon',
        pilot_area_code: 'ilorin_pilot',
        approval_status: 'approved',
        verification_status: 'verified',
        legacy_verification_review_required: false,
        contact_verified_at: '2026-05-01T10:00:00Z',
        identity_verified_at: '2026-05-01T10:00:00Z',
        eligibility_verified_at: '2026-05-01T10:00:00Z',
        availability_status: 'free',
        free_expires_at: '2026-06-01T12:30:00Z',
        current_latitude: 9.25, // outside TEST_SQUARE_POLYGON!
        current_longitude: 5.25,
        location_updated_at: '2026-06-01T11:59:00Z',
        location_zone_id: 'zone-tanke', // spoofed/stale stored zone ID
        requires_fresh_location_for_free: false,
        profiles: { account_status: 'active' },
      },
      {
        profile_id: 'rider-busy',
        pilot_area_code: 'ilorin_pilot',
        approval_status: 'approved',
        verification_status: 'verified',
        legacy_verification_review_required: false,
        contact_verified_at: '2026-05-01T10:00:00Z',
        identity_verified_at: '2026-05-01T10:00:00Z',
        eligibility_verified_at: '2026-05-01T10:00:00Z',
        availability_status: 'free',
        free_expires_at: '2026-06-01T12:30:00Z',
        current_latitude: 8.5,
        current_longitude: 4.5,
        location_updated_at: '2026-06-01T11:59:00Z',
        location_zone_id: 'zone-tanke',
        requires_fresh_location_for_free: false,
        profiles: { account_status: 'active' },
      },
    ],
  });

  assert.equal(loaded.ok, true);
  assert.equal(loaded.candidates.length, 3);
  assert.equal(loaded.candidates[0].accountStatus, 'suspended');
  assert.equal(loaded.candidates[1].locationZoneId, null);
  assert.equal(loaded.candidates[2].hasActiveTrip, true);

  // None of those 3 should pass eligibility
  const now = Date.parse('2026-06-01T12:00:00.000Z');
  for (const c of loaded.candidates) {
    assert.equal(
      evaluateRiderMatchingEligibility(c, 'ilorin_pilot', now).eligible,
      false
    );
  }
});

test('Unit (Remediation): Canonical Rider Availability contract parses GET, POST, and location auto-offline responses consistently', () => {
  const autoOfflineSnapshot = buildRiderAvailabilityResponse({
    availabilityStatus: 'offline',
    isOnline: false,
    freeExpiresAt: null,
    locationUpdatedAt: '2026-06-01T12:00:00.000Z',
    locationZoneId: null,
    zoneName: null,
    inServiceArea: false,
    locationStale: false,
    requiresFreshLocationForFree: false,
    expiredReason: 'outside_service_area',
    autoMarkedUnavailable: true,
    freeDurationMinutes: 30,
    locationStaleMinutes: 10,
  });

  // Both nested availability and top-level aliases match
  assert.equal(autoOfflineSnapshot.availability.availabilityStatus, 'offline');
  assert.equal(autoOfflineSnapshot.availabilityStatus, 'offline');
  assert.equal(autoOfflineSnapshot.autoMarkedUnavailable, true);
  assert.equal(autoOfflineSnapshot.expiredReason, 'outside_service_area');

  const parsedNested = parseRiderAvailabilityFromPayload(autoOfflineSnapshot);
  assert.ok(parsedNested);
  assert.equal(parsedNested.availabilityStatus, 'offline');
  assert.equal(parsedNested.autoMarkedUnavailable, true);
  assert.equal(parsedNested.expiredReason, 'outside_service_area');

  // Top-level-only payload also parses cleanly
  const parsedFlat = parseRiderAvailabilityFromPayload({
    availabilityStatus: 'free',
    isOnline: true,
    freeExpiresAt: '2026-06-01T12:30:00.000Z',
    locationUpdatedAt: '2026-06-01T12:00:00.000Z',
    locationZoneId: 'zone-tanke',
    zoneName: 'Tanke',
    inServiceArea: true,
    locationStale: false,
    requiresFreshLocationForFree: false,
    expiredReason: null,
    autoMarkedUnavailable: false,
    freeDurationMinutes: 30,
    locationStaleMinutes: 10,
  });
  assert.ok(parsedFlat);
  assert.equal(parsedFlat.availabilityStatus, 'free');
  assert.equal(parsedFlat.zoneName, 'Tanke');

  // Malformed payloads fail cleanly to null
  assert.equal(parseRiderAvailabilityFromPayload(null), null);
  assert.equal(parseRiderAvailabilityFromPayload({ error: 'failed' }), null);
  assert.equal(
    parseRiderAvailabilityFromPayload({ availabilityStatus: 'bogus' }),
    null
  );
});

// ============================================================================
// 5. REMEDIATION CONCURRENCY & ATOMIC STAGE-DISPATCH SIMULATIONS
// ============================================================================

/**
 * Deterministic in-memory mirror of Migration 0015's fenced atomic
 * stage-dispatch claim table (`ride_request_stage_dispatches`), fenced
 * `write_matching_stage_notifications()`, fenced `complete_matching_stage_dispatch()`,
 * stale-claim reclamation with token rotation, and per-stage batch cap (default 5).
 *
 * NOTE: Deterministic in-memory simulation ONLY — NOT a live PostgreSQL test.
 */
class AtomicStageDispatchSimulator {
  private claims = new Map<
    string,
    {
      status: 'claimed' | 'completed';
      claimToken: string;
      claimGeneration: number;
      claimedAtMs: number;
      notifiedCount: number;
    }
  >();
  private notifiedByRequest = new Map<string, Set<string>>();
  private notifiedByStage = new Map<string, Set<string>>();
  private tokenSeq = 0;

  claimStage(
    requestId: string,
    stage: number,
    nowMs: number,
    staleClaimSeconds = 30
  ): { claimed: true; status: 'claimed' | 'reclaimed'; claimToken: string; generation: number } | { claimed: false; status: string; claimToken: null } {
    const key = `${requestId}:${stage}`;
    const existing = this.claims.get(key);
    if (!existing) {
      const claimToken = `claim-token-${++this.tokenSeq}`;
      this.claims.set(key, {
        status: 'claimed',
        claimToken,
        claimGeneration: 1,
        claimedAtMs: nowMs,
        notifiedCount: 0,
      });
      return { claimed: true, status: 'claimed', claimToken, generation: 1 };
    }
    if (existing.status === 'completed') {
      return { claimed: false, status: 'completed', claimToken: null };
    }
    if (nowMs - existing.claimedAtMs >= staleClaimSeconds * 1000) {
      const claimToken = `claim-token-${++this.tokenSeq}`;
      existing.claimToken = claimToken;
      existing.claimGeneration += 1;
      existing.claimedAtMs = nowMs;
      return {
        claimed: true,
        status: 'reclaimed',
        claimToken,
        generation: existing.claimGeneration,
      };
    }
    return { claimed: false, status: existing.status, claimToken: null };
  }

  writeStageNotifications(
    requestId: string,
    stage: number,
    claimToken: string,
    riderIds: string[],
    maxBatchSize = 5
  ): { applied: boolean; insertedCount: number; insertedRiderIds: string[]; reason: string } {
    const key = `${requestId}:${stage}`;
    const claim = this.claims.get(key);
    if (!claim || claim.status !== 'claimed' || claim.claimToken !== claimToken) {
      return {
        applied: false,
        insertedCount: 0,
        insertedRiderIds: [],
        reason: 'claim_ownership_lost',
      };
    }

    const reqSet = this.notifiedByRequest.get(requestId) ?? new Set<string>();
    const stageSet = this.notifiedByStage.get(key) ?? new Set<string>();
    const remainingSlots = Math.max(0, maxBatchSize - stageSet.size);
    const insertedRiderIds: string[] = [];

    for (const riderId of riderIds) {
      if (insertedRiderIds.length >= remainingSlots) break;
      if (!reqSet.has(riderId)) {
        reqSet.add(riderId);
        stageSet.add(riderId);
        insertedRiderIds.push(riderId);
      }
    }

    this.notifiedByRequest.set(requestId, reqSet);
    this.notifiedByStage.set(key, stageSet);
    claim.notifiedCount = stageSet.size;
    return {
      applied: true,
      insertedCount: insertedRiderIds.length,
      insertedRiderIds,
      reason: 'ok',
    };
  }

  completeStage(
    requestId: string,
    stage: number,
    claimToken: string,
    options: { failed?: boolean } = {}
  ): boolean {
    const key = `${requestId}:${stage}`;
    const claim = this.claims.get(key);
    if (!claim || claim.status !== 'claimed' || claim.claimToken !== claimToken) {
      return false;
    }

    const stageCount = this.notifiedByStage.get(key)?.size ?? 0;
    if (options.failed && stageCount === 0) {
      this.claims.delete(key);
      return false;
    }

    claim.status = 'completed';
    claim.notifiedCount = stageCount;
    return true;
  }

  getClaim(requestId: string, stage: number) {
    return this.claims.get(`${requestId}:${stage}`) ?? null;
  }

  getNotifiedCount(requestId: string): number {
    return this.notifiedByRequest.get(requestId)?.size ?? 0;
  }

  getStageNotifiedCount(requestId: string, stage: number): number {
    return this.notifiedByStage.get(`${requestId}:${stage}`)?.size ?? 0;
  }
}

test('Simulation (Remediation): Atomic stage-dispatch lock guarantees one batch per (request, stage) under racing callers and supports stale-claim recovery with unique tokens', () => {
  const lockSim = new AtomicStageDispatchSimulator();
  const t0 = Date.parse('2026-06-01T12:00:00.000Z');

  // 5 concurrent workers race to dispatch Stage 1 for req-race
  const claimResults = Array.from({ length: 5 }, () =>
    lockSim.claimStage('req-race', 1, t0, 30)
  );
  const winners = claimResults.filter((r) => r.claimed);
  assert.equal(winners.length, 1);
  assert.ok(winners[0].claimed);

  // Winner writes 5 notifications with its fencing token and completes stage 1
  const write1 = lockSim.writeStageNotifications(
    'req-race',
    1,
    winners[0].claimToken,
    ['r1', 'r2', 'r3', 'r4', 'r5']
  );
  assert.equal(write1.applied, true);
  assert.equal(write1.insertedCount, 5);
  assert.equal(lockSim.completeStage('req-race', 1, winners[0].claimToken), true);

  // Late retries for Stage 1 MUST be blocked even after stale timeout
  const lateRetry = lockSim.claimStage('req-race', 1, t0 + 120_000, 30);
  assert.equal(lateRetry.claimed, false);
  assert.equal(lateRetry.status, 'completed');

  // Stage 2 can be claimed once at t+60s, and a crashed worker's claim recovers after 30s
  const workerA = lockSim.claimStage('req-race', 2, t0 + 60_000, 30);
  assert.equal(workerA.claimed, true);
  // Before 30s stale window, second worker is blocked
  assert.equal(lockSim.claimStage('req-race', 2, t0 + 80_000, 30).claimed, false);
  // At 30s stale window without completion, recovery worker B reclaims Stage 2 with a NEW token
  const workerB = lockSim.claimStage('req-race', 2, t0 + 95_000, 30);
  assert.equal(workerB.claimed, true);
  if (workerA.claimed && workerB.claimed) {
    assert.notEqual(workerB.claimToken, workerA.claimToken);
    assert.equal(workerB.generation, 2);
    const write2 = lockSim.writeStageNotifications(
      'req-race',
      2,
      workerB.claimToken,
      ['r6', 'r7', 'r8']
    );
    assert.equal(write2.applied, true);
    assert.equal(write2.insertedCount, 3);
    assert.equal(lockSim.completeStage('req-race', 2, workerB.claimToken), true);
  }
  assert.equal(lockSim.getNotifiedCount('req-race'), 8);
});

test('Simulation (Remediation): Stale dispatcher loses ownership after reclamation and cannot write notifications, release, or complete the reclaimed stage', () => {
  const lockSim = new AtomicStageDispatchSimulator();
  const t0 = Date.parse('2026-06-01T12:00:00.000Z');

  // Worker A acquires Stage 1 and stalls beyond stale window
  const claimA = lockSim.claimStage('req-stale', 1, t0, 30);
  assert.equal(claimA.claimed, true);
  assert.ok(claimA.claimed);

  // Worker B reclaims Stage 1 at t+35s and receives a fresh token
  const claimB = lockSim.claimStage('req-stale', 1, t0 + 35_000, 30);
  assert.equal(claimB.claimed, true);
  assert.ok(claimB.claimed);
  assert.equal(claimB.status, 'reclaimed');
  assert.notEqual(claimB.claimToken, claimA.claimToken);

  // Worker A wakes up and tries to write notifications with its stale token -> MUST BE REJECTED
  const staleWrite = lockSim.writeStageNotifications(
    'req-stale',
    1,
    claimA.claimToken,
    ['r-stale-1', 'r-stale-2', 'r-stale-3']
  );
  assert.equal(staleWrite.applied, false);
  assert.equal(staleWrite.insertedCount, 0);
  assert.equal(staleWrite.reason, 'claim_ownership_lost');
  assert.equal(lockSim.getStageNotifiedCount('req-stale', 1), 0);

  // Worker A tries to mark Stage 1 complete OR release on failure -> MUST BE REJECTED
  assert.equal(lockSim.completeStage('req-stale', 1, claimA.claimToken), false);
  assert.equal(
    lockSim.completeStage('req-stale', 1, claimA.claimToken, { failed: true }),
    false
  );

  // Worker B's active claim MUST remain intact (still 'claimed' with tokenB)
  const activeClaim = lockSim.getClaim('req-stale', 1);
  assert.ok(activeClaim);
  assert.equal(activeClaim.status, 'claimed');
  assert.equal(activeClaim.claimToken, claimB.claimToken);

  // Worker B writes its valid batch and completes Stage 1 cleanly
  const validWrite = lockSim.writeStageNotifications(
    'req-stale',
    1,
    claimB.claimToken,
    ['r-b-1', 'r-b-2', 'r-b-3', 'r-b-4', 'r-b-5']
  );
  assert.equal(validWrite.applied, true);
  assert.equal(validWrite.insertedCount, 5);
  assert.equal(lockSim.completeStage('req-stale', 1, claimB.claimToken), true);
  assert.equal(lockSim.getClaim('req-stale', 1)?.status, 'completed');
});

test('Simulation (Remediation): Concurrent and reclaimed stage dispatches never exceed the max 5 newly notified riders per stage', () => {
  const lockSim = new AtomicStageDispatchSimulator();
  const t0 = Date.parse('2026-06-01T12:00:00.000Z');

  // Case 1: Single worker submits 8 candidates -> capped strictly at 5
  const c1 = lockSim.claimStage('req-cap-1', 1, t0, 30);
  assert.ok(c1.claimed);
  const w1 = lockSim.writeStageNotifications(
    'req-cap-1',
    1,
    c1.claimToken,
    ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8'],
    5
  );
  assert.equal(w1.applied, true);
  assert.equal(w1.insertedCount, 5);
  assert.equal(lockSim.getStageNotifiedCount('req-cap-1', 1), 5);
  assert.equal(lockSim.completeStage('req-cap-1', 1, c1.claimToken), true);

  // Case 2: Worker A writes 3 notifications then crashes before completion;
  // Worker B reclaims Stage 1 after 30s and submits 5 more riders -> only 2 slots remain,
  // total newly notified riders for Stage 1 stays strictly <= 5.
  const cA = lockSim.claimStage('req-cap-2', 1, t0, 30);
  assert.ok(cA.claimed);
  const partialA = lockSim.writeStageNotifications(
    'req-cap-2',
    1,
    cA.claimToken,
    ['r1', 'r2', 'r3'],
    5
  );
  assert.equal(partialA.applied, true);
  assert.equal(partialA.insertedCount, 3);

  const cB = lockSim.claimStage('req-cap-2', 1, t0 + 35_000, 30);
  assert.ok(cB.claimed);
  // Stale Worker A cannot write any more rows
  assert.equal(
    lockSim.writeStageNotifications('req-cap-2', 1, cA.claimToken, ['r9', 'r10'], 5).applied,
    false
  );
  // Worker B fills only the remaining 2 slots (3 + 2 = 5 max)
  const finishB = lockSim.writeStageNotifications(
    'req-cap-2',
    1,
    cB.claimToken,
    ['r3', 'r4', 'r5', 'r6', 'r7'],
    5
  );
  assert.equal(finishB.applied, true);
  assert.equal(finishB.insertedCount, 2);
  assert.deepEqual(finishB.insertedRiderIds, ['r4', 'r5']);
  assert.equal(lockSim.getStageNotifiedCount('req-cap-2', 1), 5);
  assert.equal(lockSim.completeStage('req-cap-2', 1, cB.claimToken), true);
});

test('Simulation (Remediation): Single rider racing two different ride requests simultaneously can only win one', () => {
  const sim = new AtomicMarketplaceSimulator();
  sim.riders.set('rider-solo', {
    id: 'rider-solo',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });

  for (const id of ['req-a', 'req-b']) {
    sim.requests.set(id, {
      id,
      customerId: id === 'req-a' ? 'cust-a' : 'cust-b',
      status: 'open',
      proposedFareNgn: 400,
      agreedFareNgn: null,
      matchedRiderId: null,
      createdAtIso: '2026-06-01T12:00:00Z',
      expiresAtIso: '2026-06-01T12:03:00Z',
      matchingStage: 1,
      searchRadiusMeters: 1000,
      arrivedAt: null,
    });
    sim.notifications.push({
      requestId: id,
      riderId: 'rider-solo',
      status: 'pending',
    });
  }

  const first = sim.riderAcceptOriginal('req-a', 'rider-solo');
  const second = sim.riderAcceptOriginal('req-b', 'rider-solo');

  assert.deepEqual(first, { ok: true });
  assert.deepEqual(second, { ok: false, code: 409 });
  assert.equal(sim.requests.get('req-a')!.matchedRiderId, 'rider-solo');
  assert.equal(sim.requests.get('req-b')!.matchedRiderId, null);
  assert.equal(sim.requests.get('req-b')!.status, 'open');
  assert.equal(sim.riders.get('rider-solo')!.availabilityStatus, 'busy');
});

test('Simulation (Remediation): Rider whose notification was declined or expired cannot accept, and post-trip offline state blocks matching until fresh GPS', () => {
  const sim = new AtomicMarketplaceSimulator();
  sim.riders.set('rider-1', {
    id: 'rider-1',
    availabilityStatus: 'free',
    isOnline: true,
    requiresFreshLocationForFree: false,
  });
  sim.requests.set('req-x', {
    id: 'req-x',
    customerId: 'cust-1',
    status: 'open',
    proposedFareNgn: 400,
    agreedFareNgn: null,
    matchedRiderId: null,
    createdAtIso: '2026-06-01T12:00:00Z',
    expiresAtIso: '2026-06-01T12:03:00Z',
    matchingStage: 1,
    searchRadiusMeters: 1000,
    arrivedAt: null,
  });
  sim.notifications.push({
    requestId: 'req-x',
    riderId: 'rider-1',
    status: 'declined',
  });

  assert.deepEqual(sim.riderAcceptOriginal('req-x', 'rider-1'), {
    ok: false,
    code: 403,
  });

  // Post-trip rider is offline (requires_fresh_location_for_free = true in DB) -> excluded from matching
  const postTripCandidate = makeEligibleRider({
    availabilityStatus: 'offline',
  });
  const res = evaluateRiderMatchingEligibility(
    postTripCandidate,
    'ilorin_pilot',
    Date.parse('2026-06-01T12:00:00.000Z')
  );
  assert.equal(res.eligible, false);
  assert.equal(res.reason, 'not_free');
});

// ============================================================================
// 6. STATIC POSTGRESQL MIGRATION 0015 & CODE SECURITY VERIFICATION
//    (NOTE: Static SQL/source assertions ONLY — NOT a substitute for running
//     migrations 0013-0015 against a live isolated PostgreSQL / Supabase DB.)
// ============================================================================

test('Security Static Verification: Migration 0015 enforces PostgreSQL geometry validation, verification hardening, single active customer request, pre-agreement privacy, atomic dispatch lock, and problem-report column privileges', () => {
  const sql0015Path = path.join(
    ROOT,
    'supabase/migrations/0015_stage2_stage3_security_remediation.sql'
  );
  assert.ok(fs.existsSync(sql0015Path), 'Migration 0015 must exist');
  const sql0015 = fs.readFileSync(sql0015Path, 'utf8');

  // 3.A Authoritative PostgreSQL GeoJSON geometry engine & ignored client zone/boolean claims
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION app_private\.is_point_in_geojson_polygon/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION app_private\.resolve_active_zone_for_point/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.set_rider_availability[\s\S]*?resolve_active_zone_for_point/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.refresh_rider_location[\s\S]*?resolve_active_zone_for_point/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.get_my_rider_availability/);

  // 3.B Coordinate-based customer pickup polygon verification & fare-guidance DB rule
  assert.match(sql0015, /require_fare_guidance_for_request/);
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION app_private\.validate_ride_request_insert[\s\S]*?is_point_in_geojson_polygon/
  );
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION app_private\.validate_ride_request_insert[\s\S]*?get_ride_request_insert_policy/
  );

  // 3.C Database-enforced pre-agreement pickup privacy:
  //     RLS policy restricted to post-agreement matched rides + narrowly scoped RPC without exact coords/notes/customer PII
  assert.match(
    sql0015,
    /CREATE POLICY "ride_requests_rider_select_authorized"[\s\S]*?matched_rider_id = auth\.uid\(\)[\s\S]*?'agreed'[\s\S]*?'rider_en_route'[\s\S]*?'in_progress'[\s\S]*?'completed'[\s\S]*?'cancelled'/
  );
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.get_rider_incoming_requests/);
  const incomingRpcMatch = sql0015.match(
    /CREATE OR REPLACE FUNCTION public\.get_rider_incoming_requests[\s\S]*?\$\$;/
  );
  assert.ok(incomingRpcMatch, 'get_rider_incoming_requests function body must exist');
  const incomingRpcBody = incomingRpcMatch[0];
  assert.doesNotMatch(incomingRpcBody, /\bpickup_latitude\b/);
  assert.doesNotMatch(incomingRpcBody, /\bpickup_longitude\b/);
  assert.doesNotMatch(incomingRpcBody, /\bpickup_accuracy_m\b/);
  assert.doesNotMatch(incomingRpcBody, /\bpickup_note\b/);
  assert.doesNotMatch(incomingRpcBody, /\bpickup_landmark_id\b/);

  // 3.D Completed operational verification (no legacy exemption) + live eligibility revalidation
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION app_private\.is_rider_verified_and_approved/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION app_private\.assert_rider_live_marketplace_eligibility/);
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION app_private\.is_approved_rider[\s\S]*?is_rider_verified_and_approved/
  );
  // Ensure is_rider_verified_and_approved enforces legacy_verification_review_required = FALSE and all 3 timestamps
  const verifiedFnMatch = sql0015.match(
    /CREATE OR REPLACE FUNCTION app_private\.is_rider_verified_and_approved[\s\S]*?\$\$;/
  );
  assert.ok(verifiedFnMatch);
  assert.match(verifiedFnMatch[0], /legacy_verification_review_required\s*=\s*FALSE/);
  assert.match(verifiedFnMatch[0], /contact_verified_at\s+IS\s+NOT\s+NULL/);
  assert.match(verifiedFnMatch[0], /identity_verified_at\s+IS\s+NOT\s+NULL/);
  assert.match(verifiedFnMatch[0], /eligibility_verified_at\s+IS\s+NOT\s+NULL/);

  // 3.E Column-level privileges on trip_problem_reports & atomic audited admin RPCs
  assert.match(sql0015, /REVOKE ALL ON TABLE public\.trip_problem_reports FROM PUBLIC, anon, authenticated/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.admin_list_trip_problem_reports/);
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION public\.admin_update_trip_problem_report[\s\S]*?INSERT INTO public\.admin_audit_logs/
  );

  // 4. Consistent FOR UPDATE locking & live eligibility in negotiation/acceptance RPCs
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION public\.rider_accept_ride_request[\s\S]*?assert_rider_live_marketplace_eligibility/
  );
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION public\.submit_rider_counteroffer[\s\S]*?assert_rider_live_marketplace_eligibility/
  );
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION public\.accept_ride_offer[\s\S]*?assert_rider_live_marketplace_eligibility/
  );

  // 5.A Atomic stage-dispatch claim table & fenced RPCs
  assert.match(sql0015, /CREATE TABLE IF NOT EXISTS public\.ride_request_stage_dispatches/);
  assert.match(sql0015, /claim_token UUID NOT NULL/);
  assert.match(sql0015, /claim_generation INTEGER NOT NULL/);
  assert.match(sql0015, /ALTER TABLE public\.ride_request_stage_dispatches FORCE ROW LEVEL SECURITY/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.claim_matching_stage_dispatch[\s\S]*?claim_token UUID/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.write_matching_stage_notifications[\s\S]*?claim_token IS DISTINCT FROM p_claim_token/);
  assert.match(sql0015, /CREATE OR REPLACE FUNCTION public\.complete_matching_stage_dispatch[\s\S]*?claim_token IS DISTINCT FROM p_claim_token/);

  // 7. Single active request per customer partial unique index with non-destructive pre-check
  assert.match(sql0015, /uq_ride_requests_one_active_per_customer/);
  assert.match(sql0015, /RAISE EXCEPTION[\s\S]*?multiple active ride requests/i);
});

test('Security Static Verification (Focused Migration 0015 Audit): SECURITY INVOKER triggers invoke only authenticated-executable least-privilege helpers while keeping sensitive helpers revoked', () => {
  const sql0009 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/0009_batch_1_5b_security_corrections.sql'),
    'utf8'
  );
  const sql0015 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/0015_stage2_stage3_security_remediation.sql'),
    'utf8'
  );

  // 1. Authenticated customer ride_requests INSERT path:
  //    validate_ride_request_insert() stays SECURITY INVOKER (so is_privileged_or_admin()
  //    checks true current_user and never bypasses protected fields) and calls ONLY
  //    helpers granted EXECUTE to authenticated.
  const insertTriggerMatch = sql0015.match(
    /CREATE OR REPLACE FUNCTION app_private\.validate_ride_request_insert\(\)[\s\S]*?\$\$;/
  );
  assert.ok(insertTriggerMatch, 'validate_ride_request_insert() must exist in 0015');
  const insertTriggerBody = insertTriggerMatch[0];
  assert.match(insertTriggerBody, /\bSECURITY INVOKER\b/);
  assert.match(insertTriggerBody, /SET search_path = ''/);
  // Must NOT call revoked generic config readers directly
  assert.doesNotMatch(insertTriggerBody, /app_private\.get_config_bool\(/);
  assert.doesNotMatch(insertTriggerBody, /app_private\.get_config_int\(/);
  // Must validate invalid & out-of-zone pickup coordinates
  assert.match(insertTriggerBody, /app_private\.is_valid_coordinate_pair\(/);
  assert.match(insertTriggerBody, /app_private\.is_point_in_geojson_polygon\(/);
  assert.match(insertTriggerBody, /Pickup coordinates do not fall inside the boundary polygon/);
  assert.match(insertTriggerBody, /app_private\.get_ride_request_insert_policy\(\)/);

  // Every app_private helper called inside validate_ride_request_insert() must be granted to authenticated
  assert.match(
    sql0015,
    /GRANT EXECUTE ON FUNCTION app_private\.is_valid_coordinate_pair\(DOUBLE PRECISION, DOUBLE PRECISION\) TO authenticated, service_role;/
  );
  assert.match(
    sql0015,
    /CREATE OR REPLACE FUNCTION app_private\.is_point_in_geojson_polygon[\s\S]*?SECURITY DEFINER[\s\S]*?SET search_path = ''/
  );
  assert.match(
    sql0015,
    /GRANT EXECUTE ON FUNCTION app_private\.is_point_in_geojson_polygon\(DOUBLE PRECISION, DOUBLE PRECISION, JSONB\) TO authenticated, service_role;/
  );
  assert.match(
    sql0015,
    /GRANT EXECUTE ON FUNCTION app_private\.get_ride_request_insert_policy\(\) TO authenticated, service_role;/
  );
  assert.match(
    sql0009,
    /GRANT EXECUTE ON FUNCTION app_private\.is_privileged_or_admin\(\) TO authenticated, service_role;/
  );

  // 2. Verified rider UPDATE path:
  //    guard_riders_update() stays SECURITY INVOKER (so is_privileged_db_context()
  //    checks true current_user) and calls is_approved_rider() (granted to authenticated)
  //    instead of revoked is_rider_verified_and_approved(UUID).
  const riderTriggerMatch = sql0015.match(
    /CREATE OR REPLACE FUNCTION app_private\.guard_riders_update\(\)[\s\S]*?\$\$;/
  );
  assert.ok(riderTriggerMatch, 'guard_riders_update() must exist in 0015');
  const riderTriggerBody = riderTriggerMatch[0];
  assert.match(riderTriggerBody, /\bSECURITY INVOKER\b/);
  assert.match(riderTriggerBody, /SET search_path = ''/);
  assert.match(riderTriggerBody, /app_private\.is_approved_rider\(\)/);
  assert.doesNotMatch(riderTriggerBody, /app_private\.is_rider_verified_and_approved\(/);
  assert.match(
    sql0015,
    /GRANT EXECUTE ON FUNCTION app_private\.is_approved_rider\(\) TO authenticated, service_role;/
  );
  assert.match(
    sql0009,
    /GRANT EXECUTE ON FUNCTION app_private\.is_privileged_db_context\(\) TO authenticated, service_role;/
  );
  assert.match(
    sql0009,
    /GRANT EXECUTE ON FUNCTION app_private\.is_non_anonymous_authenticated\(\) TO authenticated, service_role;/
  );

  // 3. Least-privilege boundary: sensitive app_private helpers & trigger functions
  //    MUST remain strictly revoked from PUBLIC, anon, authenticated (no blanket schema grants).
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.get_config_int\(TEXT, INTEGER, INTEGER, INTEGER\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.get_config_bool\(TEXT, BOOLEAN\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.is_rider_verified_and_approved\(UUID\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.resolve_active_zone_for_point\(DOUBLE PRECISION, DOUBLE PRECISION, TEXT\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.is_point_on_segment\([\s\S]*?\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.is_point_in_ring\([\s\S]*?\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.is_point_in_polygon_rings\([\s\S]*?\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.guard_riders_update\(\) FROM PUBLIC, anon, authenticated;/
  );
  assert.match(
    sql0015,
    /REVOKE ALL ON FUNCTION app_private\.validate_ride_request_insert\(\) FROM PUBLIC, anon, authenticated;/
  );
  assert.doesNotMatch(sql0015, /GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_private/);
});

test('Unit (Remediation): Invalid and out-of-zone pickup coordinates are rejected before request creation', () => {
  const activeZones: ActiveZoneBoundary[] = [
    {
      id: 'zone-tanke',
      code: 'tanke',
      name: 'Tanke',
      pilot_area_code: 'ilorin_pilot',
      is_active: true,
      boundary_geojson: TEST_SQUARE_POLYGON,
    },
    {
      id: 'zone-inactive',
      code: 'inactive',
      name: 'Inactive Zone',
      pilot_area_code: 'ilorin_pilot',
      is_active: false,
      boundary_geojson: TEST_SQUARE_POLYGON,
    },
  ];

  // Invalid coordinate values rejected
  assert.equal(isValidCoordinatePair(Number.NaN, 4.5), false);
  assert.equal(isValidCoordinatePair(95, 4.5), false);
  assert.equal(isValidCoordinatePair(8.5, 190), false);
  assert.equal(isValidCoordinatePair(null, 4.5), false);

  // Out-of-zone coordinate rejected even when numerically valid
  assert.equal(isPointInGeoJsonPolygon({ latitude: 9.2, longitude: 5.2 }, TEST_SQUARE_POLYGON), false);
  assert.equal(
    resolveActiveZoneForPoint({ latitude: 9.2, longitude: 5.2 }, activeZones, 'ilorin_pilot'),
    null
  );

  // Valid in-zone coordinate resolves to active zone only (never inactive zone)
  const resolved = resolveActiveZoneForPoint(
    { latitude: 8.49, longitude: 4.55 },
    activeZones,
    'ilorin_pilot'
  );
  assert.ok(resolved);
  assert.equal(resolved.id, 'zone-tanke');
});

test('Security Static Verification: Server routes, views, and UI use hardened RPCs, fenced dispatcher writes, canonical availability parser, and fare-guidance enforcement', () => {
  const riderViews = fs.readFileSync(
    path.join(ROOT, 'src/lib/marketplace/rider-views.ts'),
    'utf8'
  );
  assert.match(riderViews, /rpc\('get_rider_incoming_requests'/);

  const monitoring = fs.readFileSync(
    path.join(ROOT, 'src/lib/admin/monitoring.ts'),
    'utf8'
  );
  assert.match(monitoring, /rpc\('admin_list_trip_problem_reports'/);

  const reportPatchRoute = fs.readFileSync(
    path.join(ROOT, 'src/app/api/admin/monitoring/reports/[reportId]/route.ts'),
    'utf8'
  );
  assert.match(reportPatchRoute, /rpc\(\s*'admin_update_trip_problem_report'/);

  const dispatcher = fs.readFileSync(
    path.join(ROOT, 'src/lib/marketplace/dispatcher.ts'),
    'utf8'
  );
  assert.match(dispatcher, /rpc\(\s*'claim_matching_stage_dispatch'/);
  assert.match(dispatcher, /rpc\(\s*'write_matching_stage_notifications'/);
  assert.match(dispatcher, /rpc\(\s*'complete_matching_stage_dispatch'/);
  assert.match(dispatcher, /p_claim_token:\s*claimToken/);
  // Dispatcher MUST NOT perform unfenced direct upserts into request_notifications
  assert.doesNotMatch(dispatcher, /from\('request_notifications'\)[\s\S]{0,120}\.upsert\(/);
  assert.match(dispatcher, /loadAuthoritativeMarketplaceConfig/);

  const riderShell = fs.readFileSync(
    path.join(ROOT, 'src/components/shells/RiderShell.tsx'),
    'utf8'
  );
  assert.match(riderShell, /parseRiderAvailabilityFromPayload/);
  assert.match(riderShell, /!initialState\.legacyVerificationReviewRequired/);

  const customerFlow = fs.readFileSync(
    path.join(ROOT, 'src/components/customer/CustomerDiscoveryFlow.tsx'),
    'utf8'
  );
  assert.match(customerFlow, /destinationLandmarkId:/);
  assert.match(customerFlow, /fareGuidanceRequired/);

  const serverAuth = fs.readFileSync(
    path.join(ROOT, 'src/lib/auth/server-auth.ts'),
    'utf8'
  );
  assert.match(serverAuth, /export function isRiderOperationallyVerified/);

  // Housekeeping: prompt asset must NOT remain inside public/, and *.tsbuildinfo must be gitignored
  assert.equal(
    fs.existsSync(path.join(ROOT, 'public/assets')),
    false,
    'public/assets prompt artifact must not be publicly served'
  );
  const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  assert.match(
    gitignore,
    /^\*\.tsbuildinfo$/m,
    '.gitignore must ignore *.tsbuildinfo build artifacts'
  );
  assert.ok(
    fs.existsSync(path.join(ROOT, '.github/workflows/ci.yml')),
    'CI workflow must exist'
  );
});

test('Security Static Verification (Lock-Order Audit): complete_matching_stage_dispatch() locks ride_requests FOR UPDATE before ride_request_stage_dispatches FOR UPDATE', () => {
  // Static SQL inspection ONLY — NOT a live PostgreSQL concurrency test.
  // Live database integration testing against an isolated Supabase staging project remains outstanding.
  const sql0015 = fs.readFileSync(
    path.join(ROOT, 'supabase/migrations/0015_stage2_stage3_security_remediation.sql'),
    'utf8'
  );

  const completeFnMatch = sql0015.match(
    /CREATE OR REPLACE FUNCTION public\.complete_matching_stage_dispatch\([\s\S]*?\$\$;/
  );
  assert.ok(
    completeFnMatch,
    'public.complete_matching_stage_dispatch() must exist in Migration 0015'
  );
  const completeFnBody = completeFnMatch[0];

  const requestLockMatch = completeFnBody.match(
    /FROM\s+public\.ride_requests[\s\S]*?FOR\s+UPDATE;/
  );
  const dispatchLockMatch = completeFnBody.match(
    /FROM\s+public\.ride_request_stage_dispatches[\s\S]*?FOR\s+UPDATE;/
  );

  assert.ok(
    requestLockMatch && requestLockMatch.index !== undefined,
    'complete_matching_stage_dispatch() must lock public.ride_requests with FOR UPDATE'
  );
  assert.ok(
    dispatchLockMatch && dispatchLockMatch.index !== undefined,
    'complete_matching_stage_dispatch() must lock public.ride_request_stage_dispatches with FOR UPDATE'
  );
  assert.ok(
    requestLockMatch.index < dispatchLockMatch.index,
    'complete_matching_stage_dispatch() must lock public.ride_requests BEFORE public.ride_request_stage_dispatches'
  );

  // Verify safe FALSE return if ride_requests row no longer exists before touching dispatch claim
  const betweenLocks = completeFnBody.slice(
    requestLockMatch.index,
    dispatchLockMatch.index
  );
  assert.match(betweenLocks, /IF\s+NOT\s+FOUND\s+THEN[\s\S]*?RETURN\s+FALSE;/);

  // Confirm all three dispatch RPCs share the exact same canonical lock order
  for (const fnName of [
    'claim_matching_stage_dispatch',
    'write_matching_stage_notifications',
    'complete_matching_stage_dispatch',
  ]) {
    const fnMatch = sql0015.match(
      new RegExp(
        `CREATE OR REPLACE FUNCTION public\\.${fnName}\\([\\s\\S]*?\\$\\$;`
      )
    );
    assert.ok(fnMatch, `public.${fnName}() must exist in Migration 0015`);
    const body = fnMatch[0];
    const reqIdx = body.search(/FROM\s+public\.ride_requests[\s\S]*?FOR\s+UPDATE;/);
    const dispIdx = body.search(
      /FROM\s+public\.ride_request_stage_dispatches[\s\S]*?FOR\s+UPDATE;/
    );
    assert.ok(reqIdx >= 0, `${fnName} must lock public.ride_requests FOR UPDATE`);
    assert.ok(
      dispIdx >= 0,
      `${fnName} must lock public.ride_request_stage_dispatches FOR UPDATE`
    );
    assert.ok(
      reqIdx < dispIdx,
      `${fnName} must lock public.ride_requests before public.ride_request_stage_dispatches`
    );
  }
});


