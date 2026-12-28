import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  loadAuthoritativeMarketplaceConfig,
  type MarketplaceConfig,
} from '@/lib/marketplace/config';
import {
  evaluateMatchingStageForTime,
  selectNextRiderBatch,
  type MatchingRiderCandidate,
} from '@/lib/marketplace/matching';
import {
  isValidCoordinatePair,
  resolveActiveZoneForPoint,
  type ActiveZoneBoundary,
} from '@/lib/marketplace/geo';
import type {
  AccountStatus,
  RiderApprovalStatus,
  RiderAvailabilityStatus,
  RiderVerificationStatus,
} from '@/types/database';

export interface DispatchBatchSummary {
  rideRequestId: string;
  stage: number;
  radiusMeters: number;
  notifiedCount: number;
  notifiedRiderIds: string[];
  expired: boolean;
  stageAlreadyDispatched?: boolean;
}

export interface MaintenanceRunSummary {
  expiredFreeRiders: number;
  expiredStaleRiders: number;
  expiredOffers: number;
  expiredRequests: number;
  expandedRequests: number;
  newNotificationsSent: number;
  ranAt: string;
}

export interface CandidateLoadResult {
  ok: boolean;
  candidates: MatchingRiderCandidate[];
  error?: string;
}

/**
 * Pure fail-closed mapper converting raw database query results into verified
 * MatchingRiderCandidate records.
 *   - Fails closed if riders, active trips, or zones query returned an error.
 *   - Defaults missing profile relation to 'suspended' (NEVER 'active').
 *   - Independently verifies rider coordinates lie inside an active zone polygon.
 */
export function buildFailClosedMatchingCandidates(params: {
  pilotAreaCode: string;
  ridersRows: ReadonlyArray<Record<string, unknown>> | null;
  ridersError: unknown;
  activeRidesRows: ReadonlyArray<{ matched_rider_id: string | null }> | null;
  activeRidesError: unknown;
  zonesRows: ReadonlyArray<ActiveZoneBoundary> | null;
  zonesError: unknown;
}): CandidateLoadResult {
  if (
    params.ridersError ||
    params.activeRidesError ||
    params.zonesError ||
    !Array.isArray(params.ridersRows) ||
    !Array.isArray(params.activeRidesRows) ||
    !Array.isArray(params.zonesRows)
  ) {
    return {
      ok: false,
      candidates: [],
      error: 'Fail-closed abort: required matching candidate dataset failed to load.',
    };
  }

  const busyRiderIds = new Set<string>(
    params.activeRidesRows
      .map((row) => row.matched_rider_id)
      .filter((id): id is string => Boolean(id))
  );

  const candidates: MatchingRiderCandidate[] = params.ridersRows.map((row) => {
    const profileRel = Array.isArray(row.profiles)
      ? row.profiles[0]
      : row.profiles;
    const rawAccountStatus = (profileRel as { account_status?: unknown } | null)
      ?.account_status;
    // Fail closed: missing or unexpected profile status MUST NOT default to 'active'
    const accountStatus: AccountStatus =
      rawAccountStatus === 'active'
        ? 'active'
        : rawAccountStatus === 'deactivated'
          ? 'deactivated'
          : 'suspended';

    const lat =
      typeof row.current_latitude === 'number'
        ? row.current_latitude
        : row.current_latitude !== null && row.current_latitude !== undefined
          ? Number(row.current_latitude)
          : null;
    const lng =
      typeof row.current_longitude === 'number'
        ? row.current_longitude
        : row.current_longitude !== null && row.current_longitude !== undefined
          ? Number(row.current_longitude)
          : null;

    // Independently verify active zone polygon containment rather than trusting stored location_zone_id
    const authoritativeZone = isValidCoordinatePair(lat, lng)
      ? resolveActiveZoneForPoint(
          { latitude: lat as number, longitude: lng as number },
          params.zonesRows as readonly ActiveZoneBoundary[],
          params.pilotAreaCode
        )
      : null;

    return {
      profileId: row.profile_id as string,
      pilotAreaCode: row.pilot_area_code as string,
      accountStatus,
      approvalStatus: row.approval_status as RiderApprovalStatus,
      verificationStatus: row.verification_status as RiderVerificationStatus,
      legacyVerificationReviewRequired: Boolean(
        row.legacy_verification_review_required
      ),
      contactVerifiedAt: (row.contact_verified_at as string | null) ?? null,
      identityVerifiedAt: (row.identity_verified_at as string | null) ?? null,
      eligibilityVerifiedAt:
        (row.eligibility_verified_at as string | null) ?? null,
      availabilityStatus: row.availability_status as RiderAvailabilityStatus,
      freeExpiresAt: (row.free_expires_at as string | null) ?? null,
      currentLatitude: lat,
      currentLongitude: lng,
      locationUpdatedAt: (row.location_updated_at as string | null) ?? null,
      locationZoneId: authoritativeZone?.id ?? null,
      hasActiveTrip: busyRiderIds.has(row.profile_id as string),
    };
  });

  return { ok: true, candidates };
}

/**
 * Loads eligible Free approved & verified rider candidates in a pilot area using
 * the privileged server client. Fails closed if any required query errors.
 */
async function loadMatchingCandidates(
  pilotAreaCode: string
): Promise<CandidateLoadResult> {
  const admin = createSupabaseAdminClient();

  const [ridersRes, activeRidesRes, zonesRes] = await Promise.all([
    admin
      .from('riders')
      .select(
        `
          profile_id,
          pilot_area_code,
          approval_status,
          verification_status,
          contact_verified_at,
          identity_verified_at,
          eligibility_verified_at,
          legacy_verification_review_required,
          availability_status,
          free_expires_at,
          current_latitude,
          current_longitude,
          location_updated_at,
          location_zone_id,
          profiles!riders_profile_id_fkey ( account_status )
        `
      )
      .eq('pilot_area_code', pilotAreaCode)
      .eq('approval_status', 'approved')
      .eq('verification_status', 'verified')
      .eq('legacy_verification_review_required', false)
      .eq('availability_status', 'free'),
    admin
      .from('ride_requests')
      .select('matched_rider_id')
      .not('matched_rider_id', 'is', null)
      .in('status', ['agreed', 'rider_en_route', 'in_progress']),
    admin
      .from('zones')
      .select('id, pilot_area_code, code, name, is_active, boundary_geojson')
      .eq('pilot_area_code', pilotAreaCode)
      .eq('is_active', true),
  ]);

  return buildFailClosedMatchingCandidates({
    pilotAreaCode,
    ridersRows: (ridersRes.data as Array<Record<string, unknown>> | null) ?? null,
    ridersError: ridersRes.error,
    activeRidesRows:
      (activeRidesRes.data as Array<{ matched_rider_id: string | null }> | null) ??
      null,
    activeRidesError: activeRidesRes.error,
    zonesRows: (zonesRes.data as ActiveZoneBoundary[] | null) ?? null,
    zonesError: zonesRes.error,
  });
}

/**
 * Resolves the authoritative pickup coordinate pair for a ride request:
 * coordinate pickup first, otherwise the verified pickup landmark's coordinates.
 */
async function resolveRequestPickupPoint(request: {
  pickup_latitude: number | null;
  pickup_longitude: number | null;
  pickup_landmark_id: string | null;
}): Promise<{ latitude: number; longitude: number } | null> {
  if (
    isValidCoordinatePair(request.pickup_latitude, request.pickup_longitude)
  ) {
    return {
      latitude: request.pickup_latitude as number,
      longitude: request.pickup_longitude as number,
    };
  }

  if (request.pickup_landmark_id) {
    const admin = createSupabaseAdminClient();
    const { data } = await admin
      .from('landmarks')
      .select('latitude, longitude')
      .eq('id', request.pickup_landmark_id)
      .maybeSingle();

    if (data && isValidCoordinatePair(data.latitude, data.longitude)) {
      return {
        latitude: Number(data.latitude),
        longitude: Number(data.longitude),
      };
    }
  }

  return null;
}

/**
 * Atomically dispatches at most ONE batch of eligible nearby riders per
 * `(ride_request_id, matching_stage)` using PostgreSQL stage-claim RPCs
 * (`claim_matching_stage_dispatch` / `complete_matching_stage_dispatch`) and
 * authoritative `public.app_config` settings.
 */
export async function dispatchMatchingBatchForRequest(
  rideRequestId: string,
  now = new Date(),
  preloadedConfig?: MarketplaceConfig
): Promise<DispatchBatchSummary> {
  const admin = createSupabaseAdminClient();
  const config =
    preloadedConfig ?? (await loadAuthoritativeMarketplaceConfig(admin));
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const { data: request, error: reqError } = await admin
    .from('ride_requests')
    .select(
      'id, pilot_area_code, status, matched_rider_id, pickup_landmark_id, pickup_latitude, pickup_longitude, matching_stage, search_radius_m, created_at, expires_at'
    )
    .eq('id', rideRequestId)
    .maybeSingle();

  if (reqError || !request) {
    return {
      rideRequestId,
      stage: 1,
      radiusMeters: config.matchingRadiusStagesM[0],
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: false,
    };
  }

  if (
    (request.status !== 'open' && request.status !== 'negotiating') ||
    request.matched_rider_id
  ) {
    return {
      rideRequestId,
      stage: Number(request.matching_stage ?? 1),
      radiusMeters: Number(
        request.search_radius_m ?? config.matchingRadiusStagesM[0]
      ),
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: request.status === 'expired',
    };
  }

  const stageInfo = evaluateMatchingStageForTime({
    createdAtIso: request.created_at as string,
    expiresAtIso: request.expires_at as string,
    nowMs,
    config,
  });

  if (stageInfo.expired) {
    await admin.rpc('process_marketplace_maintenance');
    return {
      rideRequestId,
      stage: 3,
      radiusMeters: config.matchingRadiusStagesM[2],
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: true,
    };
  }

  const pickupPoint = await resolveRequestPickupPoint({
    pickup_latitude: request.pickup_latitude as number | null,
    pickup_longitude: request.pickup_longitude as number | null,
    pickup_landmark_id: request.pickup_landmark_id as string | null,
  });

  if (!pickupPoint) {
    return {
      rideRequestId,
      stage: stageInfo.stage,
      radiusMeters: stageInfo.radiusMeters,
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: false,
    };
  }

  // Atomic one-batch-per-stage lock with fenced ownership token in PostgreSQL
  const { data: claimData, error: claimError } = await admin.rpc(
    'claim_matching_stage_dispatch',
    {
      p_ride_request_id: rideRequestId,
      p_matching_stage: stageInfo.stage,
      p_search_radius_m: stageInfo.radiusMeters,
      p_stale_claim_seconds: 30,
    }
  );

  const claimRow = Array.isArray(claimData) ? claimData[0] : claimData;
  const claimToken =
    typeof claimRow?.claim_token === 'string' && claimRow.claim_token.length > 0
      ? (claimRow.claim_token as string)
      : null;

  if (claimError || !claimRow?.claimed || !claimToken) {
    return {
      rideRequestId,
      stage: stageInfo.stage,
      radiusMeters: stageInfo.radiusMeters,
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: false,
      stageAlreadyDispatched: true,
    };
  }

  let insertedCount = 0;
  let insertedRiderIds: string[] = [];
  let claimLost = false;
  try {
    const [candidateLoad, existingNotifRes] = await Promise.all([
      loadMatchingCandidates(request.pilot_area_code as string),
      admin
        .from('request_notifications')
        .select('rider_id')
        .eq('ride_request_id', rideRequestId),
    ]);

    if (!candidateLoad.ok || existingNotifRes.error) {
      await admin.rpc('complete_matching_stage_dispatch', {
        p_ride_request_id: rideRequestId,
        p_matching_stage: stageInfo.stage,
        p_claim_token: claimToken,
        p_notified_count: 0,
        p_failed: true,
      });
      return {
        rideRequestId,
        stage: stageInfo.stage,
        radiusMeters: stageInfo.radiusMeters,
        notifiedCount: 0,
        notifiedRiderIds: [],
        expired: false,
      };
    }

    const alreadyNotified = new Set<string>(
      ((existingNotifRes.data ?? []) as Array<{ rider_id: string }>).map(
        (row) => row.rider_id
      )
    );

    const selected = selectNextRiderBatch({
      pickupPoint,
      pilotAreaCode: request.pilot_area_code as string,
      radiusMeters: stageInfo.radiusMeters,
      candidates: candidateLoad.candidates,
      alreadyNotifiedRiderIds: alreadyNotified,
      nowMs,
      config,
    });

    if (selected.length > 0) {
      const notificationsPayload = selected.map((match) => ({
        rider_id: match.riderId,
        distance_km: match.approxDistanceKm,
        sent_at: nowIso,
        expires_at: request.expires_at as string,
      }));

      // Fenced write in PostgreSQL: rejects stale workers whose claim_token was
      // invalidated by reclamation and enforces the per-stage batch cap.
      const { data: writeData, error: writeError } = await admin.rpc(
        'write_matching_stage_notifications',
        {
          p_ride_request_id: rideRequestId,
          p_matching_stage: stageInfo.stage,
          p_claim_token: claimToken,
          p_search_radius_m: stageInfo.radiusMeters,
          p_notifications: notificationsPayload,
          p_max_batch_size: config.matchingBatchSize,
        }
      );

      if (writeError) {
        throw writeError;
      }

      const writeRow = Array.isArray(writeData) ? writeData[0] : writeData;
      if (!writeRow?.applied) {
        claimLost = true;
        return {
          rideRequestId,
          stage: stageInfo.stage,
          radiusMeters: stageInfo.radiusMeters,
          notifiedCount: 0,
          notifiedRiderIds: [],
          expired: false,
          stageAlreadyDispatched: true,
        };
      }

      insertedCount = Number(writeRow.inserted_count ?? 0);
      insertedRiderIds = Array.isArray(writeRow.notified_rider_ids)
        ? (writeRow.notified_rider_ids as string[])
        : [];
    }

    const { data: completed } = await admin.rpc(
      'complete_matching_stage_dispatch',
      {
        p_ride_request_id: rideRequestId,
        p_matching_stage: stageInfo.stage,
        p_claim_token: claimToken,
        p_notified_count: insertedCount,
        p_failed: false,
      }
    );

    if (!completed) {
      return {
        rideRequestId,
        stage: stageInfo.stage,
        radiusMeters: stageInfo.radiusMeters,
        notifiedCount: 0,
        notifiedRiderIds: [],
        expired: false,
        stageAlreadyDispatched: true,
      };
    }

    const stageExpanded = Number(request.matching_stage ?? 1) < stageInfo.stage;
    await admin.from('events').insert({
      ride_request_id: rideRequestId,
      actor_role: 'admin',
      actor_user_id: null,
      actor_customer_id: null,
      event_type: stageExpanded
        ? 'matching_radius_expanded'
        : 'matching_batch_dispatched',
      payload: {
        stage: stageInfo.stage,
        radius_m: stageInfo.radiusMeters,
        notified_count: insertedCount,
      },
    });

    return {
      rideRequestId,
      stage: stageInfo.stage,
      radiusMeters: stageInfo.radiusMeters,
      notifiedCount: insertedCount,
      notifiedRiderIds: insertedRiderIds,
      expired: false,
    };
  } catch {
    if (!claimLost) {
      await admin.rpc('complete_matching_stage_dispatch', {
        p_ride_request_id: rideRequestId,
        p_matching_stage: stageInfo.stage,
        p_claim_token: claimToken,
        p_notified_count: insertedCount,
        p_failed: insertedCount === 0,
      });
    }

    return {
      rideRequestId,
      stage: stageInfo.stage,
      radiusMeters: stageInfo.radiusMeters,
      notifiedCount: insertedCount,
      notifiedRiderIds: insertedRiderIds,
      expired: false,
    };
  }
}

/**
 * Idempotent scheduled maintenance runner invoked by `/api/cron/marketplace`:
 *   1. Executes `public.process_marketplace_maintenance()` in PostgreSQL to
 *      expire overdue Free riders, stale/out-of-zone riders, pending offers, and
 *      unmatched ride requests.
 *   2. Advances matching radius stages (1 -> 2 -> 3) using authoritative
 *      `public.app_config` and atomic one-batch-per-stage claims.
 */
export async function runMarketplaceMaintenance(
  now = new Date()
): Promise<MaintenanceRunSummary> {
  const admin = createSupabaseAdminClient();
  const config = await loadAuthoritativeMarketplaceConfig(admin);

  const { data: maintData } = await admin.rpc(
    'process_marketplace_maintenance'
  );
  const counts = Array.isArray(maintData) ? maintData[0] : maintData;

  const { data: activeRequests } = await admin
    .from('ride_requests')
    .select('id, matching_stage, created_at, expires_at')
    .in('status', ['open', 'negotiating'])
    .is('matched_rider_id', null)
    .gt('expires_at', now.toISOString())
    .limit(100);

  let expandedRequests = 0;
  let newNotificationsSent = 0;

  for (const req of activeRequests ?? []) {
    const stageInfo = evaluateMatchingStageForTime({
      createdAtIso: req.created_at as string,
      expiresAtIso: req.expires_at as string,
      nowMs: now.getTime(),
      config,
    });
    if (stageInfo.expired) continue;

    const result = await dispatchMatchingBatchForRequest(
      req.id as string,
      now,
      config
    );
    if (
      !result.stageAlreadyDispatched &&
      (result.notifiedCount > 0 ||
        stageInfo.stage > Number(req.matching_stage ?? 1))
    ) {
      expandedRequests += 1;
      newNotificationsSent += result.notifiedCount;
    }
  }

  return {
    expiredFreeRiders: Number(counts?.expired_free_riders ?? 0),
    expiredStaleRiders: Number(counts?.expired_stale_riders ?? 0),
    expiredOffers: Number(counts?.expired_offers ?? 0),
    expiredRequests: Number(counts?.expired_requests ?? 0),
    expandedRequests,
    newNotificationsSent,
    ranAt: now.toISOString(),
  };
}
