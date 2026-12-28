import {
  haversineDistanceKm,
  isValidCoordinatePair,
  roundApproxDistanceKm,
  type GeoPoint,
} from '@/lib/marketplace/geo';
import {
  buildMatchingStageSchedule,
  DEFAULT_MARKETPLACE_CONFIG,
  type MarketplaceConfig,
} from '@/lib/marketplace/config';
import type {
  AccountStatus,
  RiderApprovalStatus,
  RiderAvailabilityStatus,
  RiderVerificationStatus,
} from '@/types/database';

/**
 * Default Stage 3 matching schedule (overridden at runtime by public.app_config):
 *   - Stage 1 (0s):    1.0 km straight-line radius
 *   - Stage 2 (60s):   1.5 km straight-line radius
 *   - Stage 3 (120s):  2.0 km straight-line radius
 *   - Expiry  (180s):  Unmatched request expires automatically
 *   - Max 5 newly notified riders per batch, zero duplicate notifications per rider/request.
 */
export interface MatchingStageConfig {
  stage: 1 | 2 | 3;
  elapsedSeconds: number;
  radiusMeters: number;
}

export const MATCHING_STAGE_SCHEDULE: readonly MatchingStageConfig[] =
  buildMatchingStageSchedule(DEFAULT_MARKETPLACE_CONFIG);

export const MATCHING_BATCH_SIZE = DEFAULT_MARKETPLACE_CONFIG.matchingBatchSize;
export const REQUEST_EXPIRY_SECONDS = DEFAULT_MARKETPLACE_CONFIG.requestExpirySeconds;
export const RIDER_FREE_DURATION_MINUTES =
  DEFAULT_MARKETPLACE_CONFIG.riderFreeDurationMinutes;
export const RIDER_LOCATION_STALE_MINUTES =
  DEFAULT_MARKETPLACE_CONFIG.riderLocationStaleMinutes;

export interface MatchingRiderCandidate {
  profileId: string;
  pilotAreaCode: string;
  accountStatus: AccountStatus;
  approvalStatus: RiderApprovalStatus;
  verificationStatus: RiderVerificationStatus;
  legacyVerificationReviewRequired: boolean;
  contactVerifiedAt?: string | null;
  identityVerifiedAt?: string | null;
  eligibilityVerifiedAt?: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  freeExpiresAt: string | null;
  currentLatitude: number | null;
  currentLongitude: number | null;
  locationUpdatedAt: string | null;
  locationZoneId: string | null;
  hasActiveTrip: boolean;
}

export interface RiderEligibilityResult {
  eligible: boolean;
  reason?:
    | 'inactive_account'
    | 'not_approved'
    | 'not_verified'
    | 'wrong_pilot_area'
    | 'not_free'
    | 'free_expired'
    | 'has_active_trip'
    | 'missing_location'
    | 'stale_location'
    | 'outside_service_zone';
}

export function isRiderFreeExpired(
  freeExpiresAt: string | null | undefined,
  nowMs: number
): boolean {
  if (!freeExpiresAt) return true;
  const parsed = Date.parse(freeExpiresAt);
  if (Number.isNaN(parsed)) return true;
  return parsed <= nowMs;
}

export function isRiderLocationStale(
  locationUpdatedAt: string | null | undefined,
  nowMs: number,
  staleThresholdMinutes = RIDER_LOCATION_STALE_MINUTES
): boolean {
  if (!locationUpdatedAt) return true;
  const parsed = Date.parse(locationUpdatedAt);
  if (Number.isNaN(parsed)) return true;
  return nowMs - parsed > staleThresholdMinutes * 60 * 1000;
}

/**
 * Evaluates whether a rider satisfies completed operational verification.
 * Legacy riders awaiting verification review are NOT exempt.
 */
export function hasCompletedOperationalVerification(candidate: {
  approvalStatus: RiderApprovalStatus;
  verificationStatus: RiderVerificationStatus;
  legacyVerificationReviewRequired: boolean;
  contactVerifiedAt?: string | null;
  identityVerifiedAt?: string | null;
  eligibilityVerifiedAt?: string | null;
}): boolean {
  if (candidate.approvalStatus !== 'approved') return false;
  if (candidate.verificationStatus !== 'verified') return false;
  if (candidate.legacyVerificationReviewRequired) return false;
  if (
    candidate.contactVerifiedAt !== undefined &&
    !candidate.contactVerifiedAt
  ) {
    return false;
  }
  if (
    candidate.identityVerifiedAt !== undefined &&
    !candidate.identityVerifiedAt
  ) {
    return false;
  }
  if (
    candidate.eligibilityVerifiedAt !== undefined &&
    !candidate.eligibilityVerifiedAt
  ) {
    return false;
  }
  return true;
}

export function evaluateRiderMatchingEligibility(
  candidate: MatchingRiderCandidate,
  pilotAreaCode: string,
  nowMs: number,
  staleThresholdMinutes = RIDER_LOCATION_STALE_MINUTES
): RiderEligibilityResult {
  if (candidate.accountStatus !== 'active') {
    return { eligible: false, reason: 'inactive_account' };
  }
  if (candidate.approvalStatus !== 'approved') {
    return { eligible: false, reason: 'not_approved' };
  }
  if (!hasCompletedOperationalVerification(candidate)) {
    return { eligible: false, reason: 'not_verified' };
  }
  if (candidate.pilotAreaCode !== pilotAreaCode) {
    return { eligible: false, reason: 'wrong_pilot_area' };
  }
  if (candidate.availabilityStatus !== 'free') {
    return { eligible: false, reason: 'not_free' };
  }
  if (isRiderFreeExpired(candidate.freeExpiresAt, nowMs)) {
    return { eligible: false, reason: 'free_expired' };
  }
  if (candidate.hasActiveTrip) {
    return { eligible: false, reason: 'has_active_trip' };
  }
  if (
    !isValidCoordinatePair(candidate.currentLatitude, candidate.currentLongitude)
  ) {
    return { eligible: false, reason: 'missing_location' };
  }
  if (
    isRiderLocationStale(
      candidate.locationUpdatedAt,
      nowMs,
      staleThresholdMinutes
    )
  ) {
    return { eligible: false, reason: 'stale_location' };
  }
  if (!candidate.locationZoneId) {
    return { eligible: false, reason: 'outside_service_zone' };
  }

  return { eligible: true };
}

/**
 * Determines the matching stage (1, 2, or 3) or 'expired' given request creation
 * time, authoritative app_config, and current server timestamp.
 */
export function evaluateMatchingStageForTime(params: {
  createdAtIso: string;
  expiresAtIso: string;
  nowMs: number;
  config?: MarketplaceConfig;
}): { expired: boolean; stage: 1 | 2 | 3; radiusMeters: number } {
  const cfg = params.config ?? DEFAULT_MARKETPLACE_CONFIG;
  const schedule = buildMatchingStageSchedule(cfg);
  const maxRadius = schedule[schedule.length - 1].radiusMeters;

  const createdMs = Date.parse(params.createdAtIso);
  const expiresMs = Date.parse(params.expiresAtIso);

  if (!Number.isNaN(expiresMs) && params.nowMs >= expiresMs) {
    return { expired: true, stage: 3, radiusMeters: maxRadius };
  }

  const elapsedSeconds = Number.isNaN(createdMs)
    ? 0
    : Math.max(0, (params.nowMs - createdMs) / 1000);

  if (elapsedSeconds >= cfg.requestExpirySeconds) {
    return { expired: true, stage: 3, radiusMeters: maxRadius };
  }

  let active: MatchingStageConfig = schedule[0];
  for (const step of schedule) {
    if (elapsedSeconds >= step.elapsedSeconds) {
      active = step;
    }
  }

  return {
    expired: false,
    stage: active.stage,
    radiusMeters: active.radiusMeters,
  };
}

export interface SelectedRiderMatch {
  riderId: string;
  distanceKm: number;
  approxDistanceKm: number;
}

/**
 * Selects up to `batchSize` eligible riders within `radiusMeters` straight-line
 * Haversine distance of `pickupPoint` who have NEVER been notified for this ride request.
 * Ordered deterministically by nearest straight-line distance, then rider profile ID.
 */
export function selectNextRiderBatch(params: {
  pickupPoint: GeoPoint;
  pilotAreaCode: string;
  radiusMeters: number;
  candidates: readonly MatchingRiderCandidate[];
  alreadyNotifiedRiderIds: ReadonlySet<string>;
  nowMs: number;
  batchSize?: number;
  staleThresholdMinutes?: number;
  config?: MarketplaceConfig;
}): SelectedRiderMatch[] {
  const cfg = params.config ?? DEFAULT_MARKETPLACE_CONFIG;
  const limit = params.batchSize ?? cfg.matchingBatchSize;
  const staleMinutes =
    params.staleThresholdMinutes ?? cfg.riderLocationStaleMinutes;
  const maxKm = params.radiusMeters / 1000;

  const eligibleMatches: SelectedRiderMatch[] = [];
  for (const candidate of params.candidates) {
    if (params.alreadyNotifiedRiderIds.has(candidate.profileId)) {
      continue;
    }

    const eligibility = evaluateRiderMatchingEligibility(
      candidate,
      params.pilotAreaCode,
      params.nowMs,
      staleMinutes
    );
    if (!eligibility.eligible) continue;

    const distanceKm = haversineDistanceKm(params.pickupPoint, {
      latitude: candidate.currentLatitude as number,
      longitude: candidate.currentLongitude as number,
    });

    if (distanceKm <= maxKm) {
      eligibleMatches.push({
        riderId: candidate.profileId,
        distanceKm,
        approxDistanceKm: roundApproxDistanceKm(distanceKm),
      });
    }
  }

  eligibleMatches.sort((a, b) => {
    if (a.distanceKm !== b.distanceKm) {
      return a.distanceKm - b.distanceKm;
    }
    return a.riderId.localeCompare(b.riderId);
  });

  return eligibleMatches.slice(0, limit);
}
