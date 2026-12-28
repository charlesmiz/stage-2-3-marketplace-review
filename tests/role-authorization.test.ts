import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAccessRideRequest,
  canManagePrivilegedRecord,
  canTransitionRideRequestToTripStart,
  validateInvitationForRedemption,
  type AuthActor,
  type RideRequestAccessTarget,
} from '../src/lib/auth/access-control';

const CUSTOMER_1 = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_2 = '22222222-2222-4222-8222-222222222222';
const RIDER_APPROVED = '33333333-3333-4333-8333-333333333333';
const RIDER_UNRELATED = '44444444-4444-4444-8444-444444444444';
const RIDER_PENDING = '55555555-5555-4555-8555-555555555555';
const ADMIN_ACTIVE = '66666666-6666-4666-8666-666666666666';

const sampleRequest: RideRequestAccessTarget = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  customerId: CUSTOMER_1,
  matchedRiderId: null,
  notifiedRiderIds: [RIDER_APPROVED],
};

test('ride request access enforces customer ownership and rider notification scoping', () => {
  const ownerCustomer: AuthActor = {
    role: 'customer',
    accountStatus: 'active',
    customerId: CUSTOMER_1,
  };
  const otherCustomer: AuthActor = {
    role: 'customer',
    accountStatus: 'active',
    customerId: CUSTOMER_2,
  };
  const notifiedApprovedRider: AuthActor = {
    role: 'rider',
    accountStatus: 'active',
    userId: RIDER_APPROVED,
    riderApprovalStatus: 'approved',
  };
  const unrelatedApprovedRider: AuthActor = {
    role: 'rider',
    accountStatus: 'active',
    userId: RIDER_UNRELATED,
    riderApprovalStatus: 'approved',
  };
  const unapprovedNotifiedRider: AuthActor = {
    role: 'rider',
    accountStatus: 'active',
    userId: RIDER_PENDING,
    riderApprovalStatus: 'pending_approval',
  };

  assert.equal(canAccessRideRequest(null, sampleRequest).allowed, false);
  assert.equal(canAccessRideRequest(ownerCustomer, sampleRequest).allowed, true);
  assert.equal(canAccessRideRequest(otherCustomer, sampleRequest).allowed, false);
  assert.equal(canAccessRideRequest(notifiedApprovedRider, sampleRequest).allowed, true);
  assert.equal(canAccessRideRequest(unrelatedApprovedRider, sampleRequest).allowed, false);

  // Even if a pending rider ID appeared in notified list, unapproved riders are denied
  const requestWithPendingRider: RideRequestAccessTarget = {
    ...sampleRequest,
    notifiedRiderIds: [RIDER_PENDING],
  };
  assert.equal(
    canAccessRideRequest(unapprovedNotifiedRider, requestWithPendingRider).allowed,
    false
  );
});

test('only active administrators can manage privileged records', () => {
  const activeAdmin: AuthActor = {
    role: 'admin',
    accountStatus: 'active',
    userId: ADMIN_ACTIVE,
  };
  const suspendedAdmin: AuthActor = {
    role: 'admin',
    accountStatus: 'suspended',
    userId: ADMIN_ACTIVE,
  };
  const approvedRider: AuthActor = {
    role: 'rider',
    accountStatus: 'active',
    userId: RIDER_APPROVED,
    riderApprovalStatus: 'approved',
  };
  const customer: AuthActor = {
    role: 'customer',
    accountStatus: 'active',
    customerId: CUSTOMER_1,
  };

  const spoofedAnonymousAdmin: AuthActor = {
    role: 'admin',
    accountStatus: 'active',
    userId: ADMIN_ACTIVE,
    isAnonymous: true,
  };
  const spoofedAnonymousRider: AuthActor = {
    role: 'rider',
    accountStatus: 'active',
    userId: RIDER_APPROVED,
    riderApprovalStatus: 'approved',
    isAnonymous: true,
  };

  assert.equal(canManagePrivilegedRecord(activeAdmin).allowed, true);
  assert.equal(canManagePrivilegedRecord(suspendedAdmin).allowed, false);
  assert.equal(canManagePrivilegedRecord(approvedRider).allowed, false);
  assert.equal(canManagePrivilegedRecord(customer).allowed, false);
  assert.equal(canManagePrivilegedRecord(spoofedAnonymousAdmin).allowed, false);
  assert.equal(canManagePrivilegedRecord(null).allowed, false);
  assert.equal(canAccessRideRequest(spoofedAnonymousRider, sampleRequest).allowed, false);
});

test('rider invitation validation rejects missing, expired, redeemed, or revoked invitations', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');

  assert.equal(validateInvitationForRedemption(null).allowed, false);

  assert.equal(
    validateInvitationForRedemption({
      status: 'pending',
      expiresAt: '2026-12-25T12:00:00.000Z',
      redeemedByUserId: null,
      now,
    }).allowed,
    true
  );

  assert.equal(
    validateInvitationForRedemption({
      status: 'pending',
      expiresAt: '2026-12-19T12:00:00.000Z',
      redeemedByUserId: null,
      now,
    }).allowed,
    false
  );

  assert.equal(
    validateInvitationForRedemption({
      status: 'redeemed',
      expiresAt: '2026-12-25T12:00:00.000Z',
      redeemedByUserId: RIDER_APPROVED,
      now,
    }).allowed,
    false
  );

  assert.equal(
    validateInvitationForRedemption({
      status: 'revoked',
      expiresAt: '2026-12-25T12:00:00.000Z',
      redeemedByUserId: null,
      now,
    }).allowed,
    false
  );
});

test('product invariant blocks trip start before both customer and rider agree', () => {
  // Missing rider agreement
  assert.equal(
    canTransitionRideRequestToTripStart({
      targetStatus: 'in_progress',
      matchedRiderId: RIDER_APPROVED,
      agreedFareNgn: 500,
      customerAgreedAt: '2026-12-20T12:00:00.000Z',
      riderAgreedAt: null,
    }).allowed,
    false
  );

  // Missing customer agreement
  assert.equal(
    canTransitionRideRequestToTripStart({
      targetStatus: 'agreed',
      matchedRiderId: RIDER_APPROVED,
      agreedFareNgn: 500,
      customerAgreedAt: null,
      riderAgreedAt: '2026-12-20T12:00:00.000Z',
    }).allowed,
    false
  );

  // Both parties agreed + matched rider + agreed fare
  assert.equal(
    canTransitionRideRequestToTripStart({
      targetStatus: 'agreed',
      matchedRiderId: RIDER_APPROVED,
      agreedFareNgn: 500,
      customerAgreedAt: '2026-12-20T12:00:00.000Z',
      riderAgreedAt: '2026-12-20T12:01:00.000Z',
    }).allowed,
    true
  );
});
