import { getServerAuthContext } from '@/lib/auth/server-auth';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import { getActivePilotAreasWithClient } from '@/lib/rider/application';
import { loadRiderMarketplaceBundle } from '@/lib/marketplace/rider-views';
import { RiderShell } from '@/components/shells/RiderShell';
import type {
  RiderPostAgreementRideView,
  RiderPreAgreementRequestView,
} from '@/lib/marketplace/projections';
import type { RiderHistoryItem } from '@/components/rider/types';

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

  const isApprovedRider =
    auth.isAuthenticated &&
    !auth.isAnonymous &&
    auth.profile?.role === 'rider' &&
    auth.profile.account_status === 'active' &&
    auth.rider?.approval_status === 'approved';

  let initialActiveMatchedRide: RiderPostAgreementRideView | null = null;
  let initialIncomingRequests: RiderPreAgreementRequestView[] = [];
  let initialRideHistory: RiderHistoryItem[] = [];

  if (isApprovedRider && supabase && auth.profile) {
    const bundle = await loadRiderMarketplaceBundle(supabase, auth.profile.id);
    initialActiveMatchedRide = bundle.activeRide;
    initialIncomingRequests = bundle.incomingRequests;
    initialRideHistory = bundle.history;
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
        rejectionReason: auth.rider?.rejection_reason ?? null,
        pilotAreaCode: auth.rider?.pilot_area_code ?? null,
        plateNumber: auth.rider?.plate_number ?? null,
        bikeModel: auth.rider?.bike_model ?? null,
        bikeColor: auth.rider?.bike_color ?? null,
        isOnline: auth.rider?.is_online ?? false,
        availabilityStatus:
          auth.rider?.availability_status ??
          (auth.rider?.is_online ? 'free' : 'offline'),
        freeExpiresAt: auth.rider?.free_expires_at ?? null,
        locationUpdatedAt: auth.rider?.location_updated_at ?? null,
        requiresFreshLocationForFree:
          auth.rider?.requires_fresh_location_for_free ?? false,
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
