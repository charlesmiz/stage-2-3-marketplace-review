/**
 * FOCUSED REGRESSION TESTS — Migration 0010 (public.ensure_customer_profile 42702 fix)
 *
 * Scope:
 *   1. Static SQL verification of 0010_fix_customer_profile_rpc_ambiguity.sql ensuring
 *      exact signature/return columns/SECURITY DEFINER/search_path/grants are preserved,
 *      all PL/pgSQL OUT-parameter collisions (role, profile_id, etc.) are eliminated via
 *      explicit table aliases, `#variable_conflict use_column`, and unambiguous
 *      `ON CONFLICT ON CONSTRAINT` targets.
 *   2. Focused unit behavioural tests modeling ensure_customer_profile() and exercising
 *      src/lib/auth/customer-session.ts for:
 *        - New anonymous customer with display name and phone
 *        - New anonymous customer with NULL inputs
 *        - Repeated idempotent calls (including phone_verified preservation & reset)
 *        - Rejection of non-customer and inactive/suspended accounts
 *
 * NOTE: These are local static and unit tests. Live PostgreSQL verification of migration
 * 0010 requires applying 0010 to the development Supabase project after review.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ensureAnonymousCustomerSessionWithClient,
  getVerifiedCustomerSessionWithClient,
  type AuthUserLike,
  type CustomerAuthSupabaseLike,
} from '../src/lib/auth/customer-session';

const ROOT = process.cwd();
const MIGRATION_0010_PATH = path.join(
  ROOT,
  'supabase',
  'migrations',
  '0010_fix_customer_profile_rpc_ambiguity.sql'
);

const USER_ANON_1 = '10101010-1010-4010-8010-101010101010';
const USER_ANON_2 = '20202020-2020-4020-8020-202020202020';
const USER_RIDER = '30303030-3030-4030-8030-303030303030';
const USER_ADMIN = '40404040-4040-4040-8040-404040404040';
const USER_NON_ANON_NEW = '50505050-5050-4050-8050-505050505050';
const USER_SUSPENDED_PROFILE = '60606060-6060-4060-8060-606060606060';
const USER_SUSPENDED_CUSTOMER = '70707070-7070-4070-8070-707070707070';

interface SimProfile {
  id: string;
  role: 'customer' | 'rider' | 'admin';
  account_status: 'active' | 'suspended' | 'disabled';
  full_name: string;
}

interface SimCustomer {
  id: string;
  profile_id: string;
  display_name: string | null;
  contact_phone: string | null;
  phone_verified: boolean;
  is_guest: boolean;
  status: 'active' | 'suspended' | 'disabled';
}

interface SimState {
  currentUser: AuthUserLike | null;
  profiles: Map<string, SimProfile>;
  customers: Map<string, SimCustomer>;
  nextAnonUid: string;
  nextCustomerSeq: number;
}

/**
 * Faithful unit simulation of public.ensure_customer_profile() as defined in migration 0010.
 */
function createEnsureCustomerProfileHarness(initial: Partial<SimState> = {}) {
  const state: SimState = {
    currentUser: null,
    profiles: new Map(),
    customers: new Map(),
    nextAnonUid: USER_ANON_1,
    nextCustomerSeq: 1,
    ...initial,
  };

  function invokeEnsureCustomerProfileRpc(args?: Record<string, unknown>) {
    const user = state.currentUser;
    if (!user) {
      return {
        data: null,
        error: { code: '42501', message: 'Authentication is required to initialize a customer session.' },
      };
    }

    const isAnonymous = user.is_anonymous === true;
    const rawName = typeof args?.p_display_name === 'string' ? args.p_display_name.trim() : '';
    const cleanName = rawName.length > 0 ? rawName : null;
    if (cleanName !== null && cleanName.length > 80) {
      return {
        data: null,
        error: { code: '22001', message: 'Display name exceeds maximum length of 80 characters.' },
      };
    }

    const rawPhone = typeof args?.p_contact_phone === 'string' ? args.p_contact_phone.trim() : '';
    const cleanPhone = rawPhone.length > 0 ? rawPhone : null;
    if (cleanPhone !== null && (cleanPhone.length < 7 || cleanPhone.length > 25)) {
      return {
        data: null,
        error: { code: '22023', message: 'Contact phone must be between 7 and 25 characters.' },
      };
    }

    let profile = state.profiles.get(user.id);
    if (profile) {
      if (profile.role !== 'customer') {
        return {
          data: null,
          error: { code: '42501', message: 'This account is not a customer account.' },
        };
      }
      if (profile.account_status !== 'active') {
        return {
          data: null,
          error: { code: '42501', message: 'Customer account is not active.' },
        };
      }
    } else {
      if (!isAnonymous) {
        return {
          data: null,
          error: {
            code: '42501',
            message: 'New customer profile provisioning requires an anonymous Supabase Auth session.',
          },
        };
      }
      profile = {
        id: user.id,
        role: 'customer',
        account_status: 'active',
        full_name: cleanName && cleanName.length >= 2 ? cleanName : 'Guest Customer',
      };
      state.profiles.set(user.id, profile);
    }

    const existingCustomer = state.customers.get(user.id);
    if (existingCustomer && existingCustomer.status !== 'active') {
      return {
        data: null,
        error: { code: '42501', message: 'Inactive customer accounts cannot be updated.' },
      };
    }

    if (cleanName !== null && cleanName.length >= 2) {
      profile.full_name = cleanName;
    }

    let customer = existingCustomer;
    if (!customer) {
      const seq = String(state.nextCustomerSeq++).padStart(12, '0');
      customer = {
        id: `cccccccc-0010-4010-8010-${seq}`,
        profile_id: user.id,
        display_name: cleanName,
        contact_phone: cleanPhone,
        phone_verified: false,
        is_guest: isAnonymous,
        status: 'active',
      };
      state.customers.set(user.id, customer);
    } else {
      const nextPhone = cleanPhone ?? customer.contact_phone;
      const phoneChanged = cleanPhone !== null && cleanPhone !== customer.contact_phone;
      customer.display_name = cleanName ?? customer.display_name;
      customer.contact_phone = nextPhone;
      customer.phone_verified = phoneChanged ? false : customer.phone_verified;
    }

    return {
      data: [
        {
          customer_id: customer.id,
          profile_id: customer.profile_id,
          role: profile.role,
          display_name: customer.display_name,
          contact_phone: customer.contact_phone,
          phone_verified: customer.phone_verified,
          is_guest: customer.is_guest,
          customer_status: customer.status,
        },
      ],
      error: null,
    };
  }

  const client: CustomerAuthSupabaseLike = {
    auth: {
      async getUser() {
        return { data: { user: state.currentUser }, error: null };
      },
      async signInAnonymously() {
        state.currentUser = { id: state.nextAnonUid, is_anonymous: true };
        return { data: { user: state.currentUser }, error: null };
      },
      async signOut() {
        state.currentUser = null;
        return { error: null };
      },
    },
    async rpc(fn, args) {
      if (fn !== 'ensure_customer_profile') {
        return { data: null, error: { code: '42883', message: 'Unknown RPC' } };
      }
      return invokeEnsureCustomerProfileRpc(args);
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

  return { client, state, invokeEnsureCustomerProfileRpc };
}

test('Static SQL (0010): preserves signature, security attributes, grants, and resolves all PL/pgSQL 42702 ambiguities', () => {
  const sql = fs.readFileSync(MIGRATION_0010_PATH, 'utf8');
  const sqlNoComments = sql.replace(/--.*$/gm, '');

  // Exact signature and return table columns preserved
  assert.match(
    sqlNoComments,
    /CREATE OR REPLACE FUNCTION public\.ensure_customer_profile\(\s*p_display_name TEXT DEFAULT NULL,\s*p_contact_phone TEXT DEFAULT NULL\s*\)/
  );
  assert.match(
    sqlNoComments,
    /RETURNS TABLE \(\s*customer_id UUID,\s*profile_id UUID,\s*role public\.app_role,\s*display_name TEXT,\s*contact_phone TEXT,\s*phone_verified BOOLEAN,\s*is_guest BOOLEAN,\s*customer_status public\.account_status\s*\)/
  );

  // Security attributes and grants preserved
  assert.match(sqlNoComments, /LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = ''/);
  assert.match(
    sqlNoComments,
    /REVOKE ALL ON FUNCTION public\.ensure_customer_profile\(TEXT, TEXT\) FROM PUBLIC, anon;/
  );
  assert.match(
    sqlNoComments,
    /GRANT EXECUTE ON FUNCTION public\.ensure_customer_profile\(TEXT, TEXT\) TO authenticated;/
  );

  // Never uses CASCADE
  assert.doesNotMatch(sqlNoComments, /\bCASCADE\b/i);

  // Explicit PL/pgSQL conflict directive and unambiguous constraint-based ON CONFLICT targets
  assert.match(sqlNoComments, /#variable_conflict use_column/);
  assert.match(sqlNoComments, /ON CONFLICT ON CONSTRAINT profiles_pkey DO NOTHING/);
  assert.match(sqlNoComments, /ON CONFLICT ON CONSTRAINT customers_profile_id_key DO UPDATE/);
  assert.doesNotMatch(sqlNoComments, /ON CONFLICT\s*\(\s*profile_id\s*\)/i);
  assert.doesNotMatch(sqlNoComments, /ON CONFLICT\s*\(\s*id\s*\)/i);

  // UPDATE public.profiles uses explicit table alias `p` and qualifies p.id, p.role, p.account_status
  assert.match(
    sqlNoComments,
    /UPDATE public\.profiles AS p\s+SET full_name = v_clean_name,\s+updated_at = pg_catalog\.now\(\)\s+WHERE p\.id = v_uid\s+AND p\.role = 'customer'::public\.app_role\s+AND p\.account_status = 'active'::public\.account_status;/
  );

  // Customers UPSERT uses explicit table alias `c` on all right-hand and WHERE column references
  assert.match(sqlNoComments, /INSERT INTO public\.customers AS c \(/);
  assert.match(sqlNoComments, /COALESCE\(EXCLUDED\.display_name, c\.display_name\)/);
  assert.match(sqlNoComments, /COALESCE\(EXCLUDED\.contact_phone, c\.contact_phone\)/);
  assert.match(sqlNoComments, /EXCLUDED\.contact_phone IS DISTINCT FROM c\.contact_phone/);
  assert.match(sqlNoComments, /ELSE c\.phone_verified/);
  assert.match(sqlNoComments, /WHERE c\.status = 'active'::public\.account_status;/);

  // Preserves anonymous restriction and suspended-account checks
  assert.match(sqlNoComments, /IF NOT v_is_anonymous THEN/);
  assert.match(sqlNoComments, /v_existing_role IS DISTINCT FROM 'customer'::public\.app_role/);
  assert.match(sqlNoComments, /v_existing_status IS DISTINCT FROM 'active'::public\.account_status/);
  assert.match(sqlNoComments, /v_existing_customer_status IS DISTINCT FROM 'active'::public\.account_status/);
});

test('Unit (0010): new anonymous customer with display name and phone provisions cleanly', async () => {
  const { client, state } = createEnsureCustomerProfileHarness({ nextAnonUid: USER_ANON_1 });

  const res = await ensureAnonymousCustomerSessionWithClient(client, {
    displayName: 'Zainab Bello',
    contactPhone: '+2348031112222',
  });

  assert.equal(res.dbConfigured, true);
  assert.equal(res.reused, false);
  assert.ok(res.session);
  assert.equal(res.session.userId, USER_ANON_1);
  assert.equal(res.session.role, 'customer');
  assert.equal(res.session.isAnonymous, true);
  assert.equal(res.session.displayName, 'Zainab Bello');
  assert.equal(res.session.contactPhone, '+2348031112222');
  assert.equal(res.session.phoneVerified, false);
  assert.equal(res.session.customerStatus, 'active');

  assert.equal(state.profiles.get(USER_ANON_1)?.full_name, 'Zainab Bello');
  assert.equal(state.profiles.get(USER_ANON_1)?.role, 'customer');
  assert.equal(state.customers.get(USER_ANON_1)?.phone_verified, false);
});

test('Unit (0010): new anonymous customer with NULL inputs defaults profile name and preserves NULL optional fields', async () => {
  const { client, state } = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_ANON_2, is_anonymous: true },
  });

  const res = await getVerifiedCustomerSessionWithClient(client);

  assert.equal(res.dbConfigured, true);
  assert.ok(res.session);
  assert.equal(res.session.userId, USER_ANON_2);
  assert.equal(res.session.role, 'customer');
  assert.equal(res.session.displayName, null);
  assert.equal(res.session.contactPhone, null);
  assert.equal(res.session.phoneVerified, false);
  assert.equal(res.session.customerStatus, 'active');

  assert.equal(state.profiles.get(USER_ANON_2)?.full_name, 'Guest Customer');
  assert.equal(state.customers.size, 1);
});

test('Unit (0010): repeated calls for the same customer are idempotent and preserve/reset phone_verified accurately', async () => {
  const { client, state, invokeEnsureCustomerProfileRpc } = createEnsureCustomerProfileHarness({
    nextAnonUid: USER_ANON_1,
  });

  // 1st call: provisions with name + phone
  const first = await ensureAnonymousCustomerSessionWithClient(client, {
    displayName: 'Tunde',
    contactPhone: '+2348030001111',
  });
  assert.ok(first.session);
  const originalCustomerId = first.session.customerId;

  // Simulate out-of-band server-side phone verification
  const stored = state.customers.get(USER_ANON_1);
  assert.ok(stored);
  stored.phone_verified = true;

  // 2nd call: NULL inputs reuse exact customer row and preserve display_name, contact_phone, and phone_verified=true
  const second = invokeEnsureCustomerProfileRpc({
    p_display_name: null,
    p_contact_phone: null,
  });
  assert.equal(second.error, null);
  assert.equal(second.data?.[0]?.customer_id, originalCustomerId);
  assert.equal(second.data?.[0]?.display_name, 'Tunde');
  assert.equal(second.data?.[0]?.contact_phone, '+2348030001111');
  assert.equal(second.data?.[0]?.phone_verified, true);

  // 3rd call: same phone + updated display name preserves phone_verified=true
  const third = invokeEnsureCustomerProfileRpc({
    p_display_name: 'Tunde Ade',
    p_contact_phone: '+2348030001111',
  });
  assert.equal(third.error, null);
  assert.equal(third.data?.[0]?.customer_id, originalCustomerId);
  assert.equal(third.data?.[0]?.display_name, 'Tunde Ade');
  assert.equal(third.data?.[0]?.phone_verified, true);
  assert.equal(state.profiles.get(USER_ANON_1)?.full_name, 'Tunde Ade');

  // 4th call: changed contact phone resets phone_verified=false without creating duplicate rows
  const fourth = invokeEnsureCustomerProfileRpc({
    p_display_name: null,
    p_contact_phone: '+2348099998888',
  });
  assert.equal(fourth.error, null);
  assert.equal(fourth.data?.[0]?.customer_id, originalCustomerId);
  assert.equal(fourth.data?.[0]?.display_name, 'Tunde Ade');
  assert.equal(fourth.data?.[0]?.contact_phone, '+2348099998888');
  assert.equal(fourth.data?.[0]?.phone_verified, false);
  assert.equal(state.profiles.size, 1);
  assert.equal(state.customers.size, 1);
});

test('Unit (0010): rejects non-customer roles, non-anonymous new accounts, and inactive/suspended accounts', async () => {
  // Rider account rejected
  const riderHarness = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_RIDER, is_anonymous: false },
    profiles: new Map([
      [USER_RIDER, { id: USER_RIDER, role: 'rider', account_status: 'active', full_name: 'Rider One' }],
    ]),
  });
  assert.equal(riderHarness.invokeEnsureCustomerProfileRpc({ p_display_name: 'Spoof' }).error?.code, '42501');
  const riderSession = await ensureAnonymousCustomerSessionWithClient(riderHarness.client, {
    displayName: 'Spoof',
  });
  assert.equal(riderSession.session, null);
  assert.equal(riderSession.errorStatus, 409);

  // Admin account rejected
  const adminHarness = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_ADMIN, is_anonymous: false },
    profiles: new Map([
      [USER_ADMIN, { id: USER_ADMIN, role: 'admin', account_status: 'active', full_name: 'Admin One' }],
    ]),
  });
  assert.equal(adminHarness.invokeEnsureCustomerProfileRpc({ p_display_name: null }).error?.code, '42501');

  // Non-anonymous new account without profile rejected
  const nonAnonHarness = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_NON_ANON_NEW, is_anonymous: false },
  });
  assert.equal(nonAnonHarness.invokeEnsureCustomerProfileRpc({ p_display_name: 'New' }).error?.code, '42501');

  // Suspended profile rejected
  const suspendedProfileHarness = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_SUSPENDED_PROFILE, is_anonymous: true },
    profiles: new Map([
      [
        USER_SUSPENDED_PROFILE,
        { id: USER_SUSPENDED_PROFILE, role: 'customer', account_status: 'suspended', full_name: 'Suspended' },
      ],
    ]),
  });
  assert.equal(
    suspendedProfileHarness.invokeEnsureCustomerProfileRpc({ p_display_name: 'Retry' }).error?.code,
    '42501'
  );
  const suspProfSession = await ensureAnonymousCustomerSessionWithClient(suspendedProfileHarness.client, {
    displayName: 'Retry',
  });
  assert.equal(suspProfSession.session, null);
  assert.equal(suspProfSession.errorStatus, 403);

  // Active profile with suspended customer row rejected (does not mutate customer row)
  const suspendedCustomerHarness = createEnsureCustomerProfileHarness({
    currentUser: { id: USER_SUSPENDED_CUSTOMER, is_anonymous: true },
    profiles: new Map([
      [
        USER_SUSPENDED_CUSTOMER,
        { id: USER_SUSPENDED_CUSTOMER, role: 'customer', account_status: 'active', full_name: 'Customer' },
      ],
    ]),
    customers: new Map([
      [
        USER_SUSPENDED_CUSTOMER,
        {
          id: 'cccccccc-0010-4010-8010-999999999999',
          profile_id: USER_SUSPENDED_CUSTOMER,
          display_name: 'Original Name',
          contact_phone: '+2348030001111',
          phone_verified: true,
          is_guest: true,
          status: 'suspended',
        },
      ],
    ]),
  });
  const suspCustRpc = suspendedCustomerHarness.invokeEnsureCustomerProfileRpc({
    p_display_name: 'Hijack Name',
    p_contact_phone: '+2348090000000',
  });
  assert.equal(suspCustRpc.error?.code, '42501');
  assert.equal(
    suspendedCustomerHarness.state.customers.get(USER_SUSPENDED_CUSTOMER)?.display_name,
    'Original Name'
  );
  assert.equal(
    suspendedCustomerHarness.state.customers.get(USER_SUSPENDED_CUSTOMER)?.phone_verified,
    true
  );
});
