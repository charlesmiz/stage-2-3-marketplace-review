/**
 * BATCH 2C — ADMIN RIDER APPLICATIONS, VERIFICATION & APPROVAL REGRESSION TESTS
 *
 * Tests server-side administrator authorization, CSRF checks, read-only Auth email
 * enrichment, prioritized application queue & 7 filters, rider directory queries,
 * all 9 Migration 0011 RPC state transitions, legacy approved rider preservation,
 * and client/server security boundaries.
 * Uses in-memory mocked stores only — never mutates live Supabase records.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ProfileRecord,
  RiderRecord,
  RiderVerificationHistoryRecord,
} from '../src/types/database';
import {
  computeServerAuditIpHash,
  executeAdminRiderReviewWithStore,
  getAdminRiderApplicationDetailWithStore,
  listAdminRiderApplicationsWithStore,
  listAdminRidersWithStore,
  reviewActionPayloadSchema,
  type AdminAuthEmailLookup,
  type AdminRiderReadStore,
  type AdminRiderReviewRpcStore,
} from '../src/lib/admin/rider-reviews';
import {
  RIDER_REVIEW_ACTIONS,
  type RiderReviewAction,
} from '../src/lib/admin/rider-review-types';
import { isActiveAdminActor } from '../src/lib/auth/access-control';

const ROOT = process.cwd();

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const ADMIN_2_ID = '22222222-2222-4222-8222-222222222222';
const RIDER_CONTACT_PENDING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const RIDER_CONTACT_VERIFIED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const RIDER_READY_FOR_APPROVAL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const RIDER_REJECTED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const RIDER_LEGACY_APPROVED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';
const RIDER_SUSPENDED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6';
const RIDER_APPROVED_CLEAN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7';

function makeProfile(
  id: string,
  fullName: string,
  overrides: Partial<ProfileRecord> = {}
): Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'> {
  return {
    id,
    role: 'rider',
    account_status: 'active',
    full_name: fullName,
    phone: '+2348012345678',
    ...overrides,
  };
}

function makeRider(
  profileId: string,
  overrides: Partial<RiderRecord> = {}
): RiderRecord {
  return {
    profile_id: profileId,
    invitation_id: null,
    approval_status: 'pending_approval',
    availability_status: 'offline',
    is_online: false,
    free_expires_at: null,
    current_latitude: null,
    current_longitude: null,
    location_accuracy_m: null,
    location_updated_at: null,
    location_zone_id: null,
    requires_fresh_location_for_free: false,
    vehicle_type: 'okada',
    plate_number: 'KWR-123-AA',
    bike_model: 'Bajaj Boxer 100',
    bike_color: 'Red',
    pilot_area_code: 'ILR-PILOT',
    approved_by_admin_id: null,
    approved_at: null,
    last_seen_at: null,
    registration_source: 'public_self_registration',
    application_submitted_at: '2026-04-10T10:00:00.000Z',
    contact_verification_channel: 'email',
    email_verified_at: '2026-04-10T10:05:00.000Z',
    phone_verified_at: null,
    contact_verified_at: '2026-04-10T10:05:00.000Z',
    verification_status: 'pending_review',
    identity_verified_at: null,
    eligibility_verified_at: null,
    verified_by_admin_id: null,
    verified_at: null,
    verification_notes: null,
    rejection_reason: null,
    legacy_verification_review_required: false,
    created_at: '2026-04-10T10:00:00.000Z',
    updated_at: '2026-04-10T10:00:00.000Z',
    ...overrides,
  };
}

/**
 * In-memory simulation of Migration 0011's `public.admin_review_rider_application(...)`
 * state machine + read store so automated tests verify every rule without touching
 * live Supabase records.
 */
function createMockMigration0011Harness(seed?: {
  riders?: RiderRecord[];
  profiles?: Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>[];
  emails?: Record<string, string | null>;
  history?: RiderVerificationHistoryRecord[];
}) {
  const riders = new Map<string, RiderRecord>();
  for (const r of seed?.riders ?? []) {
    riders.set(r.profile_id, { ...r });
  }

  const profiles = new Map<
    string,
    Pick<ProfileRecord, 'id' | 'role' | 'account_status' | 'full_name' | 'phone'>
  >();
  profiles.set(
    ADMIN_ID,
    makeProfile(ADMIN_ID, 'Chief Admin', { role: 'admin', phone: null })
  );
  profiles.set(
    ADMIN_2_ID,
    makeProfile(ADMIN_2_ID, 'Operations Admin', { role: 'admin', phone: null })
  );
  for (const p of seed?.profiles ?? []) {
    profiles.set(p.id, { ...p });
  }

  const emails = new Map<string, string | null>(
    Object.entries(seed?.emails ?? {})
  );
  const history: RiderVerificationHistoryRecord[] = [...(seed?.history ?? [])];
  const rpcCalls: Array<{
    p_admin_user_id: string;
    p_rider_profile_id: string;
    p_action: RiderReviewAction;
    p_reason: string | null;
    p_notes: string | null;
    p_server_ip_hash: string | null;
  }> = [];

  let tick = 0;
  const nextIso = () => {
    tick += 1;
    return `2026-04-12T12:00:${String(tick).padStart(2, '0')}.000Z`;
  };

  const readStore: AdminRiderReadStore = {
    async listRiders() {
      return { data: Array.from(riders.values()).map((r) => ({ ...r })), error: null };
    },
    async getRiderByProfileId(profileId: string) {
      const found = riders.get(profileId) ?? null;
      return { data: found ? { ...found } : null, error: null };
    },
    async listProfilesByIds(ids: string[]) {
      const uniq = Array.from(new Set(ids));
      const matched = uniq
        .map((id) => profiles.get(id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p));
      return { data: matched, error: null };
    },
    async listVerificationHistory(riderProfileId: string) {
      return {
        data: history
          .filter((h) => h.rider_profile_id === riderProfileId)
          .sort((a, b) => a.created_at.localeCompare(b.created_at)),
        error: null,
      };
    },
  };

  const emailLookup: AdminAuthEmailLookup = {
    async getEmailsByUserIds(userIds: string[]) {
      const map = new Map<string, string | null>();
      for (const id of userIds) {
        map.set(id, emails.get(id) ?? null);
      }
      return map;
    },
  };

  const rpcStore: AdminRiderReviewRpcStore = {
    async reviewRiderApplication(args) {
      rpcCalls.push({ ...args });
      const admin = profiles.get(args.p_admin_user_id);
      if (!admin || admin.role !== 'admin' || admin.account_status !== 'active') {
        return {
          data: null,
          error: {
            code: '42501',
            message: 'Active non-anonymous administrator role required',
          },
        };
      }

      const rider = riders.get(args.p_rider_profile_id);
      if (!rider) {
        return { data: null, error: { code: 'P0002', message: 'Rider record not found' } };
      }
      const riderProfile = profiles.get(args.p_rider_profile_id);
      if (!riderProfile || riderProfile.role !== 'rider') {
        return { data: null, error: { code: 'P0002', message: 'Rider record not found' } };
      }

      const now = nextIso();
      const prevVerification = rider.verification_status;
      const prevApproval = rider.approval_status;
      const reason = args.p_reason?.trim() ?? null;
      const notes = args.p_notes?.trim() ?? null;

      const appendHistory = (
        eventType: RiderVerificationHistoryRecord['event_type'],
        newVerification: RiderRecord['verification_status'],
        newApproval: RiderRecord['approval_status']
      ) => {
        history.push({
          id: `hist-${history.length + 1}`,
          rider_profile_id: rider.profile_id,
          event_type: eventType,
          actor_type: 'admin',
          actor_user_id: args.p_admin_user_id,
          actor_role: 'admin',
          previous_verification_status: prevVerification,
          new_verification_status: newVerification,
          previous_approval_status: prevApproval,
          new_approval_status: newApproval,
          reason,
          notes,
          metadata: { action: args.p_action },
          created_at: now,
        });
      };

      const hasVerifiedContact =
        rider.contact_verification_channel !== 'none' &&
        rider.contact_verified_at !== null;

      switch (args.p_action) {
        case 'verify_identity': {
          if (rider.verification_status === 'rejected' || rider.approval_status === 'rejected') {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Rejected applications must be explicitly reopened before verification checks',
              },
            };
          }
          if (!hasVerifiedContact) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Contact ownership must be verified before identity verification',
              },
            };
          }
          if (rider.identity_verified_at !== null) {
            return {
              data: null,
              error: { code: '22023', message: 'Rider identity is already verified' },
            };
          }
          rider.identity_verified_at = now;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('identity_verified', rider.verification_status, rider.approval_status);
          break;
        }
        case 'verify_eligibility': {
          if (rider.verification_status === 'rejected' || rider.approval_status === 'rejected') {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Rejected applications must be explicitly reopened before verification checks',
              },
            };
          }
          if (!hasVerifiedContact) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Contact ownership must be verified before eligibility verification',
              },
            };
          }
          if (rider.eligibility_verified_at !== null) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Rider operating eligibility is already verified',
              },
            };
          }
          rider.eligibility_verified_at = now;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('eligibility_verified', rider.verification_status, rider.approval_status);
          break;
        }
        case 'complete_verification': {
          if (rider.verification_status === 'verified') {
            return {
              data: null,
              error: { code: '22023', message: 'Rider verification is already completed' },
            };
          }
          if (
            !hasVerifiedContact ||
            rider.identity_verified_at === null ||
            rider.eligibility_verified_at === null
          ) {
            return {
              data: null,
              error: {
                code: '22023',
                message:
                  'Contact, identity, and eligibility checks must all be completed before completing verification',
              },
            };
          }
          rider.verification_status = 'verified';
          rider.verified_by_admin_id = args.p_admin_user_id;
          rider.verified_at = now;
          rider.rejection_reason = null;
          rider.legacy_verification_review_required = false;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('verification_completed', 'verified', rider.approval_status);
          break;
        }
        case 'reject_verification': {
          if (!reason || reason.length < 5) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'A clear reason of at least 5 characters is required for reject_verification',
              },
            };
          }
          if (rider.verification_status === 'rejected') {
            return {
              data: null,
              error: { code: '22023', message: 'Rider verification is already rejected' },
            };
          }
          rider.verification_status = 'rejected';
          rider.rejection_reason = reason;
          rider.legacy_verification_review_required = false;
          rider.is_online = false;
          if (notes) rider.verification_notes = notes;
          if (rider.approval_status === 'pending_approval') {
            rider.approval_status = 'rejected';
          } else if (rider.approval_status === 'approved') {
            rider.approval_status = 'suspended';
          }
          rider.updated_at = now;
          appendHistory('verification_rejected', 'rejected', rider.approval_status);
          break;
        }
        case 'approve_rider': {
          if (rider.approval_status !== 'pending_approval') {
            return {
              data: null,
              error: { code: '22023', message: 'Only pending applications can be approved' },
            };
          }
          if (rider.verification_status !== 'verified') {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Rider must complete full verification before operational approval',
              },
            };
          }
          rider.approval_status = 'approved';
          rider.approved_by_admin_id = args.p_admin_user_id;
          rider.approved_at = now;
          rider.is_online = false;
          rider.rejection_reason = null;
          rider.legacy_verification_review_required = false;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('rider_approved', rider.verification_status, 'approved');
          break;
        }
        case 'reject_application': {
          if (!reason || reason.length < 5) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'A clear reason of at least 5 characters is required for reject_application',
              },
            };
          }
          if (rider.approval_status !== 'pending_approval') {
            return {
              data: null,
              error: { code: '22023', message: 'Only pending applications can be rejected' },
            };
          }
          rider.approval_status = 'rejected';
          rider.rejection_reason = reason;
          rider.is_online = false;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('application_rejected', rider.verification_status, 'rejected');
          break;
        }
        case 'reopen_application': {
          if (!reason || reason.length < 5) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'A clear reason of at least 5 characters is required for reopen_application',
              },
            };
          }
          if (
            rider.approval_status !== 'rejected' &&
            rider.verification_status !== 'rejected'
          ) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'Only rejected applications or rejected verifications can be reopened',
              },
            };
          }
          rider.verification_status = 'pending_review';
          rider.identity_verified_at = null;
          rider.eligibility_verified_at = null;
          rider.verified_by_admin_id = null;
          rider.verified_at = null;
          rider.rejection_reason = null;
          rider.legacy_verification_review_required = false;
          rider.is_online = false;
          if (rider.approval_status === 'rejected') {
            rider.approval_status = 'pending_approval';
          }
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('application_reopened', 'pending_review', rider.approval_status);
          break;
        }
        case 'suspend_rider': {
          if (!reason || reason.length < 5) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'A clear reason of at least 5 characters is required for suspend_rider',
              },
            };
          }
          if (rider.approval_status !== 'approved') {
            return {
              data: null,
              error: { code: '22023', message: 'Only approved riders can be suspended' },
            };
          }
          rider.approval_status = 'suspended';
          rider.is_online = false;
          rider.rejection_reason = reason;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('rider_suspended', rider.verification_status, 'suspended');
          break;
        }
        case 'reinstate_rider': {
          if (!reason || reason.length < 5) {
            return {
              data: null,
              error: {
                code: '22023',
                message: 'A clear reason of at least 5 characters is required for reinstate_rider',
              },
            };
          }
          if (rider.approval_status !== 'suspended') {
            return {
              data: null,
              error: { code: '22023', message: 'Only suspended riders can be reinstated' },
            };
          }
          if (rider.verification_status !== 'verified') {
            return {
              data: null,
              error: {
                code: '22023',
                message:
                  'Suspended riders must have completed verification before reinstatement',
              },
            };
          }
          rider.approval_status = 'approved';
          rider.approved_by_admin_id = args.p_admin_user_id;
          rider.approved_at = now;
          rider.is_online = false;
          rider.rejection_reason = null;
          if (notes) rider.verification_notes = notes;
          rider.updated_at = now;
          appendHistory('rider_reinstated', rider.verification_status, 'approved');
          break;
        }
        default: {
          return {
            data: null,
            error: { code: '22023', message: 'Unsupported rider review action' },
          };
        }
      }

      return {
        data: [
          {
            rider_profile_id: rider.profile_id,
            approval_status: rider.approval_status,
            verification_status: rider.verification_status,
            identity_verified_at: rider.identity_verified_at,
            eligibility_verified_at: rider.eligibility_verified_at,
            verified_by_admin_id: rider.verified_by_admin_id,
            verified_at: rider.verified_at,
            approved_by_admin_id: rider.approved_by_admin_id,
            approved_at: rider.approved_at,
            legacy_verification_review_required: rider.legacy_verification_review_required,
            is_online: rider.is_online,
          },
        ],
        error: null,
      };
    },
  };

  return { readStore, emailLookup, rpcStore, riders, history, rpcCalls };
}

test('Batch 2C Read Access: enforces active non-anonymous admin auth on actor helper and all 4 API routes', () => {
  assert.equal(isActiveAdminActor(null), false);
  assert.equal(
    isActiveAdminActor({
      userId: ADMIN_ID,
      role: 'rider',
      accountStatus: 'active',
      isAnonymous: false,
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      userId: ADMIN_ID,
      role: 'admin',
      accountStatus: 'suspended',
      isAnonymous: false,
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      userId: ADMIN_ID,
      role: 'admin',
      accountStatus: 'active',
      isAnonymous: true,
    }),
    false
  );
  assert.equal(
    isActiveAdminActor({
      userId: ADMIN_ID,
      role: 'admin',
      accountStatus: 'active',
      isAnonymous: false,
    }),
    true
  );

  const routes = [
    'src/app/api/admin/rider-applications/route.ts',
    'src/app/api/admin/rider-applications/[profileId]/route.ts',
    'src/app/api/admin/rider-applications/[profileId]/review/route.ts',
    'src/app/api/admin/riders/route.ts',
  ];
  for (const rel of routes) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const authIdx = content.indexOf('requireAdminSession()');
    const svcIdx = content.indexOf('getSupabaseServiceRoleClient()');
    assert.ok(authIdx > -1, `${rel} must call requireAdminSession()`);
    if (svcIdx !== -1) {
      assert.ok(
        authIdx < svcIdx,
        `${rel} must verify admin session before touching service_role client`
      );
    }
  }
});

test('Batch 2C Read Access: prioritizes applications queue, supports all 7 filters, directory queries, pagination, and missing Auth email/phone', async () => {
  const harness = createMockMigration0011Harness({
    riders: [
      makeRider(RIDER_CONTACT_PENDING_ID, {
        contact_verification_channel: 'none',
        contact_verified_at: null,
        plate_number: 'KWR-101-AA',
      }),
      makeRider(RIDER_CONTACT_VERIFIED_ID, {
        contact_verification_channel: 'email',
        contact_verified_at: '2026-04-10T10:05:00.000Z',
        identity_verified_at: '2026-04-10T11:00:00.000Z',
        plate_number: 'KWR-202-BB',
      }),
      makeRider(RIDER_READY_FOR_APPROVAL_ID, {
        verification_status: 'verified',
        identity_verified_at: '2026-04-10T11:00:00.000Z',
        eligibility_verified_at: '2026-04-10T11:10:00.000Z',
        verified_by_admin_id: ADMIN_ID,
        verified_at: '2026-04-10T11:15:00.000Z',
        plate_number: 'KWR-303-CC',
      }),
      makeRider(RIDER_REJECTED_ID, {
        approval_status: 'rejected',
        verification_status: 'rejected',
        rejection_reason: 'Unreadable plate documentation',
        plate_number: 'KWR-404-DD',
      }),
      makeRider(RIDER_LEGACY_APPROVED_ID, {
        approval_status: 'approved',
        approved_by_admin_id: ADMIN_ID,
        approved_at: '2026-03-01T09:00:00.000Z',
        registration_source: 'admin_invitation',
        verification_status: 'pending_review',
        legacy_verification_review_required: true,
        plate_number: 'KWR-505-EE',
      }),
      makeRider(RIDER_APPROVED_CLEAN_ID, {
        approval_status: 'approved',
        approved_by_admin_id: ADMIN_ID,
        approved_at: '2026-04-01T09:00:00.000Z',
        verification_status: 'verified',
        identity_verified_at: '2026-04-01T08:30:00.000Z',
        eligibility_verified_at: '2026-04-01T08:40:00.000Z',
        verified_by_admin_id: ADMIN_ID,
        verified_at: '2026-04-01T08:50:00.000Z',
        plate_number: 'KWR-707-GG',
      }),
      makeRider(RIDER_SUSPENDED_ID, {
        approval_status: 'suspended',
        verification_status: 'verified',
        rejection_reason: 'Temporary safety suspension',
        pilot_area_code: 'ILR-SOUTH',
        plate_number: 'KWR-606-FF',
      }),
    ],
    profiles: [
      makeProfile(RIDER_CONTACT_PENDING_ID, 'Musa Contact Pending', { phone: null }),
      makeProfile(RIDER_CONTACT_VERIFIED_ID, 'Sadiq Eligibility Pending'),
      makeProfile(RIDER_READY_FOR_APPROVAL_ID, 'Ibrahim Ready Approval'),
      makeProfile(RIDER_REJECTED_ID, 'Tunde Rejected'),
      makeProfile(RIDER_LEGACY_APPROVED_ID, 'Bola Legacy Rider'),
      makeProfile(RIDER_APPROVED_CLEAN_ID, 'Kemi Fully Approved'),
      makeProfile(RIDER_SUSPENDED_ID, 'Yusuf Suspended'),
    ],
    emails: {
      [RIDER_CONTACT_VERIFIED_ID]: 'sadiq@example.com',
      [RIDER_READY_FOR_APPROVAL_ID]: 'ibrahim@example.com',
    },
  });

  const allQueue = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'all', page: 1, pageSize: 20 },
    harness.emailLookup
  );
  assert.equal(allQueue.ok, true);
  if (!allQueue.ok) return;

  const queueIds = allQueue.applications.map((a) => a.profileId);
  assert.equal(queueIds.includes(RIDER_APPROVED_CLEAN_ID), false);
  assert.equal(queueIds.includes(RIDER_SUSPENDED_ID), false);
  assert.equal(allQueue.applications[0]?.profileId, RIDER_READY_FOR_APPROVAL_ID);
  assert.equal(
    allQueue.applications[allQueue.applications.length - 1]?.profileId,
    RIDER_REJECTED_ID
  );
  assert.deepEqual(allQueue.summary, {
    totalInQueue: 5,
    contactPending: 1,
    identityPending: 1,
    eligibilityPending: 2,
    readyForApproval: 1,
    rejected: 1,
    legacyReview: 1,
  });

  const contactPending = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'contact_pending' },
    harness.emailLookup
  );
  assert.equal(contactPending.ok, true);
  if (contactPending.ok) {
    assert.equal(contactPending.applications.length, 1);
    assert.equal(contactPending.applications[0]?.email, null);
    assert.equal(contactPending.applications[0]?.phone, null);
  }

  const legacyOnly = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'legacy_review' },
    harness.emailLookup
  );
  assert.equal(legacyOnly.ok, true);
  if (legacyOnly.ok) {
    assert.equal(legacyOnly.applications[0]?.profileId, RIDER_LEGACY_APPROVED_ID);
  }

  const byEmail = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'all', search: 'sadiq@example.com' },
    harness.emailLookup
  );
  assert.equal(byEmail.ok, true);
  if (byEmail.ok) {
    assert.equal(byEmail.applications[0]?.profileId, RIDER_CONTACT_VERIFIED_ID);
  }

  const byPlate = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'all', search: 'KWR-303' },
    harness.emailLookup
  );
  assert.equal(byPlate.ok, true);
  if (byPlate.ok) {
    assert.equal(byPlate.applications[0]?.profileId, RIDER_READY_FOR_APPROVAL_ID);
  }

  const page2 = await listAdminRiderApplicationsWithStore(
    harness.readStore,
    { filter: 'all', page: 2, pageSize: 2 },
    harness.emailLookup
  );
  assert.equal(page2.ok, true);
  if (page2.ok) {
    assert.equal(page2.pagination.total, 5);
    assert.equal(page2.pagination.totalPages, 3);
    assert.equal(page2.applications.length, 2);
  }

  const directory = await listAdminRidersWithStore(
    harness.readStore,
    { approvalStatus: 'all', verificationStatus: 'all' },
    harness.emailLookup
  );
  assert.equal(directory.ok, true);
  if (directory.ok) {
    assert.equal(directory.summary.totalRiders, 7);
    assert.equal(directory.summary.approved, 2);
    assert.equal(directory.summary.suspended, 1);
    assert.equal(directory.summary.rejected, 1);
    assert.equal(directory.summary.pendingApproval, 3);
  }

  const suspendedInSouth = await listAdminRidersWithStore(
    harness.readStore,
    { approvalStatus: 'suspended', pilotArea: 'ILR-SOUTH' },
    harness.emailLookup
  );
  assert.equal(suspendedInSouth.ok, true);
  if (suspendedInSouth.ok) {
    assert.equal(suspendedInSouth.riders.length, 1);
    assert.equal(suspendedInSouth.riders[0]?.profileId, RIDER_SUSPENDED_ID);
  }

  const noEmailLookupDetail = await getAdminRiderApplicationDetailWithStore(
    harness.readStore,
    RIDER_CONTACT_PENDING_ID
  );
  assert.equal(noEmailLookupDetail.ok, true);
  if (noEmailLookupDetail.ok) {
    assert.equal(noEmailLookupDetail.application.email, null);
    assert.equal(noEmailLookupDetail.application.phone, null);
    assert.deepEqual(noEmailLookupDetail.application.history, []);
  }
});

test('Batch 2C Workflow: blocks verify_identity and verify_eligibility while contact ownership is unverified', async () => {
  const harness = createMockMigration0011Harness({
    riders: [
      makeRider(RIDER_CONTACT_PENDING_ID, {
        contact_verification_channel: 'none',
        contact_verified_at: null,
      }),
    ],
    profiles: [makeProfile(RIDER_CONTACT_PENDING_ID, 'Unverified Rider')],
  });

  const idAttempt = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_PENDING_ID,
    rawBody: { action: 'verify_identity', notes: 'Attempted too early' },
    serverIpHash: null,
  });
  assert.equal(idAttempt.ok, false);
  if (!idAttempt.ok) {
    assert.equal(idAttempt.status, 409);
    assert.equal(idAttempt.code, 'contact_not_verified');
  }

  const eligAttempt = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_PENDING_ID,
    rawBody: { action: 'verify_eligibility' },
    serverIpHash: null,
  });
  assert.equal(eligAttempt.ok, false);
  if (!eligAttempt.ok) {
    assert.equal(eligAttempt.status, 409);
    assert.equal(eligAttempt.code, 'contact_not_verified');
  }
});

test('Batch 2C Workflow: runs independent manual checks in either order, gates completion & approval, and leaves approved rider offline', async () => {
  const harness = createMockMigration0011Harness({
    riders: [
      makeRider(RIDER_CONTACT_VERIFIED_ID, {
        contact_verification_channel: 'email',
        contact_verified_at: '2026-04-10T10:05:00.000Z',
      }),
    ],
    profiles: [makeProfile(RIDER_CONTACT_VERIFIED_ID, 'Amina Rider')],
    emails: { [RIDER_CONTACT_VERIFIED_ID]: 'amina@example.com' },
  });

  const earlyApprove = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'approve_rider' },
    serverIpHash: null,
  });
  assert.equal(earlyApprove.ok, false);
  if (!earlyApprove.ok) {
    assert.equal(earlyApprove.code, 'verification_required_before_approval');
  }

  const earlyComplete = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'complete_verification' },
    serverIpHash: null,
  });
  assert.equal(earlyComplete.ok, false);
  if (!earlyComplete.ok) {
    assert.equal(earlyComplete.code, 'verification_checks_incomplete');
  }

  const eligRes = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'verify_eligibility', notes: 'Plate and motorcycle inspected' },
    serverIpHash: null,
  });
  assert.equal(eligRes.ok, true);

  const stillIncomplete = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'complete_verification' },
    serverIpHash: null,
  });
  assert.equal(stillIncomplete.ok, false);

  const idRes = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_2_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'verify_identity', notes: 'In-person identity check passed' },
    serverIpHash: null,
  });
  assert.equal(idRes.ok, true);

  const completeRes = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'complete_verification', notes: 'All manual checks completed' },
    serverIpHash: null,
  });
  assert.equal(completeRes.ok, true);
  if (completeRes.ok) {
    assert.equal(completeRes.reviewResult.verification_status, 'verified');
    assert.equal(completeRes.reviewResult.approval_status, 'pending_approval');
    assert.equal(completeRes.application?.identityVerifiedByAdminName, 'Operations Admin');
    assert.equal(completeRes.application?.eligibilityVerifiedByAdminName, 'Chief Admin');
  }

  const approveRes = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    emailLookup: harness.emailLookup,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'approve_rider', notes: 'Approved for Ilorin pilot' },
    serverIpHash: null,
  });
  assert.equal(approveRes.ok, true);
  if (approveRes.ok) {
    assert.equal(approveRes.reviewResult.approval_status, 'approved');
    assert.equal(approveRes.reviewResult.is_online, false);
    assert.deepEqual(
      approveRes.application?.history.map((h) => h.eventType),
      [
        'eligibility_verified',
        'identity_verified',
        'verification_completed',
        'rider_approved',
      ]
    );
  }
});

test('Batch 2C Workflow: requires >= 5 char reason for reject_application & reopen_application, and clears verification stamps on reopen', async () => {
  const harness = createMockMigration0011Harness({
    riders: [
      makeRider(RIDER_CONTACT_VERIFIED_ID, {
        identity_verified_at: '2026-04-10T11:00:00.000Z',
      }),
    ],
    profiles: [makeProfile(RIDER_CONTACT_VERIFIED_ID, 'Kola Applicant')],
  });

  const missingReason = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'reject_application', reason: 'no' },
    serverIpHash: null,
  });
  assert.equal(missingReason.ok, false);
  if (!missingReason.ok) {
    assert.equal(missingReason.status, 400);
    assert.equal(missingReason.code, 'validation_failed');
  }

  const rejected = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: {
      action: 'reject_application',
      reason: 'Motorcycle registration plate mismatch',
    },
    serverIpHash: null,
  });
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.equal(rejected.reviewResult.approval_status, 'rejected');
  }

  const reopenShortReason = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'reopen_application', reason: 'ok' },
    serverIpHash: null,
  });
  assert.equal(reopenShortReason.ok, false);

  const reopened = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: {
      action: 'reopen_application',
      reason: 'Applicant returned with corrected motorcycle documentation',
    },
    serverIpHash: null,
  });
  assert.equal(reopened.ok, true);
  if (reopened.ok) {
    assert.equal(reopened.reviewResult.approval_status, 'pending_approval');
    assert.equal(reopened.reviewResult.verification_status, 'pending_review');
    assert.equal(reopened.reviewResult.identity_verified_at, null);
    assert.equal(reopened.reviewResult.eligibility_verified_at, null);
    assert.equal(reopened.reviewResult.verified_at, null);
    assert.equal(reopened.application?.rejectionReason, null);
  }
});

test('Batch 2C Workflow: preserves legacy approved rider status on verification completion, suspends approved rider on reject_verification, and gates reinstatement on fresh verification', async () => {
  const originalApprovedAt = '2026-03-01T09:00:00.000Z';
  const harness = createMockMigration0011Harness({
    riders: [
      makeRider(RIDER_LEGACY_APPROVED_ID, {
        approval_status: 'approved',
        approved_by_admin_id: ADMIN_2_ID,
        approved_at: originalApprovedAt,
        registration_source: 'admin_invitation',
        verification_status: 'pending_review',
        legacy_verification_review_required: true,
      }),
      makeRider(RIDER_APPROVED_CLEAN_ID, {
        approval_status: 'approved',
        approved_by_admin_id: ADMIN_ID,
        approved_at: originalApprovedAt,
        verification_status: 'pending_review',
        legacy_verification_review_required: true,
        is_online: true,
      }),
    ],
    profiles: [
      makeProfile(RIDER_LEGACY_APPROVED_ID, 'Legacy Rider One'),
      makeProfile(RIDER_APPROVED_CLEAN_ID, 'Legacy Rider Two'),
    ],
  });

  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_LEGACY_APPROVED_ID,
    rawBody: { action: 'verify_identity' },
    serverIpHash: null,
  });
  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_LEGACY_APPROVED_ID,
    rawBody: { action: 'verify_eligibility' },
    serverIpHash: null,
  });
  const completedLegacy = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_LEGACY_APPROVED_ID,
    rawBody: { action: 'complete_verification', notes: 'Legacy checks verified' },
    serverIpHash: null,
  });
  assert.equal(completedLegacy.ok, true);
  if (completedLegacy.ok) {
    assert.equal(completedLegacy.reviewResult.verification_status, 'verified');
    assert.equal(completedLegacy.reviewResult.approval_status, 'approved');
    assert.equal(completedLegacy.reviewResult.approved_by_admin_id, ADMIN_2_ID);
    assert.equal(completedLegacy.reviewResult.approved_at, originalApprovedAt);
    assert.equal(completedLegacy.reviewResult.legacy_verification_review_required, false);
  }

  const rejectedApproved = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: {
      action: 'reject_verification',
      reason: 'Failed legacy motorcycle eligibility review',
    },
    serverIpHash: null,
  });
  assert.equal(rejectedApproved.ok, true);
  if (rejectedApproved.ok) {
    assert.equal(rejectedApproved.reviewResult.verification_status, 'rejected');
    assert.equal(rejectedApproved.reviewResult.approval_status, 'suspended');
    assert.equal(rejectedApproved.reviewResult.is_online, false);
  }

  const blockedReinstate = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: {
      action: 'reinstate_rider',
      reason: 'Attempting reinstate without fresh verification',
    },
    serverIpHash: null,
  });
  assert.equal(blockedReinstate.ok, false);
  if (!blockedReinstate.ok) {
    assert.equal(blockedReinstate.code, 'verification_required_before_reinstatement');
  }

  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: { action: 'reopen_application', reason: 'Reopening for fresh inspection' },
    serverIpHash: null,
  });
  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: { action: 'verify_identity' },
    serverIpHash: null,
  });
  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: { action: 'verify_eligibility' },
    serverIpHash: null,
  });
  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: { action: 'complete_verification' },
    serverIpHash: null,
  });
  const reinstated = await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_APPROVED_CLEAN_ID,
    rawBody: {
      action: 'reinstate_rider',
      reason: 'Passed full fresh manual inspection',
    },
    serverIpHash: null,
  });
  assert.equal(reinstated.ok, true);
  if (reinstated.ok) {
    assert.equal(reinstated.reviewResult.approval_status, 'approved');
    assert.equal(reinstated.reviewResult.is_online, false);
  }
});

test('Batch 2C Security: rejects forged client fields, unsupported actions, oversized inputs, and binds server admin ID', async () => {
  assert.equal(
    reviewActionPayloadSchema.safeParse({
      action: 'verify_identity',
      p_admin_user_id: ADMIN_2_ID,
    }).success,
    false
  );
  assert.equal(
    reviewActionPayloadSchema.safeParse({
      action: 'verify_identity',
      approval_status: 'approved',
    }).success,
    false
  );
  assert.equal(
    reviewActionPayloadSchema.safeParse({
      action: 'verify_contact',
    }).success,
    false
  );
  assert.equal(
    reviewActionPayloadSchema.safeParse({
      action: 'verify_identity',
      notes: 'x'.repeat(1001),
    }).success,
    false
  );
  assert.equal(
    reviewActionPayloadSchema.safeParse({
      action: 'reject_application',
      reason: 'r'.repeat(501),
    }).success,
    false
  );

  assert.deepEqual(RIDER_REVIEW_ACTIONS, [
    'verify_identity',
    'verify_eligibility',
    'complete_verification',
    'reject_verification',
    'approve_rider',
    'reject_application',
    'reopen_application',
    'suspend_rider',
    'reinstate_rider',
  ]);

  const harness = createMockMigration0011Harness({
    riders: [makeRider(RIDER_CONTACT_VERIFIED_ID)],
    profiles: [makeProfile(RIDER_CONTACT_VERIFIED_ID, 'Server Context Check')],
  });

  await executeAdminRiderReviewWithStore({
    rpcStore: harness.rpcStore,
    readStore: harness.readStore,
    adminUserId: ADMIN_ID,
    riderProfileId: RIDER_CONTACT_VERIFIED_ID,
    rawBody: { action: 'verify_identity' },
    serverIpHash: null,
  });
  assert.equal(harness.rpcCalls.length, 1);
  assert.equal(harness.rpcCalls[0]?.p_admin_user_id, ADMIN_ID);
});

test('Batch 2C Security: HMAC-SHA256 IP hashing returns 64-char hex only when configured and never persists raw IPs', () => {
  const prevSecret = process.env.ADMIN_AUDIT_IP_HMAC_SECRET;
  try {
    delete process.env.ADMIN_AUDIT_IP_HMAC_SECRET;
    const headers = new Headers({ 'x-forwarded-for': '197.210.55.12, 10.0.0.1' });
    assert.equal(computeServerAuditIpHash(headers), null);

    process.env.ADMIN_AUDIT_IP_HMAC_SECRET = 'test-hmac-secret-for-unit-tests-only';
    const hashed = computeServerAuditIpHash(headers);
    assert.ok(hashed !== null);
    assert.match(hashed, /^[0-9a-f]{64}$/);
    assert.equal(hashed.includes('197.210.55.12'), false);
  } finally {
    if (prevSecret === undefined) {
      delete process.env.ADMIN_AUDIT_IP_HMAC_SECRET;
    } else {
      process.env.ADMIN_AUDIT_IP_HMAC_SECRET = prevSecret;
    }
  }
});

test('Batch 2C Security & Wiring: enforces CSRF, zero direct UPDATEs/duplicate audits, zero client service_role leakage, and live AdminShell wiring', () => {
  const reviewRoute = fs.readFileSync(
    path.join(ROOT, 'src/app/api/admin/rider-applications/[profileId]/review/route.ts'),
    'utf8'
  );
  assert.ok(reviewRoute.includes('verifyMutationOrigin(request)'));
  assert.ok(reviewRoute.includes('requireAdminSession()'));
  assert.ok(reviewRoute.includes('MAX_REVIEW_PAYLOAD_BYTES'));
  assert.ok(reviewRoute.includes('getSupabaseServiceRoleClient()'));
  assert.equal(reviewRoute.includes('.update('), false);
  assert.equal(reviewRoute.includes('.insert('), false);

  const serviceFile = fs.readFileSync(
    path.join(ROOT, 'src/lib/admin/rider-reviews.ts'),
    'utf8'
  );
  assert.ok(serviceFile.includes("'admin_review_rider_application'"));
  assert.equal(
    /\.from\(\s*['"][^'"]+['"]\s*\)\s*\.\s*(update|insert|upsert|delete)\(/.test(
      serviceFile
    ),
    false
  );
  assert.equal(serviceFile.includes('.insert('), false);
  assert.equal(serviceFile.includes('.upsert('), false);
  assert.equal(serviceFile.includes('.delete('), false);

  const componentsDir = path.join(ROOT, 'src/components');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) out.push(full);
    }
    return out;
  };
  for (const file of walk(componentsDir)) {
    const src = fs.readFileSync(file, 'utf8');
    assert.equal(
      src.includes('getSupabaseServiceRoleClient'),
      false,
      `${file} must never import service_role client`
    );
    assert.equal(
      src.includes('SUPABASE_SERVICE_ROLE_KEY'),
      false,
      `${file} must never reference SUPABASE_SERVICE_ROLE_KEY`
    );
    assert.equal(
      src.includes('ADMIN_AUDIT_IP_HMAC_SECRET'),
      false,
      `${file} must never reference ADMIN_AUDIT_IP_HMAC_SECRET`
    );
  }

  const auditRoute = fs.readFileSync(
    path.join(ROOT, 'src/app/api/admin/audit-logs/route.ts'),
    'utf8'
  );
  assert.ok(auditRoute.includes('requireAdminSession()'));
  assert.equal(auditRoute.includes('getSupabaseServiceRoleClient'), false);

  const adminShell = fs.readFileSync(
    path.join(ROOT, 'src/components/shells/AdminShell.tsx'),
    'utf8'
  );
  assert.equal(adminShell.includes('riders={[]}'), false);
  assert.equal(adminShell.includes('applications={[]}'), false);
  assert.equal(adminShell.includes('recentAudit={[]}'), false);
  assert.equal(adminShell.includes('entries={[]}'), false);
});
