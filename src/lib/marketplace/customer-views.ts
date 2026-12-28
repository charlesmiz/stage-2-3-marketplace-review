import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  extractFirstName,
  isPostAgreementStatus,
  projectMatchedRiderForCustomer,
} from '@/lib/marketplace/projections';
import type {
  CustomerActiveRideView,
  CustomerRideHistoryItem,
} from '@/components/customer/types';
import type {
  LandmarkRecord,
  OfferRecord,
  RideRequestRecord,
  ZoneRecord,
} from '@/types/database';

/**
 * Loads the authenticated customer's active ride (if any) and ride history
 * strictly scoped to `customerId` via their session-bound Supabase client (RLS),
 * enriching matched/counteroffering rider display labels via narrow privacy-safe
 * projections (rider phone unlocks ONLY after mutual agreement).
 */
export async function loadCustomerRidesBundle(
  supabase: SupabaseClient,
  customerId: string
): Promise<{
  activeRide: CustomerActiveRideView | null;
  history: CustomerRideHistoryItem[];
}> {
  const { data: rideRows, error } = await supabase
    .from('ride_requests')
    .select('*')
    .eq('customer_id', customerId)
    .order('created_at', { ascending: false })
    .limit(40);

  if (error || !rideRows || rideRows.length === 0) {
    return { activeRide: null, history: [] };
  }

  const rides = rideRows as RideRequestRecord[];
  const landmarkIds = new Set<string>();
  const zoneIds = new Set<string>();
  const rideIds = rides.map((r) => r.id);

  for (const r of rides) {
    if (r.pickup_landmark_id) landmarkIds.add(r.pickup_landmark_id);
    if (r.dropoff_landmark_id) landmarkIds.add(r.dropoff_landmark_id);
    if (r.pickup_zone_id) zoneIds.add(r.pickup_zone_id);
    if (r.dropoff_zone_id) zoneIds.add(r.dropoff_zone_id);
  }

  const [landmarksRes, zonesRes, feedbackRes] = await Promise.all([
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
    supabase
      .from('feedback')
      .select('ride_request_id')
      .eq('author_role', 'customer')
      .in('ride_request_id', rideIds),
  ]);

  const landmarksById = new Map<
    string,
    Pick<LandmarkRecord, 'id' | 'name' | 'latitude' | 'longitude'>
  >();
  for (const l of (landmarksRes.data ?? []) as Pick<
    LandmarkRecord,
    'id' | 'name' | 'latitude' | 'longitude'
  >[]) {
    landmarksById.set(l.id, l);
  }

  const zonesById = new Map<string, string>();
  for (const z of (zonesRes.data ?? []) as Pick<ZoneRecord, 'id' | 'name'>[]) {
    zonesById.set(z.id, z.name);
  }

  const feedbackRideIds = new Set<string>(
    ((feedbackRes.data ?? []) as Array<{ ride_request_id: string }>).map(
      (f) => f.ride_request_id
    )
  );

  // Active ride = latest non-terminal ride (or latest completed ride without feedback if recent)
  const nonTerminal = rides.find(
    (r) =>
      r.status === 'open' ||
      r.status === 'negotiating' ||
      r.status === 'agreed' ||
      r.status === 'rider_en_route' ||
      r.status === 'in_progress'
  );

  let activeRide: CustomerActiveRideView | null = null;
  if (nonTerminal) {
    activeRide = await hydrateCustomerActiveRide(
      supabase,
      nonTerminal,
      landmarksById,
      zonesById,
      feedbackRideIds.has(nonTerminal.id)
    );
  }

  // Enrich matched rider first names for terminal history items (no phone numbers exposed in history)
  const historyRiderIds = new Set<string>();
  for (const r of rides) {
    if (r.matched_rider_id) historyRiderIds.add(r.matched_rider_id);
  }
  const historyRiderFirstNames = new Map<string, string>();
  if (historyRiderIds.size > 0) {
    try {
      const admin = createSupabaseAdminClient();
      const { data: profRows } = await admin
        .from('profiles')
        .select('id, full_name')
        .in('id', Array.from(historyRiderIds));
      for (const p of (profRows ?? []) as Array<{ id: string; full_name: string | null }>) {
        historyRiderFirstNames.set(p.id, extractFirstName(p.full_name));
      }
    } catch {
      // Graceful degradation
    }
  }

  const history: CustomerRideHistoryItem[] = rides.map((r) => {
    const pickupLm = r.pickup_landmark_id
      ? landmarksById.get(r.pickup_landmark_id)
      : null;
    const dropoffLm = landmarksById.get(r.dropoff_landmark_id);
    const pickupZone = zonesById.get(r.pickup_zone_id) ?? 'Service Area';
    const pickupLabel =
      pickupLm?.name ?? r.pickup_area_label ?? `${pickupZone} pickup`;
    const ts = r.completed_at ?? r.cancelled_at ?? r.created_at;
    const formattedDate = new Intl.DateTimeFormat('en-NG', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Africa/Lagos',
    }).format(new Date(ts));

    return {
      id: r.id,
      referenceCode: `ZGB-${r.id.slice(0, 6).toUpperCase()}`,
      pickupLabel,
      pickupAreaLabel: pickupLabel,
      destinationLabel: dropoffLm?.name ?? 'Verified Destination',
      agreedFareNgn: r.agreed_fare_ngn,
      proposedFareNgn: r.proposed_fare_ngn,
      status: r.status,
      createdAt: r.created_at,
      completedAt: r.completed_at,
      occurredAt: formattedDate,
      riderFirstName: r.matched_rider_id
        ? (historyRiderFirstNames.get(r.matched_rider_id) ?? null)
        : null,
      cancellationSummary:
        r.status === 'cancelled'
          ? r.cancellation_reason
            ? `Cancelled by ${r.cancelled_by_role ?? 'system'}: ${r.cancellation_reason}`
            : `Cancelled by ${r.cancelled_by_role ?? 'system'}`
          : r.status === 'expired'
            ? 'Expired without a fare agreement'
            : null,
      hasFeedback: feedbackRideIds.has(r.id),
    };
  });

  return { activeRide, history };
}

export async function hydrateCustomerActiveRide(
  supabase: SupabaseClient,
  ride: RideRequestRecord,
  landmarksById: Map<
    string,
    Pick<LandmarkRecord, 'id' | 'name' | 'latitude' | 'longitude'>
  >,
  zonesById: Map<string, string>,
  hasSubmittedFeedback: boolean
): Promise<CustomerActiveRideView> {
  const { data: offerRows } = await supabase
    .from('offers')
    .select('*')
    .eq('ride_request_id', ride.id)
    .eq('actor_type', 'rider')
    .order('created_at', { ascending: false });

  const riderOffers = (offerRows ?? []) as OfferRecord[];
  const pendingRiderOffers = riderOffers.filter((o) => o.status === 'pending');

  // Narrow server-side lookup ONLY for rider display labels / post-agreement identity
  const riderIdsToLookup = new Set<string>();
  if (ride.matched_rider_id && isPostAgreementStatus(ride.status)) {
    riderIdsToLookup.add(ride.matched_rider_id);
  }
  for (const offer of pendingRiderOffers) {
    riderIdsToLookup.add(offer.rider_id);
  }

  const riderMetaById = new Map<
    string,
    {
      fullName: string | null;
      phone: string | null;
      plateNumber: string | null;
      bikeModel: string | null;
      bikeColor: string | null;
    }
  >();

  let notifiedRiderCount = 0;

  try {
    const admin = createSupabaseAdminClient();
    const [notifsRes, profilesRes, ridersRes] = await Promise.all([
      admin
        .from('request_notifications')
        .select('id', { count: 'exact', head: true })
        .eq('ride_request_id', ride.id),
      riderIdsToLookup.size > 0
        ? admin
            .from('profiles')
            .select('id, full_name, phone')
            .in('id', Array.from(riderIdsToLookup))
        : Promise.resolve({ data: [] }),
      riderIdsToLookup.size > 0
        ? admin
            .from('riders')
            .select('profile_id, plate_number, bike_model, bike_color')
            .in('profile_id', Array.from(riderIdsToLookup))
        : Promise.resolve({ data: [] }),
    ]);

    notifiedRiderCount = notifsRes.count ?? 0;

    const profMap = new Map<string, { full_name: string | null; phone: string | null }>();
    for (const p of (profilesRes.data ?? []) as Array<{
      id: string;
      full_name: string | null;
      phone: string | null;
    }>) {
      profMap.set(p.id, { full_name: p.full_name, phone: p.phone });
    }

    for (const r of (ridersRes.data ?? []) as Array<{
      profile_id: string;
      plate_number: string | null;
      bike_model: string | null;
      bike_color: string | null;
    }>) {
      const p = profMap.get(r.profile_id);
      riderMetaById.set(r.profile_id, {
        fullName: p?.full_name ?? null,
        phone: p?.phone ?? null,
        plateNumber: r.plate_number,
        bikeModel: r.bike_model,
        bikeColor: r.bike_color,
      });
    }
  } catch {
    // Graceful degradation if service-role key is not configured in local dev
  }

  const pickupLm = ride.pickup_landmark_id
    ? landmarksById.get(ride.pickup_landmark_id)
    : null;
  const dropoffLm = landmarksById.get(ride.dropoff_landmark_id);
  const pickupZoneName = zonesById.get(ride.pickup_zone_id) ?? 'Service Area';
  const dropoffZoneName = zonesById.get(ride.dropoff_zone_id) ?? 'Service Area';
  const pickupLabel =
    pickupLm?.name ?? ride.pickup_area_label ?? `${pickupZoneName} pickup`;

  const matchedMeta = ride.matched_rider_id
    ? riderMetaById.get(ride.matched_rider_id)
    : null;

  const matchedRider = projectMatchedRiderForCustomer({
    rideStatus: ride.status,
    matchedRiderId: ride.matched_rider_id,
    riderFullName: matchedMeta?.fullName ?? null,
    riderPhone: matchedMeta?.phone ?? null,
    plateNumber: matchedMeta?.plateNumber ?? null,
    bikeModel: matchedMeta?.bikeModel ?? null,
    bikeColor: matchedMeta?.bikeColor ?? null,
  });

  // Pre-agreement pending offers NEVER expose rider phone number
  const pendingCounteroffers = pendingRiderOffers.map((offer) => {
    const meta = riderMetaById.get(offer.rider_id);
    return {
      offerId: offer.id,
      riderFirstName: extractFirstName(meta?.fullName),
      bikeSummary:
        [meta?.bikeColor, meta?.bikeModel].filter(Boolean).join(' ') || null,
      proposedFareNgn: offer.proposed_fare_ngn,
      note: offer.note,
      expiresAt: offer.expires_at,
      createdAt: offer.created_at,
    };
  });

  const latestPending = pendingCounteroffers[0] ?? null;

  return {
    id: ride.id,
    status: ride.status,
    pickupArrived: Boolean(ride.arrived_at),
    pickupLabel,
    pickupAreaLabel: pickupLabel,
    pickupZoneName,
    pickupNote: ride.pickup_note,
    exactPickupNote: ride.pickup_note,
    pickupLatitude:
      ride.pickup_latitude ?? (pickupLm ? Number(pickupLm.latitude) : null),
    pickupLongitude:
      ride.pickup_longitude ?? (pickupLm ? Number(pickupLm.longitude) : null),
    destinationLabel: dropoffLm?.name ?? 'Verified Destination',
    destinationZoneName: dropoffZoneName,
    proposedFareNgn: ride.proposed_fare_ngn,
    customerProposedFareNgn: ride.proposed_fare_ngn,
    guidanceMinFareNgn: ride.guidance_min_fare_ngn,
    guidanceRecommendedFareNgn: ride.guidance_recommended_fare_ngn,
    guidanceMaxFareNgn: ride.guidance_max_fare_ngn,
    riderCounterofferFareNgn: latestPending?.proposedFareNgn ?? null,
    counterofferStatus: latestPending ? 'pending' : null,
    agreedFareNgn: ride.agreed_fare_ngn,
    searchRadiusMeters: Number(ride.search_radius_m ?? 1000),
    matchingStage: Number(ride.matching_stage ?? 1),
    notifiedRiderCount,
    expiresAt: ride.expires_at,
    createdAt: ride.created_at,
    riderEnRouteAt: ride.rider_en_route_at,
    arrivedAt: ride.arrived_at,
    tripStartedAt: ride.trip_started_at,
    completedAt: ride.completed_at,
    cancelledByRole: ride.cancelled_by_role,
    cancellationReason: ride.cancellation_reason,
    hasSubmittedFeedback,
    feedbackSubmitted: hasSubmittedFeedback,
    pendingCounteroffers,
    pendingCounteroffer: latestPending
      ? {
          offerId: latestPending.offerId,
          riderFirstName: latestPending.riderFirstName,
          bikeSummary: latestPending.bikeSummary,
          proposedFareNgn: latestPending.proposedFareNgn,
          note: latestPending.note,
          expiresAt: latestPending.expiresAt,
          createdAt: latestPending.createdAt,
        }
      : null,
    matchedRider: matchedRider
      ? {
          firstName: matchedRider.firstName,
          vehicleType: 'okada',
          plateNumber: matchedRider.plateNumber,
          bikeModel: matchedRider.bikeModel,
          bikeColor: matchedRider.bikeColor,
          phone: matchedRider.phone,
          contactPhone: matchedRider.phone,
        }
      : null,
  };
}
