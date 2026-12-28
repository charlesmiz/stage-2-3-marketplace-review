import type { OfferStatus, RideRequestStatus } from '@/types/database';

export type RiderTab = 'dashboard' | 'history' | 'profile';

export type RiderAuthScreen = 'R04' | 'R02';

export type RiderRideStage =
  | 'R05'
  | 'R06'
  | 'R07'
  | 'R08'
  | 'R09'
  | 'R10'
  | 'R11'
  | 'R12';

export interface RiderActiveRideView {
  id: string;
  status: RideRequestStatus;
  pickupArrived: boolean;
  pickupAreaLabel: string;
  exactPickupNote: string | null;
  pickupLatitude?: number | null;
  pickupLongitude?: number | null;
  approxDistanceKm?: number | null;
  destinationLabel: string;
  customerProposedFareNgn: number;
  guidanceMinFareNgn?: number | null;
  guidanceRecommendedFareNgn?: number | null;
  guidanceMaxFareNgn?: number | null;
  riderCounterofferFareNgn: number | null;
  counterofferStatus: OfferStatus | null;
  hasCounteroffered?: boolean;
  agreedFareNgn: number | null;
  matchedCustomerName: string | null;
  matchedCustomerPhone: string | null;
  expiresAt: string | null;
  hasSubmittedFeedback?: boolean;
}

export interface RiderHistoryItem {
  id: string;
  referenceCode?: string;
  status: RideRequestStatus;
  pickupAreaLabel: string;
  destinationLabel: string;
  agreedFareNgn: number | null;
  occurredAt?: string;
  completedAt?: string | null;
  cancellationNote?: string | null;
  hasFeedback?: boolean;
}

export function formatRiderNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG')}`;
}
