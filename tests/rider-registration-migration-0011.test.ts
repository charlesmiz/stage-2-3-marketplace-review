/**
 * MIGRATION 0011 OPEN RIDER REGISTRATION & VERIFICATION REGRESSION TESTS
 *
 * Uses mocked Supabase clients and static source verification only.
 * Never mutates live Supabase data or creates real accounts.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  deriveRiderPortalAccessState,
  getActivePilotAreasWithClient,
  normalizeNigerianPhoneToE164,
  submitRiderApplicationWithClient,
  syncRiderContactVerificationWithClient,
  type PilotZonesReadSupabaseLike,
  type RiderRpcSupabaseLike,
} from '../src/lib/rider/application';
import { PROTECTED_RIDER_FIELDS } from '../src/lib/marketplace/security-guards';

const ROOT = process.cwd();

function readProjectFile(relativePath: string): string {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

function createMockRiderRpcClient(options: {
  user: {
    id: string;
    email?: string | null;
    is_anonymous?: boolean;
    email_confirmed_at?: string | null;
  } | null;
  userError?: { message: string } | null;
  rpcHandler?: (
    fn: string,
    args?: Record<string, unknown>
  ) => Promise<{
    data: unknown;
    error: { message?: string; code?: string; details?: string } | null;
  }>;
}): {
  client: RiderRpcSupabaseLike;
  rpcCalls: Array<{ fn: string; args?: Record<string, unknown> }>;
} {
  const rpcCalls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
  const client: RiderRpcSupabaseLike = {
    auth: {
      async getUser() {
        return {
          data: { user: options.user },
          error: options.userError ?? null,
        };
      },
    },
    async rpc(fn: string, args?: Record<string, unknown>) {
      rpcCalls.push({ fn, args });
      if (options.rpcHandler) {
        return options.rpcHandler(fn, args);
      }
      return { data: null, error: null };
    },
  };
  return { client, rpcCalls };
}

function createMockZonesClient(
  rows: Array<{ pilot_area_code?: unknown }> | null,
  error: { message?: string } | null = null
): PilotZonesReadSupabaseLike {
  return {
    from(table: string) {
      assert.equal(table, 'zones');
      return {
        select(columns: string) {
          assert.equal(columns, 'pilot_area_code');
          return {
            async eq(column: string, value: boolean) {
              assert.equal(column, 'is_active');
              assert.equal(value, true);
              return { data: rows, error };
            },
          };
        },
      };
    },
  };
}

const VALID_PAYLOAD = {
  fullName: 'Tunde Adebayo',
  phone: '0803 123 4567',
  plateNumber: 'KW-412-AA',
  bikeModel: 'Bajaj Boxer 125',
  bikeColor: 'Red',
  pilotAreaCode: 'ilorin-central',
};

// 1. Nigerian phone normalization & rejection of malformed numbers
test('Migration 0011: Nigerian phone normalization produces strict E.164 and rejects malformed numbers', () => {
  assert.equal(normalizeNigerianPhoneToE164('08031234567'), '+2348031234567');
  assert.equal(normalizeNigerianPhoneToE164('2348031234567'), '+2348031234567');
  assert.equal(normalizeNigerianPhoneToE164('002348031234567'), '+2348031234567');
  assert.equal(normalizeNigerianPhoneToE164('+2348031234567'), '+2348031234567');
  assert.equal(normalizeNigerianPhoneToE164('+234 (803) 123-4567'), '+2348031234567');
  assert.equal(normalizeNigerianPhoneToE164('0915 000 1122'), '+2349150001122');

  // Invalid Nigerian and malformed phone numbers must be rejected
  assert.equal(normalizeNigerianPhoneToE164('+23408031234567'), null);
  assert.equal(normalizeNigerianPhoneToE164('0803123456'), null);
  assert.equal(normalizeNigerianPhoneToE164('080312345678'), null);
  assert.equal(normalizeNigerianPhoneToE164('+447911123456'), null);
  assert.equal(normalizeNigerianPhoneToE164('0803-ABC-4567'), null);
  assert.equal(normalizeNigerianPhoneToE164(''), null);
  assert.equal(normalizeNigerianPhoneToE164('06031234567'), null);
});

// 2. Unauthenticated applicant rejection
test('Migration 0011: unauthenticated applicant is rejected with 401 before calling RPC', async () => {
  const { client, rpcCalls } = createMockRiderRpcClient({ user: null });
  const result = await submitRiderApplicationWithClient(client, VALID_PAYLOAD);

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 401);
    assert.equal(result.code, 'authentication_required');
  }
  assert.equal(rpcCalls.length, 0);
});

// 3. Anonymous user rejection
test('Migration 0011: anonymous guest session is rejected with 403 before calling RPC', async () => {
  const { client, rpcCalls } = createMockRiderRpcClient({
    user: { id: 'anon-1', is_anonymous: true },
  });
  const result = await submitRiderApplicationWithClient(client, VALID_PAYLOAD);

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 403);
    assert.equal(result.code, 'anonymous_not_allowed');
  }
  assert.equal(rpcCalls.length, 0);
});

// 4 & 5. Valid verified applicant submission + exact RPC name and 6 argument names
test('Migration 0011: valid verified applicant calls submit_rider_application with exact 6 RPC arguments and returns 201', async () => {
  const expectedRow = {
    profile_id: 'rider-user-1',
    approval_status: 'pending_approval',
    verification_status: 'pending_review',
    contact_verification_channel: 'email',
    contact_verified_at: '2026-04-01T10:00:00Z',
    pilot_area_code: 'ilorin-central',
    registration_source: 'public_self_registration',
    application_submitted_at: '2026-04-01T10:00:05Z',
  };

  const { client, rpcCalls } = createMockRiderRpcClient({
    user: {
      id: 'rider-user-1',
      email: 'tunde@example.com',
      is_anonymous: false,
      email_confirmed_at: '2026-04-01T10:00:00Z',
    },
    async rpcHandler() {
      return { data: [expectedRow], error: null };
    },
  });

  const result = await submitRiderApplicationWithClient(client, VALID_PAYLOAD);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.status, 201);
    assert.deepEqual(result.application, expectedRow);
  }

  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'submit_rider_application');
  assert.deepEqual(Object.keys(rpcCalls[0].args ?? {}).sort(), [
    'p_bike_color',
    'p_bike_model',
    'p_full_name',
    'p_phone',
    'p_pilot_area_code',
    'p_plate_number',
  ]);
  assert.deepEqual(rpcCalls[0].args, {
    p_full_name: 'Tunde Adebayo',
    p_phone: '+2348031234567',
    p_plate_number: 'KW-412-AA',
    p_bike_model: 'Bajaj Boxer 125',
    p_bike_color: 'Red',
    p_pilot_area_code: 'ilorin-central',
  });
});

// Client-supplied role/approval/verification fields are strictly rejected
test('Migration 0011: strict schema rejects client-supplied role, approval, or verification fields', async () => {
  const { client, rpcCalls } = createMockRiderRpcClient({
    user: { id: 'rider-user-1', is_anonymous: false },
  });

  const result = await submitRiderApplicationWithClient(client, {
    ...VALID_PAYLOAD,
    role: 'rider',
    approval_status: 'approved',
  });

  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 400);
    assert.equal(result.code, 'unrecognized_fields');
  }
  assert.equal(rpcCalls.length, 0);
});

// 6. Zero service_role usage in open rider registration & related routes
test('Migration 0011: zero service_role or admin client usage in rider registration, contact sync, pilot areas, and callback', () => {
  const files = [
    'src/app/api/auth/rider-register/route.ts',
    'src/app/api/rider/contact-sync/route.ts',
    'src/app/api/pilot-areas/route.ts',
    'src/app/auth/callback/route.ts',
    'src/lib/rider/application.ts',
  ];

  for (const relPath of files) {
    const content = readProjectFile(relPath);
    assert.doesNotMatch(
      content,
      /createSupabaseAdminClient|SUPABASE_SERVICE_ROLE_KEY|supabase\/admin|auth\.admin\./,
      `Forbidden service_role/admin usage detected in ${relPath}`
    );
  }
});

// 7. Zero direct profiles or riders insert/update in rider registration code
test('Migration 0011: zero direct inserts or updates into profiles or riders in rider registration handler', () => {
  const files = [
    'src/app/api/auth/rider-register/route.ts',
    'src/app/api/rider/contact-sync/route.ts',
    'src/app/auth/callback/route.ts',
    'src/lib/rider/application.ts',
  ];

  for (const relPath of files) {
    const content = readProjectFile(relPath);
    assert.doesNotMatch(
      content,
      /\.from\(\s*['"](?:profiles|riders)['"]\s*\)\s*\.\s*(?:insert|upsert|update)/,
      `Forbidden direct write to profiles/riders detected in ${relPath}`
    );
  }
});

// 8. Existing customer/admin account conversion rejection
test('Migration 0011: existing customer or admin accounts are blocked from rider conversion (RPC error & portal state)', async () => {
  const { client } = createMockRiderRpcClient({
    user: { id: 'cust-1', is_anonymous: false },
    async rpcHandler() {
      return {
        data: null,
        error: { message: 'Existing non-rider accounts cannot apply as riders' },
      };
    },
  });

  const result = await submitRiderApplicationWithClient(client, VALID_PAYLOAD);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.status, 403);
    assert.equal(result.code, 'incompatible_role');
  }

  assert.equal(
    deriveRiderPortalAccessState({
      isAuthenticated: true,
      isAnonymous: false,
      role: 'customer',
      accountStatus: 'active',
      approvalStatus: null,
    }),
    'incompatible_role'
  );
  assert.equal(
    deriveRiderPortalAccessState({
      isAuthenticated: true,
      isAnonymous: false,
      role: 'admin',
      accountStatus: 'active',
      approvalStatus: null,
    }),
    'incompatible_role'
  );
});

// 9. Zero active zones prevents signup cleanly
test('Migration 0011: zero active zones reports unavailable status and disables signup in RiderAuthScreens', async () => {
  const zonesClient = createMockZonesClient([]);
  const availability = await getActivePilotAreasWithClient(zonesClient);

  assert.deepEqual(availability, {
    activePilotAreas: [],
    status: 'unavailable',
    autoSelectedCode: null,
  });

  const riderAuthSource = readProjectFile('src/components/rider/RiderAuthScreens.tsx');
  assert.match(riderAuthSource, /registrationBlockedByPilotArea/);
  assert.doesNotMatch(riderAuthSource, /BATCH15C_TEST/);
  assert.doesNotMatch(riderAuthSource, /ilorin-pilot-1/);
});

// 10. Multiple active areas require explicit selection (and single area auto-selects)
test('Migration 0011: pilot area lookup distinguishes single auto-selection vs multiple explicit selection', async () => {
  const singleResult = await getActivePilotAreasWithClient(
    createMockZonesClient([
      { pilot_area_code: 'ilorin-central' },
      { pilot_area_code: 'ilorin-central' },
    ])
  );
  assert.deepEqual(singleResult, {
    activePilotAreas: ['ilorin-central'],
    status: 'single',
    autoSelectedCode: 'ilorin-central',
  });

  const multiResult = await getActivePilotAreasWithClient(
    createMockZonesClient([
      { pilot_area_code: 'ilorin-south' },
      { pilot_area_code: 'ilorin-central' },
    ])
  );
  assert.deepEqual(multiResult, {
    activePilotAreas: ['ilorin-central', 'ilorin-south'],
    status: 'multiple',
    autoSelectedCode: null,
  });
});

// 11. Failed RPC never returns a success response
test('Migration 0011: failed or empty submit_rider_application RPC never returns ok=true', async () => {
  const errorCases = [
    {
      dbError: { message: 'Verified email, phone, or Google contact ownership is required before submitting a rider application' },
      expectedStatus: 403,
      expectedCode: 'contact_unverified',
    },
    {
      dbError: { message: 'No active pilot operating area is currently configured' },
      expectedStatus: 503,
      expectedCode: 'no_active_pilot_area',
    },
    {
      dbError: { message: 'Application details cannot be modified after verification checks have begun' },
      expectedStatus: 409,
      expectedCode: 'application_locked',
    },
    {
      dbError: { message: 'duplicate key value violates unique constraint "riders_plate_number_key"', code: '23505' },
      expectedStatus: 409,
      expectedCode: 'duplicate_contact_or_plate',
    },
    {
      dbError: { message: 'unexpected internal db failure' },
      expectedStatus: 500,
      expectedCode: 'database_error',
    },
  ];

  for (const tc of errorCases) {
    const { client } = createMockRiderRpcClient({
      user: { id: 'rider-1', is_anonymous: false },
      async rpcHandler() {
        return { data: null, error: tc.dbError };
      },
    });
    const res = await submitRiderApplicationWithClient(client, VALID_PAYLOAD);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.status, tc.expectedStatus);
      assert.equal(res.code, tc.expectedCode);
    }
  }

  // Empty RPC response without error must also fail closed
  const { client: emptyClient } = createMockRiderRpcClient({
    user: { id: 'rider-1', is_anonymous: false },
    async rpcHandler() {
      return { data: [], error: null };
    },
  });
  const emptyRes = await submitRiderApplicationWithClient(emptyClient, VALID_PAYLOAD);
  assert.equal(emptyRes.ok, false);
  if (!emptyRes.ok) {
    assert.equal(emptyRes.status, 500);
    assert.equal(emptyRes.code, 'invalid_rpc_response');
  }
});

// 12. Existing approved rider access remains intact
test('Migration 0011: existing approved rider retains approved_rider operational access state', () => {
  assert.equal(
    deriveRiderPortalAccessState({
      isAuthenticated: true,
      isAnonymous: false,
      role: 'rider',
      accountStatus: 'active',
      approvalStatus: 'approved',
    }),
    'approved_rider'
  );

  // Pending, rejected, and suspended riders remain locked in rider_pending_review
  for (const status of ['pending_approval', 'rejected', 'suspended'] as const) {
    assert.equal(
      deriveRiderPortalAccessState({
        isAuthenticated: true,
        isAnonymous: false,
        role: 'rider',
        accountStatus: 'active',
        approvalStatus: status,
      }),
      'rider_pending_review'
    );
  }
});

// 13. Profile-less authenticated non-anonymous applicant reaches application completion state
test('Migration 0011: authenticated non-anonymous user without a profile enters applicant_needs_completion state', () => {
  assert.equal(
    deriveRiderPortalAccessState({
      isAuthenticated: true,
      isAnonymous: false,
      role: null,
      accountStatus: null,
      approvalStatus: null,
    }),
    'applicant_needs_completion'
  );

  // Anonymous user without a profile must NOT enter applicant_needs_completion
  assert.equal(
    deriveRiderPortalAccessState({
      isAuthenticated: true,
      isAnonymous: true,
      role: null,
      accountStatus: null,
      approvalStatus: null,
    }),
    'incompatible_role'
  );

  // Login route preserves the rider-portal scoped exception for profile-less non-anonymous accounts
  const loginRoute = readProjectFile('src/app/api/auth/login/route.ts');
  assert.match(loginRoute, /needsApplicationCompletion:\s*true/);
  assert.match(loginRoute, /body\.portal === 'rider' && !Boolean\(authData\.user\.is_anonymous\)/);
});

// 14. Verification status, contact sync, and Migration 0011 protected rider fields are aligned
test('Migration 0011: contact verification sync RPC and protected rider fields match Migration 0011 schema', async () => {
  const { client: okClient, rpcCalls } = createMockRiderRpcClient({
    user: { id: 'rider-1', is_anonymous: false },
    async rpcHandler() {
      return {
        data: [
          {
            profile_id: 'rider-1',
            contact_verification_channel: 'google',
            email_verified_at: '2026-04-01T10:00:00Z',
            phone_verified_at: null,
            contact_verified_at: '2026-04-01T10:00:00Z',
            updated: true,
          },
        ],
        error: null,
      };
    },
  });

  const syncOk = await syncRiderContactVerificationWithClient(okClient);
  assert.equal(syncOk.ok, true);
  if (syncOk.ok) {
    assert.equal(syncOk.status, 200);
    assert.equal(syncOk.contact.contact_verification_channel, 'google');
    assert.equal(syncOk.contact.updated, true);
  }
  assert.equal(rpcCalls[0]?.fn, 'sync_rider_contact_verification');

  // Verified-contact-lost error maps cleanly to 409 without mutating state
  const { client: lostClient } = createMockRiderRpcClient({
    user: { id: 'rider-1', is_anonymous: false },
    async rpcHandler() {
      return {
        data: null,
        error: { message: 'Current Auth account has no verified contact channel' },
      };
    },
  });

  const syncLost = await syncRiderContactVerificationWithClient(lostClient);
  assert.equal(syncLost.ok, false);
  if (!syncLost.ok) {
    assert.equal(syncLost.status, 409);
    assert.equal(syncLost.code, 'verified_contact_lost');
  }

  // Protected rider fields include all Migration 0011 protected columns and exclude availability columns
  for (const field of [
    'plate_number',
    'bike_model',
    'bike_color',
    'registration_source',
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
  ]) {
    assert.ok(
      (PROTECTED_RIDER_FIELDS as readonly string[]).includes(field),
      `Expected PROTECTED_RIDER_FIELDS to include ${field}`
    );
  }
  for (const allowedField of ['is_online', 'last_seen_at', 'updated_at']) {
    assert.ok(
      !(PROTECTED_RIDER_FIELDS as readonly string[]).includes(allowedField),
      `PROTECTED_RIDER_FIELDS must not block rider-mutable field ${allowedField}`
    );
  }
});
