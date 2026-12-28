import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { createSupabaseServerClient } from '@/lib/supabase/server';
import type { AccountStatus, AppRole } from '@/types/database';

// Strict schema: rejects any client-forged customer_id, user_id, role, or phone_verified keys
export const customerSessionRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(80).optional(),
    contactPhone: z.string().trim().min(7).max(25).optional(),
    captchaToken: z.string().trim().min(1).max(4096).optional(),
  })
  .strict();

export interface VerifiedCustomerSession {
  userId: string;
  customerId: string;
  role: 'customer';
  isAnonymous: boolean;
  displayName: string | null;
  contactPhone: string | null;
  phoneVerified: boolean;
  customerStatus: AccountStatus;
}

export interface CustomerSessionResult {
  dbConfigured: boolean;
  session: VerifiedCustomerSession | null;
  reused?: boolean;
  errorStatus?: number;
  errorCode?: string;
  errorMessage?: string;
}

export interface EnsureCustomerSessionParams {
  displayName?: string;
  contactPhone?: string;
  captchaToken?: string;
}

export interface AuthUserLike {
  id: string;
  is_anonymous?: boolean;
  app_metadata?: Record<string, unknown>;
}

interface EnsureCustomerProfileRow {
  customer_id: string;
  profile_id: string;
  role: AppRole;
  display_name: string | null;
  contact_phone: string | null;
  phone_verified: boolean;
  is_guest: boolean;
  customer_status: AccountStatus;
}

/**
 * Minimal client interface required for customer session operations.
 * Matches ordinary RLS-protected Supabase clients (NEVER service_role).
 */
export interface CustomerAuthSupabaseLike {
  auth: {
    getUser: () => Promise<{
      data: { user: AuthUserLike | null };
      error: { message?: string; status?: number; code?: string } | null;
    }>;
    signInAnonymously: (credentials?: {
      options?: { captchaToken?: string };
    }) => Promise<{
      data: { user: AuthUserLike | null };
      error: { message?: string; status?: number; code?: string } | null;
    }>;
    signOut: () => Promise<{ error: { message?: string } | null }>;
  };
  rpc: (
    fn: string,
    args?: Record<string, unknown>
  ) => Promise<{
    data: unknown;
    error: { message?: string; code?: string } | null;
  }>;
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        maybeSingle: <T = Record<string, unknown>>() => Promise<{
          data: T | null;
          error: { message?: string } | null;
        }>;
      };
    };
  };
}

/**
 * Constant-time customer resource ownership verification.
 */
export function assertCustomerOwnsResource(
  authenticatedCustomerId: string | null | undefined,
  resourceCustomerId: string | null | undefined
): boolean {
  if (!authenticatedCustomerId || !resourceCustomerId) {
    return false;
  }
  const a = Buffer.from(authenticatedCustomerId, 'utf8');
  const b = Buffer.from(resourceCustomerId, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Reads the verified Supabase Auth `is_anonymous` claim from the server-verified user object.
 * Never trusts user_metadata or client-supplied JSON claims.
 */
export function isVerifiedAnonymousUser(user: AuthUserLike | null | undefined): boolean {
  return Boolean(user && user.is_anonymous === true);
}

/**
 * Classifies Supabase Auth anonymous sign-in errors (rate limits, CAPTCHA, disabled provider)
 * into clean user-facing HTTP responses without exposing internal configuration details.
 */
export function classifyAnonymousAuthError(error: {
  message?: string;
  status?: number;
  code?: string;
}): { status: number; code: string; message: string } {
  const rawMessage = (error.message ?? '').toLowerCase();
  const rawCode = (error.code ?? '').toLowerCase();

  if (
    error.status === 429 ||
    rawCode.includes('rate_limit') ||
    rawMessage.includes('rate limit') ||
    rawMessage.includes('too many requests')
  ) {
    return {
      status: 429,
      code: 'rate_limited',
      message:
        'Too many guest session attempts from this network. Please wait a moment and try again.',
    };
  }

  if (rawCode.includes('captcha') || rawMessage.includes('captcha')) {
    return {
      status: 400,
      code: 'captcha_required',
      message:
        'Bot protection verification is required before starting a guest session. Please complete the verification challenge and retry.',
    };
  }

  if (
    rawCode.includes('anonymous_provider_disabled') ||
    rawMessage.includes('anonymous sign-ins are disabled')
  ) {
    return {
      status: 503,
      code: 'anonymous_auth_disabled',
      message:
        'Guest sign-in is not currently enabled on the authentication service.',
    };
  }

  return {
    status: 500,
    code: 'anonymous_auth_failed',
    message: 'Unable to initialize guest session right now. Please try again.',
  };
}

function mapProvisionedRow(
  row: EnsureCustomerProfileRow,
  user: AuthUserLike
): VerifiedCustomerSession | null {
  if (row.role !== 'customer' || row.customer_status !== 'active') {
    return null;
  }
  return {
    userId: user.id,
    customerId: row.customer_id,
    role: 'customer',
    isAnonymous: isVerifiedAnonymousUser(user),
    displayName: row.display_name,
    contactPhone: row.contact_phone,
    phoneVerified: Boolean(row.phone_verified),
    customerStatus: row.customer_status,
  };
}

/**
 * Verifies an existing customer session using the caller's ordinary RLS-protected Supabase client.
 * Never creates a new anonymous user and never uses service_role.
 */
export async function getVerifiedCustomerSessionWithClient(
  supabase: CustomerAuthSupabaseLike
): Promise<CustomerSessionResult> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return { dbConfigured: true, session: null };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, role, account_status')
    .eq('id', user.id)
    .maybeSingle<{ id: string; role: AppRole; account_status: AccountStatus }>();

  // If the user is a rider or admin, do not treat them as a guest customer session
  if (profile && profile.role !== 'customer') {
    return { dbConfigured: true, session: null };
  }

  if (profile && profile.account_status !== 'active') {
    return { dbConfigured: true, session: null };
  }

  // If an authenticated anonymous user exists without a provisioned profile/customer yet,
  // provision idempotently via RLS-authorized RPC (never service_role).
  if (!profile) {
    if (!isVerifiedAnonymousUser(user)) {
      return { dbConfigured: true, session: null };
    }
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'ensure_customer_profile',
      {
        p_display_name: null,
        p_contact_phone: null,
      }
    );
    if (rpcError || !Array.isArray(rpcData) || rpcData.length === 0) {
      return { dbConfigured: true, session: null };
    }
    const mapped = mapProvisionedRow(rpcData[0] as EnsureCustomerProfileRow, user);
    return { dbConfigured: true, session: mapped, reused: true };
  }

  const { data: customer } = await supabase
    .from('customers')
    .select('id, profile_id, display_name, contact_phone, phone_verified, is_guest, status')
    .eq('profile_id', user.id)
    .maybeSingle<{
      id: string;
      profile_id: string;
      display_name: string | null;
      contact_phone: string | null;
      phone_verified: boolean;
      is_guest: boolean;
      status: AccountStatus;
    }>();

  if (!customer) {
    // Profile exists with role='customer' but customer row missing -> repair idempotently
    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'ensure_customer_profile',
      {
        p_display_name: null,
        p_contact_phone: null,
      }
    );
    if (rpcError || !Array.isArray(rpcData) || rpcData.length === 0) {
      return { dbConfigured: true, session: null };
    }
    const mapped = mapProvisionedRow(rpcData[0] as EnsureCustomerProfileRow, user);
    return { dbConfigured: true, session: mapped, reused: true };
  }

  if (customer.status !== 'active') {
    return { dbConfigured: true, session: null };
  }

  return {
    dbConfigured: true,
    reused: true,
    session: {
      userId: user.id,
      customerId: customer.id,
      role: 'customer',
      isAnonymous: isVerifiedAnonymousUser(user),
      displayName: customer.display_name,
      contactPhone: customer.contact_phone,
      phoneVerified: Boolean(customer.phone_verified),
      customerStatus: customer.status,
    },
  };
}

/**
 * Reuses an existing valid anonymous/customer session OR signs in anonymously via
 * Supabase Auth (`auth.signInAnonymously()`), then idempotently links
 * `profiles (role = 'customer')` and `customers (profile_id = auth.uid())`
 * through the caller's ordinary RLS-protected Supabase client (NEVER service_role).
 */
export async function ensureAnonymousCustomerSessionWithClient(
  supabase: CustomerAuthSupabaseLike,
  params: EnsureCustomerSessionParams = {}
): Promise<CustomerSessionResult> {
  const {
    data: { user: existingUser },
  } = await supabase.auth.getUser();

  let activeUser: AuthUserLike | null = existingUser;
  let reused = false;

  if (existingUser) {
    // Check whether the authenticated user already belongs to a non-customer role
    const { data: existingProfile } = await supabase
      .from('profiles')
      .select('id, role, account_status')
      .eq('id', existingUser.id)
      .maybeSingle<{ id: string; role: AppRole; account_status: AccountStatus }>();

    if (existingProfile && existingProfile.role !== 'customer') {
      return {
        dbConfigured: true,
        session: null,
        errorStatus: 409,
        errorCode: 'non_customer_session_active',
        errorMessage:
          'A rider or administrator account is currently signed in. Sign out first to start a guest customer session.',
      };
    }

    if (existingProfile && existingProfile.account_status !== 'active') {
      return {
        dbConfigured: true,
        session: null,
        errorStatus: 403,
        errorCode: 'customer_inactive',
        errorMessage: 'This customer account is not active.',
      };
    }

    if (existingProfile?.role === 'customer' || isVerifiedAnonymousUser(existingUser)) {
      reused = true;
    } else {
      return {
        dbConfigured: true,
        session: null,
        errorStatus: 403,
        errorCode: 'unsupported_session',
        errorMessage: 'Current session cannot be converted into a guest customer session.',
      };
    }
  } else {
    const signInOptions = params.captchaToken
      ? { options: { captchaToken: params.captchaToken } }
      : undefined;

    const { data: signInData, error: signInError } =
      await supabase.auth.signInAnonymously(signInOptions);

    if (signInError || !signInData.user) {
      const classified = classifyAnonymousAuthError(signInError ?? {});
      return {
        dbConfigured: true,
        session: null,
        errorStatus: classified.status,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }

    activeUser = signInData.user;
    reused = false;
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    'ensure_customer_profile',
    {
      p_display_name: params.displayName?.trim() || null,
      p_contact_phone: params.contactPhone?.trim() || null,
    }
  );

  if (rpcError || !Array.isArray(rpcData) || rpcData.length === 0) {
    return {
      dbConfigured: true,
      session: null,
      errorStatus: 403,
      errorCode: 'customer_provisioning_failed',
      errorMessage: 'Unable to link your guest customer profile.',
    };
  }

  if (!activeUser) {
    return {
      dbConfigured: true,
      session: null,
      errorStatus: 401,
      errorCode: 'unauthenticated',
      errorMessage: 'Unable to verify guest customer session.',
    };
  }

  const session = mapProvisionedRow(
    rpcData[0] as EnsureCustomerProfileRow,
    activeUser
  );
  if (!session) {
    return {
      dbConfigured: true,
      session: null,
      errorStatus: 403,
      errorCode: 'customer_role_rejected',
      errorMessage: 'Customer session verification failed.',
    };
  }

  return {
    dbConfigured: true,
    session,
    reused,
  };
}

/**
 * Server wrapper resolving the current customer session via Next.js SSR Supabase client.
 */
export async function getVerifiedCustomerSession(): Promise<CustomerSessionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return { dbConfigured: false, session: null };
  }
  return getVerifiedCustomerSessionWithClient(
    supabase as unknown as CustomerAuthSupabaseLike
  );
}

/**
 * Server wrapper creating or reusing an anonymous customer session via Next.js SSR Supabase client.
 */
export async function startOrReuseAnonymousCustomerSession(
  params: EnsureCustomerSessionParams = {}
): Promise<CustomerSessionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      dbConfigured: false,
      session: null,
      errorStatus: 503,
      errorCode: 'auth_not_configured',
      errorMessage:
        'Authentication service is not configured yet in this environment.',
    };
  }
  return ensureAnonymousCustomerSessionWithClient(
    supabase as unknown as CustomerAuthSupabaseLike,
    params
  );
}

/**
 * Signs out the current customer Supabase Auth session cleanly via SSR client.
 */
export async function signOutCustomerSession(): Promise<boolean> {
  const supabase: SupabaseClient | null = await createSupabaseServerClient();
  if (!supabase) {
    return false;
  }
  const { error } = await supabase.auth.signOut();
  return !error;
}
