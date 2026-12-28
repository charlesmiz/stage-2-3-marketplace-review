/**
 * UNIT TESTS — Batch 1.5B Database Security Hardening Rules & Atomic Offer RPC Wrapper
 *
 * Scope: Executes pure TypeScript guard logic and mocked ordinary-RLS RPC tests locally.
 * NOTE: PostgreSQL is not installed in this container. These unit tests verify application-side
 * parity and error/conflict handling; actual PostgreSQL RLS, trigger, and row-lock enforcement
 * MUST be verified against a real PostgreSQL / Supabase instance with migrations 0001–0008 applied.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptRideOfferWithClient,
  canActorAcceptOffer,
  canCustomerDirectlyUpdateRideRequest,
  canInsertOffer,
  canRiderUpdateNotification,
  canSubmitFeedback,
  canTransitionRideRequestStatus,
  evaluateCustomerDirectUpdate,
  isValidUuid,
  parseAcceptedRideOfferResult,
  PROTECTED_PROFILE_FIELDS,
  PROTECTED_RIDER_FIELDS,
  type OfferAcceptanceRpcSupabaseLike,
} from '../src/lib/marketplace/security-guards';
import {
  canAccessRideRequest,
  isActiveAdminActor,
  isApprovedRiderActor,
  type AuthActor,
} from '../src/lib/auth/access-control';

const CUSTOMER_1 = '11111111-1111-4111-8111-111111111111';
const USER_CUSTOMER_1 = '1111aaaa-1111-4111-8111-111111111111';
const RIDER_1 = '33333333-3333-4333-8333-333333333333';
const RIDER_2 = '44444444-4444-4444-8444-444444444444';
const RIDE_1 = 'aaaa1111-1111-4111-8111-111111111111';
const OFFER_1 = 'bbbb1111-1111-4111-8111-111111111111';
const OFFER_2 = 'bbbb2222-2222-4222-8222-222222222222';

const approvedRiderActor: AuthActor = {
  role: 'rider',
  accountStatus: 'active',
  userId: RIDER_1,
  riderApprovalStatus: 'approved',
  isAnonymous: false,
};

const unnotifiedRiderActor: AuthActor = {
  role: 'rider',
  accountStatus: 'active',
  userId: RIDER_2,
  riderApprovalStatus: 'approved',
  isAnonymous: false,
};

const customerActor: AuthActor = {
  role: 'customer',
  accountStatus: 'active',
  userId: USER_CUSTOMER_1,
  customerId: CUSTOMER_1,
  isAnonymous: true,
};

test('Unit (B1): customer cannot forge rider agreement, self-assign a rider, or mutate protected ride fields', () => {
  // Attempt to jump open -> agreed and forge matched_rider_id + rider_agreed_at
  const forgeAgreement = canCustomerDirectlyUpdateRideRequest({
    currentStatus: 'open',
    nextStatus: 'agreed',
    modifiedFields: [
      'status',
      'matched_rider_id',
      'agreed_fare_ngn',
      'customer_agreed_at',
      'rider_agreed_at',
    ],
  });
  assert.equal(forgeAgreement.allowed, false);

  // Attempt to forge trip start or completion
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'agreed',
      nextStatus: 'in_progress',
      modifiedFields: ['status'],
    }).allowed,
    false
  );
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'in_progress',
      nextStatus: 'completed',
      modifiedFields: ['status'],
    }).allowed,
    false
  );

  // Attempt to forge rider cancellation attribution
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'open',
      nextStatus: 'cancelled',
      cancelledByRole: 'rider',
      modifiedFields: ['status', 'cancelled_by_role'],
    }).allowed,
    false
  );

  // Attempt to overwrite admin fare guidance or locations
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'open',
      modifiedFields: ['guidance_recommended_fare_ngn'],
    }).allowed,
    false
  );
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'open',
      modifiedFields: ['pickup_landmark_id'],
    }).allowed,
    false
  );

  // Terminal states cannot reopen
  assert.equal(canTransitionRideRequestStatus('completed', 'open'), false);
  assert.equal(canTransitionRideRequestStatus('cancelled', 'open'), false);
  assert.equal(canTransitionRideRequestStatus('expired', 'open'), false);

  // Legitimate customer operations remain permitted
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'draft',
      nextStatus: 'open',
      modifiedFields: ['status', 'pickup_note'],
    }).allowed,
    true
  );
  assert.equal(
    canCustomerDirectlyUpdateRideRequest({
      currentStatus: 'open',
      nextStatus: 'cancelled',
      cancelledByRole: 'customer',
      modifiedFields: ['status', 'cancelled_by_role', 'cancellation_reason'],
    }).allowed,
    true
  );
});

test('Unit (B2): rider cannot hijack another customer notification by mutating ride_request_id or updating expired notifications', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const future = '2026-12-20T12:30:00.000Z';
  const past = '2026-12-20T11:50:00.000Z';

  // Hijack attempt changing ride_request_id
  assert.equal(
    canRiderUpdateNotification({
      actor: approvedRiderActor,
      notificationRiderId: RIDER_1,
      currentStatus: 'sent',
      nextStatus: 'viewed',
      expiresAt: future,
      modifiedFields: ['ride_request_id', 'status'],
      now,
    }).allowed,
    false
  );

  // Attempting to extend expires_at
  assert.equal(
    canRiderUpdateNotification({
      actor: approvedRiderActor,
      notificationRiderId: RIDER_1,
      currentStatus: 'sent',
      nextStatus: 'viewed',
      expiresAt: future,
      modifiedFields: ['expires_at', 'status'],
      now,
    }).allowed,
    false
  );

  // Expired notification cannot be acknowledged
  assert.equal(
    canRiderUpdateNotification({
      actor: approvedRiderActor,
      notificationRiderId: RIDER_1,
      currentStatus: 'sent',
      nextStatus: 'viewed',
      expiresAt: past,
      modifiedFields: ['status', 'viewed_at'],
      now,
    }).allowed,
    false
  );

  // Unnotified rider cannot access unrelated request
  assert.equal(
    canAccessRideRequest(unnotifiedRiderActor, {
      id: RIDE_1,
      customerId: CUSTOMER_1,
      matchedRiderId: null,
      notifiedRiderIds: [RIDER_1],
    }).allowed,
    false
  );

  // Legitimate rider notification acknowledgement (sent -> viewed) succeeds
  assert.equal(
    canRiderUpdateNotification({
      actor: approvedRiderActor,
      notificationRiderId: RIDER_1,
      currentStatus: 'sent',
      nextStatus: 'viewed',
      expiresAt: future,
      modifiedFields: ['status', 'viewed_at'],
      now,
    }).allowed,
    true
  );
});

test('Unit (B3): customer and rider cannot insert already-accepted offers, target closed/expired rides, or target unnotified riders', () => {
  const now = new Date('2026-12-20T12:00:00.000Z');
  const requestExp = '2026-12-20T12:30:00.000Z';
  const offerExp = '2026-12-20T12:15:00.000Z';

  // Forged accepted offer on INSERT
  assert.equal(
    canInsertOffer({
      requestStatus: 'open',
      requestMatchedRiderId: null,
      requestExpiresAt: requestExp,
      hasExistingAcceptedOffer: false,
      targetRiderApprovedAndNotified: true,
      offerStatus: 'accepted',
      respondedAt: now.toISOString(),
      offerExpiresAt: offerExp,
      now,
    }).allowed,
    false
  );

  // Forged responded_at on pending offer
  assert.equal(
    canInsertOffer({
      requestStatus: 'open',
      requestMatchedRiderId: null,
      requestExpiresAt: requestExp,
      hasExistingAcceptedOffer: false,
      targetRiderApprovedAndNotified: true,
      offerStatus: 'pending',
      respondedAt: now.toISOString(),
      offerExpiresAt: offerExp,
      now,
    }).allowed,
    false
  );

  // Closed request rejects new offers
  assert.equal(
    canInsertOffer({
      requestStatus: 'completed',
      requestMatchedRiderId: RIDER_1,
      requestExpiresAt: requestExp,
      hasExistingAcceptedOffer: true,
      targetRiderApprovedAndNotified: true,
      offerStatus: 'pending',
      respondedAt: null,
      offerExpiresAt: offerExp,
      now,
    }).allowed,
    false
  );

  // Unnotified or unapproved rider rejected
  assert.equal(
    canInsertOffer({
      requestStatus: 'open',
      requestMatchedRiderId: null,
      requestExpiresAt: requestExp,
      hasExistingAcceptedOffer: false,
      targetRiderApprovedAndNotified: false,
      offerStatus: 'pending',
      respondedAt: null,
      offerExpiresAt: offerExp,
      now,
    }).allowed,
    false
  );

  // Valid pending offer succeeds
  assert.equal(
    canInsertOffer({
      requestStatus: 'negotiating',
      requestMatchedRiderId: null,
      requestExpiresAt: requestExp,
      hasExistingAcceptedOffer: false,
      targetRiderApprovedAndNotified: true,
      offerStatus: 'pending',
      respondedAt: null,
      offerExpiresAt: offerExp,
      now,
    }).allowed,
    true
  );
});

test('Unit (B3): mutual agreement blocks self-acceptance and two competing offer acceptances cannot both succeed', async () => {
  // Customer cannot accept their own customer-authored offer
  assert.equal(
    canActorAcceptOffer({
      actor: customerActor,
      requestCustomerId: CUSTOMER_1,
      requestStatus: 'negotiating',
      requestMatchedRiderId: null,
      offerActorType: 'customer',
      offerRiderId: RIDER_1,
      offerStatus: 'pending',
      riderHasActiveNotification: true,
    }).allowed,
    false
  );

  // Rider cannot accept their own rider-authored offer
  assert.equal(
    canActorAcceptOffer({
      actor: approvedRiderActor,
      requestCustomerId: CUSTOMER_1,
      requestStatus: 'negotiating',
      requestMatchedRiderId: null,
      offerActorType: 'rider',
      offerRiderId: RIDER_1,
      offerStatus: 'pending',
      riderHasActiveNotification: true,
    }).allowed,
    false
  );

  // Legitimate counterparty acceptances pass
  assert.equal(
    canActorAcceptOffer({
      actor: customerActor,
      requestCustomerId: CUSTOMER_1,
      requestStatus: 'negotiating',
      requestMatchedRiderId: null,
      offerActorType: 'rider',
      offerRiderId: RIDER_1,
      offerStatus: 'pending',
      riderHasActiveNotification: true,
    }).allowed,
    true
  );
  assert.equal(
    canActorAcceptOffer({
      actor: approvedRiderActor,
      requestCustomerId: CUSTOMER_1,
      requestStatus: 'negotiating',
      requestMatchedRiderId: null,
      offerActorType: 'customer',
      offerRiderId: RIDER_1,
      offerStatus: 'pending',
      riderHasActiveNotification: true,
    }).allowed,
    true
  );

  // Simulate two competing accept_ride_offer RPC calls serialized by DB lock
  let acceptedOfferId: string | null = null;
  const serializedRpcClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc(fn, args) {
      assert.equal(fn, 'accept_ride_offer');
      const offerId = String(args?.p_offer_id ?? '');
      if (acceptedOfferId !== null) {
        return {
          data: null,
          error: {
            code: '40001',
            message: 'Another offer has already been accepted for this ride request.',
          },
        };
      }
      acceptedOfferId = offerId;
      return {
        data: [
          {
            ride_request_id: RIDE_1,
            offer_id: offerId,
            matched_rider_id: RIDER_1,
            agreed_fare_ngn: 500,
            status: 'agreed',
            customer_agreed_at: '2026-12-20T12:00:00.000Z',
            rider_agreed_at: '2026-12-20T11:59:00.000Z',
          },
        ],
        error: null,
      };
    },
  };

  const [first, second] = await Promise.all([
    acceptRideOfferWithClient(serializedRpcClient, OFFER_1),
    acceptRideOfferWithClient(serializedRpcClient, OFFER_2),
  ]);

  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.equal(second.code, 'offer_acceptance_conflict');
  }
});

test('Unit (B6, B8, B9): protected profile/rider fields are locked, anonymous users cannot pass rider/admin guards, and verified customers can still update display_name', () => {
  assert.ok(PROTECTED_PROFILE_FIELDS.includes('role'));
  assert.ok(PROTECTED_PROFILE_FIELDS.includes('account_status'));
  assert.ok(PROTECTED_RIDER_FIELDS.includes('approval_status'));
  assert.ok(PROTECTED_RIDER_FIELDS.includes('rejection_reason'));
  assert.ok(PROTECTED_RIDER_FIELDS.includes('pilot_area_code'));

  // Anonymous users rejected by admin & rider authorization helpers even with spoofed role
  assert.equal(
    isActiveAdminActor({
      role: 'admin',
      accountStatus: 'active',
      userId: USER_CUSTOMER_1,
      isAnonymous: true,
    }),
    false
  );
  assert.equal(
    isApprovedRiderActor({
      role: 'rider',
      accountStatus: 'active',
      userId: USER_CUSTOMER_1,
      riderApprovalStatus: 'approved',
      isAnonymous: true,
    }),
    false
  );

  // Verified customer updating display_name succeeds and preserves phone_verified = true
  const verifiedNameEdit = evaluateCustomerDirectUpdate({
    currentStatus: 'active',
    currentPhoneVerified: true,
    currentContactPhone: '08030001111',
    nextContactPhone: '08030001111',
    modifiedFields: ['display_name'],
  });
  assert.equal(verifiedNameEdit.allowed, true);
  assert.equal(verifiedNameEdit.nextPhoneVerified, true);

  // Verified customer changing contact_phone resets phone_verified = false
  const phoneChange = evaluateCustomerDirectUpdate({
    currentStatus: 'active',
    currentPhoneVerified: true,
    currentContactPhone: '08030001111',
    nextContactPhone: '08099998888',
    modifiedFields: ['contact_phone'],
  });
  assert.equal(phoneChange.allowed, true);
  assert.equal(phoneChange.nextPhoneVerified, false);

  // Customer cannot directly flip phone_verified or is_guest
  assert.equal(
    evaluateCustomerDirectUpdate({
      currentStatus: 'active',
      currentPhoneVerified: false,
      currentContactPhone: '08030001111',
      nextContactPhone: '08030001111',
      attemptedPhoneVerified: true,
      modifiedFields: ['phone_verified'],
    }).allowed,
    false
  );
  assert.equal(
    evaluateCustomerDirectUpdate({
      currentStatus: 'active',
      currentPhoneVerified: false,
      currentContactPhone: '08030001111',
      nextContactPhone: '08030001111',
      modifiedFields: ['is_guest'],
    }).allowed,
    false
  );
});

test('Unit (B10): feedback requires a completed ride, eligible participant, non-self subject, and no duplicates', () => {
  // Premature feedback on open ride rejected
  assert.equal(
    canSubmitFeedback({
      requestStatus: 'open',
      requestCustomerId: CUSTOMER_1,
      requestMatchedRiderId: RIDER_1,
      authorRole: 'customer',
      authorCustomerId: CUSTOMER_1,
      authorUserId: null,
      subjectType: 'rider',
      alreadySubmittedForRole: false,
    }).allowed,
    false
  );

  // Duplicate feedback rejected
  assert.equal(
    canSubmitFeedback({
      requestStatus: 'completed',
      requestCustomerId: CUSTOMER_1,
      requestMatchedRiderId: RIDER_1,
      authorRole: 'customer',
      authorCustomerId: CUSTOMER_1,
      authorUserId: null,
      subjectType: 'rider',
      alreadySubmittedForRole: true,
    }).allowed,
    false
  );

  // Self-rating rejected
  assert.equal(
    canSubmitFeedback({
      requestStatus: 'completed',
      requestCustomerId: CUSTOMER_1,
      requestMatchedRiderId: RIDER_1,
      authorRole: 'customer',
      authorCustomerId: CUSTOMER_1,
      authorUserId: null,
      subjectType: 'customer',
      alreadySubmittedForRole: false,
    }).allowed,
    false
  );

  // Legitimate post-completion feedback allowed
  assert.equal(
    canSubmitFeedback({
      requestStatus: 'completed',
      requestCustomerId: CUSTOMER_1,
      requestMatchedRiderId: RIDER_1,
      authorRole: 'customer',
      authorCustomerId: CUSTOMER_1,
      authorUserId: null,
      subjectType: 'rider',
      alreadySubmittedForRole: false,
    }).allowed,
    true
  );
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient rejects invalid UUID offer IDs before calling RPC', async () => {
  let rpcCalled = false;
  const spyClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      rpcCalled = true;
      return { data: [], error: null };
    },
  };

  assert.equal(isValidUuid(OFFER_1), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid(` ${OFFER_1} `), false);

  for (const badId of ['', '   ', 'not-a-uuid', `${OFFER_1} `, "11111111-1111-4111-8111-111111111111' OR '1'='1"]) {
    const res = await acceptRideOfferWithClient(spyClient, badId);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 400);
      assert.equal(res.code, 'invalid_offer_id');
    }
  }
  assert.equal(rpcCalled, false, 'RPC must not be invoked when offerId fails UUID validation');
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient validates RPC response at runtime and rejects malformed payloads', async () => {
  const validRow = {
    ride_request_id: RIDE_1,
    offer_id: OFFER_1,
    matched_rider_id: RIDER_1,
    agreed_fare_ngn: 700,
    status: 'agreed',
    customer_agreed_at: '2026-12-20T12:00:00.000Z',
    rider_agreed_at: '2026-12-20T11:59:00.000Z',
  };

  const malformedPayloads: unknown[] = [
    null,
    undefined,
    {},
    [],
    [validRow, validRow], // multiple rows
    [null],
    [{ ...validRow, ride_request_id: 'bad-id' }],
    [{ ...validRow, offer_id: OFFER_2 }], // mismatched offer_id
    [{ ...validRow, matched_rider_id: '' }],
    [{ ...validRow, agreed_fare_ngn: 0 }],
    [{ ...validRow, agreed_fare_ngn: -500 }],
    [{ ...validRow, agreed_fare_ngn: Number.NaN }],
    [{ ...validRow, agreed_fare_ngn: Number.POSITIVE_INFINITY }],
    [{ ...validRow, agreed_fare_ngn: 500.5 }],
    [{ ...validRow, agreed_fare_ngn: '500' }],
    [{ ...validRow, status: 'open' }],
    [{ ...validRow, status: 'cancelled' }],
    [{ ...validRow, customer_agreed_at: 'not-a-date' }],
    [{ ...validRow, rider_agreed_at: '' }],
  ];

  for (const payload of malformedPayloads) {
    assert.equal(parseAcceptedRideOfferResult(payload, OFFER_1), null);
    const client: OfferAcceptanceRpcSupabaseLike = {
      async rpc() {
        return { data: payload, error: null };
      },
    };
    const res = await acceptRideOfferWithClient(client, OFFER_1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 500);
      assert.equal(res.code, 'offer_acceptance_invalid_response');
    }
  }

  // Valid payload succeeds and strips any unexpected extra properties
  const validClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      return {
        data: [{ ...validRow, unexpected_extra_field: 'ignored' }],
        error: null,
      };
    },
  };
  const okRes = await acceptRideOfferWithClient(validClient, OFFER_1);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.deepEqual(okRes.agreement, validRow);
    assert.equal('unexpected_extra_field' in okRes.agreement, false);
  }
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient safely maps known DB errors and catches unexpected exceptions', async () => {
  const errorCases: Array<{ pgCode: string; expectedStatus: number; expectedCode: string }> = [
    { pgCode: '40001', expectedStatus: 409, expectedCode: 'offer_acceptance_conflict' },
    { pgCode: '23505', expectedStatus: 409, expectedCode: 'offer_acceptance_conflict' },
    { pgCode: '42501', expectedStatus: 403, expectedCode: 'offer_acceptance_forbidden' },
    { pgCode: 'P0002', expectedStatus: 404, expectedCode: 'offer_not_found' },
    { pgCode: '22023', expectedStatus: 400, expectedCode: 'offer_acceptance_invalid' },
    { pgCode: '22P02', expectedStatus: 400, expectedCode: 'offer_acceptance_invalid' },
    { pgCode: 'XX000', expectedStatus: 400, expectedCode: 'offer_acceptance_failed' },
  ];

  for (const testCase of errorCases) {
    const client: OfferAcceptanceRpcSupabaseLike = {
      async rpc() {
        return {
          data: null,
          error: { code: testCase.pgCode, message: 'internal database diagnostic' },
        };
      },
    };
    const res = await acceptRideOfferWithClient(client, OFFER_1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, testCase.expectedStatus);
      assert.equal(res.code, testCase.expectedCode);
      assert.doesNotMatch(res.message, /internal database diagnostic/);
    }
  }

  // Unexpected thrown exception is caught cleanly without leaking internals
  const throwingClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      throw new Error('ECONNRESET internal-db-host:5432');
    },
  };
  const errRes = await acceptRideOfferWithClient(throwingClient, OFFER_1);
  assert.equal(errRes.ok, false);
  if (!errRes.ok) {
    assert.equal(errRes.status, 500);
    assert.equal(errRes.code, 'offer_acceptance_unexpected_error');
    assert.doesNotMatch(errRes.message, /ECONNRESET|internal-db-host/);
  }
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient rejects invalid UUID offer IDs before calling RPC', async () => {
  let rpcCalled = false;
  const spyClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      rpcCalled = true;
      return { data: [], error: null };
    },
  };

  assert.equal(isValidUuid(OFFER_1), true);
  assert.equal(isValidUuid('not-a-uuid'), false);
  assert.equal(isValidUuid(` ${OFFER_1} `), false);

  for (const badId of ['', '   ', 'not-a-uuid', `${OFFER_1} `, "11111111-1111-4111-8111-111111111111' OR '1'='1"]) {
    const res = await acceptRideOfferWithClient(spyClient, badId);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 400);
      assert.equal(res.code, 'invalid_offer_id');
    }
  }
  assert.equal(rpcCalled, false, 'RPC must not be invoked when offerId fails UUID validation');
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient validates RPC response at runtime and rejects malformed payloads', async () => {
  const validRow = {
    ride_request_id: RIDE_1,
    offer_id: OFFER_1,
    matched_rider_id: RIDER_1,
    agreed_fare_ngn: 700,
    status: 'agreed',
    customer_agreed_at: '2026-12-20T12:00:00.000Z',
    rider_agreed_at: '2026-12-20T11:59:00.000Z',
  };

  const malformedPayloads: unknown[] = [
    null,
    undefined,
    {},
    [],
    [validRow, validRow], // multiple rows
    [null],
    [{ ...validRow, ride_request_id: 'bad-id' }],
    [{ ...validRow, offer_id: OFFER_2 }], // mismatched offer_id
    [{ ...validRow, matched_rider_id: '' }],
    [{ ...validRow, agreed_fare_ngn: 0 }],
    [{ ...validRow, agreed_fare_ngn: -500 }],
    [{ ...validRow, agreed_fare_ngn: Number.NaN }],
    [{ ...validRow, agreed_fare_ngn: Number.POSITIVE_INFINITY }],
    [{ ...validRow, agreed_fare_ngn: 500.5 }],
    [{ ...validRow, agreed_fare_ngn: '500' }],
    [{ ...validRow, status: 'open' }],
    [{ ...validRow, status: 'cancelled' }],
    [{ ...validRow, customer_agreed_at: 'not-a-date' }],
    [{ ...validRow, rider_agreed_at: '' }],
  ];

  for (const payload of malformedPayloads) {
    assert.equal(parseAcceptedRideOfferResult(payload, OFFER_1), null);
    const client: OfferAcceptanceRpcSupabaseLike = {
      async rpc() {
        return { data: payload, error: null };
      },
    };
    const res = await acceptRideOfferWithClient(client, OFFER_1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, 500);
      assert.equal(res.code, 'offer_acceptance_invalid_response');
    }
  }

  // Valid payload succeeds and strips any unexpected extra properties
  const validClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      return {
        data: [{ ...validRow, unexpected_extra_field: 'ignored' }],
        error: null,
      };
    },
  };
  const okRes = await acceptRideOfferWithClient(validClient, OFFER_1);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.deepEqual(okRes.agreement, validRow);
    assert.equal('unexpected_extra_field' in okRes.agreement, false);
  }
});

test('Unit (Corrective Pass D): acceptRideOfferWithClient safely maps known DB errors and catches unexpected exceptions', async () => {
  const errorCases: Array<{ pgCode: string; expectedStatus: number; expectedCode: string }> = [
    { pgCode: '40001', expectedStatus: 409, expectedCode: 'offer_acceptance_conflict' },
    { pgCode: '23505', expectedStatus: 409, expectedCode: 'offer_acceptance_conflict' },
    { pgCode: '42501', expectedStatus: 403, expectedCode: 'offer_acceptance_forbidden' },
    { pgCode: 'P0002', expectedStatus: 404, expectedCode: 'offer_not_found' },
    { pgCode: '22023', expectedStatus: 400, expectedCode: 'offer_acceptance_invalid' },
    { pgCode: '22P02', expectedStatus: 400, expectedCode: 'offer_acceptance_invalid' },
    { pgCode: 'XX000', expectedStatus: 400, expectedCode: 'offer_acceptance_failed' },
  ];

  for (const testCase of errorCases) {
    const client: OfferAcceptanceRpcSupabaseLike = {
      async rpc() {
        return {
          data: null,
          error: { code: testCase.pgCode, message: 'internal database diagnostic' },
        };
      },
    };
    const res = await acceptRideOfferWithClient(client, OFFER_1);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, testCase.expectedStatus);
      assert.equal(res.code, testCase.expectedCode);
      assert.doesNotMatch(res.message, /internal database diagnostic/);
    }
  }

  // Unexpected thrown exception is caught cleanly without leaking internals
  const throwingClient: OfferAcceptanceRpcSupabaseLike = {
    async rpc() {
      throw new Error('ECONNRESET internal-db-host:5432');
    },
  };
  const errRes = await acceptRideOfferWithClient(throwingClient, OFFER_1);
  assert.equal(errRes.ok, false);
  if (!errRes.ok) {
    assert.equal(errRes.status, 500);
    assert.equal(errRes.code, 'offer_acceptance_unexpected_error');
    assert.doesNotMatch(errRes.message, /ECONNRESET|internal-db-host/);
  }
});
