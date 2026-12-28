import {
  getServerAuthContext,
  isRiderOperationallyVerified,
} from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getActivePilotAreasWithClient } from '@/lib/rider/application';
import { loadRiderMarketplaceBundle } from '@/lib/marketplace/rider-views';
import { RiderShell } from '@/components/shells/RiderShell';
import type {
  RiderPostAgreementRideView,
  RiderPreAgreementRequestView,
} from '@/lib/marketplace/projections';
import type { RiderHistoryItem } from '@/components/rider/types';
import type { RiderAvailabilityStatus } from '@/types/database';

export const dynamic = 'force-dynamic';

const ALLOWED_CALLBACK_ERRORS = new Set([
  'verification_cancelled',
  'missing_code',
  'service_unavailable',
  'exchange_failed',
]);

function readSingleQueryParam(
  value: string | string[] | undefined
): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return null;
}

export default async function RiderPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [auth, resolvedParams, supabase] = await Promise.all([
    getServerAuthContext(),
    searchParams,
    createSupabaseServerClient(),
  ]);

  const pilotAreasResult = supabase
    ? await getActivePilotAreasWithClient(supabase)
    : {
        activePilotAreas: [],
        status: 'unavailable' as const,
        autoSelectedCode: null,
      };

  const isOperationallyVerifiedRider =
    auth.isAuthenticated &&
    !auth.isAnonymous &&
    auth.profile?.role === 'rider' &&
    auth.profile.account_status === 'active' &&
    isRiderOperationallyVerified(auth.rider);

  let initialActiveMatchedRide: RiderPostAgreementRideView | null = null;
  let initialIncomingRequests: RiderPreAgreementRequestView[] = [];
  let initialRideHistory: RiderHistoryItem[] = [];
  let initialAvailabilityStatus: RiderAvailabilityStatus =
    auth.rider?.availability_status ??
    (auth.rider?.is_online ? 'free' : 'offline');
  let initialIsOnline = auth.rider?.is_online ?? false;
  let initialFreeExpiresAt = auth.rider?.free_expires_at ?? null;
  let initialLocationUpdatedAt = auth.rider?.location_updated_at ?? null;
  let initialRequiresFreshLocation =
    auth.rider?.requires_fresh_location_for_free ?? false;

  if (isOperationallyVerifiedRider && supabase && auth.profile) {
    const [bundle, availRes] = await Promise.all([
      loadRiderMarketplaceBundle(supabase, auth.profile.id),
      supabase.rpc('get_my_rider_availability'),
    ]);
    initialActiveMatchedRide = bundle.activeRide;
    initialIncomingRequests = bundle.incomingRequests;
    initialRideHistory = bundle.history;

    const availRow = Array.isArray(availRes.data)
      ? availRes.data[0]
      : availRes.data;
    if (availRow && typeof availRow === 'object') {
      initialAvailabilityStatus = (availRow.availability_status ??
        'offline') as RiderAvailabilityStatus;
      initialIsOnline = Boolean(availRow.is_online);
      initialFreeExpiresAt = (availRow.free_expires_at as string | null) ?? null;
      initialLocationUpdatedAt =
        (availRow.location_updated_at as string | null) ?? null;
      initialRequiresFreshLocation = Boolean(
        availRow.requires_fresh_location_for_free
      );
    }
  }

  const applicationParam = readSingleQueryParam(resolvedParams.application);
  const rawAuthError = readSingleQueryParam(resolvedParams.auth_error);
  const authCallbackError =
    rawAuthError && ALLOWED_CALLBACK_ERRORS.has(rawAuthError)
      ? rawAuthError
      : null;

  return (
    <RiderShell
      initialState={{
        dbConfigured: auth.dbConfigured,
        isAuthenticated: auth.isAuthenticated,
        isAnonymous: auth.isAnonymous,
        profileId: auth.profile?.id ?? null,
        email: auth.email,
        emailVerified: auth.emailVerified,
        authFullName: auth.authFullName,
        role: auth.profile?.role ?? null,
        accountStatus: auth.profile?.account_status ?? null,
        fullName: auth.profile?.full_name ?? null,
        approvalStatus: auth.rider?.approval_status ?? null,
        verificationStatus: auth.rider?.verification_status ?? null,
        contactVerificationChannel:
          auth.rider?.contact_verification_channel ?? null,
        legacyVerificationReviewRequired:
          auth.rider?.legacy_verification_review_required ?? false,
        operationallyVerified: isOperationallyVerifiedRider,
        rejectionReason: auth.rider?.rejection_reason ?? null,
        pilotAreaCode: auth.rider?.pilot_area_code ?? null,
        plateNumber: auth.rider?.plate_number ?? null,
        bikeModel: auth.rider?.bike_model ?? null,
        bikeColor: auth.rider?.bike_color ?? null,
        isOnline: initialIsOnline,
        availabilityStatus: initialAvailabilityStatus,
        freeExpiresAt: initialFreeExpiresAt,
        locationUpdatedAt: initialLocationUpdatedAt,
        requiresFreshLocationForFree: initialRequiresFreshLocation,
        activePilotAreas: pilotAreasResult.activePilotAreas,
        pilotAreaStatus: pilotAreasResult.status,
        autoSelectedPilotAreaCode: pilotAreasResult.autoSelectedCode,
        initialApplicationMode: applicationParam === 'complete',
        authCallbackError,
      }}
      initialActiveMatchedRide={initialActiveMatchedRide}
      initialIncomingRequests={initialIncomingRequests}
      initialRideHistory={initialRideHistory}
    />
  );
}
