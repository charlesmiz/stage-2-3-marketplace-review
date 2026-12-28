/**
 * UNIT TESTS — Supabase Anonymous Auth Customer Session & Realtime Authorization
 *
 * Scope: Runs locally against mocked ordinary (non-service-role) Supabase clients and pure
 * validation helpers. Does NOT connect to a live PostgreSQL or Supabase Auth instance.
 * Live database RLS and live Realtime integration tests require a connected Supabase project
 * with migrations 0001–0007 applied and Anonymous Sign-Ins enabled.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assertCustomerOwnsResource,
  classifyAnonymousAuthError,
  customerSessionRequestSchema,
  ensureAnonymousCustomerSessionWithClient,
  getVerifiedCustomerSessionWithClient,
  isVerifiedAnonymousUser,
  type AuthUserLike,
  type CustomerAuthSupabaseLike,
} from '../src/lib/auth/customer-session';
import { verifyMutationOrigin } from '../src/lib/auth/csrf';
import {
  buildCustomerOffersRealtimeConfig,
  buildCustomerRideRequestsRealtimeConfig,
  subscribeToCustomerOffers,
  subscribeToCustomerRideRequests,
} from '../src/lib/realtime/customer-subscriptions';
import {
  canAccessRideRequest,
  isActiveAdminActor,
  isApprovedRiderActor,
} from '../src/lib/auth/access-control';

const USER_A = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_A = 'aaaa1111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CUSTOMER_B = 'bbbb2222-2222-4222-8222-222222222222';
const RIDER_USER = '33333333-3333-4333-8333-333333333333';
const REQUEST_A = 'cccc1111-1111-4111-8111-111111111111';

interface MockState {
  currentUser: AuthUserLike | null;
  profiles: Map<string, { id: string; role: 'customer' | 'rider' | 'admin'; account_status: 'active' | 'suspended' | 'disabled' }>;
  customers: Map<
    string,
    {
      id: string;
      profile_id: string;
      display_name: string | null;
      contact_phone: string | null;
      phone_verified: boolean;
      is_guest: boolean;
      status: 'active' | 'suspended' | 'disabled';
    }
  >;
  signInAnonymouslyCalls: number;
  rpcCalls: Array<{ fn: string; args?: Record<string, unknown> }>;
  signInError?: { message?: string; status?: number; code?: string } | null;
  nextAnonymousUserId: string;
  nextCustomerId: string;
}

function createMockCustomerClient(overrides: Partial<MockState> = {}): {
  client: CustomerAuthSupabaseLike;
  state: MockState;
} {
  const state: MockState = {
    currentUser: null,
    profiles: new Map(),
    customers: new Map(),
    signInAnonymouslyCalls: 0,
    rpcCalls: [],
    signInError: null,
    nextAnonymousUserId: USER_A,
    nextCustomerId: CUSTOMER_A,
    ...overrides,
  };

  const client: CustomerAuthSupabaseLike = {
    auth: {
      async getUser() {
        return { data: { user: state.currentUser }, error: null };
      },
      async signInAnonymously() {
        state.signInAnonymouslyCalls += 1;
        if (state.signInError) {
          return { data: { user: null }, error: state.signInError };
        }
        state.currentUser = {
          id: state.nextAnonymousUserId,
          is_anonymous: true,
        };
        return { data: { user: state.currentUser }, error: null };
      },
      async signOut() {
        state.currentUser = null;
        return { error: null };
      },
    },
    async rpc(fn, args) {
      state.rpcCalls.push({ fn, args });
      if (fn !== 'ensure_customer_profile') {
        return { data: null, error: { message: 'Unknown RPC' } };
      }
      if (!state.currentUser) {
        return { data: null, error: { message: 'Authentication required' } };
      }
      const existingProfile = state.profiles.get(state.currentUser.id);
      if (existingProfile && existingProfile.role !== 'customer') {
        return { data: null, error: { message: 'Non-customer account cannot be provisioned' } };
      }
      if (!existingProfile) {
        state.profiles.set(state.currentUser.id, {
          id: state.currentUser.id,
          role: 'customer',
          account_status: 'active',
        });
      }

      const displayName = (args?.p_display_name as string | null) ?? null;
      const contactPhone = (args?.p_contact_phone as string | null) ?? null;
      let customer = state.customers.get(state.currentUser.id);
      if (!customer) {
        customer = {
          id: state.nextCustomerId,
          profile_id: state.currentUser.id,
          display_name: displayName,
          contact_phone: contactPhone,
          phone_verified: false,
          is_guest: true,
          status: 'active',
        };
        state.customers.set(state.currentUser.id, customer);
      } else {
        if (displayName) customer.display_name = displayName;
        if (contactPhone) customer.contact_phone = contactPhone;
      }

      return {
        data: [
          {
            customer_id: customer.id,
            profile_id: customer.profile_id,
            role: 'customer',
            display_name: customer.display_name,
            contact_phone: customer.contact_phone,
            phone_verified: customer.phone_verified,
            is_guest: customer.is_guest,
            customer_status: customer.status,
          },
        ],
        error: null,
      };
    },
    from(table) {
      return {
        select() {
          return {
            eq(column, value) {
              return {
                async maybeSingle<T>() {
                  if (table === 'profiles' && column === 'id') {
                    return { data: (state.profiles.get(value) as T) ?? null, error: null };
                  }
                  if (table === 'customers' && column === 'profile_id') {
                    return { data: (state.customers.get(value) as T) ?? null, error: null };
                  }
                  return { data: null, error: null };
                },
              };
            },
          };
        },
      };
    },
  };

  return { client, state };
}

test('Unit: anonymous customer creation links auth.uid() to profiles (role=customer) and customers (unverified phone)', async () => {
  const { client, state } = createMockCustomerClient();

  const result = await ensureAnonymousCustomerSessionWithClient(client, {
    displayName: 'Amina',
    contactPhone: '08030001111',
  });

  assert.equal(result.dbConfigured, true);
  assert.equal(result.reused, false);
  assert.equal(state.signInAnonymouslyCalls, 1);
  assert.ok(result.session);
  assert.equal(result.session.userId, USER_A);
  assert.equal(result.session.customerId, CUSTOMER_A);
  assert.equal(result.session.role, 'customer');
  assert.equal(result.session.isAnonymous, true);
  assert.equal(result.session.displayName, 'Amina');
  assert.equal(result.session.contactPhone, '08030001111');
  assert.equal(result.session.phoneVerified, false);

  const profile = state.profiles.get(USER_A);
  const customer = state.customers.get(USER_A);
  assert.equal(profile?.id, USER_A);
  assert.equal(profile?.role, 'customer');
  assert.equal(customer?.profile_id, USER_A);
  assert.equal(customer?.phone_verified, false);
});

test('Unit: existing valid anonymous session is reused without creating duplicate anonymous Auth users or duplicate profiles', async () => {
  const { client, state } = createMockCustomerClient();

  const first = await ensureAnonymousCustomerSessionWithClient(client, {
    displayName: 'Amina',
  });
  assert.equal(first.reused, false);
  assert.equal(state.signInAnonymouslyCalls, 1);

  // Subsequent visit / contact update reuses the same anonymous Auth user and customer row
  const second = await ensureAnonymousCustomerSessionWithClient(client, {
    contactPhone: '08039990000',
  });
  assert.equal(second.reused, true);
  assert.equal(state.signInAnonymouslyCalls, 1);
  assert.equal(second.session?.userId, first.session?.userId);
  assert.equal(second.session?.customerId, first.session?.customerId);
  assert.equal(second.session?.displayName, 'Amina');
  assert.equal(second.session?.contactPhone, '08039990000');
  assert.equal(second.session?.phoneVerified, false);
  assert.equal(state.profiles.size, 1);
  assert.equal(state.customers.size, 1);
});

test('Unit: getVerifiedCustomerSessionWithClient idempotently repairs missing profile/customer for existing anonymous Auth user', async () => {
  const { client, state } = createMockCustomerClient({
    currentUser: { id: USER_A, is_anonymous: true },
  });

  const result = await getVerifiedCustomerSessionWithClient(client);
  assert.equal(result.dbConfigured, true);
  assert.ok(result.session);
  assert.equal(result.session.userId, USER_A);
  assert.equal(result.session.customerId, CUSTOMER_A);
  assert.equal(result.session.role, 'customer');
  assert.equal(result.session.phoneVerified, false);
  assert.equal(state.signInAnonymouslyCalls, 0);
  assert.equal(state.profiles.get(USER_A)?.role, 'customer');
  assert.equal(state.customers.get(USER_A)?.profile_id, USER_A);
});

test('Unit: non-customer rider/admin session is not overwritten or converted into a guest customer', async () => {
  const profiles = new Map<
    string,
    { id: string; role: 'customer' | 'rider' | 'admin'; account_status: 'active' }
  >([[RIDER_USER, { id: RIDER_USER, role: 'rider', account_status: 'active' }]]);

  const { client, state } = createMockCustomerClient({
    currentUser: { id: RIDER_USER, is_anonymous: false },
    profiles,
  });

  const result = await ensureAnonymousCustomerSessionWithClient(client, {
    displayName: 'Should Not Provision',
  });

  assert.equal(result.session, null);
  assert.equal(result.errorStatus, 409);
  assert.equal(result.errorCode, 'non_customer_session_active');
  assert.equal(state.signInAnonymouslyCalls, 0);
  assert.equal(state.customers.size, 0);
});

test('Unit: anonymous users cannot choose their own role or escalate to rider/admin', () => {
  assert.equal(customerSessionRequestSchema.safeParse({ role: 'admin' }).success, false);
  assert.equal(customerSessionRequestSchema.safeParse({ role: 'rider' }).success, false);
  assert.equal(customerSessionRequestSchema.safeParse({ phone_verified: true }).success, false);
  assert.equal(customerSessionRequestSchema.safeParse({ is_anonymous: false }).success, false);

  assert.equal(
    isVerifiedAnonymousUser({ id: USER_A, is_anonymous: true }),
    true
  );
  assert.equal(
    isVerifiedAnonymousUser({
      id: USER_A,
      is_anonymous: false,
      app_metadata: { is_anonymous: true },
    }),
    false
  );

  assert.equal(
    isActiveAdminActor({
      role: 'admin',
      accountStatus: 'active',
      userId: USER_A,
      isAnonymous: true,
    }),
    false
  );
  assert.equal(
    isApprovedRiderActor({
      role: 'rider',
      accountStatus: 'active',
      userId: USER_A,
      riderApprovalStatus: 'approved',
      isAnonymous: true,
    }),
    false
  );
});

test('Unit: Customer A cannot access Customer B data and forged customer_id payloads are rejected', () => {
  // Strict API payload rejects forged identity fields
  assert.equal(
    customerSessionRequestSchema.safeParse({ customer_id: CUSTOMER_B }).success,
    false
  );
  assert.equal(
    customerSessionRequestSchema.safeParse({ customerId: CUSTOMER_B }).success,
    false
  );
  assert.equal(
    customerSessionRequestSchema.safeParse({ user_id: USER_B }).success,
    false
  );
  assert.equal(
    customerSessionRequestSchema.safeParse({ profile_id: USER_B }).success,
    false
  );
  assert.equal(
    customerSessionRequestSchema.safeParse({
      displayName: 'Amina',
      contactPhone: '08030001111',
    }).success,
    true
  );

  // Ownership check isolates Customer A vs Customer B
  assert.equal(assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_A), true);
  assert.equal(assertCustomerOwnsResource(CUSTOMER_A, CUSTOMER_B), false);
  assert.equal(assertCustomerOwnsResource(null, CUSTOMER_A), false);

  const rideTarget = {
    id: REQUEST_A,
    customerId: CUSTOMER_A,
    matchedRiderId: null,
    notifiedRiderIds: [],
  };
  assert.equal(
    canAccessRideRequest(
      {
        role: 'customer',
        accountStatus: 'active',
        userId: USER_A,
        customerId: CUSTOMER_A,
        isAnonymous: true,
      },
      rideTarget
    ).allowed,
    true
  );
  assert.equal(
    canAccessRideRequest(
      {
        role: 'customer',
        accountStatus: 'active',
        userId: USER_B,
        customerId: CUSTOMER_B,
        isAnonymous: true,
      },
      rideTarget
    ).allowed,
    false
  );
});

test('Unit: rate-limit (429) and CAPTCHA errors are classified cleanly without leaking secrets', async () => {
  const rateLimit = classifyAnonymousAuthError({
    status: 429,
    code: 'over_request_rate_limit',
    message: 'Request rate limit reached',
  });
  assert.equal(rateLimit.status, 429);
  assert.equal(rateLimit.code, 'rate_limited');
  assert.doesNotMatch(rateLimit.message, /SUPABASE_|KEY|ENV/i);

  const captcha = classifyAnonymousAuthError({
    status: 400,
    code: 'captcha_failed',
    message: 'captcha verification process failed',
  });
  assert.equal(captcha.status, 400);
  assert.equal(captcha.code, 'captcha_required');

  const { client } = createMockCustomerClient({
    signInError: { status: 429, message: 'Too many requests' },
  });
  const result = await ensureAnonymousCustomerSessionWithClient(client);
  assert.equal(result.session, null);
  assert.equal(result.errorStatus, 429);
  assert.equal(result.errorCode, 'rate_limited');
});

test('Unit: anonymous Realtime subscriptions require authenticated Supabase identity and reject forged customer_id', async () => {
  // Reject mismatched/forged customer_id
  assert.throws(
    () =>
      buildCustomerRideRequestsRealtimeConfig(
        {
          authenticatedUserId: USER_A,
          verifiedCustomerId: CUSTOMER_A,
          isAnonymous: true,
        },
        CUSTOMER_B
      ),
    /Forged or mismatched customer_id/
  );

  const validReqConfig = buildCustomerRideRequestsRealtimeConfig(
    {
      authenticatedUserId: USER_A,
      verifiedCustomerId: CUSTOMER_A,
      isAnonymous: true,
    },
    CUSTOMER_A
  );
  assert.equal(validReqConfig.table, 'ride_requests');
  assert.equal(validReqConfig.filter, `customer_id=eq.${CUSTOMER_A}`);

  const validOfferConfig = buildCustomerOffersRealtimeConfig(
    {
      authenticatedUserId: USER_A,
      verifiedCustomerId: CUSTOMER_A,
      isAnonymous: true,
    },
    REQUEST_A
  );
  assert.equal(validOfferConfig.table, 'offers');
  assert.equal(validOfferConfig.filter, `ride_request_id=eq.${REQUEST_A}`);

  // Unauthenticated client must fail closed before opening any Realtime channel
  const unauthRealtimeClient = {
    auth: {
      async getUser() {
        return { data: { user: null }, error: null };
      },
    },
  } as unknown as SupabaseClient;

  await assert.rejects(
    () =>
      subscribeToCustomerRideRequests({
        verifiedCustomerId: CUSTOMER_A,
        onEvent: () => {},
        client: unauthRealtimeClient,
      }),
    /without an authenticated Supabase session/
  );

  await assert.rejects(
    () =>
      subscribeToCustomerOffers({
        verifiedCustomerId: CUSTOMER_A,
        rideRequestId: REQUEST_A,
        onEvent: () => {},
        client: unauthRealtimeClient,
      }),
    /without an authenticated Supabase session/
  );

  // Authenticated anonymous user opens RLS-enforced postgres_changes channel
  const capturedChannels: Array<{
    name: string;
    eventType: string;
    opts: Record<string, unknown>;
    subscribed: boolean;
  }> = [];

  const authRealtimeClient = {
    auth: {
      async getUser() {
        return {
          data: { user: { id: USER_A, is_anonymous: true } },
          error: null,
        };
      },
    },
    channel(name: string) {
      const record = {
        name,
        eventType: '',
        opts: {} as Record<string, unknown>,
        subscribed: false,
      };
      capturedChannels.push(record);
      return {
        on(eventType: string, opts: Record<string, unknown>) {
          record.eventType = eventType;
          record.opts = opts;
          return {
            subscribe() {
              record.subscribed = true;
              return record;
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  await subscribeToCustomerRideRequests({
    verifiedCustomerId: CUSTOMER_A,
    onEvent: () => {},
    client: authRealtimeClient,
  });
  await subscribeToCustomerOffers({
    verifiedCustomerId: CUSTOMER_A,
    rideRequestId: REQUEST_A,
    onEvent: () => {},
    client: authRealtimeClient,
  });

  assert.equal(capturedChannels.length, 2);
  assert.equal(capturedChannels[0].eventType, 'postgres_changes');
  assert.equal(capturedChannels[0].opts.table, 'ride_requests');
  assert.equal(capturedChannels[0].opts.filter, `customer_id=eq.${CUSTOMER_A}`);
  assert.equal(capturedChannels[0].subscribed, true);

  assert.equal(capturedChannels[1].eventType, 'postgres_changes');
  assert.equal(capturedChannels[1].opts.table, 'offers');
  assert.equal(capturedChannels[1].opts.filter, `ride_request_id=eq.${REQUEST_A}`);
  assert.equal(capturedChannels[1].subscribed, true);
});

test('Unit: CSRF origin verifier rejects cross-origin mutations even with X-Requested-With header', () => {
  const crossOriginReq = new Request('https://zogbem.example/api/customer/session', {
    method: 'POST',
    headers: {
      host: 'zogbem.example',
      origin: 'https://evil.example',
      'x-requested-with': 'ZOGBEM',
    },
  });
  assert.equal(verifyMutationOrigin(crossOriginReq), false);

  const sameOriginReq = new Request('https://zogbem.example/api/customer/session', {
    method: 'POST',
    headers: {
      host: 'zogbem.example',
      origin: 'https://zogbem.example',
    },
  });
  assert.equal(verifyMutationOrigin(sameOriginReq), true);

  const noOriginWithHeaderReq = new Request('https://zogbem.example/api/customer/session', {
    method: 'POST',
    headers: {
      host: 'zogbem.example',
      'x-requested-with': 'ZOGBEM',
    },
  });
  assert.equal(verifyMutationOrigin(noOriginWithHeaderReq), true);

  const noOriginNoHeaderReq = new Request('https://zogbem.example/api/customer/session', {
    method: 'POST',
    headers: { host: 'zogbem.example' },
  });
  assert.equal(verifyMutationOrigin(noOriginNoHeaderReq), false);
});
