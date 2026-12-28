import { roundApproxDistanceKm } from '@/lib/marketplace/geo';
import type {
  OfferStatus,
  RideRequestStatus,
} from '@/types/database';

const POST_AGREEMENT_STATUSES = new Set<RideRequestStatus>([
  'agreed',
  'rider_en_route',
  'in_progress',
  'completed',
]);

export function isPostAgreementStatus(status: RideRequestStatus): boolean {
  return POST_AGREEMENT_STATUSES.has(status);
}

/**
 * STRICT PRE-AGREEMENT RIDER PROJECTION.
 *
 * Intentionally omits exact pickup coordinates (latitude/longitude), full
 * pickup instructions/notes, customer display name, and customer phone number.
 * Only area/zone label, approximate straight-line distance, destination,
 * proposed fare, guidance, and timing metadata are returned.
 */
export interface RiderPreAgreementRequestView {
  id: string;
  status: RideRequestStatus;
  pickupAreaLabel: string;
  pickupZoneName: string;
  dropoffLandmarkName: string;
  dropoffZoneName: string;
  approxDistanceKm: number | null;
  proposedFareNgn: number;
  guidanceMinFareNgn: number | null;
  guidanceRecommendedFareNgn: number | null;
  guidanceMaxFareNgn: number | null;
  searchRadiusMeters: number;
  matchingStage: number;
  expiresAt: string;
  createdAt: string;
  myOffer: {
    id: string;
    proposedFareNgn: number;
    status: OfferStatus;
    offerKind: string;
    createdAt: string;
  } | null;
  canCounteroffer: boolean;
}

/**
 * POST-AGREEMENT RIDER PROJECTION.
 *
 * Unlocks exact pickup coordinates, full pickup note, and customer contact
 * details ONLY for the single matched rider AFTER mutual fare agreement.
 */
export interface RiderPostAgreementRideView {
  id: string;
  status: RideRequestStatus;
  pickupAreaLabel: string;
  pickupZoneName: string;
  pickupLandmarkName: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  pickupAccuracyMeters: number | null;
  pickupNote: string | null;
  dropoffLandmarkName: string;
  dropoffZoneName: string;
  dropoffLatitude: number | null;
  dropoffLongitude: number | null;
  dropoffNote: string | null;
  proposedFareNgn: number;
  agreedFareNgn: number;
  customerDisplayName: string;
  customerPhone: string | null;
  customerAgreedAt: string | null;
  riderAgreedAt: string | null;
  riderEnRouteAt: string | null;
  arrivedAt: string | null;
  tripStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  hasSubmittedFeedback: boolean;
}

export interface RiderProjectionSource {
  id: string;
  status: RideRequestStatus;
  matchedRiderId: string | null;
  pickupAreaLabel: string | null;
  pickupZoneName: string;
  pickupLandmarkName: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  pickupAccuracyMeters: number | null;
  pickupNote: string | null;
  dropoffLandmarkName: string;
  dropoffZoneName: string;
  dropoffLatitude: number | null;
  dropoffLongitude: number | null;
  dropoffNote: string | null;
  proposedFareNgn: number;
  agreedFareNgn: number | null;
  guidanceMinFareNgn: number | null;
  guidanceRecommendedFareNgn: number | null;
  guidanceMaxFareNgn: number | null;
  searchRadiusMeters: number;
  matchingStage: number;
  expiresAt: string;
  createdAt: string;
  customerDisplayName: string | null;
  customerPhone: string | null;
  customerAgreedAt: string | null;
  riderAgreedAt: string | null;
  riderEnRouteAt: string | null;
  arrivedAt: string | null;
  tripStartedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
}

export function projectRiderRequestPreAgreement(params: {
  source: RiderProjectionSource;
  approxDistanceKm: number | null;
  myOffer: {
    id: string;
    proposedFareNgn: number;
    status: OfferStatus;
    offerKind: string;
    createdAt: string;
  } | null;
  hasCounteroffered: boolean;
}): RiderPreAgreementRequestView {
  const { source } = params;
  return {
    id: source.id,
    status: source.status,
    pickupAreaLabel: source.pickupAreaLabel || source.pickupZoneName,
    pickupZoneName: source.pickupZoneName,
    dropoffLandmarkName: source.dropoffLandmarkName,
    dropoffZoneName: source.dropoffZoneName,
    approxDistanceKm:
      params.approxDistanceKm !== null
        ? roundApproxDistanceKm(params.approxDistanceKm)
        : null,
    proposedFareNgn: source.proposedFareNgn,
    guidanceMinFareNgn: source.guidanceMinFareNgn,
    guidanceRecommendedFareNgn: source.guidanceRecommendedFareNgn,
    guidanceMaxFareNgn: source.guidanceMaxFareNgn,
    searchRadiusMeters: source.searchRadiusMeters,
    matchingStage: source.matchingStage,
    expiresAt: source.expiresAt,
    createdAt: source.createdAt,
    myOffer: params.myOffer,
    canCounteroffer:
      !params.hasCounteroffered &&
      (source.status === 'open' || source.status === 'negotiating'),
  };
}

/**
 * Returns post-agreement details ONLY if the requesting rider is the matched
 * rider AND the ride has reached a post-agreement state. Otherwise returns null.
 */
export function projectRiderRidePostAgreement(params: {
  source: RiderProjectionSource;
  requestingRiderId: string;
  hasSubmittedFeedback: boolean;
}): RiderPostAgreementRideView | null {
  const { source, requestingRiderId } = params;

  if (
    !source.matchedRiderId ||
    source.matchedRiderId !== requestingRiderId ||
    !isPostAgreementStatus(source.status)
  ) {
    return null;
  }

  return {
    id: source.id,
    status: source.status,
    pickupAreaLabel: source.pickupAreaLabel || source.pickupZoneName,
    pickupZoneName: source.pickupZoneName,
    pickupLandmarkName: source.pickupLandmarkName,
    pickupLatitude: source.pickupLatitude,
    pickupLongitude: source.pickupLongitude,
    pickupAccuracyMeters: source.pickupAccuracyMeters,
    pickupNote: source.pickupNote,
    dropoffLandmarkName: source.dropoffLandmarkName,
    dropoffZoneName: source.dropoffZoneName,
    dropoffLatitude: source.dropoffLatitude,
    dropoffLongitude: source.dropoffLongitude,
    dropoffNote: source.dropoffNote,
    proposedFareNgn: source.proposedFareNgn,
    agreedFareNgn: source.agreedFareNgn ?? source.proposedFareNgn,
    customerDisplayName: source.customerDisplayName || 'ZOGBEM Customer',
    customerPhone: source.customerPhone,
    customerAgreedAt: source.customerAgreedAt,
    riderAgreedAt: source.riderAgreedAt,
    riderEnRouteAt: source.riderEnRouteAt,
    arrivedAt: source.arrivedAt,
    tripStartedAt: source.tripStartedAt,
    completedAt: source.completedAt,
    cancelledAt: source.cancelledAt,
    cancellationReason: source.cancellationReason,
    createdAt: source.createdAt,
    hasSubmittedFeedback: params.hasSubmittedFeedback,
  };
}

/**
 * CUSTOMER MATCHED-RIDER PROJECTION.
 *
 * Rider phone number and full plate/bike details unlock ONLY after mutual
 * agreement. Before agreement, pending counteroffers expose only rider first
 * name and optional bike color/model summary without phone number.
 */
export interface CustomerMatchedRiderView {
  firstName: string;
  plateNumber: string | null;
  bikeModel: string | null;
  bikeColor: string | null;
  phone: string | null;
}

export function extractFirstName(fullName: string | null | undefined): string {
  const trimmed = (fullName ?? '').trim();
  if (!trimmed) return 'Verified Rider';
  return trimmed.split(/\s+/)[0] || 'Verified Rider';
}

export function projectMatchedRiderForCustomer(params: {
  rideStatus: RideRequestStatus;
  matchedRiderId: string | null;
  riderFullName: string | null;
  riderPhone: string | null;
  plateNumber: string | null;
  bikeModel: string | null;
  bikeColor: string | null;
}): CustomerMatchedRiderView | null {
  if (!params.matchedRiderId || !isPostAgreementStatus(params.rideStatus)) {
    return null;
  }
  return {
    firstName: extractFirstName(params.riderFullName),
    plateNumber: params.plateNumber,
    bikeModel: params.bikeModel,
    bikeColor: params.bikeColor,
    phone: params.riderPhone,
  };
}
