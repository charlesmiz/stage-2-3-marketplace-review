import type {
  AccountStatus,
  AppRole,
  RiderApprovalStatus,
  RiderContactVerificationChannel,
  RiderHistoryActorType,
  RiderRegistrationSource,
  RiderVerificationEventType,
  RiderVerificationStatus,
} from '@/types/database';

/**
 * Exact authoritative action names enforced by Migration 0011
 * `public.admin_review_rider_application(...)`.
 */
export const RIDER_REVIEW_ACTIONS = [
  'verify_identity',
  'verify_eligibility',
  'complete_verification',
  'reject_verification',
  'approve_rider',
  'reject_application',
  'reopen_application',
  'suspend_rider',
  'reinstate_rider',
] as const;

export type RiderReviewAction = (typeof RIDER_REVIEW_ACTIONS)[number];

/**
 * Actions that require a meaningful administrative reason (5–500 characters)
 * as enforced by Migration 0011.
 */
export const REASON_REQUIRED_ACTIONS: readonly RiderReviewAction[] = [
  'reject_verification',
  'reject_application',
  'reopen_application',
  'suspend_rider',
  'reinstate_rider',
];

export type ApplicationQueueFilter =
  | 'all'
  | 'contact_pending'
  | 'identity_pending'
  | 'eligibility_pending'
  | 'ready_for_approval'
  | 'rejected'
  | 'legacy_review';

export type RiderDirectoryApprovalFilter =
  | 'all'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'suspended';

export type RiderDirectoryVerificationFilter =
  | 'all'
  | 'pending_review'
  | 'verified'
  | 'rejected';

export type ApplicationReviewStage =
  | 'contact_pending'
  | 'identity_pending'
  | 'eligibility_pending'
  | 'ready_to_complete_verification'
  | 'ready_for_approval'
  | 'legacy_review_required'
  | 'approved'
  | 'rejected'
  | 'suspended';

export interface AdminRiderApplicationItem {
  profileId: string;
  fullName: string;
  accountStatus: AccountStatus;
  email: string | null;
  phone: string | null;
  contactVerificationChannel: RiderContactVerificationChannel;
  emailVerifiedAt: string | null;
  phoneVerifiedAt: string | null;
  contactVerifiedAt: string | null;
  registrationSource: RiderRegistrationSource;
  pilotAreaCode: string;
  vehicleType: 'okada';
  plateNumber: string | null;
  bikeModel: string | null;
  bikeColor: string | null;
  applicationSubmittedAt: string;
  approvalStatus: RiderApprovalStatus;
  verificationStatus: RiderVerificationStatus;
  identityVerifiedAt: string | null;
  eligibilityVerifiedAt: string | null;
  verifiedByAdminId: string | null;
  verifiedByAdminName: string | null;
  verifiedAt: string | null;
  approvedByAdminId: string | null;
  approvedByAdminName: string | null;
  approvedAt: string | null;
  rejectionReason: string | null;
  verificationNotes: string | null;
  legacyVerificationReviewRequired: boolean;
  isOnline: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
  reviewStage: ApplicationReviewStage;
}

export interface AdminRiderHistoryEntry {
  id: string;
  riderProfileId: string;
  eventType: RiderVerificationEventType;
  actorType: RiderHistoryActorType;
  actorUserId: string | null;
  actorRole: AppRole | null;
  actorName: string | null;
  previousVerificationStatus: RiderVerificationStatus | null;
  newVerificationStatus: RiderVerificationStatus | null;
  previousApprovalStatus: RiderApprovalStatus | null;
  newApprovalStatus: RiderApprovalStatus | null;
  reason: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminRiderApplicationDetail extends AdminRiderApplicationItem {
  identityVerifiedByAdminName: string | null;
  eligibilityVerifiedByAdminName: string | null;
  history: AdminRiderHistoryEntry[];
}

export interface AdminRiderApplicationSummaryCounts {
  totalInQueue: number;
  contactPending: number;
  identityPending: number;
  eligibilityPending: number;
  readyForApproval: number;
  rejected: number;
  legacyReview: number;
}

export interface AdminRiderDirectorySummaryCounts {
  totalRiders: number;
  pendingApproval: number;
  approved: number;
  rejected: number;
  suspended: number;
  verified: number;
  legacyReview: number;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface AdminRiderApplicationsListResponse {
  applications: AdminRiderApplicationItem[];
  pagination: PaginationMeta;
  summary: AdminRiderApplicationSummaryCounts;
  pilotAreas: string[];
}

export interface AdminRiderDirectoryListResponse {
  riders: AdminRiderApplicationItem[];
  pagination: PaginationMeta;
  summary: AdminRiderDirectorySummaryCounts;
  pilotAreas: string[];
}

export interface AdminRiderReviewRpcResult {
  rider_profile_id: string;
  approval_status: RiderApprovalStatus;
  verification_status: RiderVerificationStatus;
  identity_verified_at: string | null;
  eligibility_verified_at: string | null;
  verified_by_admin_id: string | null;
  verified_at: string | null;
  approved_by_admin_id: string | null;
  approved_at: string | null;
  legacy_verification_review_required: boolean;
  is_online: boolean;
}

export function isContactOwnershipVerified(
  item: Pick<
    AdminRiderApplicationItem,
    'contactVerificationChannel' | 'contactVerifiedAt'
  >
): boolean {
  return (
    item.contactVerificationChannel !== 'none' &&
    Boolean(item.contactVerifiedAt)
  );
}

/**
 * Derives a clear human-oriented queue stage from authoritative Migration 0011 fields.
 * Pure display helper — never replaces database-enforced transitions.
 */
export function deriveApplicationReviewStage(
  item: Pick<
    AdminRiderApplicationItem,
    | 'approvalStatus'
    | 'verificationStatus'
    | 'contactVerificationChannel'
    | 'contactVerifiedAt'
    | 'identityVerifiedAt'
    | 'eligibilityVerifiedAt'
    | 'legacyVerificationReviewRequired'
  >
): ApplicationReviewStage {
  if (item.approvalStatus === 'rejected') {
    return 'rejected';
  }
  if (item.approvalStatus === 'suspended') {
    return 'suspended';
  }
  if (item.approvalStatus === 'approved') {
    return item.legacyVerificationReviewRequired
      ? 'legacy_review_required'
      : 'approved';
  }

  // Pending approval workflow
  if (item.verificationStatus === 'rejected') {
    return 'rejected';
  }
  if (item.verificationStatus === 'verified') {
    return 'ready_for_approval';
  }
  if (!isContactOwnershipVerified(item)) {
    return 'contact_pending';
  }
  if (!item.identityVerifiedAt) {
    return 'identity_pending';
  }
  if (!item.eligibilityVerifiedAt) {
    return 'eligibility_pending';
  }
  return 'ready_to_complete_verification';
}

export function formatReviewStageLabel(stage: ApplicationReviewStage): string {
  switch (stage) {
    case 'contact_pending':
      return 'Contact pending';
    case 'identity_pending':
      return 'Identity review';
    case 'eligibility_pending':
      return 'Eligibility review';
    case 'ready_to_complete_verification':
      return 'Ready to verify';
    case 'ready_for_approval':
      return 'Ready for approval';
    case 'legacy_review_required':
      return 'Legacy review';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'suspended':
      return 'Suspended';
  }
}

export function formatContactChannelLabel(
  channel: RiderContactVerificationChannel
): string {
  switch (channel) {
    case 'google':
      return 'Google OAuth';
    case 'email':
      return 'Verified Email';
    case 'phone':
      return 'Verified Phone';
    case 'none':
      return 'Unverified';
  }
}

export function formatRegistrationSourceLabel(
  source: RiderRegistrationSource
): string {
  return source === 'admin_invitation'
    ? 'Legacy Admin Invitation'
    : 'Public Self-Registration';
}

export function formatHistoryEventLabel(
  eventType: RiderVerificationEventType
): string {
  switch (eventType) {
    case 'legacy_migrated':
      return 'Legacy rider migrated to open verification model';
    case 'application_submitted':
      return 'Public rider application submitted';
    case 'application_updated':
      return 'Application details updated by applicant';
    case 'contact_verified':
      return 'Contact ownership verified via Auth';
    case 'identity_verified':
      return 'Identity manually checked by admin';
    case 'eligibility_verified':
      return 'Motorcycle & operating eligibility checked by admin';
    case 'verification_completed':
      return 'Full verification completed';
    case 'verification_rejected':
      return 'Verification rejected';
    case 'rider_approved':
      return 'Rider operationally approved';
    case 'application_rejected':
      return 'Application rejected';
    case 'application_reopened':
      return 'Application reopened for fresh verification';
    case 'rider_suspended':
      return 'Rider operational access suspended';
    case 'rider_reinstated':
      return 'Rider operational access reinstated';
  }
}
