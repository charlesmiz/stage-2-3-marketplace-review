'use client';

import { useState } from 'react';
import { Clock, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { TimelineStepper, type TimelineStepItem } from '@/components/ui/TimelineStepper';
import type {
  RiderApprovalStatus,
  RiderContactVerificationChannel,
  RiderVerificationStatus,
} from '@/types/database';

interface RiderApplicationStatusProps {
  fullName: string | null;
  approvalStatus: RiderApprovalStatus | null;
  verificationStatus?: RiderVerificationStatus | null;
  contactVerificationChannel?: RiderContactVerificationChannel | null;
  legacyVerificationReviewRequired?: boolean;
  rejectionReason?: string | null;
  pilotAreaCode?: string | null;
  plateNumber: string | null;
  busy: boolean;
  onSignOut: () => void;
  onRefresh?: () => void;
}

function formatVerificationStatus(status: RiderVerificationStatus | null): string {
  switch (status) {
    case 'pending_review':
      return 'Pending administrator verification review';
    case 'verified':
      return 'Verification complete';
    case 'rejected':
      return 'Verification not passed';
    default:
      return 'Pending review';
  }
}

function formatContactChannel(
  channel: RiderContactVerificationChannel | null
): string {
  switch (channel) {
    case 'google':
      return 'Verified via Google';
    case 'email':
      return 'Verified via email';
    case 'phone':
      return 'Verified via phone';
    case 'none':
    default:
      return 'Not verified';
  }
}

/**
 * Corrected R03 — Rider Application Status.
 * Strictly prohibits operational Free/Busy, GPS, or ride-request controls while unapproved.
 * Surfaces Migration 0011 verification status, contact verification channel, and safe contact sync.
 */
export function RiderApplicationStatus({
  fullName,
  approvalStatus,
  verificationStatus = null,
  contactVerificationChannel = null,
  legacyVerificationReviewRequired = false,
  rejectionReason = null,
  pilotAreaCode = null,
  plateNumber,
  busy,
  onSignOut,
  onRefresh,
}: RiderApplicationStatusProps) {
  const [syncingContact, setSyncingContact] = useState(false);
  const [syncNotice, setSyncNotice] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);

  const isPending = !approvalStatus || approvalStatus === 'pending_approval';
  const isRejected = approvalStatus === 'rejected';
  const isSuspended = approvalStatus === 'suspended';

  const contactVerified =
    contactVerificationChannel !== null && contactVerificationChannel !== 'none';
  const verificationPassed = verificationStatus === 'verified';
  const verificationRejected = verificationStatus === 'rejected';

  const steps: TimelineStepItem[] = [
    {
      id: 'submitted',
      label: 'Application submitted',
      description: 'Your rider account record is registered in ZOGBEM.',
      state: 'complete',
    },
    {
      id: 'contact',
      label: 'Contact ownership verified',
      description: contactVerified
        ? `${formatContactChannel(contactVerificationChannel)}.`
        : 'Verified email or Google contact ownership is required.',
      state: verificationRejected
        ? 'blocked'
        : contactVerified
          ? 'complete'
          : 'current',
    },
    {
      id: 'eligibility',
      label: 'Identity & okada eligibility review',
      description:
        'Administrator verification of identity, phone, motorcycle plate, and pilot operating eligibility.',
      state: verificationRejected || isRejected
        ? 'blocked'
        : verificationPassed
          ? 'complete'
          : contactVerified
            ? 'current'
            : 'upcoming',
    },
    {
      id: 'approval',
      label: 'Administrator approval decision',
      description: isSuspended
        ? 'Operational access is currently suspended by an administrator.'
        : isRejected
          ? 'Application was not approved for operational access.'
          : 'An active administrator must approve your account before marketplace access unlocks.',
      state: isPending
        ? verificationPassed
          ? 'current'
          : 'upcoming'
        : 'blocked',
    },
  ];

  async function handleContactSync() {
    setSyncingContact(true);
    setSyncNotice(null);
    try {
      const res = await fetch('/api/rider/contact-sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setSyncNotice({
          tone: res.status === 409 ? 'warning' : 'danger',
          message:
            data?.error || 'Unable to refresh contact verification right now.',
        });
        return;
      }

      setSyncNotice({
        tone: 'success',
        message: data?.contact?.updated
          ? 'Contact verification status synchronized with your Auth account.'
          : 'Contact verification is already up to date.',
      });
      onRefresh?.();
    } catch {
      setSyncNotice({
        tone: 'danger',
        message: 'Network error while refreshing contact verification.',
      });
    } finally {
      setSyncingContact(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <section
        className={`rounded-2xl border p-6 ${
          isPending
            ? 'border-status-warning-border bg-status-warning-soft'
            : 'border-status-danger-border bg-status-danger-soft'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {isPending ? (
              <Clock className="h-5 w-5 text-status-warning" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-5 w-5 text-status-danger" aria-hidden="true" />
            )}
            <StatusTag tone={isPending ? 'warning' : 'danger'}>
              {isPending
                ? 'Pending approval'
                : isSuspended
                  ? 'Account suspended'
                  : 'Application not approved'}
            </StatusTag>
          </div>
          <span className="text-xs font-medium text-ink-muted">Okada Rider</span>
        </div>

        <h1 className="mt-3 text-2xl font-bold tracking-tight text-ink">
          {isPending
            ? "We're reviewing your application."
            : isSuspended
              ? 'Your rider access is suspended.'
              : 'Your application was not approved.'}
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
          {isPending
            ? 'Registration does not grant operational access. Once verification is complete and an active administrator approves your account, your rider dashboard will unlock automatically.'
            : 'Operational marketplace tools remain locked until an active administrator restores or approves your rider profile.'}
        </p>
      </section>

      {rejectionReason && (isRejected || isSuspended) && (
        <NoticeBanner tone="danger" title="Administrator review note">
          {rejectionReason}
        </NoticeBanner>
      )}

      {legacyVerificationReviewRequired && (
        <NoticeBanner tone="warning" title="Legacy verification review required">
          Your rider record requires administrator verification review before operational access can be granted.
        </NoticeBanner>
      )}

      <SurfaceCard
        kicker="Verification Progress"
        title="Approval checklist"
        description="Operational controls (Free/Busy mode and ride requests) remain disabled until all steps pass."
      >
        <TimelineStepper steps={steps} orientation="vertical" />
      </SurfaceCard>

      <SurfaceCard kicker="Application Summary" title="Registered rider details">
        <dl className="space-y-2.5 text-sm">
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Applicant name</dt>
            <dd className="font-medium text-ink">{fullName ?? 'Rider'}</dd>
          </div>
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Verification status</dt>
            <dd className="text-right font-medium text-ink">
              {formatVerificationStatus(verificationStatus)}
            </dd>
          </div>
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Verified contact channel</dt>
            <dd className="text-right font-medium text-ink">
              {formatContactChannel(contactVerificationChannel)}
            </dd>
          </div>
          {pilotAreaCode && (
            <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
              <dt className="text-ink-muted">Pilot operating area</dt>
              <dd className="font-mono text-ink">{pilotAreaCode}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Vehicle category</dt>
            <dd className="font-medium text-ink">Okada (motorcycle only)</dd>
          </div>
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Plate number</dt>
            <dd className="font-mono text-ink">{plateNumber ?? 'Pending verification'}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">Operational status</dt>
            <dd className="font-semibold text-status-warning">
              Locked until approved
            </dd>
          </div>
        </dl>

        {syncNotice && (
          <div className="mt-4">
            <NoticeBanner tone={syncNotice.tone} title="Contact verification sync">
              {syncNotice.message}
            </NoticeBanner>
          </div>
        )}

        <div className="mt-4">
          <NoticeBanner tone="info" title="Server-enforced approval gate">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand-navy" aria-hidden="true" />
              Row Level Security prevents unapproved accounts from reading customer ride requests or sending offers.
            </span>
          </NoticeBanner>
        </div>

        <div className="mt-5 flex flex-col gap-3 border-t border-hairline pt-4 sm:flex-row">
          <Button
            type="button"
            variant="secondary"
            fullWidth
            onClick={handleContactSync}
            disabled={busy || syncingContact}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>
              {syncingContact
                ? 'Refreshing contact status...'
                : 'Refresh contact verification'}
            </span>
          </Button>
          <Button variant="secondary" fullWidth onClick={onSignOut} disabled={busy}>
            Sign out
          </Button>
        </div>
      </SurfaceCard>
    </div>
  );
}
