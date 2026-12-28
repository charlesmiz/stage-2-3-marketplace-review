import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  isPostAgreementStatus,
  projectRiderRequestPreAgreement,
  projectRiderRidePostAgreement,
  type RiderPostAgreementRideView,
  type RiderPreAgreementRequestView,
  type RiderProjectionSource,
} from '@/lib/marketplace/projections';
import type { RiderHistoryItem } from '@/components/rider/types';
import type {
  LandmarkRecord,
  OfferRecord,
  RequestNotificationRecord,
  RideRequestRecord,
  ZoneRecord,
} from '@/types/database';

export interface RiderMarketplaceBundle {
  activeRide: RiderPostAgreementRideView | null;
  incomingRequests: RiderPreAgreementRequestView[];
  history: RiderHistoryItem[];
}

/**
 * Loads an approved rider's strictly privacy-projected marketplace bundle:
 *   - `activeRide`: unlocked coordinates, pickup note, and customer contact
 *     ONLY for the single ride where `matched_rider_id === riderProfileId`
 *     AND status is post-agreement (`agreed` | `rider_en_route` | `in_progress`).
 *   - `incomingRequests`: strictly pre-agreement masked projections for
 *     notified open/negotiating rides (ZERO coordinates, ZERO pickup note,
 *     ZERO customer name/phone).
 *   - `history`: completed/cancelled/expired rides matched to this rider.
 */
export async function loadRiderMarketplaceBundle(
  supabase: SupabaseClient,
  riderProfileId: string
): Promise<RiderMarketplaceBundle> {
  const nowIso = new Date().toISOString();

  const [matchedRidesRes, notifsRes, offersRes, feedbackRes] = await Promise.all([
    supabase
      .from('ride_requests')
      .select('*')
      .eq('matched_rider_id', riderProfileId)
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('request_notifications')
      .select('*')
      .eq('rider_id', riderProfileId)
      .neq('status', 'expired')
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('offers')
      .select('*')
      .eq('rider_id', riderProfileId)
      .order('created_at', { ascending: false })
      .limit(60),
    supabase
      .from('feedback')
      .select('ride_request_id')
      .eq('author_role', 'rider')
      .eq('author_user_id', riderProfileId),
  ]);

  const matchedRides = (matchedRidesRes.data ?? []) as RideRequestRecord[];
  const activeNotifs = (notifsRes.data ?? []) as RequestNotificationRecord[];
  const myOffers = (offersRes.data ?? []) as OfferRecord[];
  const feedbackRideIds = new Set<string>(
    ((feedbackRes.data ?? []) as Array<{ ride_request_id: string }>).map(
      (f) => f.ride_request_id
    )
  );

  // Load notified open/negotiating ride requests visible via RLS
  const notifRideIds = Array.from(
    new Set(activeNotifs.map((n) => n.ride_request_id))
  );
  let notifiedRides: RideRequestRecord[] = [];
  if (notifRideIds.length > 0) {
    const { data: notifRideRows } = await supabase
      .from('ride_requests')
      .select('*')
      .in('id', notifRideIds)
      .in('status', ['open', 'negotiating'])
      .is('matched_rider_id', null)
      .gt('expires_at', nowIso);
    notifiedRides = (notifRideRows ?? []) as RideRequestRecord[];
  }

  const allRides = [...matchedRides, ...notifiedRides];
  const landmarkIds = new Set<string>();
  const zoneIds = new Set<string>();
  for (const r of allRides) {
    if (r.pickup_landmark_id) landmarkIds.add(r.pickup_landmark_id);
    if (r.dropoff_landmark_id) landmarkIds.add(r.dropoff_landmark_id);
    if (r.pickup_zone_id) zoneIds.add(r.pickup_zone_id);
    if (r.dropoff_zone_id) zoneIds.add(r.dropoff_zone_id);
  }

  const [landmarksRes, zonesRes] = await Promise.all([
    landmarkIds.size > 0
      ? supabase
          .from('landmarks')
          .select('id, name, latitude, longitude')
          .in('id', Array.from(landmarkIds))
      : Promise.resolve({ data: [] }),
    zoneIds.size > 0
      ? supabase
          .from('zones')
          .select('id, name')
          .in('id', Array.from(zoneIds))
      : Promise.resolve({ data: [] }),
  ]);

  const landmarksById = new Map(
    ((landmarksRes.data ?? []) as Pick<
      LandmarkRecord,
      'id' | 'name' | 'latitude' | 'longitude'
    >[]).map((l) => [l.id, l])
  );
  const zonesById = new Map(
    ((zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]).map((z) => [
      z.id,
      z.name,
    ])
  );

  // Find active matched trip (agreed | rider_en_route | in_progress)
  const activeMatchedRow = matchedRides.find(
    (r) =>
      r.status === 'agreed' ||
      r.status === 'rider_en_route' ||
      r.status === 'in_progress'
  );

  // Narrow server-side customer contact lookup ONLY when matched & post-agreement
  let activeCustomerMeta: { displayName: string | null; phone: string | null } =
    { displayName: null, phone: null };
  if (activeMatchedRow && isPostAgreementStatus(activeMatchedRow.status)) {
    try {
      const admin = createSupabaseAdminClient();
      const { data: customerRow } = await admin
        .from('customers')
        .select('display_name, contact_phone')
        .eq('id', activeMatchedRow.customer_id)
        .maybeSingle();
      if (customerRow) {
        activeCustomerMeta = {
          displayName: (customerRow.display_name as string | null) ?? null,
          phone: (customerRow.contact_phone as string | null) ?? null,
        };
      }
    } catch {
      // Graceful fallback if service role is unconfigured
    }
  }

  const buildSource = (
    r: RideRequestRecord,
    customerMeta?: { displayName: string | null; phone: string | null }
  ): RiderProjectionSource => {
    const pickupLm = r.pickup_landmark_id
      ? landmarksById.get(r.pickup_landmark_id)
      : null;
    const dropoffLm = landmarksById.get(r.dropoff_landmark_id);
    const pickupZoneName = zonesById.get(r.pickup_zone_id) ?? 'Service Area';
    const dropoffZoneName = zonesById.get(r.dropoff_zone_id) ?? 'Service Area';

    return {
      id: r.id,
      status: r.status,
      matchedRiderId: r.matched_rider_id,
      pickupAreaLabel: r.pickup_area_label,
      pickupZoneName,
      pickupLandmarkName: pickupLm?.name ?? null,
      pickupLatitude:
        r.pickup_latitude ?? (pickupLm ? Number(pickupLm.latitude) : null),
      pickupLongitude:
        r.pickup_longitude ?? (pickupLm ? Number(pickupLm.longitude) : null),
      pickupAccuracyMeters: r.pickup_accuracy_m,
      pickupNote: r.pickup_note,
      dropoffLandmarkName: dropoffLm?.name ?? 'Verified Destination',
      dropoffZoneName,
      dropoffLatitude: dropoffLm ? Number(dropoffLm.latitude) : null,
      dropoffLongitude: dropoffLm ? Number(dropoffLm.longitude) : null,
      dropoffNote: r.dropoff_note,
      proposedFareNgn: r.proposed_fare_ngn,
      agreedFareNgn: r.agreed_fare_ngn,
      guidanceMinFareNgn: r.guidance_min_fare_ngn,
      guidanceRecommendedFareNgn: r.guidance_recommended_fare_ngn,
      guidanceMaxFareNgn: r.guidance_max_fare_ngn,
      searchRadiusMeters: Number(r.search_radius_m ?? 1000),
      matchingStage: Number(r.matching_stage ?? 1),
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      customerDisplayName: customerMeta?.displayName ?? null,
      customerPhone: customerMeta?.phone ?? null,
      customerAgreedAt: r.customer_agreed_at,
      riderAgreedAt: r.rider_agreed_at,
      riderEnRouteAt: r.rider_en_route_at,
      arrivedAt: r.arrived_at,
      tripStartedAt: r.trip_started_at,
      completedAt: r.completed_at,
      cancelledAt: r.cancelled_at,
      cancellationReason: r.cancellation_reason,
    };
  };

  const activeRide = activeMatchedRow
    ? projectRiderRidePostAgreement({
        source: buildSource(activeMatchedRow, activeCustomerMeta),
        requestingRiderId: riderProfileId,
        hasSubmittedFeedback: feedbackRideIds.has(activeMatchedRow.id),
      })
    : null;

  const notifByRideId = new Map<string, RequestNotificationRecord>();
  for (const n of activeNotifs) {
    notifByRideId.set(n.ride_request_id, n);
  }

  // Filter out requests where this rider explicitly declined (notification responded without an active offer)
  const incomingRequests: RiderPreAgreementRequestView[] = [];
  for (const r of notifiedRides) {
    const notif = notifByRideId.get(r.id);
    const offersForRide = myOffers.filter((o) => o.ride_request_id === r.id);
    const hasCounteroffered = offersForRide.some(
      (o) => o.actor_type === 'rider' && o.offer_kind === 'counteroffer'
    );
    const latestOffer = offersForRide[0] ?? null;

    // If rider marked notification responded and submitted NO offer, they declined this request
    if (notif?.status === 'responded' && offersForRide.length === 0) {
      continue;
    }

    // Never leak customer contact or exact coordinates into pre-agreement projection
    incomingRequests.push(
      projectRiderRequestPreAgreement({
        source: buildSource(r),
        approxDistanceKm:
          notif?.distance_km !== undefined && notif?.distance_km !== null
            ? Number(notif.distance_km)
            : null,
        myOffer: latestOffer
          ? {
              id: latestOffer.id,
              proposedFareNgn: latestOffer.proposed_fare_ngn,
              status: latestOffer.status,
              offerKind: latestOffer.offer_kind,
              createdAt: latestOffer.created_at,
            }
          : null,
        hasCounteroffered,
      })
    );
  }

  const history: RiderHistoryItem[] = matchedRides
    .filter(
      (r) =>
        r.status === 'completed' ||
        r.status === 'cancelled' ||
        r.status === 'expired'
    )
    .map((r) => {
      const dropoffLm = landmarksById.get(r.dropoff_landmark_id);
      const pickupZoneName = zonesById.get(r.pickup_zone_id) ?? 'Service Area';
      const ts = r.completed_at ?? r.cancelled_at ?? r.updated_at;
      const occurredAt = new Intl.DateTimeFormat('en-NG', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Africa/Lagos',
      }).format(new Date(ts));
      return {
        id: r.id,
        referenceCode: `ZGB-${r.id.slice(0, 6).toUpperCase()}`,
        pickupAreaLabel: r.pickup_area_label || pickupZoneName,
        destinationLabel: dropoffLm?.name ?? 'Verified Destination',
        agreedFareNgn: r.agreed_fare_ngn ?? r.proposed_fare_ngn,
        status: r.status,
        completedAt: r.completed_at ?? r.cancelled_at ?? r.updated_at,
        occurredAt,
        cancellationNote:
          r.status === 'cancelled'
            ? r.cancellation_reason
              ? `Cancelled by ${r.cancelled_by_role ?? 'system'}: ${r.cancellation_reason}`
              : `Cancelled by ${r.cancelled_by_role ?? 'system'}`
            : r.status === 'expired'
              ? 'Expired before trip start'
              : null,
        hasFeedback: feedbackRideIds.has(r.id),
      };
    });

  return {
    activeRide,
    incomingRequests,
    history,
  };
}
