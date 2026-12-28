'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  History,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { formatAdminDateTime } from '@/components/admin/types';
import {
  REASON_REQUIRED_ACTIONS,
  formatContactChannelLabel,
  formatHistoryEventLabel,
  formatRegistrationSourceLabel,
  formatReviewStageLabel,
  isContactOwnershipVerified,
  type AdminRiderApplicationDetail,
  type RiderReviewAction,
} from '@/lib/admin/rider-review-types';

interface RiderReviewDrawerProps {
  profileId: string | null;
  onClose: () => void;
  onReviewCompleted: (updated: AdminRiderApplicationDetail, message: string) => void;
}

interface ConfirmActionConfig {
  action: RiderReviewAction;
  title: string;
  description: string;
  confirmLabel: string;
  confirmVariant: 'primary' | 'accent' | 'danger' | 'success';
  requiresReason: boolean;
  warningText?: string;
}

function formatTimestamp(iso: string | null): string {
  return formatAdminDateTime(iso, 'Not recorded');
}

function getActionSuccessMessage(action: RiderReviewAction): string {
  switch (action) {
    case 'verify_identity':
      return 'Manual identity check recorded in verification history and audit log.';
    case 'verify_eligibility':
      return 'Manual motorcycle and operating eligibility check recorded.';
    case 'complete_verification':
      return 'Full verification completed and recorded.';
    case 'approve_rider':
      return 'Rider operationally approved. The rider remains offline until they independently go online.';
    case 'reject_application':
      return 'Rider application rejected and recorded in immutable audit history.';
    case 'reject_verification':
      return 'Verification rejected and recorded in immutable audit history.';
    case 'reopen_application':
      return 'Application reopened. Previous verification stamps were cleared for fresh manual checks.';
    case 'suspend_rider':
      return 'Rider operational access suspended and forced offline.';
    case 'reinstate_rider':
      return 'Rider operational access reinstated. The rider remains offline until they choose to go online.';
  }
}

export function RiderReviewDrawer({
  profileId,
  onClose,
  onReviewCompleted,
}: RiderReviewDrawerProps) {
  const [detail, setDetail] = useState<AdminRiderApplicationDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [confirmConfig, setConfirmConfig] = useState<ConfirmActionConfig | null>(null);
  const [reasonInput, setReasonInput] = useState('');

  const loadDetail = useCallback(async (targetId: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(`/api/admin/rider-applications/${targetId}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const text = await res.text();
      let payload: { application?: AdminRiderApplicationDetail; error?: string } | null = null;
      if (text) {
        try {
          payload = JSON.parse(text) as {
            application?: AdminRiderApplicationDetail;
            error?: string;
          };
        } catch {
          payload = null;
        }
      }
      if (!res.ok || !payload?.application) {
        setLoadError(
          payload?.error ||
            `Unable to load rider details (HTTP ${res.status}).`
        );
        return;
      }
      setDetail(payload.application);
    } catch {
      setLoadError('Network error while loading rider review details.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!profileId) {
      setDetail(null);
      setLoadError(null);
      setActionError(null);
      setActionSuccess(null);
      setReviewNotes('');
      setConfirmConfig(null);
      setReasonInput('');
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    setReviewNotes('');
    setConfirmConfig(null);
    setReasonInput('');
    void loadDetail(profileId);
  }, [profileId, loadDetail]);

  async function executeReviewAction(
    action: RiderReviewAction,
    reason?: string
  ) {
    if (!detail) return;
    setActionBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const bodyPayload: Record<string, unknown> = { action };
      const trimmedNotes = reviewNotes.trim();
      if (trimmedNotes.length > 0) {
        bodyPayload.notes = trimmedNotes;
      }
      if (reason && reason.trim().length > 0) {
        bodyPayload.reason = reason.trim();
      }

      const res = await fetch(
        `/api/admin/rider-applications/${detail.profileId}/review`,
        {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify(bodyPayload),
        }
      );

      const text = await res.text();
      let payload: {
        application?: AdminRiderApplicationDetail | null;
        error?: string;
      } | null = null;
      if (text) {
        try {
          payload = JSON.parse(text) as {
            application?: AdminRiderApplicationDetail | null;
            error?: string;
          };
        } catch {
          payload = null;
        }
      }

      if (!res.ok) {
        setActionError(
          payload?.error ||
            `Review action failed (HTTP ${res.status}).`
        );
        return;
      }

      setConfirmConfig(null);
      setReasonInput('');
      setReviewNotes('');

      const successMsg = getActionSuccessMessage(action);
      if (payload?.application) {
        setDetail(payload.application);
        setActionSuccess(successMsg);
        onReviewCompleted(payload.application, successMsg);
      } else {
        await loadDetail(detail.profileId);
        setActionSuccess(successMsg);
      }
    } catch {
      setActionError('Network error while submitting administrative review action.');
    } finally {
      setActionBusy(false);
    }
  }

  function openConfirmation(config: ConfirmActionConfig) {
    setActionError(null);
    setReasonInput('');
    setConfirmConfig(config);
  }

  const contactVerified = detail ? isContactOwnershipVerified(detail) : false;
  const isRejected =
    detail?.approvalStatus === 'rejected' || detail?.verificationStatus === 'rejected';
  const canVerifyIdentity = Boolean(
    detail &&
      contactVerified &&
      !isRejected &&
      !detail.identityVerifiedAt
  );
  const canVerifyEligibility = Boolean(
    detail &&
      contactVerified &&
      !isRejected &&
      !detail.eligibilityVerifiedAt
  );
  const canCompleteVerification = Boolean(
    detail &&
      contactVerified &&
      !isRejected &&
      detail.verificationStatus !== 'verified' &&
      detail.identityVerifiedAt &&
      detail.eligibilityVerifiedAt
  );
  const canApproveRider = Boolean(
    detail &&
      detail.approvalStatus === 'pending_approval' &&
      detail.verificationStatus === 'verified' &&
      detail.accountStatus === 'active'
  );
  const canRejectApplication = Boolean(
    detail && detail.approvalStatus === 'pending_approval'
  );
  const canRejectVerification = Boolean(
    detail && detail.verificationStatus !== 'rejected'
  );
  const canReopen = Boolean(
    detail &&
      (detail.approvalStatus === 'rejected' ||
        detail.verificationStatus === 'rejected') &&
      detail.accountStatus === 'active'
  );
  const canSuspend = Boolean(detail && detail.approvalStatus === 'approved');
  const canReinstate = Boolean(
    detail &&
      detail.approvalStatus === 'suspended' &&
      detail.verificationStatus === 'verified' &&
      detail.accountStatus === 'active'
  );

  const confirmReasonTooShort =
    Boolean(confirmConfig?.requiresReason) && reasonInput.trim().length < 5;

  return (
    <>
      <SlideOverDrawer
        open={Boolean(profileId)}
        onClose={onClose}
        title={detail?.fullName ?? 'Rider Application Review'}
        subtitle={
          detail
            ? `${formatReviewStageLabel(detail.reviewStage)} · ${detail.pilotAreaCode}`
            : 'Loading authoritative review record...'
        }
        widthClass="w-full sm:max-w-xl lg:max-w-[640px]"
        footer={
          detail ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {canRejectApplication && (
                  <Button
                    variant="outline-danger"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'reject_application',
                        title: 'Reject this rider application?',
                        description:
                          'Rejecting marks this pending application as rejected and keeps the rider offline. You can reopen it later if needed.',
                        confirmLabel: 'Confirm application rejection',
                        confirmVariant: 'danger',
                        requiresReason: true,
                      })
                    }
                  >
                    Reject application
                  </Button>
                )}

                {canRejectVerification && (
                  <Button
                    variant="outline-danger"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'reject_verification',
                        title: 'Reject rider verification?',
                        description:
                          detail.approvalStatus === 'approved'
                            ? 'Migration 0011 enforces that rejecting verification on an already approved rider ALSO atomically suspends their operational access and forces them offline.'
                            : 'Rejecting verification clears manual verification checks and marks this pending application as rejected.',
                        confirmLabel:
                          detail.approvalStatus === 'approved'
                            ? 'Reject verification & suspend rider'
                            : 'Confirm verification rejection',
                        confirmVariant: 'danger',
                        requiresReason: true,
                        warningText:
                          detail.approvalStatus === 'approved'
                            ? 'Explicit warning: This rider is currently APPROVED. Rejecting verification will immediately suspend their operational access and set is_online = false.'
                            : undefined,
                      })
                    }
                  >
                    Reject verification
                  </Button>
                )}

                {canSuspend && (
                  <Button
                    variant="outline-danger"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'suspend_rider',
                        title: 'Suspend this approved rider?',
                        description:
                          'Suspension removes operational access immediately, forces the rider offline, and appends an immutable audit record.',
                        confirmLabel: 'Confirm suspension',
                        confirmVariant: 'danger',
                        requiresReason: true,
                      })
                    }
                  >
                    Suspend rider
                  </Button>
                )}

                {canReopen && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'reopen_application',
                        title: 'Reopen application for fresh verification?',
                        description:
                          detail.approvalStatus === 'suspended'
                            ? 'Reopening clears previous verification stamps so fresh manual checks can be recorded. Because this rider is suspended, they will remain suspended until freshly verified and explicitly reinstated.'
                            : 'Reopening returns this application to pending review and clears all previous identity, eligibility, and verification stamps so checks must be performed again.',
                        confirmLabel: 'Confirm reopen',
                        confirmVariant: 'primary',
                        requiresReason: true,
                      })
                    }
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reopen application</span>
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                {detail.approvalStatus === 'suspended' && (
                  <Button
                    variant="success"
                    size="sm"
                    disabled={!canReinstate || actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'reinstate_rider',
                        title: 'Reinstate suspended rider?',
                        description:
                          'Reinstating restores operational approval. The rider will remain offline until they independently choose to go online in the rider portal.',
                        confirmLabel: 'Confirm reinstatement',
                        confirmVariant: 'success',
                        requiresReason: true,
                      })
                    }
                  >
                    Reinstate rider
                  </Button>
                )}

                {detail.approvalStatus === 'pending_approval' && (
                  <Button
                    variant="success"
                    size="sm"
                    disabled={!canApproveRider || actionBusy}
                    onClick={() =>
                      openConfirmation({
                        action: 'approve_rider',
                        title: 'Approve this verified okada rider?',
                        description:
                          'Approving grants operational rider eligibility under your administrator ID. The rider will remain offline (is_online = false) until they independently go online.',
                        confirmLabel: 'Confirm operational approval',
                        confirmVariant: 'success',
                        requiresReason: false,
                      })
                    }
                  >
                    <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Approve rider</span>
                  </Button>
                )}
              </div>
            </div>
          ) : undefined
        }
      >
        {loading && !detail ? (
          <div className="flex flex-col items-center justify-center py-12 text-center text-sm text-ink-muted">
            <RefreshCw className="h-5 w-5 animate-spin text-brand-navy" aria-hidden="true" />
            <p className="mt-3">Loading rider application and verification history...</p>
          </div>
        ) : loadError ? (
          <div className="space-y-4">
            <NoticeBanner tone="danger" title="Failed to load rider record">
              {loadError}
            </NoticeBanner>
            {profileId && (
              <Button variant="secondary" size="sm" onClick={() => loadDetail(profileId)}>
                Retry
              </Button>
            )}
          </div>
        ) : detail ? (
          <div className="space-y-6">
            {actionSuccess && (
              <NoticeBanner tone="success" title="Review decision recorded">
                {actionSuccess}
              </NoticeBanner>
            )}

            {actionError && (
              <NoticeBanner tone="danger" title="Review action blocked">
                {actionError}
              </NoticeBanner>
            )}

            {detail.legacyVerificationReviewRequired && (
              <NoticeBanner
                tone="warning"
                title="Legacy approved rider — verification review required"
              >
                This rider was approved under the legacy invitation flow before Migration 0011. You may record manual identity and operating eligibility checks and complete verification without re-approving them—completing verification preserves their existing approved status. Only an explicit rejection or suspension removes operational access.
              </NoticeBanner>
            )}

            {detail.approvalStatus === 'suspended' &&
              detail.verificationStatus !== 'verified' && (
                <NoticeBanner tone="info" title="Fresh verification required before reinstatement">
                  Reinstating a suspended rider requires completed verification.{' '}
                  {detail.verificationStatus === 'rejected'
                    ? 'Use "Reopen application" below to reset rejected verification stamps, then complete manual identity, eligibility, and full verification checks before reinstating.'
                    : 'Complete manual identity, operating eligibility, and full verification checks below to enable reinstatement.'}
                </NoticeBanner>
              )}

            {/* Applicant Identity & Contact */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Applicant identity &amp; contact
                </h3>
                <StatusTag tone={contactVerified ? 'success' : 'warning'}>
                  {formatContactChannelLabel(detail.contactVerificationChannel)}
                </StatusTag>
              </div>
              <dl className="divide-y divide-hairline rounded-xl border border-hairline bg-canvas/40 px-4 text-sm">
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Full name</dt>
                  <dd className="text-right font-semibold text-ink">{detail.fullName}</dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Email</dt>
                  <dd className="text-right font-medium text-ink">
                    {detail.email ?? 'Not available'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Phone number</dt>
                  <dd className="text-right font-mono text-xs text-ink tabular-nums">
                    {detail.phone ?? 'Not provided'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Verification channel</dt>
                  <dd className="text-right text-ink">
                    {formatContactChannelLabel(detail.contactVerificationChannel)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Contact verified at</dt>
                  <dd className="text-right text-xs text-ink tabular-nums">
                    {formatTimestamp(detail.contactVerifiedAt)}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Motorcycle Information */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                Motorcycle information
              </h3>
              <dl className="divide-y divide-hairline rounded-xl border border-hairline bg-canvas/40 px-4 text-sm">
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Plate number</dt>
                  <dd className="text-right font-mono font-semibold text-ink">
                    {detail.plateNumber ?? 'Not provided'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Motorcycle model</dt>
                  <dd className="text-right text-ink">
                    {detail.bikeModel ?? 'Not provided'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Colour</dt>
                  <dd className="text-right text-ink">
                    {detail.bikeColor ?? 'Not provided'}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Vehicle type</dt>
                  <dd className="text-right font-medium text-ink uppercase">
                    {detail.vehicleType}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Application Information */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                Application &amp; operational state
              </h3>
              <dl className="divide-y divide-hairline rounded-xl border border-hairline bg-canvas/40 px-4 text-sm">
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Pilot area</dt>
                  <dd className="text-right font-mono text-xs text-ink">
                    {detail.pilotAreaCode}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Submitted</dt>
                  <dd className="text-right text-xs text-ink tabular-nums">
                    {formatTimestamp(detail.applicationSubmittedAt)}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Registration source</dt>
                  <dd className="text-right text-ink">
                    {formatRegistrationSourceLabel(detail.registrationSource)}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Approval status</dt>
                  <dd>
                    <StatusTag
                      tone={
                        detail.approvalStatus === 'approved'
                          ? 'success'
                          : detail.approvalStatus === 'pending_approval'
                            ? 'warning'
                            : 'danger'
                      }
                    >
                      {detail.approvalStatus.replace(/_/g, ' ')}
                    </StatusTag>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Verification status</dt>
                  <dd>
                    <StatusTag
                      tone={
                        detail.verificationStatus === 'verified'
                          ? 'success'
                          : detail.verificationStatus === 'pending_review'
                            ? 'warning'
                            : 'danger'
                      }
                    >
                      {detail.verificationStatus.replace(/_/g, ' ')}
                    </StatusTag>
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-4 py-2.5">
                  <dt className="text-ink-muted">Availability</dt>
                  <dd>
                    <StatusTag tone={detail.isOnline ? 'success' : 'neutral'}>
                      {detail.isOnline ? 'Online' : 'Offline'}
                    </StatusTag>
                  </dd>
                </div>
                {detail.approvedAt && (
                  <div className="flex justify-between gap-4 py-2.5">
                    <dt className="text-ink-muted">Approved</dt>
                    <dd className="text-right text-xs text-ink tabular-nums">
                      {formatTimestamp(detail.approvedAt)}
                      {detail.approvedByAdminName ? ` · ${detail.approvedByAdminName}` : ''}
                    </dd>
                  </div>
                )}
                {detail.rejectionReason && (
                  <div className="py-2.5">
                    <dt className="text-xs font-semibold text-status-danger">
                      Latest rejection / suspension reason
                    </dt>
                    <dd className="mt-1 text-sm text-ink">{detail.rejectionReason}</dd>
                  </div>
                )}
                {detail.verificationNotes && (
                  <div className="py-2.5">
                    <dt className="text-xs font-semibold text-ink-muted">
                      Previous verification notes
                    </dt>
                    <dd className="mt-1 text-sm text-ink">{detail.verificationNotes}</dd>
                  </div>
                )}
              </dl>
            </section>

            {/* Manual Verification Checklist */}
            <section className="space-y-3">
              <div>
                <h3 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Manual administrative verification checklist
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                  Identity and motorcycle/operating eligibility checks are manual administrative checks performed by ZOGBEM staff (not external KYC or government database checks).
                </p>
              </div>

              {!contactVerified && (
                <NoticeBanner tone="warning" title="Contact ownership not verified">
                  Contact ownership is controlled strictly by Supabase Auth. Administrators cannot manually override unverified contact channels. Identity and operating eligibility checks remain blocked until the applicant verifies their email, Google account, or phone through Auth.
                </NoticeBanner>
              )}

              {/* Optional review note input (bounded 1,000 chars, privacy warning) */}
              <div className="space-y-1.5">
                <label
                  htmlFor="rider-review-notes"
                  className="block text-xs font-semibold text-ink"
                >
                  Optional review note (attached to next check or decision)
                </label>
                <textarea
                  id="rider-review-notes"
                  rows={2}
                  maxLength={1000}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  disabled={actionBusy}
                  placeholder="Record brief manual check observations (e.g. in-person plate & bike inspection completed at Tanke hub)."
                  className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-brand-navy focus:outline-none"
                />
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span>
                    Privacy rule: Do not record NIN, BVN, or confidential ID numbers in notes.
                  </span>
                  <span className="tabular-nums">{reviewNotes.length}/1000</span>
                </div>
              </div>

              <div className="space-y-2.5">
                {/* Step 1: Contact ownership */}
                <div className="flex items-start justify-between gap-3 rounded-xl border border-hairline bg-surface p-3.5">
                  <div className="flex items-start gap-2.5">
                    {contactVerified ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <Lock
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-warning"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-ink">
                        1. Contact ownership verified (Auth-enforced)
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {contactVerified
                          ? `${formatContactChannelLabel(detail.contactVerificationChannel)} · ${formatTimestamp(detail.contactVerifiedAt)}`
                          : 'Waiting for applicant Auth contact verification — cannot be manually overridden.'}
                      </p>
                    </div>
                  </div>
                  <StatusTag tone={contactVerified ? 'success' : 'warning'}>
                    {contactVerified ? 'Verified' : 'Pending'}
                  </StatusTag>
                </div>

                {/* Step 2: Identity manually checked */}
                <div className="flex flex-col gap-3 rounded-xl border border-hairline bg-surface p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2.5">
                    {detail.identityVerifiedAt ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock
                        className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-ink">
                        2. Identity manually checked
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {detail.identityVerifiedAt
                          ? `${formatTimestamp(detail.identityVerifiedAt)}${
                              detail.identityVerifiedByAdminName
                                ? ` · Checked by ${detail.identityVerifiedByAdminName}`
                                : ''
                            }`
                          : !contactVerified
                            ? 'Blocked until contact ownership is verified.'
                            : isRejected
                              ? 'Reopen application first to perform checks.'
                              : 'Awaiting manual administrative identity check.'}
                      </p>
                    </div>
                  </div>
                  {detail.identityVerifiedAt ? (
                    <StatusTag tone="success">Checked</StatusTag>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!canVerifyIdentity || actionBusy}
                      onClick={() => void executeReviewAction('verify_identity')}
                    >
                      Mark identity checked
                    </Button>
                  )}
                </div>

                {/* Step 3: Motorcycle & operating eligibility manually checked */}
                <div className="flex flex-col gap-3 rounded-xl border border-hairline bg-surface p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2.5">
                    {detail.eligibilityVerifiedAt ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock
                        className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-ink">
                        3. Motorcycle &amp; operating eligibility checked
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {detail.eligibilityVerifiedAt
                          ? `${formatTimestamp(detail.eligibilityVerifiedAt)}${
                              detail.eligibilityVerifiedByAdminName
                                ? ` · Checked by ${detail.eligibilityVerifiedByAdminName}`
                                : ''
                            }`
                          : !contactVerified
                            ? 'Blocked until contact ownership is verified.'
                            : isRejected
                              ? 'Reopen application first to perform checks.'
                              : 'Awaiting manual bike plate, model, and operating check.'}
                      </p>
                    </div>
                  </div>
                  {detail.eligibilityVerifiedAt ? (
                    <StatusTag tone="success">Checked</StatusTag>
                  ) : (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!canVerifyEligibility || actionBusy}
                      onClick={() => void executeReviewAction('verify_eligibility')}
                    >
                      Mark operating eligibility checked
                    </Button>
                  )}
                </div>

                {/* Step 4: Full verification completed */}
                <div className="flex flex-col gap-3 rounded-xl border border-hairline bg-surface p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2.5">
                    {detail.verificationStatus === 'verified' ? (
                      <ShieldCheck
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                        aria-hidden="true"
                      />
                    ) : detail.verificationStatus === 'rejected' ? (
                      <XCircle
                        className="mt-0.5 h-4 w-4 shrink-0 text-status-danger"
                        aria-hidden="true"
                      />
                    ) : (
                      <Clock
                        className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <p className="text-sm font-semibold text-ink">
                        4. Full verification completed
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted">
                        {detail.verificationStatus === 'verified'
                          ? `${formatTimestamp(detail.verifiedAt)}${
                              detail.verifiedByAdminName
                                ? ` · Verified by ${detail.verifiedByAdminName}`
                                : ''
                            }`
                          : canCompleteVerification
                            ? detail.legacyVerificationReviewRequired
                              ? 'All prerequisites satisfied. Completing verification preserves existing approved status.'
                              : 'All prerequisites satisfied. Completing verification unlocks the separate approval step.'
                            : 'Enabled only once contact, identity, and operating eligibility are all satisfied.'}
                      </p>
                    </div>
                  </div>
                  {detail.verificationStatus === 'verified' ? (
                    <StatusTag tone="success">Verified</StatusTag>
                  ) : (
                    <Button
                      variant="accent"
                      size="sm"
                      disabled={!canCompleteVerification || actionBusy}
                      onClick={() => void executeReviewAction('complete_verification')}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Complete verification</span>
                    </Button>
                  )}
                </div>
              </div>
            </section>

            {/* Chronological Verification History */}
            <section className="space-y-3">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-brand-navy" aria-hidden="true" />
                <h3 className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                  Chronological verification &amp; review history ({detail.history.length})
                </h3>
              </div>

              {detail.history.length === 0 ? (
                <p className="rounded-xl border border-hairline bg-canvas/40 p-4 text-xs text-ink-muted">
                  No verification history entries recorded yet.
                </p>
              ) : (
                <ol className="space-y-2.5">
                  {detail.history.map((entry) => (
                    <li
                      key={entry.id}
                      className="rounded-xl border border-hairline bg-surface p-3.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {formatHistoryEventLabel(entry.eventType)}
                        </span>
                        <span className="text-ink-muted tabular-nums">
                          {formatTimestamp(entry.createdAt)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-ink-muted">
                        <StatusTag
                          tone={
                            entry.actorType === 'admin'
                              ? 'navy'
                              : entry.actorType === 'rider'
                                ? 'neutral'
                                : 'warning'
                          }
                        >
                          {entry.actorType}
                        </StatusTag>
                        {entry.actorName && (
                          <span className="font-medium text-ink">{entry.actorName}</span>
                        )}
                        {entry.newVerificationStatus && (
                          <span>
                            Verification:{' '}
                            <strong className="text-ink">
                              {entry.newVerificationStatus.replace(/_/g, ' ')}
                            </strong>
                          </span>
                        )}
                        {entry.newApprovalStatus && (
                          <span>
                            Approval:{' '}
                            <strong className="text-ink">
                              {entry.newApprovalStatus.replace(/_/g, ' ')}
                            </strong>
                          </span>
                        )}
                      </div>
                      {entry.reason && (
                        <p className="mt-1.5 rounded-lg bg-canvas/70 px-2.5 py-1.5 text-ink">
                          <span className="font-semibold">Reason:</span> {entry.reason}
                        </p>
                      )}
                      {entry.notes && (
                        <p className="mt-1 text-ink-muted">
                          <span className="font-semibold text-ink">Notes:</span> {entry.notes}
                        </p>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        ) : null}
      </SlideOverDrawer>

      <ConfirmDialog
        open={Boolean(confirmConfig)}
        onClose={() => {
          if (!actionBusy) {
            setConfirmConfig(null);
            setReasonInput('');
          }
        }}
        onConfirm={() => {
          if (!confirmConfig) return;
          void executeReviewAction(
            confirmConfig.action,
            confirmConfig.requiresReason ? reasonInput : undefined
          );
        }}
        title={confirmConfig?.title ?? 'Confirm review decision'}
        description={confirmConfig?.description ?? ''}
        confirmLabel={confirmConfig?.confirmLabel ?? 'Confirm'}
        confirmVariant={confirmConfig?.confirmVariant ?? 'primary'}
        confirmDisabled={confirmReasonTooShort}
        busy={actionBusy}
      >
        <div className="space-y-3">
          {confirmConfig?.warningText && (
            <div className="flex items-start gap-2.5 rounded-xl border border-status-danger/30 bg-status-danger/5 p-3 text-xs text-status-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <p className="font-medium">{confirmConfig.warningText}</p>
            </div>
          )}

          {confirmConfig &&
            REASON_REQUIRED_ACTIONS.includes(confirmConfig.action) && (
              <div className="space-y-1.5">
                <label
                  htmlFor="confirm-review-reason"
                  className="block text-xs font-semibold text-ink"
                >
                  Administrative reason (required, 5–500 characters)
                </label>
                <textarea
                  id="confirm-review-reason"
                  rows={3}
                  maxLength={500}
                  value={reasonInput}
                  onChange={(e) => setReasonInput(e.target.value)}
                  placeholder="Enter a clear factual reason recorded in the immutable audit trail..."
                  className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-muted/70 focus:border-brand-navy focus:outline-none"
                />
                <div className="flex items-center justify-between text-[11px] text-ink-muted">
                  <span>
                    {reasonInput.trim().length < 5
                      ? `Enter at least ${5 - reasonInput.trim().length} more character(s).`
                      : 'Reason length satisfied.'}
                  </span>
                  <span className="tabular-nums">{reasonInput.trim().length}/500</span>
                </div>
              </div>
            )}

          {confirmConfig?.action === 'approve_rider' && (
            <div className="flex items-start gap-2.5 rounded-xl border border-hairline bg-canvas/50 p-3 text-xs text-ink-muted">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
              <p>
                Every approval decision is recorded in append-only{' '}
                <code className="font-mono">rider_verification_history</code> and{' '}
                <code className="font-mono">admin_audit_logs</code>.
              </p>
            </div>
          )}
        </div>
      </ConfirmDialog>
    </>
  );
}
