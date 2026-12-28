'use client';

import Link from 'next/link';
import { useState } from 'react';
import {
  ArrowRight,
  Bike,
  HelpCircle,
  Lock,
  LogOut,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import type { CustomerInitialSession } from '@/components/shells/CustomerShell';

interface CustomerProfileViewProps {
  session: CustomerInitialSession;
  displayName: string;
  contactPhone: string;
  busy: boolean;
  feedback: { tone: 'success' | 'warning' | 'danger'; message: string } | null;
  onDisplayNameChange: (value: string) => void;
  onContactPhoneChange: (value: string) => void;
  onSaveSession: () => void;
  onEndSession: () => void;
}

export function CustomerProfileView({
  session,
  displayName,
  contactPhone,
  busy,
  feedback,
  onDisplayNameChange,
  onContactPhoneChange,
  onSaveSession,
  onEndSession,
}: CustomerProfileViewProps) {
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          Customer Profile
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          Guest session &amp; contact details
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Your private anonymous customer session isolates ride requests and live updates under Row Level Security without requiring an email or password.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        <div className="space-y-5 lg:col-span-7">
          <SurfaceCard
            kicker="Contact Information"
            title="Details shared only after agreement"
            action={
              <StatusTag tone={session.authenticated ? 'success' : 'neutral'}>
                {session.authenticated ? 'Session active' : 'Not signed in'}
              </StatusTag>
            }
          >
            <div className="space-y-4">
              <FormField
                id="guest-display-name"
                label="Display name for matched riders"
                placeholder="e.g. Amina"
                value={displayName}
                onChange={(e) => onDisplayNameChange(e.target.value)}
                helperText="Stored strictly under your private customer profile."
                maxLength={80}
              />

              <FormField
                id="guest-contact-phone"
                label="Contact phone (optional, unverified)"
                type="tel"
                placeholder="e.g. 0803 000 0000"
                value={contactPhone}
                onChange={(e) => onContactPhoneChange(e.target.value)}
                helperText="Shared with a matched rider only after fare agreement. Not treated as verified phone login."
                maxLength={25}
              />

              <Button
                variant="accent"
                size="lg"
                fullWidth
                onClick={onSaveSession}
                disabled={busy}
              >
                {busy
                  ? session.authenticated
                    ? 'Saving guest details...'
                    : 'Starting guest session...'
                  : session.authenticated
                    ? 'Save guest contact details'
                    : 'Start anonymous guest session'}
              </Button>

              {feedback && (
                <div className="border-t border-hairline pt-4">
                  <StatusIndicator
                    tone={feedback.tone}
                    label={
                      feedback.tone === 'success'
                        ? 'Updated'
                        : feedback.tone === 'warning'
                          ? 'Notice'
                          : 'Error'
                    }
                    detail={feedback.message}
                  />
                </div>
              )}
            </div>
          </SurfaceCard>
        </div>

        <div className="space-y-5 lg:col-span-5">
          <SurfaceCard kicker="Session Status" title="Anonymous identity">
            <div className="space-y-4">
              {!session.dbConfigured ? (
                <StatusIndicator
                  tone="warning"
                  label="Authentication service unavailable"
                  detail="Connect Supabase with Anonymous Sign-Ins enabled to activate guest customer sessions."
                />
              ) : session.authenticated ? (
                <>
                  <StatusIndicator
                    tone="success"
                    label="Active anonymous guest session"
                    detail="Scoped strictly to your private customer record."
                  />
                  <dl className="space-y-2.5 border-t border-hairline pt-3 text-xs">
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-ink-muted">Customer ID</dt>
                      <dd className="font-mono text-ink tabular-nums">
                        {session.customerId ? `${session.customerId.slice(0, 8)}…` : '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-ink-muted">Auth Identity</dt>
                      <dd className="font-mono text-ink tabular-nums">
                        {session.userId ? `${session.userId.slice(0, 8)}…` : '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-4">
                      <dt className="text-ink-muted">Phone status</dt>
                      <dd className="font-medium text-ink">
                        {session.contactPhone
                          ? session.phoneVerified
                            ? 'Verified'
                            : 'Unverified contact'
                          : 'Not supplied'}
                      </dd>
                    </div>
                  </dl>

                  <div className="border-t border-hairline pt-3">
                    <Button
                      variant="outline-danger"
                      fullWidth
                      disabled={busy}
                      onClick={() => setConfirmEndOpen(true)}
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      <span>End guest session</span>
                    </Button>
                  </div>
                </>
              ) : (
                <StatusIndicator
                  tone="neutral"
                  label="No active guest session"
                  detail="Start a guest session when you are ready to request a ride."
                />
              )}
            </div>
          </SurfaceCard>

          <SurfaceCard kicker="Ride With ZOGBEM" title="Are you an okada rider?">
            <p className="text-sm leading-relaxed text-ink-muted">
              Approved riders sign in or apply for verification through the dedicated Rider Portal.
            </p>
            <div className="mt-4">
              <Link
                href="/rider"
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-hairline bg-canvas px-4 py-2 text-sm font-semibold text-brand-navy transition-colors hover:bg-hairline/40"
              >
                <span>Open Rider Portal</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            </div>
          </SurfaceCard>
        </div>
      </div>

      <ConfirmDialog
        open={confirmEndOpen}
        onClose={() => setConfirmEndOpen(false)}
        onConfirm={() => {
          setConfirmEndOpen(false);
          onEndSession();
        }}
        title="End this anonymous guest session?"
        description="Signing out removes your current anonymous session from this browser. Starting a new session later creates a fresh guest identity."
        confirmLabel="End session"
        confirmVariant="danger"
        busy={busy}
      />
    </div>
  );
}

export function CustomerHelpView() {
  const rules = [
    {
      icon: Bike,
      title: 'Okada-only Ilorin pilot',
      body: `ZOGBEM Phase 1 serves verified motorcycle (okada) journeys within the ${BRAND_CONFIG.pilotArea.city} pilot service area.`,
    },
    {
      icon: ShieldCheck,
      title: 'Mutual fare agreement & 1× counteroffer',
      body: 'You propose a fare using directional guidance. An approved rider can accept or send at most one counteroffer. No trip starts until both parties confirm.',
    },
    {
      icon: Lock,
      title: 'Pre-agreement privacy protection',
      body: 'Riders only see your general pickup area while reviewing an offer. Exact pickup details and contact phone unlock only after fare agreement.',
    },
    {
      icon: Wallet,
      title: 'Offline cash settlement only',
      body: 'ZOGBEM does not hold wallets, charge commissions, or process online payments. Pay your rider directly in cash at the end of the trip.',
    },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          Help &amp; Support
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          How ZOGBEM works in {BRAND_CONFIG.pilotArea.city}
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Core safety, pricing, and privacy rules that govern every okada ride request.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {rules.map(({ icon: Icon, title, body }) => (
          <SurfaceCard key={title}>
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-navy-soft text-brand-navy">
                <Icon className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-ink">{title}</h2>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{body}</p>
              </div>
            </div>
          </SurfaceCard>
        ))}
      </div>

      <NoticeBanner tone="info" title="Need rider onboarding?">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>
            Interested okada riders can apply for verification and administrator approval in the Rider Portal.
          </span>
          <Link
            href="/rider"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-brand-navy px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-navy-hover whitespace-nowrap"
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Go to Rider Portal</span>
          </Link>
        </div>
      </NoticeBanner>
    </div>
  );
}
