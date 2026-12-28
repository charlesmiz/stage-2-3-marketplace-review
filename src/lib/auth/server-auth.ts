import { createSupabaseServerClient } from '@/lib/supabase/server';
import type {
  AccountStatus,
  AppRole,
  ProfileRecord,
  RiderApprovalStatus,
  RiderRecord,
} from '@/types/database';
import {
  type AuthActor,
  isActiveAdminActor,
  isApprovedRiderActor,
} from '@/lib/auth/access-control';
import { hasCompletedOperationalVerification } from '@/lib/marketplace/matching';

export function isRiderOperationallyVerified(
  rider: RiderRecord | null | undefined
): boolean {
  if (!rider) return false;
  return hasCompletedOperationalVerification({
    approvalStatus: rider.approval_status,
    verificationStatus: rider.verification_status,
    legacyVerificationReviewRequired: Boolean(
      rider.legacy_verification_review_required
    ),
    contactVerifiedAt: rider.contact_verified_at,
    identityVerifiedAt: rider.identity_verified_at,
    eligibilityVerifiedAt: rider.eligibility_verified_at,
  });
}

export interface ServerAuthContext {
  dbConfigured: boolean;
  isAuthenticated: boolean;
  isAnonymous: boolean;
  userId: string | null;
  email: string | null;
  emailVerified: boolean;
  authFullName: string | null;
  profile: ProfileRecord | null;
  rider: RiderRecord | null;
  actor: AuthActor | null;
}

/**
 * Independently verifies the caller's Supabase Auth session on the server using
 * `supabase.auth.getUser()` (never trusting client state or unverified session claims)
 * and loads authoritative role/approval records from PostgreSQL.
 */
export async function getServerAuthContext(): Promise<ServerAuthContext> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      dbConfigured: false,
      isAuthenticated: false,
      isAnonymous: false,
      userId: null,
      email: null,
      emailVerified: false,
      authFullName: null,
      profile: null,
      rider: null,
      actor: null,
    };
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      dbConfigured: true,
      isAuthenticated: false,
      isAnonymous: false,
      userId: null,
      email: null,
      emailVerified: false,
      authFullName: null,
      profile: null,
      rider: null,
      actor: null,
    };
  }

  const isAnonymous = Boolean(user.is_anonymous);
  const emailVerified = Boolean(user.email_confirmed_at);
  const rawFullName =
    typeof user.user_metadata?.full_name === 'string'
      ? user.user_metadata.full_name.trim()
      : typeof user.user_metadata?.name === 'string'
        ? user.user_metadata.name.trim()
        : '';
  const authFullName = rawFullName.length > 0 ? rawFullName : null;

  const { data: profile } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .maybeSingle<ProfileRecord>();

  if (!profile) {
    return {
      dbConfigured: true,
      isAuthenticated: true,
      isAnonymous,
      userId: user.id,
      email: user.email ?? null,
      emailVerified,
      authFullName,
      profile: null,
      rider: null,
      actor: null,
    };
  }

  let rider: RiderRecord | null = null;
  if (!isAnonymous && profile.role === 'rider') {
    const { data: riderRow } = await supabase
      .from('riders')
      .select('*')
      .eq('profile_id', user.id)
      .maybeSingle<RiderRecord>();
    rider = riderRow ?? null;
  }

  const actor: AuthActor = {
    role: profile.role as AppRole,
    accountStatus: profile.account_status as AccountStatus,
    userId: profile.id,
    isAnonymous,
    riderApprovalStatus: (rider?.approval_status ?? null) as RiderApprovalStatus | null,
  };

  return {
    dbConfigured: true,
    isAuthenticated: true,
    isAnonymous,
    userId: user.id,
    email: user.email ?? null,
    emailVerified,
    authFullName,
    profile,
    rider,
    actor,
  };
}

export async function requireAdminSession(): Promise<
  | { ok: true; context: ServerAuthContext }
  | { ok: false; status: 401 | 403 | 503; message: string }
> {
  const context = await getServerAuthContext();
  if (!context.dbConfigured) {
    return {
      ok: false,
      status: 503,
      message: 'Authentication service is not configured in this environment.',
    };
  }
  if (!context.isAuthenticated || !context.profile) {
    return {
      ok: false,
      status: 401,
      message: 'Administrator authentication is required.',
    };
  }
  if (context.isAnonymous || !isActiveAdminActor(context.actor)) {
    return {
      ok: false,
      status: 403,
      message: 'Forbidden: active administrator role is required.',
    };
  }
  return { ok: true, context };
}

export async function requireRiderSession(options?: {
  requireApproved?: boolean;
}): Promise<
  | { ok: true; context: ServerAuthContext }
  | { ok: false; status: 401 | 403 | 503; message: string }
> {
  const context = await getServerAuthContext();
  if (!context.dbConfigured) {
    return {
      ok: false,
      status: 503,
      message: 'Authentication service is not configured in this environment.',
    };
  }
  if (!context.isAuthenticated || !context.profile) {
    return {
      ok: false,
      status: 401,
      message: 'Rider authentication is required.',
    };
  }
  if (
    context.isAnonymous ||
    context.profile.role !== 'rider' ||
    context.profile.account_status !== 'active'
  ) {
    return {
      ok: false,
      status: 403,
      message: 'Forbidden: active rider account is required.',
    };
  }
  if (
    options?.requireApproved &&
    (!isApprovedRiderActor(context.actor) ||
      !isRiderOperationallyVerified(context.rider))
  ) {
    return {
      ok: false,
      status: 403,
      message:
        'Forbidden: rider account requires administrator approval and completed operational verification.',
    };
  }
  return { ok: true, context };
}

export interface CustomerSessionResult {
  userId: string;
  customerId: string;
  isGuest: boolean;
  displayName: string | null;
  contactPhone: string | null;
  phoneVerified: boolean;
}

/**
 * Verifies an active customer session (regular or Supabase Anonymous Auth guest)
 * strictly via the session-bound Supabase client (RLS enforced; zero service_role).
 */
export async function requireCustomerSession(): Promise<
  | { ok: true; customer: CustomerSessionResult }
  | { ok: false; status: 401 | 403 | 503; message: string }
> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return {
      ok: false,
      status: 503,
      message: 'Authentication service is not configured in this environment.',
    };
  }

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      ok: false,
      status: 401,
      message: 'Customer session is required.',
    };
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('id, role, account_status')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile || profile.role !== 'customer' || profile.account_status !== 'active') {
    return {
      ok: false,
      status: 403,
      message: 'Forbidden: active customer session is required.',
    };
  }

  const { data: customer } = await supabase
    .from('customers')
    .select('id, display_name, contact_phone, phone_verified, is_guest, status')
    .eq('profile_id', user.id)
    .maybeSingle();

  if (!customer || customer.status !== 'active') {
    return {
      ok: false,
      status: 403,
      message: 'Forbidden: active customer profile is required.',
    };
  }

  return {
    ok: true,
    customer: {
      userId: user.id,
      customerId: customer.id as string,
      isGuest: Boolean(customer.is_guest),
      displayName: (customer.display_name as string | null) ?? null,
      contactPhone: (customer.contact_phone as string | null) ?? null,
      phoneVerified: Boolean(customer.phone_verified),
    },
  };
}
