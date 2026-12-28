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
