import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  evaluateMatchingStageForTime,
  MATCHING_BATCH_SIZE,
  RIDER_LOCATION_STALE_MINUTES,
  selectNextRiderBatch,
  type MatchingRiderCandidate,
} from '@/lib/marketplace/matching';
import { isValidCoordinatePair } from '@/lib/marketplace/geo';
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

/**
 * Loads eligible Free approved rider candidates in a pilot area using the
 * privileged server client (strictly server-only; never exposed to clients).
 */
async function loadMatchingCandidates(
  pilotAreaCode: string
): Promise<MatchingRiderCandidate[]> {
  const admin = createSupabaseAdminClient();

  const [ridersRes, activeRidesRes] = await Promise.all([
    admin
      .from('riders')
      .select(
        `
          profile_id,
          pilot_area_code,
          approval_status,
          verification_status,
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
      .eq('availability_status', 'free'),
    admin
      .from('ride_requests')
      .select('matched_rider_id')
      .not('matched_rider_id', 'is', null)
      .in('status', ['agreed', 'rider_en_route', 'in_progress']),
  ]);

  if (ridersRes.error || !ridersRes.data) {
    return [];
  }

  const busyRiderIds = new Set<string>(
    ((activeRidesRes.data ?? []) as Array<{ matched_rider_id: string | null }>)
      .map((row) => row.matched_rider_id)
      .filter((id): id is string => Boolean(id))
  );

  return (ridersRes.data as Array<Record<string, unknown>>).map((row) => {
    const profileRel = Array.isArray(row.profiles)
      ? row.profiles[0]
      : row.profiles;
    const accountStatus =
      ((profileRel as { account_status?: AccountStatus } | null)
        ?.account_status ?? 'active') as AccountStatus;

    return {
      profileId: row.profile_id as string,
      pilotAreaCode: row.pilot_area_code as string,
      accountStatus,
      approvalStatus: row.approval_status as RiderApprovalStatus,
      verificationStatus: row.verification_status as RiderVerificationStatus,
      legacyVerificationReviewRequired: Boolean(
        row.legacy_verification_review_required
      ),
      availabilityStatus: row.availability_status as RiderAvailabilityStatus,
      freeExpiresAt: (row.free_expires_at as string | null) ?? null,
      currentLatitude: (row.current_latitude as number | null) ?? null,
      currentLongitude: (row.current_longitude as number | null) ?? null,
      locationUpdatedAt: (row.location_updated_at as string | null) ?? null,
      locationZoneId: (row.location_zone_id as string | null) ?? null,
      hasActiveTrip: busyRiderIds.has(row.profile_id as string),
    };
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
 * Dispatches the next eligible batch of nearby riders (max 5, zero duplicates)
 * for an open or negotiating ride request at its current time-appropriate radius
 * stage (1.0 km @ 0s -> 1.5 km @ 60s -> 2.0 km @ 120s).
 */
export async function dispatchMatchingBatchForRequest(
  rideRequestId: string,
  now = new Date()
): Promise<DispatchBatchSummary> {
  const admin = createSupabaseAdminClient();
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
      radiusMeters: 1000,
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
      radiusMeters: Number(request.search_radius_m ?? 1000),
      notifiedCount: 0,
      notifiedRiderIds: [],
      expired: request.status === 'expired',
    };
  }

  const stageInfo = evaluateMatchingStageForTime({
    createdAtIso: request.created_at as string,
    expiresAtIso: request.expires_at as string,
    nowMs,
  });

  if (stageInfo.expired) {
    await admin.rpc('process_marketplace_maintenance');
    return {
      rideRequestId,
      stage: 3,
      radiusMeters: 2000,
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

  const [candidates, existingNotifRes] = await Promise.all([
    loadMatchingCandidates(request.pilot_area_code as string),
    admin
      .from('request_notifications')
      .select('rider_id')
      .eq('ride_request_id', rideRequestId),
  ]);

  const alreadyNotified = new Set<string>(
    ((existingNotifRes.data ?? []) as Array<{ rider_id: string }>).map(
      (row) => row.rider_id
    )
  );

  const selected = selectNextRiderBatch({
    pickupPoint,
    pilotAreaCode: request.pilot_area_code as string,
    radiusMeters: stageInfo.radiusMeters,
    candidates,
    alreadyNotifiedRiderIds: alreadyNotified,
    nowMs,
    batchSize: MATCHING_BATCH_SIZE,
    staleThresholdMinutes: RIDER_LOCATION_STALE_MINUTES,
  });

  const stageChanged =
    Number(request.matching_stage ?? 1) < stageInfo.stage ||
    Number(request.search_radius_m ?? 1000) < stageInfo.radiusMeters;

  if (selected.length > 0) {
    const rows = selected.map((match) => ({
      ride_request_id: rideRequestId,
      rider_id: match.riderId,
      status: 'sent' as const,
      distance_km: match.approxDistanceKm,
      matching_stage: stageInfo.stage,
      search_radius_m: stageInfo.radiusMeters,
      sent_at: nowIso,
      expires_at: request.expires_at as string,
    }));

    // Ignore duplicate conflicts safely on concurrent cron/dispatch runs
    await admin
      .from('request_notifications')
      .upsert(rows, {
        onConflict: 'ride_request_id,rider_id',
        ignoreDuplicates: true,
      });
  }

  if (stageChanged || selected.length > 0) {
    await admin
      .from('ride_requests')
      .update({
        matching_stage: stageInfo.stage,
        search_radius_m: stageInfo.radiusMeters,
        last_dispatched_at: nowIso,
      })
      .eq('id', rideRequestId)
      .in('status', ['open', 'negotiating']);

    await admin.from('events').insert({
      ride_request_id: rideRequestId,
      actor_role: 'admin',
      actor_user_id: null,
      actor_customer_id: null,
      event_type: stageChanged
        ? 'matching_radius_expanded'
        : 'matching_batch_dispatched',
      payload: {
        stage: stageInfo.stage,
        radius_m: stageInfo.radiusMeters,
        notified_count: selected.length,
      },
    });
  }

  return {
    rideRequestId,
    stage: stageInfo.stage,
    radiusMeters: stageInfo.radiusMeters,
    notifiedCount: selected.length,
    notifiedRiderIds: selected.map((m) => m.riderId),
    expired: false,
  };
}

/**
 * Idempotent scheduled maintenance runner invoked by `/api/cron/marketplace`
 * (and opportunistically during active request polling if needed):
 *   1. Executes `public.process_marketplace_maintenance()` in PostgreSQL to
 *      expire overdue Free riders, stale-location riders, pending offers, and
 *      unmatched ride requests.
 *   2. Expands matching radius (1.0 -> 1.5 -> 2.0 km) and dispatches new
 *      rider batches for any still-open/negotiating requests.
 */
export async function runMarketplaceMaintenance(
  now = new Date()
): Promise<MaintenanceRunSummary> {
  const admin = createSupabaseAdminClient();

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
    });
    if (stageInfo.expired) continue;

    // Dispatch whenever radius stage advances OR stage 1 needs newly Free riders
    if (
      stageInfo.stage > Number(req.matching_stage ?? 1) ||
      stageInfo.stage >= 1
    ) {
      const result = await dispatchMatchingBatchForRequest(
        req.id as string,
        now
      );
      if (result.notifiedCount > 0 || stageInfo.stage > Number(req.matching_stage ?? 1)) {
        expandedRequests += 1;
        newNotificationsSent += result.notifiedCount;
      }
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
