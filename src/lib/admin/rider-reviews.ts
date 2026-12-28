import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isConfiguredEnvValue } from '@/config/env';
import { isValidUuid } from '@/lib/marketplace/security-guards';
import type {
  ProfileRecord,
  RiderRecord,
  RiderVerificationHistoryRecord,
} from '@/types/database';
import {
  RIDER_REVIEW_ACTIONS,
  REASON_REQUIRED_ACTIONS,
  deriveApplicationReviewStage,
  isContactOwnershipVerified,
  type AdminRiderApplicationDetail,
  type AdminRiderApplicationItem,
  type AdminRiderApplicationSummaryCounts,
  type AdminRiderApplicationsListResponse,
  type AdminRiderDirectoryListResponse,
  type AdminRiderDirectorySummaryCounts,
  type AdminRiderHistoryEntry,
  type AdminRiderReviewRpcResult,
  type ApplicationQueueFilter,
  type RiderDirectoryApprovalFilter,
  type RiderDirectoryVerificationFilter,
  type RiderReviewAction,
} from '@/lib/admin/rider-review-types';

export const MAX_REVIEW_PAYLOAD_BYTES = 8 * 1024;
export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export const APPLICATION_QUEUE_FILTERS: readonly ApplicationQueueFilter[] = [
  'all',
  'contact_pending',
  'identity_pending',
  'eligibility_pending',
  'ready_for_approval',
  'rejected',
  'legacy_review',
] as const;

export const RIDER_DIRECTORY_APPROVAL_FILTERS: readonly RiderDirectoryApprovalFilter[] = [
  'all',
  'pending_approval',
  'approved',
  'rejected',
  'suspended',
] as const;

export const RIDER_DIRECTORY_VERIFICATION_FILTERS: readonly RiderDirectoryVerificationFilter[] = [
  'all',
  'pending_review',
  'verified',
  'rejected',
] as const;

export const listApplicationsQuerySchema = z.object({
  filter: z.enum([
    'all',
    'contact_pending',
    'identity_pending',
    'eligibility_pending',
    'ready_for_approval',
    'rejected',
    'legacy_review',
  ]).default('all'),
  pilotArea: z.string().trim().max(64).optional().default(''),
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export const listRidersQuerySchema = z.object({
  approvalStatus: z.enum([
    'all',
    'pending_approval',
    'approved',
    'rejected',
    'suspended',
  ]).default('all'),
  verificationStatus: z.enum([
    'all',
    'pending_review',
    'verified',
    'rejected',
  ]).default('all'),
  pilotArea: z.string().trim().max(64).optional().default(''),
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

export const reviewActionPayloadSchema = z
  .object({
    action: z.enum(RIDER_REVIEW_ACTIONS),
    reason: z
      .string()
      .trim()
      .max(500, 'Reason cannot exceed 500 characters.')
      .optional()
      .nullable(),
    notes: z
      .string()
      .trim()
      .max(1000, 'Notes cannot exceed 1,000 characters.')
      .optional()
      .nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const cleanReason = val.reason ? val.reason.trim() : '';
    if (REASON_REQUIRED_ACTIONS.includes(val.action)) {
      if (cleanReason.length < 5) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['reason'],
          message: 'A reason of at least 5 characters is required for this action.',
        });
      }
    }
  });

export type ReviewActionPayload = z.infer<typeof reviewActionPayloadSchema>;

export interface AdminRiderReadStore {
  listRiders: () => Promise<{
    data: RiderRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  getRiderByProfileId: (profileId: string) => Promise<{
    data: RiderRecord | null;
    error: { message?: string; code?: string } | null;
  }>;
  listProfilesByIds: (ids: string[]) => Promise<{
    data: Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>[] | null;
    error: { message?: string; code?: string } | null;
  }>;
  listVerificationHistory: (riderProfileId: string) => Promise<{
    data: RiderVerificationHistoryRecord[] | null;
    error: { message?: string; code?: string } | null;
  }>;
}

export interface AdminAuthEmailLookup {
  getEmailsByUserIds: (userIds: string[]) => Promise<Map<string, string | null>>;
}

export interface AdminRiderReviewRpcStore {
  reviewRiderApplication: (args: {
    p_admin_user_id: string;
    p_rider_profile_id: string;
    p_action: RiderReviewAction;
    p_reason: string | null;
    p_notes: string | null;
    p_server_ip_hash: string | null;
  }) => Promise<{
    data: unknown;
    error: { message?: string; code?: string } | null;
  }>;
}

export type AdminRiderServiceError = {
  ok: false;
  status: number;
  code: string;
  error: string;
};

/**
 * Computes a keyed HMAC-SHA256 64-character lowercase hex digest of the caller's IP
 * ONLY when `ADMIN_AUDIT_IP_HMAC_SECRET` is explicitly configured in server env.
 * Never stores raw IP addresses and never invents an ephemeral secret.
 */
export function computeServerAuditIpHash(
  headers: Pick<Headers, 'get'>,
  secretOverride?: string
): string | null {
  const secret = secretOverride ?? process.env.ADMIN_AUDIT_IP_HMAC_SECRET;
  if (!isConfiguredEnvValue(secret) || secret.trim().length < 16) {
    return null;
  }

  const forwardedFor = headers.get('x-forwarded-for');
  const realIp = headers.get('x-real-ip');
  const rawIp = forwardedFor
    ? forwardedFor.split(',')[0]?.trim()
    : realIp?.trim();

  if (!rawIp || rawIp.length === 0) {
    return null;
  }

  return crypto
    .createHmac('sha256', secret.trim())
    .update(rawIp)
    .digest('hex');
}

/**
 * Creates a read-only store bound to the administrator's ordinary session-scoped
 * Supabase client so PostgreSQL RLS policies remain strictly enforced.
 */
export function createAdminRiderReadStore(
  supabase: SupabaseClient
): AdminRiderReadStore {
  return {
    async listRiders() {
      const { data, error } = await supabase
        .from('riders')
        .select('*')
        .order('application_submitted_at', { ascending: false });
      return {
        data: (data as RiderRecord[] | null) ?? null,
        error,
      };
    },
    async getRiderByProfileId(profileId: string) {
      const { data, error } = await supabase
        .from('riders')
        .select('*')
        .eq('profile_id', profileId)
        .maybeSingle<RiderRecord>();
      return {
        data: data ?? null,
        error,
      };
    },
    async listProfilesByIds(ids: string[]) {
      const uniqueIds = Array.from(new Set(ids.filter((id) => isValidUuid(id))));
      if (uniqueIds.length === 0) {
        return { data: [], error: null };
      }
      const { data, error } = await supabase
        .from('profiles')
        .select('id, role, account_status, full_name, phone')
        .in('id', uniqueIds);
      return {
        data:
          (data as
            | Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>[]
            | null) ?? null,
        error,
      };
    },
    async listVerificationHistory(riderProfileId: string) {
      const { data, error } = await supabase
        .from('rider_verification_history')
        .select('*')
        .eq('rider_profile_id', riderProfileId)
        .order('created_at', { ascending: true });
      return {
        data: (data as RiderVerificationHistoryRecord[] | null) ?? null,
        error,
      };
    },
  };
}

/**
 * Narrowly scoped Auth email lookup using the server-only service-role Auth Admin API.
 * Gracefully degrades to null emails if service-role credentials are unavailable or if
 * an individual Auth lookup fails — missing emails never break the admin queue.
 */
export function createAdminAuthEmailLookup(
  serviceRoleClient: SupabaseClient | null
): AdminAuthEmailLookup {
  return {
    async getEmailsByUserIds(userIds: string[]) {
      const map = new Map<string, string | null>();
      const uniqueIds = Array.from(new Set(userIds.filter((id) => isValidUuid(id))));
      if (!serviceRoleClient || uniqueIds.length === 0) {
        return map;
      }

      // Bounded parallel lookup per page (max 50 items) to avoid scanning all auth.users
      const CONCURRENCY = 8;
      for (let i = 0; i < uniqueIds.length; i += CONCURRENCY) {
        const batch = uniqueIds.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (uid) => {
            try {
              const { data, error } = await serviceRoleClient.auth.admin.getUserById(uid);
              if (!error && data?.user?.email) {
                map.set(uid, data.user.email);
              } else {
                map.set(uid, null);
              }
            } catch {
              map.set(uid, null);
            }
          })
        );
      }
      return map;
    },
  };
}

/**
 * Narrowly scoped privileged RPC caller for `public.admin_review_rider_application(...)`.
 * Migration 0011 deliberately grants EXECUTE to `service_role` only.
 * NEVER issues direct table UPDATEs or INSERTs.
 */
export function createAdminRiderReviewRpcStore(
  serviceRoleClient: SupabaseClient
): AdminRiderReviewRpcStore {
  return {
    async reviewRiderApplication(args) {
      const { data, error } = await serviceRoleClient.rpc(
        'admin_review_rider_application',
        args
      );
      return { data, error };
    },
  };
}

function buildApplicationItem(
  rider: RiderRecord,
  profilesById: Map<
    string,
    Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>
  >,
  emailsById: Map<string, string | null>
): AdminRiderApplicationItem {
  const profile = profilesById.get(rider.profile_id);
  const verifiedByAdmin = rider.verified_by_admin_id
    ? profilesById.get(rider.verified_by_admin_id)
    : undefined;
  const approvedByAdmin = rider.approved_by_admin_id
    ? profilesById.get(rider.approved_by_admin_id)
    : undefined;

  const base = {
    profileId: rider.profile_id,
    fullName: profile?.full_name?.trim() || 'Unnamed rider profile',
    accountStatus: profile?.account_status ?? 'active',
    email: emailsById.get(rider.profile_id) ?? null,
    phone: profile?.phone ?? null,
    contactVerificationChannel: rider.contact_verification_channel,
    emailVerifiedAt: rider.email_verified_at,
    phoneVerifiedAt: rider.phone_verified_at,
    contactVerifiedAt: rider.contact_verified_at,
    registrationSource: rider.registration_source,
    pilotAreaCode: rider.pilot_area_code,
    vehicleType: rider.vehicle_type,
    plateNumber: rider.plate_number,
    bikeModel: rider.bike_model,
    bikeColor: rider.bike_color,
    applicationSubmittedAt: rider.application_submitted_at,
    approvalStatus: rider.approval_status,
    verificationStatus: rider.verification_status,
    identityVerifiedAt: rider.identity_verified_at,
    eligibilityVerifiedAt: rider.eligibility_verified_at,
    verifiedByAdminId: rider.verified_by_admin_id,
    verifiedByAdminName: verifiedByAdmin?.full_name ?? null,
    verifiedAt: rider.verified_at,
    approvedByAdminId: rider.approved_by_admin_id,
    approvedByAdminName: approvedByAdmin?.full_name ?? null,
    approvedAt: rider.approved_at,
    rejectionReason: rider.rejection_reason,
    verificationNotes: rider.verification_notes,
    legacyVerificationReviewRequired: rider.legacy_verification_review_required,
    isOnline: rider.is_online,
    lastSeenAt: rider.last_seen_at,
    createdAt: rider.created_at,
    updatedAt: rider.updated_at,
  };

  return {
    ...base,
    reviewStage: deriveApplicationReviewStage(base),
  };
}

/**
 * Determines whether a rider record belongs in the Applications & Verification Queue:
 * - Any pending_approval application (public or legacy)
 * - Any rejected application or rejected verification (available for audit or reopening)
 * - Any legacy approved rider flagged `legacy_verification_review_required = true`
 * - Any suspended rider whose verification is not yet verified (requiring review before reinstatement)
 */
export function isInApplicationQueue(item: AdminRiderApplicationItem): boolean {
  if (item.approvalStatus === 'pending_approval') return true;
  if (item.approvalStatus === 'rejected') return true;
  if (item.verificationStatus === 'rejected') return true;
  if (item.legacyVerificationReviewRequired) return true;
  if (item.approvalStatus === 'suspended' && item.verificationStatus !== 'verified') {
    return true;
  }
  return false;
}

function getApplicationQueuePriority(item: AdminRiderApplicationItem): number {
  if (item.approvalStatus === 'pending_approval') {
    if (item.verificationStatus === 'verified') return 0; // Ready for operational approval
    if (
      isContactOwnershipVerified(item) &&
      item.identityVerifiedAt &&
      item.eligibilityVerifiedAt
    ) {
      return 1; // Ready to complete verification
    }
    if (isContactOwnershipVerified(item)) return 2; // Active manual checks pending
    return 3; // Contact verification pending
  }
  if (item.legacyVerificationReviewRequired) return 4; // Legacy review outstanding
  if (item.approvalStatus === 'suspended') return 5;
  if (item.approvalStatus === 'rejected') return 6;
  return 7;
}

function matchesApplicationFilter(
  item: AdminRiderApplicationItem,
  filter: ApplicationQueueFilter
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'contact_pending':
      return (
        item.approvalStatus === 'pending_approval' &&
        item.verificationStatus === 'pending_review' &&
        !isContactOwnershipVerified(item)
      );
    case 'identity_pending':
      return (
        item.approvalStatus !== 'rejected' &&
        item.verificationStatus === 'pending_review' &&
        isContactOwnershipVerified(item) &&
        !item.identityVerifiedAt
      );
    case 'eligibility_pending':
      return (
        item.approvalStatus !== 'rejected' &&
        item.verificationStatus === 'pending_review' &&
        isContactOwnershipVerified(item) &&
        !item.eligibilityVerifiedAt
      );
    case 'ready_for_approval':
      return (
        item.approvalStatus === 'pending_approval' &&
        item.verificationStatus === 'verified'
      );
    case 'rejected':
      return (
        item.approvalStatus === 'rejected' ||
        item.verificationStatus === 'rejected'
      );
    case 'legacy_review':
      return item.legacyVerificationReviewRequired;
  }
}

function matchesSearchTerm(item: AdminRiderApplicationItem, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return (
    item.fullName.toLowerCase().includes(q) ||
    (item.email ?? '').toLowerCase().includes(q) ||
    (item.phone ?? '').toLowerCase().includes(q) ||
    (item.plateNumber ?? '').toLowerCase().includes(q) ||
    (item.bikeModel ?? '').toLowerCase().includes(q) ||
    item.pilotAreaCode.toLowerCase().includes(q)
  );
}

function computeApplicationSummary(
  queueItems: AdminRiderApplicationItem[]
): AdminRiderApplicationSummaryCounts {
  return {
    totalInQueue: queueItems.length,
    contactPending: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'contact_pending')
    ).length,
    identityPending: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'identity_pending')
    ).length,
    eligibilityPending: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'eligibility_pending')
    ).length,
    readyForApproval: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'ready_for_approval')
    ).length,
    rejected: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'rejected')
    ).length,
    legacyReview: queueItems.filter((item) =>
      matchesApplicationFilter(item, 'legacy_review')
    ).length,
  };
}

function computeDirectorySummary(
  allItems: AdminRiderApplicationItem[]
): AdminRiderDirectorySummaryCounts {
  return {
    totalRiders: allItems.length,
    pendingApproval: allItems.filter((i) => i.approvalStatus === 'pending_approval').length,
    approved: allItems.filter((i) => i.approvalStatus === 'approved').length,
    rejected: allItems.filter((i) => i.approvalStatus === 'rejected').length,
    suspended: allItems.filter((i) => i.approvalStatus === 'suspended').length,
    verified: allItems.filter((i) => i.verificationStatus === 'verified').length,
    legacyReview: allItems.filter((i) => i.legacyVerificationReviewRequired).length,
  };
}

async function loadAllHydratedRiders(
  readStore: AdminRiderReadStore,
  emailLookup?: AdminAuthEmailLookup
): Promise<
  | { ok: true; items: AdminRiderApplicationItem[] }
  | AdminRiderServiceError
> {
  const ridersRes = await readStore.listRiders();
  if (ridersRes.error || !ridersRes.data) {
    return {
      ok: false,
      status: 500,
      code: 'riders_read_failed',
      error: 'Unable to load rider records from PostgreSQL.',
    };
  }

  const riders = ridersRes.data;
  if (riders.length === 0) {
    return { ok: true, items: [] };
  }

  const profileIdsToFetch: string[] = [];
  for (const r of riders) {
    profileIdsToFetch.push(r.profile_id);
    if (r.verified_by_admin_id) profileIdsToFetch.push(r.verified_by_admin_id);
    if (r.approved_by_admin_id) profileIdsToFetch.push(r.approved_by_admin_id);
  }

  const profilesRes = await readStore.listProfilesByIds(profileIdsToFetch);
  if (profilesRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'profiles_read_failed',
      error: 'Unable to load rider profile details from PostgreSQL.',
    };
  }

  const profilesById = new Map<
    string,
    Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>
  >();
  for (const p of profilesRes.data ?? []) {
    profilesById.set(p.id, p);
  }

  // Enrich Auth emails if lookup is supplied (for small-to-moderate pilot sets,
  // lookup all visible rider IDs so email search works accurately across the queue).
  const emailsById = emailLookup
    ? await emailLookup.getEmailsByUserIds(riders.map((r) => r.profile_id))
    : new Map<string, string | null>();

  const items = riders.map((rider) =>
    buildApplicationItem(rider, profilesById, emailsById)
  );

  return { ok: true, items };
}

export async function listAdminRiderApplicationsWithStore(
  readStore: AdminRiderReadStore,
  rawQuery: Record<string, unknown>,
  emailLookup?: AdminAuthEmailLookup
): Promise<
  | ({ ok: true } & AdminRiderApplicationsListResponse)
  | AdminRiderServiceError
> {
  const parsed = listApplicationsQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_query',
      error: parsed.error.issues[0]?.message ?? 'Invalid application filter parameters.',
    };
  }

  const query = parsed.data;
  const loaded = await loadAllHydratedRiders(readStore, emailLookup);
  if (!loaded.ok) {
    return loaded;
  }

  const queueItems = loaded.items.filter(isInApplicationQueue);
  const summary = computeApplicationSummary(queueItems);
  const pilotAreas = Array.from(
    new Set(loaded.items.map((item) => item.pilotAreaCode).filter(Boolean))
  ).sort();

  const filtered = queueItems
    .filter((item) => matchesApplicationFilter(item, query.filter))
    .filter((item) =>
      query.pilotArea ? item.pilotAreaCode === query.pilotArea : true
    )
    .filter((item) => matchesSearchTerm(item, query.search))
    .sort((a, b) => {
      const prioDiff = getApplicationQueuePriority(a) - getApplicationQueuePriority(b);
      if (prioDiff !== 0) return prioDiff;
      return (
        Date.parse(b.applicationSubmittedAt) - Date.parse(a.applicationSubmittedAt)
      );
    });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const safePage = Math.min(query.page, totalPages);
  const startIndex = (safePage - 1) * query.pageSize;
  const pageItems = filtered.slice(startIndex, startIndex + query.pageSize);

  return {
    ok: true,
    applications: pageItems,
    pagination: {
      page: safePage,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    summary,
    pilotAreas,
  };
}

export async function listAdminRidersWithStore(
  readStore: AdminRiderReadStore,
  rawQuery: Record<string, unknown>,
  emailLookup?: AdminAuthEmailLookup
): Promise<
  | ({ ok: true } & AdminRiderDirectoryListResponse)
  | AdminRiderServiceError
> {
  const parsed = listRidersQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_query',
      error: parsed.error.issues[0]?.message ?? 'Invalid rider directory filter parameters.',
    };
  }

  const query = parsed.data;
  const loaded = await loadAllHydratedRiders(readStore, emailLookup);
  if (!loaded.ok) {
    return loaded;
  }

  const summary = computeDirectorySummary(loaded.items);
  const pilotAreas = Array.from(
    new Set(loaded.items.map((item) => item.pilotAreaCode).filter(Boolean))
  ).sort();

  const filtered = loaded.items
    .filter((item) =>
      query.approvalStatus === 'all'
        ? true
        : item.approvalStatus === query.approvalStatus
    )
    .filter((item) =>
      query.verificationStatus === 'all'
        ? true
        : item.verificationStatus === query.verificationStatus
    )
    .filter((item) =>
      query.pilotArea ? item.pilotAreaCode === query.pilotArea : true
    )
    .filter((item) => matchesSearchTerm(item, query.search))
    .sort((a, b) => {
      const rank = (status: AdminRiderApplicationItem['approvalStatus']) => {
        if (status === 'pending_approval') return 0;
        if (status === 'approved') return 1;
        if (status === 'suspended') return 2;
        return 3;
      };
      const rDiff = rank(a.approvalStatus) - rank(b.approvalStatus);
      if (rDiff !== 0) return rDiff;
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });

  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / query.pageSize));
  const safePage = Math.min(query.page, totalPages);
  const startIndex = (safePage - 1) * query.pageSize;
  const pageItems = filtered.slice(startIndex, startIndex + query.pageSize);

  return {
    ok: true,
    riders: pageItems,
    pagination: {
      page: safePage,
      pageSize: query.pageSize,
      total,
      totalPages,
    },
    summary,
    pilotAreas,
  };
}

export async function getAdminRiderApplicationDetailWithStore(
  readStore: AdminRiderReadStore,
  profileId: string,
  emailLookup?: AdminAuthEmailLookup
): Promise<
  | { ok: true; application: AdminRiderApplicationDetail }
  | AdminRiderServiceError
> {
  if (!isValidUuid(profileId)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_profile_id',
      error: 'A valid rider profile UUID is required.',
    };
  }

  const [riderRes, historyRes] = await Promise.all([
    readStore.getRiderByProfileId(profileId),
    readStore.listVerificationHistory(profileId),
  ]);

  if (riderRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'rider_read_failed',
      error: 'Unable to load rider application record.',
    };
  }
  if (!riderRes.data) {
    return {
      ok: false,
      status: 404,
      code: 'rider_not_found',
      error: 'Rider application record was not found.',
    };
  }
  if (historyRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'history_read_failed',
      error: 'Unable to load rider verification history.',
    };
  }

  const rider = riderRes.data;
  const historyRows = historyRes.data ?? [];

  const profileIdsToFetch: string[] = [rider.profile_id];
  if (rider.verified_by_admin_id) profileIdsToFetch.push(rider.verified_by_admin_id);
  if (rider.approved_by_admin_id) profileIdsToFetch.push(rider.approved_by_admin_id);
  for (const h of historyRows) {
    if (h.actor_user_id) profileIdsToFetch.push(h.actor_user_id);
  }

  const [profilesRes, emailsById] = await Promise.all([
    readStore.listProfilesByIds(profileIdsToFetch),
    emailLookup
      ? emailLookup.getEmailsByUserIds([rider.profile_id])
      : Promise.resolve(new Map<string, string | null>()),
  ]);

  if (profilesRes.error) {
    return {
      ok: false,
      status: 500,
      code: 'profiles_read_failed',
      error: 'Unable to load related profile records.',
    };
  }

  const profilesById = new Map<
    string,
    Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>
  >();
  for (const p of profilesRes.data ?? []) {
    profilesById.set(p.id, p);
  }

  const baseItem = buildApplicationItem(rider, profilesById, emailsById);

  const history: AdminRiderHistoryEntry[] = historyRows.map((row) => ({
    id: row.id,
    riderProfileId: row.rider_profile_id,
    eventType: row.event_type,
    actorType: row.actor_type,
    actorUserId: row.actor_user_id,
    actorRole: row.actor_role,
    actorName: row.actor_user_id
      ? profilesById.get(row.actor_user_id)?.full_name ?? null
      : null,
    previousVerificationStatus: row.previous_verification_status,
    newVerificationStatus: row.new_verification_status,
    previousApprovalStatus: row.previous_approval_status,
    newApprovalStatus: row.new_approval_status,
    reason: row.reason,
    notes: row.notes,
    metadata: row.metadata ?? {},
    createdAt: row.created_at,
  }));

  // Resolve the administrator responsible for the most recent identity & eligibility checks
  let identityVerifiedByAdminName: string | null = null;
  let eligibilityVerifiedByAdminName: string | null = null;
  if (rider.identity_verified_at) {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i]?.eventType === 'identity_verified') {
        identityVerifiedByAdminName = history[i]?.actorName ?? null;
        break;
      }
    }
  }
  if (rider.eligibility_verified_at) {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i]?.eventType === 'eligibility_verified') {
        eligibilityVerifiedByAdminName = history[i]?.actorName ?? null;
        break;
      }
    }
  }

  return {
    ok: true,
    application: {
      ...baseItem,
      identityVerifiedByAdminName,
      eligibilityVerifiedByAdminName,
      history,
    },
  };
}

function mapReviewRpcError(error: {
  message?: string;
  code?: string;
}): AdminRiderServiceError {
  const rawMessage = typeof error.message === 'string' ? error.message : '';
  const lower = rawMessage.toLowerCase();
  const code = typeof error.code === 'string' ? error.code : '';

  if (lower.includes('rider record not found')) {
    return {
      ok: false,
      status: 404,
      code: 'rider_not_found',
      error: 'Rider application record was not found.',
    };
  }
  if (lower.includes('contact ownership must be verified')) {
    return {
      ok: false,
      status: 409,
      code: 'contact_not_verified',
      error:
        'Contact ownership must be verified via Auth before recording manual identity or eligibility checks.',
    };
  }
  if (lower.includes('rejected applications must be explicitly reopened')) {
    return {
      ok: false,
      status: 409,
      code: 'reopen_required',
      error:
        'Rejected applications must be explicitly reopened before performing verification checks.',
    };
  }
  if (lower.includes('identity is already verified')) {
    return {
      ok: false,
      status: 409,
      code: 'identity_already_verified',
      error: 'Rider identity check has already been recorded.',
    };
  }
  if (lower.includes('operating eligibility is already verified')) {
    return {
      ok: false,
      status: 409,
      code: 'eligibility_already_verified',
      error: 'Rider operating eligibility check has already been recorded.',
    };
  }
  if (lower.includes('verification is already completed')) {
    return {
      ok: false,
      status: 409,
      code: 'verification_already_completed',
      error: 'Full verification has already been completed for this rider.',
    };
  }
  if (lower.includes('contact, identity, and eligibility checks must all be completed')) {
    return {
      ok: false,
      status: 409,
      code: 'verification_checks_incomplete',
      error:
        'Contact ownership, identity, and operating eligibility checks must all be completed first.',
    };
  }
  if (lower.includes('verification is already rejected')) {
    return {
      ok: false,
      status: 409,
      code: 'verification_already_rejected',
      error: 'Verification is already rejected for this rider.',
    };
  }
  if (lower.includes('complete full verification before operational approval')) {
    return {
      ok: false,
      status: 409,
      code: 'verification_required_before_approval',
      error: 'Full verification must be completed before approving this rider.',
    };
  }
  if (lower.includes('only pending applications can be approved')) {
    return {
      ok: false,
      status: 409,
      code: 'not_pending_approval',
      error: 'Only riders awaiting approval can be approved.',
    };
  }
  if (lower.includes('only pending applications can be rejected')) {
    return {
      ok: false,
      status: 409,
      code: 'not_pending_approval',
      error: 'Only pending applications can be rejected.',
    };
  }
  if (lower.includes('only rejected applications or rejected verifications can be reopened')) {
    return {
      ok: false,
      status: 409,
      code: 'not_rejected',
      error: 'Only rejected applications or rejected verifications can be reopened.',
    };
  }
  if (lower.includes('only approved riders can be suspended')) {
    return {
      ok: false,
      status: 409,
      code: 'not_approved',
      error: 'Only currently approved riders can be suspended.',
    };
  }
  if (lower.includes('only suspended riders can be reinstated')) {
    return {
      ok: false,
      status: 409,
      code: 'not_suspended',
      error: 'Only suspended riders can be reinstated.',
    };
  }
  if (lower.includes('suspended riders must have completed verification before reinstatement')) {
    return {
      ok: false,
      status: 409,
      code: 'verification_required_before_reinstatement',
      error:
        'Suspended riders must complete fresh verification before they can be reinstated.',
    };
  }
  if (lower.includes('profile account is not active') || lower.includes('inactive account')) {
    return {
      ok: false,
      status: 409,
      code: 'inactive_rider_account',
      error: 'This action cannot be performed because the rider profile is not active.',
    };
  }
  if (lower.includes('at least 5 characters is required')) {
    return {
      ok: false,
      status: 400,
      code: 'reason_required',
      error: 'A clear reason of at least 5 characters is required for this action.',
    };
  }
  if (lower.includes('unsupported rider review action')) {
    return {
      ok: false,
      status: 400,
      code: 'unsupported_action',
      error: 'Unsupported administrative review action.',
    };
  }
  if (code === '42501') {
    return {
      ok: false,
      status: 403,
      code: 'review_forbidden',
      error: 'Active non-anonymous administrator authorization is required.',
    };
  }
  if (code === '22001' || code === '22023') {
    return {
      ok: false,
      status: 400,
      code: 'review_validation_failed',
      error: 'The requested review action cannot be applied to this rider in its current state.',
    };
  }

  return {
    ok: false,
    status: 500,
    code: 'review_rpc_failed',
    error: 'Unable to record the administrative review action right now.',
  };
}

function parseReviewRpcResult(
  data: unknown,
  expectedProfileId: string
): AdminRiderReviewRpcResult | null {
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return null;
  }
  const rec = row as Record<string, unknown>;
  if (
    typeof rec.rider_profile_id !== 'string' ||
    rec.rider_profile_id.toLowerCase() !== expectedProfileId.toLowerCase()
  ) {
    return null;
  }
  if (
    typeof rec.approval_status !== 'string' ||
    typeof rec.verification_status !== 'string' ||
    typeof rec.legacy_verification_review_required !== 'boolean' ||
    typeof rec.is_online !== 'boolean'
  ) {
    return null;
  }

  return {
    rider_profile_id: rec.rider_profile_id,
    approval_status: rec.approval_status as AdminRiderReviewRpcResult['approval_status'],
    verification_status:
      rec.verification_status as AdminRiderReviewRpcResult['verification_status'],
    identity_verified_at:
      typeof rec.identity_verified_at === 'string' ? rec.identity_verified_at : null,
    eligibility_verified_at:
      typeof rec.eligibility_verified_at === 'string' ? rec.eligibility_verified_at : null,
    verified_by_admin_id:
      typeof rec.verified_by_admin_id === 'string' ? rec.verified_by_admin_id : null,
    verified_at: typeof rec.verified_at === 'string' ? rec.verified_at : null,
    approved_by_admin_id:
      typeof rec.approved_by_admin_id === 'string' ? rec.approved_by_admin_id : null,
    approved_at: typeof rec.approved_at === 'string' ? rec.approved_at : null,
    legacy_verification_review_required: rec.legacy_verification_review_required,
    is_online: rec.is_online,
  };
}

/**
 * Validates and executes an authoritative administrative review transition through
 * Migration 0011's `public.admin_review_rider_application(...)` RPC.
 */
export async function executeAdminRiderReviewWithStore(params: {
  rpcStore: AdminRiderReviewRpcStore;
  readStore: AdminRiderReadStore;
  emailLookup?: AdminAuthEmailLookup;
  adminUserId: string;
  riderProfileId: string;
  rawBody: unknown;
  serverIpHash: string | null;
}): Promise<
  | {
      ok: true;
      reviewResult: AdminRiderReviewRpcResult;
      application: AdminRiderApplicationDetail | null;
    }
  | AdminRiderServiceError
> {
  if (!isValidUuid(params.adminUserId)) {
    return {
      ok: false,
      status: 403,
      code: 'invalid_admin_id',
      error: 'Verified administrator session is required.',
    };
  }

  if (!isValidUuid(params.riderProfileId)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_profile_id',
      error: 'A valid rider profile UUID is required.',
    };
  }

  const parsed = reviewActionPayloadSchema.safeParse(params.rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      status: 400,
      code: 'validation_failed',
      error: firstIssue?.message ?? 'Invalid administrative review request payload.',
    };
  }

  const { action, reason, notes } = parsed.data;
  const cleanReason = reason && reason.trim().length > 0 ? reason.trim() : null;
  const cleanNotes = notes && notes.trim().length > 0 ? notes.trim() : null;

  let rpcRes: { data: unknown; error: { message?: string; code?: string } | null };
  try {
    rpcRes = await params.rpcStore.reviewRiderApplication({
      p_admin_user_id: params.adminUserId,
      p_rider_profile_id: params.riderProfileId,
      p_action: action,
      p_reason: cleanReason,
      p_notes: cleanNotes,
      p_server_ip_hash: params.serverIpHash,
    });
  } catch {
    return {
      ok: false,
      status: 500,
      code: 'review_rpc_unexpected_error',
      error: 'Unexpected error while invoking rider review service.',
    };
  }

  if (rpcRes.error) {
    return mapReviewRpcError(rpcRes.error);
  }

  const reviewResult = parseReviewRpcResult(rpcRes.data, params.riderProfileId);
  if (!reviewResult) {
    return {
      ok: false,
      status: 500,
      code: 'review_rpc_malformed_response',
      error: 'Rider review service returned an unexpected response.',
    };
  }

  const detailRes = await getAdminRiderApplicationDetailWithStore(
    params.readStore,
    params.riderProfileId,
    params.emailLookup
  );

  return {
    ok: true,
    reviewResult,
    application: detailRes.ok ? detailRes.application : null,
  };
}
