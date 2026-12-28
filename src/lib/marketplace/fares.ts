import type {
  DirectionalRoutePriceRecord,
  DirectionalZonePriceRecord,
} from '@/types/database';

export interface DirectionalFareGuidance {
  source: 'directional_route' | 'directional_zone' | 'none';
  minFareNgn: number | null;
  recommendedFareNgn: number | null;
  maxFareNgn: number | null;
  pricingId: string | null;
}

/**
 * Pure directional fare guidance resolver.
 *
 * Priority:
 *   1. Active directional route price matching exact (origin_landmark_id -> destination_landmark_id)
 *      when originLandmarkId is provided. Strictly directional: A -> B NEVER falls back to B -> A.
 *   2. Active directional zone price matching exact (origin_zone_id -> destination_zone_id).
 *      Strictly directional: Zone A -> Zone B NEVER falls back to Zone B -> Zone A.
 *   3. No guidance (`source: 'none'`, all fare fields null).
 */
export function resolveDirectionalFareGuidance(params: {
  originLandmarkId?: string | null;
  destinationLandmarkId: string;
  originZoneId: string;
  destinationZoneId: string;
  routePrices: readonly DirectionalRoutePriceRecord[];
  zonePrices: readonly DirectionalZonePriceRecord[];
}): DirectionalFareGuidance {
  if (params.originLandmarkId) {
    const routeMatch = params.routePrices.find(
      (rp) =>
        rp.is_active &&
        rp.origin_landmark_id === params.originLandmarkId &&
        rp.destination_landmark_id === params.destinationLandmarkId
    );
    if (routeMatch) {
      return {
        source: 'directional_route',
        minFareNgn: routeMatch.min_fare_ngn,
        recommendedFareNgn: routeMatch.recommended_fare_ngn,
        maxFareNgn: routeMatch.max_fare_ngn,
        pricingId: routeMatch.id,
      };
    }
  }

  const zoneMatch = params.zonePrices.find(
    (zp) =>
      zp.is_active &&
      zp.origin_zone_id === params.originZoneId &&
      zp.destination_zone_id === params.destinationZoneId
  );
  if (zoneMatch) {
    return {
      source: 'directional_zone',
      minFareNgn: zoneMatch.min_fare_ngn,
      recommendedFareNgn: zoneMatch.recommended_fare_ngn,
      maxFareNgn: zoneMatch.max_fare_ngn,
      pricingId: zoneMatch.id,
    };
  }

  return {
    source: 'none',
    minFareNgn: null,
    recommendedFareNgn: null,
    maxFareNgn: null,
    pricingId: null,
  };
}

export function validateWholeNairaFare(
  amount: unknown,
  label = 'Fare'
): { ok: true; value: number } | { ok: false; error: string } {
  const num =
    typeof amount === 'number'
      ? amount
      : typeof amount === 'string' && amount.trim() !== ''
        ? Number(amount.trim())
        : NaN;

  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { ok: false, error: `${label} must be a whole-naira integer.` };
  }
  if (num < 50 || num > 100000) {
    return {
      ok: false,
      error: `${label} must be between ₦50 and ₦100,000.`,
    };
  }
  return { ok: true, value: num };
}

export function validateFareBand(params: {
  minFareNgn: unknown;
  recommendedFareNgn: unknown;
  maxFareNgn: unknown;
}):
  | {
      ok: true;
      minFareNgn: number;
      recommendedFareNgn: number;
      maxFareNgn: number;
    }
  | { ok: false; error: string } {
  const min = validateWholeNairaFare(params.minFareNgn, 'Minimum fare');
  if (!min.ok) return min;
  const rec = validateWholeNairaFare(
    params.recommendedFareNgn,
    'Recommended fare'
  );
  if (!rec.ok) return rec;
  const max = validateWholeNairaFare(params.maxFareNgn, 'Maximum fare');
  if (!max.ok) return max;

  if (min.value > rec.value || rec.value > max.value) {
    return {
      ok: false,
      error: 'Fare guidance must satisfy minimum <= recommended <= maximum.',
    };
  }

  return {
    ok: true,
    minFareNgn: min.value,
    recommendedFareNgn: rec.value,
    maxFareNgn: max.value,
  };
}
