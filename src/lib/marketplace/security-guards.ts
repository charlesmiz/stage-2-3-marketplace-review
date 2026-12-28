/**
 * Batch 1.5B Application-Layer Guards & Atomic Offer Acceptance RPC Wrapper
 *
 * Mirrors the database-enforced invariants in migration 0008_database_security_hardening.sql
 * so future Stage 2 callers validate inputs cleanly and invoke `public.accept_ride_offer`
 * through the caller's ordinary RLS-protected Supabase client (NEVER service_role).
 */
import type {
  AccountStatus,
  AppRole,
  NotificationStatus,
  OfferStatus,
  RideRequestStatus,
} from '@/types/database';
import type { AccessDecision, AuthActor } from '@/lib/auth/access-control';
import { isApprovedRiderActor } from '@/lib/auth/access-control';

export const ALLOWED_RIDE_REQUEST_TRANSITIONS: Record<
  RideRequestStatus,
  readonly RideRequestStatus[]
> = {
  draft: ['open', 'cancelled'],
  open: ['negotiating', 'agreed', 'cancelled', 'expired'],
  negotiating: ['agreed', 'cancelled', 'expired'],
  agreed: ['rider_en_route', 'cancelled'],
  rider_en_route: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  expired: [],
};

export const PROTECTED_RIDE_REQUEST_CUSTOMER_FIELDS = [
  'id',
  'customer_id',
  'pilot_area_code',
  'vehicle_type',
  'pickup_landmark_id',
  'dropoff_landmark_id',
  'pickup_zone_id',
  'dropoff_zone_id',
  'guidance_min_fare_ngn',
  'guidance_recommended_fare_ngn',
  'guidance_max_fare_ngn',
  'agreed_fare_ngn',
  'matched_rider_id',
  'customer_agreed_at',
  'rider_agreed_at',
  'expires_at',
  'created_at',
] as const;

export const PROTECTED_PROFILE_FIELDS = [
  'id',
  'role',
  'account_status',
  'created_at',
] as const;

export const PROTECTED_CUSTOMER_FIELDS = [
  'id',
  'profile_id',
  'phone_verified',
  'is_guest',
  'status',
  'created_at',
] as const;

export const PROTECTED_RIDER_FIELDS = [
  'profile_id',
  'invitation_id',
  'registration_source',
  'approval_status',
  'approved_by_admin_id',
  'approved_at',
  'rejection_reason',
  'pilot_area_code',
  'vehicle_type',
  'plate_number',
  'bike_model',
  'bike_color',
  'contact_verification_channel',
  'email_verified_at',
  'phone_verified_at',
  'contact_verified_at',
  'verification_status',
  'identity_verified_at',
  'eligibility_verified_at',
  'verified_by_admin_id',
  'verified_at',
  'verification_notes',
  'application_submitted_at',
  'legacy_verification_review_required',
  'created_at',
] as const;

export interface AcceptedRideOfferResult {
  ride_request_id: string;
  offer_id: string;
  matched_rider_id: string;
  agreed_fare_ngn: number;
  status: RideRequestStatus;
  customer_agreed_at: string;
  rider_agreed_at: string;
}

export interface OfferAcceptanceRpcSupabaseLike {
  rpc: (
    fn: string,
    args?: Record<string, unknown>
  ) => Promise<{
    data: unknown;
    error: { message?: string; code?: string } | null;
  }>;
}

export function canTransitionRideRequestStatus(
  from: RideRequestStatus,
  to: RideRequestStatus
): boolean {
  if (from === to) {
    return true;
  }
  return ALLOWED_RIDE_REQUEST_TRANSITIONS[from].includes(to);
}

/**
 * Validates whether a customer may directly submit a ride_requests UPDATE payload.
 * Mirrors `app_private.guard_ride_requests_update()` in migration 0008.
 */
export function canCustomerDirectlyUpdateRideRequest(params: {
  currentStatus: RideRequestStatus;
  nextStatus?: RideRequestStatus;
  cancelledByRole?: AppRole | null;
  modifiedFields: readonly string[];
}): AccessDecision {
  const nextStatus = params.nextStatus ?? params.currentStatus;

  if (!canTransitionRideRequestStatus(params.currentStatus, nextStatus)) {
    return {
      allowed: false,
      reason: `Invalid ride request status transition from ${params.currentStatus} to ${nextStatus}.`,
    };
  }

  for (const field of params.modifiedFields) {
    if (
      (PROTECTED_RIDE_REQUEST_CUSTOMER_FIELDS as readonly string[]).includes(field)
    ) {
      return {
        allowed: false,
        reason: `Customers cannot directly modify protected ride request field: ${field}.`,
      };
    }
  }

  if (
    params.modifiedFields.includes('proposed_fare_ngn') &&
    params.currentStatus !== 'draft'
  ) {
    return {
      allowed: false,
      reason: 'Proposed fare cannot be changed directly after the request is published.',
    };
  }

  if (nextStatus !== params.currentStatus) {
    if (params.currentStatus === 'draft' && nextStatus === 'open') {
      return { allowed: true, reason: 'Customer published draft ride request.' };
    }
    if (
      nextStatus === 'cancelled' &&
      (['draft', 'open', 'negotiating', 'agreed'] as RideRequestStatus[]).includes(
        params.currentStatus
      )
    ) {
      if (params.cancelledByRole !== 'customer') {
        return {
          allowed: false,
          reason: 'Customer cancellations must set cancelled_by_role = customer.',
        };
      }
      return { allowed: true, reason: 'Customer cancelled eligible ride request.' };
    }
    return {
      allowed: false,
      reason: `Customers cannot directly transition ride requests to ${nextStatus}.`,
    };
  }

  return { allowed: true, reason: 'Permitted customer ride request update.' };
}

/**
 * Validates whether an approved rider may update a notification row.
 * Mirrors `app_private.guard_request_notifications_update()` in migration 0008.
 */
export function canRiderUpdateNotification(params: {
  actor: AuthActor | null;
  notificationRiderId: string;
  currentStatus: NotificationStatus;
  nextStatus: NotificationStatus;
  expiresAt: string;
  modifiedFields: readonly string[];
  now?: Date;
}): AccessDecision {
  if (!isApprovedRiderActor(params.actor) || params.actor?.userId !== params.notificationRiderId) {
    return {
      allowed: false,
      reason: 'Only the approved owner rider may acknowledge this notification.',
    };
  }

  const immutableFields = [
    'id',
    'ride_request_id',
    'rider_id',
    'sent_at',
    'responded_at',
    'expires_at',
    'created_at',
  ];
  for (const field of params.modifiedFields) {
    if (immutableFields.includes(field)) {
      return {
        allowed: false,
        reason: `Notification field ${field} is immutable for riders.`,
      };
    }
  }

  const now = params.now ?? new Date();
  if (
    params.currentStatus === 'expired' ||
    new Date(params.expiresAt).getTime() <= now.getTime()
  ) {
    return { allowed: false, reason: 'Expired notifications cannot be updated.' };
  }

  if (
    !(
      (params.currentStatus === 'sent' && params.nextStatus === 'viewed') ||
      (params.currentStatus === 'viewed' && params.nextStatus === 'viewed')
    )
  ) {
    return {
      allowed: false,
      reason: 'Riders may only transition sent notifications to viewed.',
    };
  }

  return { allowed: true, reason: 'Notification acknowledged.' };
}

/**
 * Validates whether a new offer row may be inserted by a customer or rider.
 * Mirrors `app_private.validate_offer_insert()` in migration 0008.
 */
export function canInsertOffer(params: {
  requestStatus: RideRequestStatus;
  requestMatchedRiderId: string | null;
  requestExpiresAt: string;
  hasExistingAcceptedOffer: boolean;
  targetRiderApprovedAndNotified: boolean;
  offerStatus: OfferStatus;
  respondedAt: string | null;
  offerExpiresAt: string;
  now?: Date;
}): AccessDecision {
  const now = params.now ?? new Date();

  if (
    (params.requestStatus !== 'open' && params.requestStatus !== 'negotiating') ||
    params.requestMatchedRiderId !== null ||
    new Date(params.requestExpiresAt).getTime() <= now.getTime()
  ) {
    return {
      allowed: false,
      reason: 'Offers are only permitted on active open or negotiating ride requests.',
    };
  }

  if (params.hasExistingAcceptedOffer) {
    return {
      allowed: false,
      reason: 'An offer has already been accepted for this ride request.',
    };
  }

  if (!params.targetRiderApprovedAndNotified) {
    return {
      allowed: false,
      reason: 'Offers may only target an approved rider who received this request.',
    };
  }

  if (params.offerStatus !== 'pending' || params.respondedAt !== null) {
    return {
      allowed: false,
      reason: 'New offers must start in pending status with no responded_at timestamp.',
    };
  }

  const offerExpMs = new Date(params.offerExpiresAt).getTime();
  if (
    offerExpMs <= now.getTime() ||
    offerExpMs > new Date(params.requestExpiresAt).getTime()
  ) {
    return {
      allowed: false,
      reason: 'Offer expiry must be in the future and cannot exceed the request expiry.',
    };
  }

  return { allowed: true, reason: 'Offer satisfies creation constraints.' };
}

/**
 * Validates mutual-agreement counterparty rules for `public.accept_ride_offer`.
 * Neither customers nor riders can accept their own offer.
 */
export function canActorAcceptOffer(params: {
  actor: AuthActor | null;
  requestCustomerId: string;
  requestStatus: RideRequestStatus;
  requestMatchedRiderId: string | null;
  offerActorType: 'customer' | 'rider';
  offerRiderId: string;
  offerStatus: OfferStatus;
  riderHasActiveNotification: boolean;
}): AccessDecision {
  if (!params.actor || params.actor.accountStatus !== 'active') {
    return { allowed: false, reason: 'Active authenticated actor required.' };
  }
  if (
    (params.requestStatus !== 'open' && params.requestStatus !== 'negotiating') ||
    params.requestMatchedRiderId !== null
  ) {
    return { allowed: false, reason: 'Ride request is no longer open for acceptance.' };
  }
  if (params.offerStatus !== 'pending') {
    return { allowed: false, reason: 'Only pending offers can be accepted.' };
  }

  if (params.offerActorType === 'rider') {
    if (
      params.actor.role !== 'customer' ||
      !params.actor.customerId ||
      params.actor.customerId !== params.requestCustomerId
    ) {
      return {
        allowed: false,
        reason: 'Only the owning customer may accept a rider-authored offer.',
      };
    }
    if (!params.riderHasActiveNotification) {
      return {
        allowed: false,
        reason: 'Offering rider is no longer eligible for this ride request.',
      };
    }
    return { allowed: true, reason: 'Customer accepted rider offer.' };
  }

  if (
    !isApprovedRiderActor(params.actor) ||
    params.actor.userId !== params.offerRiderId ||
    !params.riderHasActiveNotification
  ) {
    return {
      allowed: false,
      reason: 'Only the targeted approved and notified rider may accept a customer offer.',
    };
  }

  return { allowed: true, reason: 'Rider accepted customer offer.' };
}

/**
 * Validates customer direct profile update rules (B9).
 * Verified customers may update `display_name` without losing `phone_verified = true`,
 * while changing `contact_phone` resets `phone_verified` to `false`.
 */
export function evaluateCustomerDirectUpdate(params: {
  currentStatus: AccountStatus;
  currentPhoneVerified: boolean;
  currentContactPhone: string | null;
  nextContactPhone: string | null;
  attemptedPhoneVerified?: boolean;
  modifiedFields: readonly string[];
}): { allowed: boolean; nextPhoneVerified: boolean; reason: string } {
  if (params.currentStatus !== 'active') {
    return {
      allowed: false,
      nextPhoneVerified: params.currentPhoneVerified,
      reason: 'Inactive customer accounts cannot be updated.',
    };
  }

  for (const field of params.modifiedFields) {
    if ((PROTECTED_CUSTOMER_FIELDS as readonly string[]).includes(field)) {
      return {
        allowed: false,
        nextPhoneVerified: params.currentPhoneVerified,
        reason: `Customer cannot directly modify protected field: ${field}.`,
      };
    }
  }

  if (
    params.attemptedPhoneVerified !== undefined &&
    params.attemptedPhoneVerified !== params.currentPhoneVerified
  ) {
    return {
      allowed: false,
      nextPhoneVerified: params.currentPhoneVerified,
      reason: 'Customers cannot directly modify phone verification status.',
    };
  }

  const phoneChanged = params.nextContactPhone !== params.currentContactPhone;
  return {
    allowed: true,
    nextPhoneVerified: phoneChanged ? false : params.currentPhoneVerified,
    reason: phoneChanged
      ? 'Contact phone updated; verification reset to false.'
      : 'Customer profile updated with existing verification status preserved.',
  };
}

/**
 * Validates feedback submission eligibility (B10).
 */
export function canSubmitFeedback(params: {
  requestStatus: RideRequestStatus;
  requestCustomerId: string;
  requestMatchedRiderId: string | null;
  authorRole: 'customer' | 'rider';
  authorCustomerId: string | null;
  authorUserId: string | null;
  subjectType: 'rider' | 'customer' | 'trip' | 'app';
  alreadySubmittedForRole: boolean;
}): AccessDecision {
  if (params.requestStatus !== 'completed') {
    return { allowed: false, reason: 'Feedback may only be submitted for completed rides.' };
  }
  if (params.alreadySubmittedForRole) {
    return { allowed: false, reason: 'Feedback has already been submitted for this ride.' };
  }
  if (params.authorRole === 'customer') {
    if (
      params.authorCustomerId !== params.requestCustomerId ||
      params.authorUserId !== null ||
      params.subjectType === 'customer'
    ) {
      return { allowed: false, reason: 'Invalid customer feedback submission.' };
    }
    return { allowed: true, reason: 'Eligible customer feedback.' };
  }

  if (
    !params.requestMatchedRiderId ||
    params.authorUserId !== params.requestMatchedRiderId ||
    params.authorCustomerId !== null ||
    params.subjectType === 'rider'
  ) {
    return { allowed: false, reason: 'Invalid rider feedback submission.' };
  }
  return { allowed: true, reason: 'Eligible rider feedback.' };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

function readObjectProperty(target: object, key: string): unknown {
  if (!Object.prototype.hasOwnProperty.call(target, key)) {
    return undefined;
  }
  return Reflect.get(target, key);
}

/**
 * Validates the runtime payload returned by `public.accept_ride_offer`
 * without relying on TypeScript type assertions.
 */
export function parseAcceptedRideOfferResult(
  data: unknown,
  expectedOfferId: string
): AcceptedRideOfferResult | null {
  if (!Array.isArray(data) || data.length !== 1) {
    return null;
  }

  const row: unknown = data[0];
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return null;
  }

  const rideRequestId: unknown = readObjectProperty(row, 'ride_request_id');
  const offerId: unknown = readObjectProperty(row, 'offer_id');
  const matchedRiderId: unknown = readObjectProperty(row, 'matched_rider_id');
  const agreedFareNgn: unknown = readObjectProperty(row, 'agreed_fare_ngn');
  const status: unknown = readObjectProperty(row, 'status');
  const customerAgreedAt: unknown = readObjectProperty(row, 'customer_agreed_at');
  const riderAgreedAt: unknown = readObjectProperty(row, 'rider_agreed_at');

  if (
    !isValidUuid(rideRequestId) ||
    !isValidUuid(offerId) ||
    offerId.toLowerCase() !== expectedOfferId.toLowerCase() ||
    !isValidUuid(matchedRiderId)
  ) {
    return null;
  }

  if (
    typeof agreedFareNgn !== 'number' ||
    !Number.isFinite(agreedFareNgn) ||
    !Number.isSafeInteger(agreedFareNgn) ||
    agreedFareNgn <= 0
  ) {
    return null;
  }

  if (status !== 'agreed') {
    return null;
  }

  if (!isValidIsoTimestamp(customerAgreedAt) || !isValidIsoTimestamp(riderAgreedAt)) {
    return null;
  }

  return {
    ride_request_id: rideRequestId,
    offer_id: offerId,
    matched_rider_id: matchedRiderId,
    agreed_fare_ngn: agreedFareNgn,
    status: 'agreed',
    customer_agreed_at: customerAgreedAt,
    rider_agreed_at: riderAgreedAt,
  };
}

/**
 * Invokes `public.accept_ride_offer(p_offer_id)` using the caller's ordinary
 * RLS-protected Supabase client (NEVER service_role).
 */
export async function acceptRideOfferWithClient(
  supabase: OfferAcceptanceRpcSupabaseLike,
  offerId: string
): Promise<
  | { ok: true; agreement: AcceptedRideOfferResult }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!isValidUuid(offerId)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_offer_id',
      message: 'A valid UUID offer ID is required.',
    };
  }

  let rpcResult: {
    data: unknown;
    error: { message?: string; code?: string } | null;
  };

  try {
    rpcResult = await supabase.rpc('accept_ride_offer', {
      p_offer_id: offerId,
    });
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'offer_acceptance_unexpected_error',
      message: 'Unable to complete offer acceptance due to an unexpected error.',
    };
  }

  if (!rpcResult || typeof rpcResult !== 'object') {
    return {
      ok: false,
      status: 500,
      code: 'offer_acceptance_invalid_response',
      message: 'Offer acceptance returned an invalid response.',
    };
  }

  const { data, error } = rpcResult;

  if (error) {
    const code = typeof error.code === 'string' ? error.code : '';
    if (code === '40001' || code === '23505') {
      return {
        ok: false,
        status: 409,
        code: 'offer_acceptance_conflict',
        message: 'Another offer has already been accepted or this offer is no longer available.',
      };
    }
    if (code === '42501') {
      return {
        ok: false,
        status: 403,
        code: 'offer_acceptance_forbidden',
        message: 'You are not authorized to accept this offer.',
      };
    }
    if (code === 'P0002') {
      return {
        ok: false,
        status: 404,
        code: 'offer_not_found',
        message: 'The specified offer was not found.',
      };
    }
    if (code === '22P02' || code === '22023') {
      return {
        ok: false,
        status: 400,
        code: 'offer_acceptance_invalid',
        message: 'This offer or ride request is invalid or has expired.',
      };
    }
    return {
      ok: false,
      status: 400,
      code: 'offer_acceptance_failed',
      message: 'Unable to accept this offer right now.',
    };
  }

  const agreement = parseAcceptedRideOfferResult(data, offerId);
  if (!agreement) {
    return {
      ok: false,
      status: 500,
      code: 'offer_acceptance_invalid_response',
      message: 'Offer acceptance returned a malformed agreement record.',
    };
  }

  return {
    ok: true,
    agreement,
  };
}
