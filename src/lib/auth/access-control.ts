import type {
  AccountStatus,
  AppRole,
  InvitationStatus,
  RideRequestStatus,
  RiderApprovalStatus,
} from '@/types/database';
import { assertCustomerOwnsResource } from '@/lib/auth/customer-session';

export interface AuthActor {
  role: AppRole;
  accountStatus: AccountStatus;
  userId?: string | null;
  customerId?: string | null;
  isAnonymous?: boolean;
  riderApprovalStatus?: RiderApprovalStatus | null;
}

export interface AccessDecision {
  allowed: boolean;
  reason: string;
}

export interface RideRequestAccessTarget {
  id: string;
  customerId: string;
  matchedRiderId: string | null;
  notifiedRiderIds: string[];
}

export interface InvitationValidationTarget {
  status: InvitationStatus;
  expiresAt: string;
  redeemedByUserId: string | null;
  now?: Date;
}

export interface TripStartTransitionTarget {
  targetStatus: RideRequestStatus;
  matchedRiderId: string | null;
  agreedFareNgn: number | null;
  customerAgreedAt: string | null;
  riderAgreedAt: string | null;
}

/**
 * Active administrator check — server-verified non-anonymous role AND active account status required.
 */
export function isActiveAdminActor(actor: AuthActor | null | undefined): boolean {
  return Boolean(
    actor &&
      !actor.isAnonymous &&
      actor.role === 'admin' &&
      actor.accountStatus === 'active' &&
      actor.userId
  );
}

/**
 * Approved rider check — requires non-anonymous rider role, active account, and admin approval.
 */
export function isApprovedRiderActor(actor: AuthActor | null | undefined): boolean {
  return Boolean(
    actor &&
      !actor.isAnonymous &&
      actor.role === 'rider' &&
      actor.accountStatus === 'active' &&
      actor.riderApprovalStatus === 'approved' &&
      actor.userId
  );
}

/**
 * Enforces strict per-customer data isolation (customers, ride_requests, offers, events, feedback).
 */
export function canAccessCustomerData(
  actor: AuthActor | null | undefined,
  resourceCustomerId: string
): AccessDecision {
  if (!actor) {
    return { allowed: false, reason: 'Authentication or guest session required.' };
  }
  if (isActiveAdminActor(actor)) {
    return { allowed: true, reason: 'Verified active administrator.' };
  }
  if (
    actor.role === 'customer' &&
    actor.accountStatus === 'active' &&
    assertCustomerOwnsResource(actor.customerId, resourceCustomerId)
  ) {
    return { allowed: true, reason: 'Verified customer owns resource.' };
  }
  return {
    allowed: false,
    reason: 'Cross-customer or unauthorized access is prohibited.',
  };
}

/**
 * Enforces that riders can only access ride requests they were notified of or matched to,
 * and only when approved by an administrator.
 */
export function canAccessRideRequest(
  actor: AuthActor | null | undefined,
  request: RideRequestAccessTarget
): AccessDecision {
  if (!actor) {
    return { allowed: false, reason: 'Authentication or guest session required.' };
  }
  if (isActiveAdminActor(actor)) {
    return { allowed: true, reason: 'Verified active administrator.' };
  }
  if (actor.role === 'customer') {
    return canAccessCustomerData(actor, request.customerId);
  }
  if (actor.role === 'rider') {
    if (!isApprovedRiderActor(actor) || !actor.userId) {
      return {
        allowed: false,
        reason: 'Rider must be active and approved by an administrator.',
      };
    }
    const isMatched = request.matchedRiderId === actor.userId;
    const isNotified = request.notifiedRiderIds.includes(actor.userId);
    if (isMatched || isNotified) {
      return {
        allowed: true,
        reason: isMatched
          ? 'Approved rider is matched to this request.'
          : 'Approved rider was notified of this request.',
      };
    }
    return {
      allowed: false,
      reason: 'Riders cannot access unrelated ride requests.',
    };
  }

  return { allowed: false, reason: 'Access denied.' };
}

/**
 * Privileged management gate for invitations, rider approvals, verified landmarks,
 * zones, directional fares, app configuration, and admin audit logs.
 */
export function canManagePrivilegedRecord(
  actor: AuthActor | null | undefined
): AccessDecision {
  if (isActiveAdminActor(actor)) {
    return { allowed: true, reason: 'Verified active administrator.' };
  }
  return {
    allowed: false,
    reason: 'Administrator role verification failed.',
  };
}

/**
 * Validates an administrator-issued rider invitation before onboarding.
 */
export function validateInvitationForRedemption(
  invitation: InvitationValidationTarget | null | undefined
): AccessDecision {
  if (!invitation) {
    return { allowed: false, reason: 'Valid administrator invitation is required.' };
  }
  if (invitation.status !== 'pending') {
    return {
      allowed: false,
      reason: `Invitation is not redeemable (status: ${invitation.status}).`,
    };
  }
  if (invitation.redeemedByUserId !== null) {
    return { allowed: false, reason: 'Invitation has already been redeemed.' };
  }
  const nowMs = (invitation.now ?? new Date()).getTime();
  const expiresMs = Date.parse(invitation.expiresAt);
  if (Number.isNaN(expiresMs) || expiresMs <= nowMs) {
    return { allowed: false, reason: 'Invitation has expired.' };
  }
  return { allowed: true, reason: 'Invitation is valid for redemption.' };
}

/**
 * Enforces the core product rule: a trip MUST NOT begin before both parties agree.
 */
export function canTransitionRideRequestToTripStart(
  target: TripStartTransitionTarget
): AccessDecision {
  const tripStages: RideRequestStatus[] = [
    'agreed',
    'rider_en_route',
    'in_progress',
    'completed',
  ];
  if (!tripStages.includes(target.targetStatus)) {
    return { allowed: true, reason: 'Non-trip stage transition.' };
  }

  if (
    !target.matchedRiderId ||
    !target.agreedFareNgn ||
    target.agreedFareNgn <= 0 ||
    !target.customerAgreedAt ||
    !target.riderAgreedAt
  ) {
    return {
      allowed: false,
      reason:
        'A trip cannot begin before both the customer and rider agree on the fare and match.',
    };
  }

  return { allowed: true, reason: 'Mutual agreement verified.' };
}
