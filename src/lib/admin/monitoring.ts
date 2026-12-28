import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAuthoritativeMarketplaceConfig } from '@/lib/marketplace/config';
import {
  hasCompletedOperationalVerification,
  isRiderFreeExpired,
  isRiderLocationStale,
} from '@/lib/marketplace/matching';
import type {
  AdminMonitoringBundle,
  AdminProblemReportRow,
  AdminRideRow,
} from '@/components/admin/types';
import type {
  LandmarkRecord,
  OfferRecord,
  ProfileRecord,
  RequestNotificationRecord,
  RideRequestRecord,
  RiderRecord,
  TripProblemReportRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * Loads live operational monitoring data (A09) strictly through the verified
 * active administrator's session-bound Supabase client (RLS enforced; zero service_role).
 */
export async function loadAdminMonitoringWithClient(
  supabase: SupabaseClient,
  options?: { status?: string; search?: string }
): Promise<
  | { ok: true; monitoring: AdminMonitoringBundle }
  | { ok: false; status: number; error: string }
> {
  const [
    config,
    ridesRes,
    ridersRes,
    notifsRes,
    offersRes,
    reportsRes,
    landmarksRes,
    zonesRes,
    profilesRes,
  ] = await Promise.all([
    loadAuthoritativeMarketplaceConfig(supabase),
    supabase
      .from('ride_requests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(120),
    supabase
      .from('riders')
      .select(
        'profile_id, approval_status, verification_status, contact_verified_at, identity_verified_at, eligibility_verified_at, legacy_verification_review_required, availability_status, is_online, free_expires_at, location_updated_at, location_zone_id'
      ),
    supabase
      .from('request_notifications')
      .select('id, ride_request_id, rider_id, status, distance_km, matching_stage')
      .order('created_at', { ascending: false })
      .limit(400),
    supabase
      .from('offers')
      .select('id, ride_request_id, rider_id, status, offer_kind, proposed_fare_ngn')
      .order('created_at', { ascending: false })
      .limit(400),
    supabase.rpc('admin_list_trip_problem_reports', { p_limit: 80 }),
    supabase.from('landmarks').select('id, name'),
    supabase.from('zones').select('id, name'),
    supabase.from('profiles').select('id, full_name'),
  ]);

  if (ridesRes.error) {
    return {
      ok: false,
      status: 500,
      error: 'Unable to load operational ride monitoring records.',
    };
  }

  const nowMs = Date.now();
  const rides = (ridesRes.data ?? []) as RideRequestRecord[];
  const riders = (ridersRes.data ?? []) as Pick<
    RiderRecord,
    | 'profile_id'
    | 'approval_status'
    | 'verification_status'
    | 'contact_verified_at'
    | 'identity_verified_at'
    | 'eligibility_verified_at'
    | 'legacy_verification_review_required'
    | 'availability_status'
    | 'is_online'
    | 'free_expires_at'
    | 'location_updated_at'
    | 'location_zone_id'
  >[];
  const notifs = (notifsRes.data ?? []) as Pick<
    RequestNotificationRecord,
    'id' | 'ride_request_id' | 'rider_id' | 'status' | 'distance_km' | 'matching_stage'
  >[];
  const offers = (offersRes.data ?? []) as Pick<
    OfferRecord,
    'id' | 'ride_request_id' | 'rider_id' | 'status' | 'offer_kind' | 'proposed_fare_ngn'
  >[];
  const reports = (
    Array.isArray(reportsRes.data) ? reportsRes.data : []
  ) as TripProblemReportRecord[];

  const landmarkNameById = new Map(
    ((landmarksRes.data ?? []) as Pick<LandmarkRecord, 'id' | 'name'>[]).map(
      (l) => [l.id, l.name]
    )
  );
  const zoneNameById = new Map(
    ((zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]).map((z) => [
      z.id,
      z.name,
    ])
  );
  const profileNameById = new Map(
    ((profilesRes.data ?? []) as Pick<ProfileRecord, 'id' | 'full_name'>[]).map(
      (p) => [p.id, p.full_name]
    )
  );

  // Aggregate notification and offer counts per ride request
  const notifCountByRide = new Map<string, number>();
  for (const n of notifs) {
    notifCountByRide.set(
      n.ride_request_id,
      (notifCountByRide.get(n.ride_request_id) ?? 0) + 1
    );
  }

  const offerCountByRide = new Map<string, number>();
  for (const o of offers) {
    offerCountByRide.set(
      o.ride_request_id,
      (offerCountByRide.get(o.ride_request_id) ?? 0) + 1
    );
  }

  // Compute rider availability breakdown using authoritative app_config & completed verification
  const approvedRiders = riders.filter((r) =>
    hasCompletedOperationalVerification({
      approvalStatus: r.approval_status,
      verificationStatus: r.verification_status,
      legacyVerificationReviewRequired: r.legacy_verification_review_required,
      contactVerifiedAt: r.contact_verified_at,
      identityVerifiedAt: r.identity_verified_at,
      eligibilityVerifiedAt: r.eligibility_verified_at,
    })
  );
  let freeEligibleCount = 0;
  let busyCount = 0;
  let offlineCount = 0;
  let staleLocationCount = 0;

  for (const r of approvedRiders) {
    const status = r.availability_status ?? (r.is_online ? 'free' : 'offline');
    if (status === 'busy') {
      busyCount += 1;
    } else if (status === 'free') {
      const expired = isRiderFreeExpired(r.free_expires_at, nowMs);
      const stale = isRiderLocationStale(
        r.location_updated_at,
        nowMs,
        config.riderLocationStaleMinutes
      );
      if (stale) staleLocationCount += 1;
      if (!expired && !stale && r.location_zone_id) {
        freeEligibleCount += 1;
      } else {
        offlineCount += 1;
      }
    } else {
      offlineCount += 1;
    }
  }

  // Pilot operational metrics with transparent sample sizes
  const totalRequests = rides.length;
  const matchedRides = rides.filter((r) => Boolean(r.matched_rider_id));
  const completedRides = rides.filter((r) => r.status === 'completed');
  const cancelledRides = rides.filter((r) => r.status === 'cancelled');
  const expiredRides = rides.filter((r) => r.status === 'expired');
  const activeRidesCount = rides.filter(
    (r) =>
      r.status === 'open' ||
      r.status === 'negotiating' ||
      r.status === 'agreed' ||
      r.status === 'rider_en_route' ||
      r.status === 'in_progress'
  ).length;

  let totalTimeToAgreeSec = 0;
  let agreeSampleSize = 0;
  for (const r of matchedRides) {
    const agreedAt =
      r.customer_agreed_at && r.rider_agreed_at
        ? Math.max(
            Date.parse(r.customer_agreed_at),
            Date.parse(r.rider_agreed_at)
          )
        : NaN;
    const createdAt = Date.parse(r.created_at);
    if (
      !Number.isNaN(agreedAt) &&
      !Number.isNaN(createdAt) &&
      agreedAt >= createdAt
    ) {
      totalTimeToAgreeSec += (agreedAt - createdAt) / 1000;
      agreeSampleSize += 1;
    }
  }

  let rideRows: AdminRideRow[] = rides.map((r) => {
    const pickupLmName = r.pickup_landmark_id
      ? landmarkNameById.get(r.pickup_landmark_id)
      : null;
    const pickupZone = zoneNameById.get(r.pickup_zone_id) ?? 'Zone';
    const dropoffLmName =
      landmarkNameById.get(r.dropoff_landmark_id) ?? 'Destination';

    const pickupLabel =
      pickupLmName ?? r.pickup_area_label ?? `${pickupZone} pin`;
    const matchedRiderName = r.matched_rider_id
      ? (profileNameById.get(r.matched_rider_id) ??
          `Rider ${r.matched_rider_id.slice(0, 6)}`)
      : null;

    return {
      id: r.id,
      referenceCode: `ZGB-${r.id.slice(0, 6).toUpperCase()}`,
      pickupLabel,
      pickupAreaLabel: pickupLabel,
      destinationLabel: dropoffLmName,
      customerMaskedContact: `Customer #${r.customer_id.slice(0, 6).toUpperCase()}`,
      proposedFareNgn: r.proposed_fare_ngn,
      agreedFareNgn: r.agreed_fare_ngn,
      status: r.status,
      searchRadiusMeters: Number(r.search_radius_m ?? config.matchingRadiusStagesM[0]),
      matchingStage: Number(r.matching_stage ?? 1),
      notifiedCount: notifCountByRide.get(r.id) ?? 0,
      offersCount: offerCountByRide.get(r.id) ?? 0,
      matchedRiderName,
      riderName: matchedRiderName,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      arrivedAt: r.arrived_at,
      tripStartedAt: r.trip_started_at,
      completedAt: r.completed_at,
      cancellationReason: r.cancellation_reason,
    };
  });

  if (options?.status && options.status !== 'all') {
    rideRows = rideRows.filter((r) => r.status === options.status);
  }
  const search = options?.search?.trim().toLowerCase();
  if (search) {
    rideRows = rideRows.filter(
      (r) =>
        r.id.toLowerCase().includes(search) ||
        r.pickupLabel.toLowerCase().includes(search) ||
        r.destinationLabel.toLowerCase().includes(search) ||
        (r.matchedRiderName ?? '').toLowerCase().includes(search)
    );
  }

  const problemReports: AdminProblemReportRow[] = reports.map((rep) => ({
    id: rep.id,
    rideRequestId: rep.ride_request_id,
    reporterRole: rep.reporter_role,
    category: rep.category,
    description: rep.description,
    status: rep.status,
    adminNotes: rep.admin_notes,
    createdAt: rep.created_at,
  }));

  return {
    ok: true,
    monitoring: {
      rides: rideRows,
      problemReports,
      riderSupply: {
        approvedTotal: approvedRiders.length,
        freeEligible: freeEligibleCount,
        busy: busyCount,
        offline: offlineCount,
        staleLocation: staleLocationCount,
      },
      metrics: {
        totalRequests,
        activeRequests: activeRidesCount,
        matchedCount: matchedRides.length,
        completedCount: completedRides.length,
        cancelledCount: cancelledRides.length,
        expiredCount: expiredRides.length,
        openReportsCount: reports.filter((r) => r.status !== 'resolved').length,
        avgSecondsToAgreement:
          agreeSampleSize > 0
            ? Math.round(totalTimeToAgreeSec / agreeSampleSize)
            : null,
        agreementSampleSize: agreeSampleSize,
      },
    },
  };
}
