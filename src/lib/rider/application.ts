import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type {
  AccountStatus,
  AppRole,
  RiderApprovalStatus,
  RiderContactVerificationChannel,
  RiderRegistrationSource,
  RiderVerificationStatus,
} from '@/types/database';

/**
 * Normalizes Nigerian phone number inputs into strict E.164 format (+234XXXXXXXXXX).
 *
 * Accepted Nigerian input formats (with optional spaces, hyphens, or parentheses):
 *   - 08031234567     -> +2348031234567
 *   - 2348031234567   -> +2348031234567
 *   - 002348031234567 -> +2348031234567
 *   - +2348031234567  -> +2348031234567
 *
 * Returns null for malformed values (including +2340..., wrong length, letters, or
 * non-Nigerian country codes).
 */
export function normalizeNigerianPhoneToE164(raw: string): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  // Strip common formatting separators (spaces, hyphens, parentheses) only
  const compact = trimmed.replace(/[\s\-()]/g, '');

  // Only an optional leading '+' followed by ASCII digits is permitted
  if (!/^\+?[0-9]+$/.test(compact)) {
    return null;
  }

  let subscriberDigits: string | null = null;

  if (/^0[789][01][0-9]{8}$/.test(compact)) {
    subscriberDigits = compact.slice(1);
  } else if (/^234[789][01][0-9]{8}$/.test(compact)) {
    subscriberDigits = compact.slice(3);
  } else if (/^00234[789][01][0-9]{8}$/.test(compact)) {
    subscriberDigits = compact.slice(5);
  } else if (/^\+234[789][01][0-9]{8}$/.test(compact)) {
    subscriberDigits = compact.slice(4);
  }

  if (!subscriberDigits || !/^[789][01][0-9]{8}$/.test(subscriberDigits)) {
    return null;
  }

  const normalized = `+234${subscriberDigits}`;
  return /^\+[1-9][0-9]{7,14}$/.test(normalized) ? normalized : null;
}

export const riderApplicationPayloadSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be between 2 and 120 characters.').max(120, 'Full name must be between 2 and 120 characters.'),
    phone: z.string().trim().min(7, 'Enter a valid Nigerian mobile phone number.').max(32, 'Phone number is too long.'),
    plateNumber: z.string().trim().min(4, 'Motorcycle plate number must be between 4 and 20 characters.').max(20, 'Motorcycle plate number must be between 4 and 20 characters.'),
    bikeModel: z.string().trim().min(2, 'Motorcycle model must be between 2 and 80 characters.').max(80, 'Motorcycle model must be between 2 and 80 characters.'),
    bikeColor: z.string().trim().min(2, 'Motorcycle colour must be between 2 and 40 characters.').max(40, 'Motorcycle colour must be between 2 and 40 characters.'),
    pilotAreaCode: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .strict();

export type RiderApplicationPayload = z.infer<typeof riderApplicationPayloadSchema>;

export interface SubmittedRiderApplicationRow {
  profile_id: string;
  approval_status: RiderApprovalStatus;
  verification_status: RiderVerificationStatus;
  contact_verification_channel: RiderContactVerificationChannel;
  contact_verified_at: string | null;
  pilot_area_code: string;
  registration_source: RiderRegistrationSource;
  application_submitted_at: string;
}

export interface SyncedRiderContactRow {
  profile_id: string;
  contact_verification_channel: RiderContactVerificationChannel;
  email_verified_at: string | null;
  phone_verified_at: string | null;
  contact_verified_at: string | null;
  updated: boolean;
}

export interface ActivePilotAreasResult {
  activePilotAreas: string[];
  status: 'unavailable' | 'single' | 'multiple';
  autoSelectedCode: string | null;
  error?: string;
}

export interface RiderAuthUserLike {
  id: string;
  email?: string | null;
  is_anonymous?: boolean;
  email_confirmed_at?: string | null;
}

export interface RiderRpcSupabaseLike {
  auth: {
    getUser: () => Promise<{
      data: { user: RiderAuthUserLike | null };
      error: { message?: string } | null;
    }>;
  };
  rpc: (
    fn: string,
    args?: Record<string, unknown>
  ) => PromiseLike<{
    data: unknown;
    error: { message?: string; code?: string; details?: string } | null;
  }>;
}

export interface PilotZonesReadSupabaseLike {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (
        column: string,
        value: boolean
      ) => PromiseLike<{
        data: Array<{ pilot_area_code?: unknown }> | null;
        error: { message?: string } | null;
      }>;
    };
  };
}

export type RiderPortalAccessState =
  | 'unauthenticated'
  | 'applicant_needs_completion'
  | 'incompatible_role'
  | 'rider_pending_review'
  | 'approved_rider';

/**
 * Classifies the 5 rider-portal access states strictly from server-verified Auth + DB state:
 *   A. Unauthenticated visitor -> 'unauthenticated'
 *   B. Authenticated non-anonymous user with no profile -> 'applicant_needs_completion'
 *   C. Existing active approved rider -> 'approved_rider'
 *   D. Existing customer/admin, anonymous user, or inactive account -> 'incompatible_role'
 *   E. Existing active rider with pending_approval / rejected / suspended -> 'rider_pending_review'
 */
export function deriveRiderPortalAccessState(params: {
  isAuthenticated: boolean;
  isAnonymous: boolean;
  role: AppRole | null;
  accountStatus: AccountStatus | null;
  approvalStatus: RiderApprovalStatus | null;
}): RiderPortalAccessState {
  if (!params.isAuthenticated) {
    return 'unauthenticated';
  }
  if (params.isAnonymous) {
    return 'incompatible_role';
  }
  if (!params.role) {
    return 'applicant_needs_completion';
  }
  if (params.role !== 'rider' || params.accountStatus !== 'active') {
    return 'incompatible_role';
  }
  if (params.approvalStatus === 'approved') {
    return 'approved_rider';
  }
  return 'rider_pending_review';
}

/**
 * Read-only lookup of distinct active `pilot_area_code` values from `public.zones`.
 * Never hardcodes or activates any service zone.
 */
export async function getActivePilotAreasWithClient(
  supabase: PilotZonesReadSupabaseLike | SupabaseClient
): Promise<ActivePilotAreasResult> {
  const zonesClient = supabase as PilotZonesReadSupabaseLike;
  const { data, error } = await zonesClient
    .from('zones')
    .select('pilot_area_code')
    .eq('is_active', true);

  if (error) {
    return {
      activePilotAreas: [],
      status: 'unavailable',
      autoSelectedCode: null,
      error: 'Unable to check active pilot service areas right now.',
    };
  }

  const distinctCodes = Array.from(
    new Set(
      (data ?? [])
        .map((row) =>
          typeof row.pilot_area_code === 'string' ? row.pilot_area_code.trim() : ''
        )
        .filter((code) => code.length > 0)
    )
  ).sort();

  if (distinctCodes.length === 0) {
    return {
      activePilotAreas: [],
      status: 'unavailable',
      autoSelectedCode: null,
    };
  }

  if (distinctCodes.length === 1) {
    return {
      activePilotAreas: distinctCodes,
      status: 'single',
      autoSelectedCode: distinctCodes[0],
    };
  }

  return {
    activePilotAreas: distinctCodes,
    status: 'multiple',
    autoSelectedCode: null,
  };
}

export interface MappedDbError {
  status: number;
  code: string;
  message: string;
}

/**
 * Maps PostgreSQL errors from `public.submit_rider_application` into clear,
 * user-safe HTTP responses without leaking SQL or environment internals.
 */
export function mapRiderApplicationDbError(error: {
  message?: string;
  code?: string;
}): MappedDbError {
  const rawMessage = (error.message ?? '').toLowerCase();
  const sqlState = error.code ?? '';

  if (
    rawMessage.includes('verified email, phone, or google contact ownership is required')
  ) {
    return {
      status: 403,
      code: 'contact_unverified',
      message:
        'Please verify your email address (or sign in with Google) before submitting your rider application.',
    };
  }

  if (rawMessage.includes('existing non-rider accounts cannot apply as riders')) {
    return {
      status: 403,
      code: 'incompatible_role',
      message:
        'This account is already registered for a different ZOGBEM role and cannot be converted into a rider account.',
    };
  }

  if (
    rawMessage.includes('inactive rider profiles cannot submit') ||
    rawMessage.includes('account is not eligible to submit a rider application')
  ) {
    return {
      status: 403,
      code: 'account_inactive',
      message:
        'This account is inactive or not eligible to submit a rider application.',
    };
  }

  if (
    rawMessage.includes('phone number must be in valid e.164 format')
  ) {
    return {
      status: 400,
      code: 'invalid_phone',
      message:
        'Enter a valid Nigerian phone number (e.g. 08031234567 or +2348031234567).',
    };
  }

  if (rawMessage.includes('no active pilot operating area is currently configured')) {
    return {
      status: 503,
      code: 'no_active_pilot_area',
      message:
        'Rider registration is currently unavailable because no active pilot service area is configured yet.',
    };
  }

  if (
    rawMessage.includes('requested pilot area code is not active') ||
    rawMessage.includes('multiple active pilot operating areas exist')
  ) {
    return {
      status: 400,
      code: 'invalid_pilot_area',
      message:
        'Please select a valid active pilot operating area before submitting your application.',
    };
  }

  if (
    rawMessage.includes('cannot resubmit application when approval status is') ||
    rawMessage.includes('application details cannot be modified after verification checks have begun')
  ) {
    return {
      status: 409,
      code: 'application_locked',
      message:
        'Your rider application is already under verification review or finalized and cannot be resubmitted directly.',
    };
  }

  if (
    sqlState === '23505' ||
    rawMessage.includes('duplicate key value violates unique constraint')
  ) {
    return {
      status: 409,
      code: 'duplicate_contact_or_plate',
      message:
        'That phone number or motorcycle plate number is already registered with another ZOGBEM account.',
    };
  }

  if (
    rawMessage.includes('full name must be between') ||
    rawMessage.includes('motorcycle plate number must be between') ||
    rawMessage.includes('motorcycle model must be between') ||
    rawMessage.includes('motorcycle color must be between')
  ) {
    return {
      status: 400,
      code: 'invalid_input',
      message: 'Please check your application details and ensure all fields meet length requirements.',
    };
  }

  if (
    rawMessage.includes('verified non-anonymous authenticated session is required')
  ) {
    return {
      status: 401,
      code: 'authentication_required',
      message: 'Sign in with a verified non-anonymous account to submit a rider application.',
    };
  }

  return {
    status: 500,
    code: 'database_error',
    message: 'Unable to submit your rider application right now. Please try again later.',
  };
}

/**
 * Maps PostgreSQL errors from `public.sync_rider_contact_verification` into safe HTTP responses.
 */
export function mapContactSyncDbError(error: {
  message?: string;
  code?: string;
}): MappedDbError {
  const rawMessage = (error.message ?? '').toLowerCase();

  if (rawMessage.includes('current auth account has no verified contact channel')) {
    return {
      status: 409,
      code: 'verified_contact_lost',
      message:
        'Your verified rider account no longer has an active verified Auth contact channel. Contact a ZOGBEM administrator to review and update your verification state.',
    };
  }

  if (rawMessage.includes('rider application record does not exist')) {
    return {
      status: 404,
      code: 'rider_not_found',
      message: 'No rider application record was found for this account.',
    };
  }

  if (
    rawMessage.includes('active rider profile is required') ||
    rawMessage.includes('auth account is not active')
  ) {
    return {
      status: 403,
      code: 'rider_profile_required',
      message: 'An active rider account is required to synchronize contact verification.',
    };
  }

  if (rawMessage.includes('authenticated non-anonymous rider session is required')) {
    return {
      status: 401,
      code: 'authentication_required',
      message: 'Sign in with your rider account to synchronize contact verification.',
    };
  }

  return {
    status: 500,
    code: 'database_error',
    message: 'Unable to synchronize contact verification right now. Please try again later.',
  };
}

function parseSubmittedApplicationRow(
  raw: unknown
): SubmittedRiderApplicationRow | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== 'object') {
    return null;
  }
  const r = row as Record<string, unknown>;
  if (
    typeof r.profile_id !== 'string' ||
    typeof r.approval_status !== 'string' ||
    typeof r.verification_status !== 'string' ||
    typeof r.contact_verification_channel !== 'string' ||
    typeof r.pilot_area_code !== 'string' ||
    typeof r.registration_source !== 'string' ||
    typeof r.application_submitted_at !== 'string'
  ) {
    return null;
  }

  return {
    profile_id: r.profile_id,
    approval_status: r.approval_status as RiderApprovalStatus,
    verification_status: r.verification_status as RiderVerificationStatus,
    contact_verification_channel:
      r.contact_verification_channel as RiderContactVerificationChannel,
    contact_verified_at:
      typeof r.contact_verified_at === 'string' ? r.contact_verified_at : null,
    pilot_area_code: r.pilot_area_code,
    registration_source: r.registration_source as RiderRegistrationSource,
    application_submitted_at: r.application_submitted_at,
  };
}

function parseSyncedContactRow(raw: unknown): SyncedRiderContactRow | null {
  const row = Array.isArray(raw) ? raw[0] : raw;
  if (!row || typeof row !== 'object') {
    return null;
  }
  const r = row as Record<string, unknown>;
  if (
    typeof r.profile_id !== 'string' ||
    typeof r.contact_verification_channel !== 'string' ||
    typeof r.updated !== 'boolean'
  ) {
    return null;
  }

  return {
    profile_id: r.profile_id,
    contact_verification_channel:
      r.contact_verification_channel as RiderContactVerificationChannel,
    email_verified_at:
      typeof r.email_verified_at === 'string' ? r.email_verified_at : null,
    phone_verified_at:
      typeof r.phone_verified_at === 'string' ? r.phone_verified_at : null,
    contact_verified_at:
      typeof r.contact_verified_at === 'string' ? r.contact_verified_at : null,
    updated: r.updated,
  };
}

export type SubmitRiderApplicationHandlerResult =
  | {
      ok: true;
      status: 201;
      application: SubmittedRiderApplicationRow;
      message: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
    };

/**
 * Authenticated rider application submission using the caller's session-bound
 * Supabase client (NEVER service_role). Delegates all provisioning, contact
 * verification checks, role guards, and history writes to PostgreSQL's
 * `public.submit_rider_application(...)` RPC.
 */
export async function submitRiderApplicationWithClient(
  supabase: RiderRpcSupabaseLike,
  rawBody: unknown
): Promise<SubmitRiderApplicationHandlerResult> {
  const parsed = riderApplicationPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isUnrecognizedKey = firstIssue?.code === 'unrecognized_keys';
    return {
      ok: false,
      status: 400,
      code: isUnrecognizedKey ? 'unrecognized_fields' : 'invalid_payload',
      error: isUnrecognizedKey
        ? 'Unrecognized identity, role, or administrative fields are not permitted.'
        : firstIssue?.message || 'Please complete all required rider application fields.',
    };
  }

  const normalizedPhone = normalizeNigerianPhoneToE164(parsed.data.phone);
  if (!normalizedPhone) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_phone',
      error:
        'Enter a valid Nigerian mobile number (e.g. 08031234567, 2348031234567, 002348031234567, or +2348031234567).',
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
      code: 'authentication_required',
      error: 'Please sign in and verify your email address before submitting your rider application.',
    };
  }

  if (Boolean(user.is_anonymous)) {
    return {
      ok: false,
      status: 403,
      code: 'anonymous_not_allowed',
      error: 'Guest sessions cannot submit a rider application. Sign up with your email or Google account.',
    };
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    'submit_rider_application',
    {
      p_full_name: parsed.data.fullName,
      p_phone: normalizedPhone,
      p_plate_number: parsed.data.plateNumber,
      p_bike_model: parsed.data.bikeModel,
      p_bike_color: parsed.data.bikeColor,
      p_pilot_area_code: parsed.data.pilotAreaCode ?? null,
    }
  );

  if (rpcError) {
    const mapped = mapRiderApplicationDbError(rpcError);
    return {
      ok: false,
      status: mapped.status,
      code: mapped.code,
      error: mapped.message,
    };
  }

  const application = parseSubmittedApplicationRow(rpcData);
  if (!application) {
    return {
      ok: false,
      status: 500,
      code: 'invalid_rpc_response',
      error: 'Unable to confirm rider application submission. Please refresh and try again.',
    };
  }

  return {
    ok: true,
    status: 201,
    application,
    message:
      'Application submitted. Your details are pending contact, identity, and okada eligibility verification and administrator approval before operational access unlocks.',
  };
}

export type SyncRiderContactHandlerResult =
  | {
      ok: true;
      status: 200;
      contact: SyncedRiderContactRow;
    }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
    };

/**
 * Synchronizes a signed-in rider's contact verification channel/timestamps from
 * current Supabase Auth state via `public.sync_rider_contact_verification()`.
 * Uses the caller's session-bound client only (NEVER service_role).
 */
export async function syncRiderContactVerificationWithClient(
  supabase: RiderRpcSupabaseLike
): Promise<SyncRiderContactHandlerResult> {
  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return {
      ok: false,
      status: 401,
      code: 'authentication_required',
      error: 'Rider authentication is required to synchronize contact verification.',
    };
  }

  if (Boolean(user.is_anonymous)) {
    return {
      ok: false,
      status: 403,
      code: 'anonymous_not_allowed',
      error: 'Anonymous sessions cannot synchronize rider contact verification.',
    };
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    'sync_rider_contact_verification'
  );

  if (rpcError) {
    const mapped = mapContactSyncDbError(rpcError);
    return {
      ok: false,
      status: mapped.status,
      code: mapped.code,
      error: mapped.message,
    };
  }

  const contact = parseSyncedContactRow(rpcData);
  if (!contact) {
    return {
      ok: false,
      status: 500,
      code: 'invalid_rpc_response',
      error: 'Unable to confirm contact verification sync response.',
    };
  }

  return {
    ok: true,
    status: 200,
    contact,
  };
}
