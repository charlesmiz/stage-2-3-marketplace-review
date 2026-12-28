'use client';

import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Bike,
  CheckCircle2,
  Eye,
  EyeOff,
  MailCheck,
  MapPin,
  ShieldCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import type { RiderAuthScreen } from '@/components/rider/types';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { normalizeNigerianPhoneToE164 } from '@/lib/rider/application';

interface RiderAuthScreensProps {
  screen: RiderAuthScreen;
  onSwitchScreen: (screen: RiderAuthScreen) => void;
  dbConfigured: boolean;
  busy: boolean;
  feedback: { tone: 'success' | 'warning' | 'danger'; message: string } | null;
  onSignIn: (email: string, password: string) => Promise<void>;
  isAuthenticatedApplicant?: boolean;
  verifiedEmail?: string | null;
  emailVerified?: boolean;
  prefillFullName?: string;
  activePilotAreas?: string[];
  pilotAreaStatus?: 'unavailable' | 'single' | 'multiple';
  autoSelectedPilotAreaCode?: string | null;
  authCallbackError?: string | null;
  onAuthSessionReady?: () => void;
  onApplicationSubmitted?: () => void;
  onSignOut?: () => void;
}

function getCallbackErrorMessage(code: string | null): string | null {
  switch (code) {
    case 'verification_cancelled':
      return 'Sign-in or verification was cancelled before completion. Please try again.';
    case 'missing_code':
      return 'The verification link was missing a confirmation code. Open the latest link from your inbox or try signing in again.';
    case 'service_unavailable':
      return 'Authentication service is temporarily unavailable in this environment.';
    case 'exchange_failed':
      return 'The verification link has expired or has already been used. Sign in with your verified account or request a fresh confirmation email.';
    default:
      return null;
  }
}

/**
 * R04 (Rider Sign In) & R02 (Public Rider Registration without invitation code).
 *
 * Open Registration Flow:
 *   Step 1 (Unauthenticated): Supabase Auth email signup or Google OAuth redirecting to `/auth/callback`.
 *   Step 2 (Authenticated profile-less applicant): Complete Nigerian phone, okada details, and
 *           active pilot area selection via `POST /api/auth/rider-register` (which calls
 *           PostgreSQL `public.submit_rider_application(...)` under the caller's Auth session).
 */
export function RiderAuthScreens({
  screen,
  onSwitchScreen,
  dbConfigured,
  busy,
  feedback,
  onSignIn,
  isAuthenticatedApplicant = false,
  verifiedEmail = null,
  emailVerified = false,
  prefillFullName = '',
  activePilotAreas = [],
  pilotAreaStatus = 'unavailable',
  autoSelectedPilotAreaCode = null,
  authCallbackError = null,
  onAuthSessionReady,
  onApplicationSubmitted,
  onSignOut,
}: RiderAuthScreensProps) {
  // R04 Sign-In state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);

  // R02 Step 1 (Auth signup) state
  const [signupFullName, setSignupFullName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [showRegPassword, setShowRegPassword] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [oauthSubmitting, setOauthSubmitting] = useState(false);
  const [verificationEmailSentTo, setVerificationEmailSentTo] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(
    getCallbackErrorMessage(authCallbackError)
  );

  // R02 Step 2 (Authenticated applicant completion) state
  const [fullName, setFullName] = useState(prefillFullName);
  const [phone, setPhone] = useState('');
  const [plateNumber, setPlateNumber] = useState('');
  const [bikeModel, setBikeModel] = useState('');
  const [bikeColor, setBikeColor] = useState('');
  const [selectedPilotArea, setSelectedPilotArea] = useState(
    autoSelectedPilotAreaCode ?? ''
  );
  const [confirmPilotArea, setConfirmPilotArea] = useState(false);
  const [confirmSafetyRules, setConfirmSafetyRules] = useState(false);
  const [submittingApplication, setSubmittingApplication] = useState(false);
  const [applicationError, setApplicationError] = useState<string | null>(null);
  const [applicationSubmittedMessage, setApplicationSubmittedMessage] = useState<string | null>(
    null
  );

  const registrationBlockedByPilotArea = pilotAreaStatus === 'unavailable';

  async function handleLoginSubmit(e: FormEvent) {
    e.preventDefault();
    await onSignIn(loginEmail, loginPassword);
  }

  async function handleEmailSignupSubmit(e: FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setVerificationEmailSentTo(null);

    if (registrationBlockedByPilotArea) {
      setAuthError(
        'Rider registration is currently unavailable because no active pilot service area is configured yet.'
      );
      return;
    }

    const trimmedName = signupFullName.trim();
    const trimmedEmail = signupEmail.trim();
    if (trimmedName.length < 2 || !trimmedEmail || signupPassword.length < 8) {
      setAuthError(
        'Enter your full legal name (at least 2 characters), a valid email address, and a password of at least 8 characters.'
      );
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthError(
        'Authentication service is not configured in this environment.'
      );
      return;
    }

    setAuthSubmitting(true);
    try {
      const emailRedirectTo = `${window.location.origin}/auth/callback`;
      const { data, error } = await supabase.auth.signUp({
        email: trimmedEmail,
        password: signupPassword,
        options: {
          emailRedirectTo,
          data: {
            full_name: trimmedName,
          },
        },
      });

      if (error) {
        setAuthError(error.message || 'Unable to start rider account registration.');
        return;
      }

      if (
        data.user &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        setAuthError(
          'An account with this email address may already exist. Sign in with your existing password or check your inbox for a previous confirmation email.'
        );
        return;
      }

      if (data.session) {
        onAuthSessionReady?.();
        return;
      }

      setVerificationEmailSentTo(trimmedEmail);
    } catch {
      setAuthError('Network error while starting email registration.');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleGoogleSignup() {
    setAuthError(null);

    if (registrationBlockedByPilotArea) {
      setAuthError(
        'Rider registration is currently unavailable because no active pilot service area is configured yet.'
      );
      return;
    }

    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setAuthError(
        'Authentication service is not configured in this environment.'
      );
      return;
    }

    setOauthSubmitting(true);
    try {
      const redirectTo = `${window.location.origin}/auth/callback`;
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
        },
      });

      if (error) {
        setAuthError(
          error.message || 'Unable to start Google sign-in right now.'
        );
        setOauthSubmitting(false);
      }
    } catch {
      setAuthError('Network error while connecting to Google sign-in.');
      setOauthSubmitting(false);
    }
  }

  async function handleApplicationCompletionSubmit(e: FormEvent) {
    e.preventDefault();
    setApplicationError(null);
    setApplicationSubmittedMessage(null);

    if (registrationBlockedByPilotArea) {
      setApplicationError(
        'Rider registration is currently unavailable because no active pilot service area is configured yet.'
      );
      return;
    }

    const trimmedName = fullName.trim();
    const trimmedPlate = plateNumber.trim();
    const trimmedModel = bikeModel.trim();
    const trimmedColor = bikeColor.trim();

    if (trimmedName.length < 2 || trimmedName.length > 120) {
      setApplicationError('Full legal name must be between 2 and 120 characters.');
      return;
    }

    const normalizedPhone = normalizeNigerianPhoneToE164(phone);
    if (!normalizedPhone) {
      setApplicationError(
        'Enter a valid Nigerian mobile phone number (for example 08031234567 or +2348031234567).'
      );
      return;
    }

    if (trimmedPlate.length < 4 || trimmedPlate.length > 20) {
      setApplicationError('Motorcycle plate number must be between 4 and 20 characters.');
      return;
    }

    if (trimmedModel.length < 2 || trimmedModel.length > 80) {
      setApplicationError('Motorcycle model must be between 2 and 80 characters.');
      return;
    }

    if (trimmedColor.length < 2 || trimmedColor.length > 40) {
      setApplicationError('Motorcycle colour must be between 2 and 40 characters.');
      return;
    }

    const effectivePilotArea =
      pilotAreaStatus === 'single'
        ? autoSelectedPilotAreaCode
        : selectedPilotArea.trim() || null;

    if (pilotAreaStatus === 'multiple' && !effectivePilotArea) {
      setApplicationError('Select your active pilot operating area before submitting.');
      return;
    }

    if (!confirmPilotArea || !confirmSafetyRules) {
      setApplicationError(
        'Confirm your Ilorin operating eligibility and okada safety requirements before submitting.'
      );
      return;
    }

    setSubmittingApplication(true);
    try {
      const res = await fetch('/api/auth/rider-register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          fullName: trimmedName,
          phone: normalizedPhone,
          plateNumber: trimmedPlate,
          bikeModel: trimmedModel,
          bikeColor: trimmedColor,
          pilotAreaCode: effectivePilotArea,
        }),
      });

      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.application) {
        setApplicationError(
          data?.error || 'Unable to submit your rider application. Please review your details and try again.'
        );
        return;
      }

      setApplicationSubmittedMessage(
        data.message ||
          'Application submitted. Your details are pending verification and administrator approval.'
      );
      onApplicationSubmitted?.();
    } catch {
      setApplicationError('Network error while submitting your rider application.');
    } finally {
      setSubmittingApplication(false);
    }
  }

  // R04 — Dedicated Rider Sign In (only when unauthenticated)
  if (screen === 'R04' && !isAuthenticatedApplicant) {
    return (
      <div className="mx-auto max-w-5xl">
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 lg:items-stretch">
          <section className="flex flex-col justify-between rounded-2xl bg-brand-navy p-6 text-white sm:p-8 lg:col-span-5">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
                {BRAND_CONFIG.pilotArea.city} Rider Portal · Okada Only
              </p>
              <h1 className="mt-2.5 text-2xl font-bold tracking-tight text-balance sm:text-3xl">
                Sign in to your ZOGBEM rider account.
              </h1>
              <p className="mt-3 text-sm leading-relaxed text-white/80">
                Approved okada riders manage availability, respond to customer fare proposals, and complete confirmed journeys from this portal.
              </p>
            </div>

            <div className="mt-6 space-y-3 border-t border-white/15 pt-5 text-xs text-white/80">
              <div className="flex items-start gap-2.5">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber" aria-hidden="true" />
                <span>Only verified and administrator-approved riders receive ride requests.</span>
              </div>
              <div className="flex items-start gap-2.5">
                <Bike className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber" aria-hidden="true" />
                <span>Offline cash settlement only · One counteroffer maximum.</span>
              </div>
            </div>
          </section>

          <div className="lg:col-span-7">
            <SurfaceCard
              kicker="Rider Sign In"
              title="Welcome back"
              description="Enter the email address and password for your registered ZOGBEM rider account."
              className="h-full"
            >
              {!dbConfigured && (
                <div className="mb-4">
                  <StatusIndicator
                    tone="warning"
                    label="Supabase Auth not configured"
                    detail="Configure Supabase connection variables in your environment to sign in."
                  />
                </div>
              )}

              <form onSubmit={handleLoginSubmit} className="space-y-4">
                <FormField
                  id="rider-email"
                  label="Email address"
                  type="email"
                  autoComplete="email"
                  required
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="rider@example.com"
                />

                <FormField
                  id="rider-password"
                  label="Password"
                  type={showLoginPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  minLength={8}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder="Enter your password"
                  rightSlot={
                    <button
                      type="button"
                      onClick={() => setShowLoginPassword((prev) => !prev)}
                      aria-label={showLoginPassword ? 'Hide password' : 'Show password'}
                      className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                    >
                      {showLoginPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  }
                />

                {feedback && (
                  <StatusIndicator
                    tone={feedback.tone}
                    label={
                      feedback.tone === 'success'
                        ? 'Signed in'
                        : feedback.tone === 'warning'
                          ? 'Service Notice'
                          : 'Sign-in blocked'
                    }
                    detail={feedback.message}
                  />
                )}

                <Button
                  type="submit"
                  variant="accent"
                  size="lg"
                  fullWidth
                  disabled={busy}
                >
                  <span>{busy ? 'Verifying credentials...' : 'Sign in to rider portal'}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </form>

              <div className="mt-6 border-t border-hairline pt-4 text-center text-sm text-ink-muted">
                <span>New to ZOGBEM in {BRAND_CONFIG.pilotArea.city}? </span>
                <button
                  type="button"
                  onClick={() => onSwitchScreen('R02')}
                  className="font-semibold text-brand-navy underline-offset-4 hover:underline"
                >
                  Apply to ride with ZOGBEM
                </button>
              </div>
            </SurfaceCard>
          </div>
        </div>
      </div>
    );
  }

  // R02 Step 2 — Authenticated Profile-Less Applicant Completing Rider Application
  if (isAuthenticatedApplicant) {
    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <section className="rounded-2xl bg-brand-navy p-5 text-white sm:p-6">
          <p className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
            Step 2 of 2 · Complete Rider Application
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-balance sm:text-3xl">
            Complete your okada rider details.
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed text-white/80">
            Your account is signed in. Enter your Nigerian mobile number and okada details below to submit your application for administrator verification and approval.
          </p>
        </section>

        <SurfaceCard
          kicker="Authenticated Applicant"
          title="Contact, okada & operating area details"
          description="Your submitted application starts in pending review. Operational access unlocks only after verification and administrator approval."
        >
          <div className="mb-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-canvas/70 px-4 py-3 text-sm">
              <div className="flex items-center gap-2.5">
                <MailCheck className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
                <div>
                  <p className="text-xs font-medium text-ink-muted">Signed-in account</p>
                  <p className="font-semibold text-ink">{verifiedEmail ?? 'Authenticated account'}</p>
                </div>
              </div>
              <span
                className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                  emailVerified
                    ? 'bg-status-success-soft text-status-success'
                    : 'bg-status-warning-soft text-status-warning'
                }`}
              >
                {emailVerified ? 'Email verified' : 'Verification checked on submit'}
              </span>
            </div>

            {!emailVerified && (
              <NoticeBanner tone="warning" title="Verified email or Google contact required">
                Confirm your email link from your inbox (or sign in with Google) before submitting. The database will reject unverified contact submissions.
              </NoticeBanner>
            )}

            {registrationBlockedByPilotArea && (
              <NoticeBanner tone="warning" title="Rider registration currently unavailable">
                No active pilot service area is configured yet. New rider applications are paused until an administrator activates a pilot operating area.
              </NoticeBanner>
            )}

            {pilotAreaStatus === 'single' && autoSelectedPilotAreaCode && (
              <div className="flex items-center gap-2.5 rounded-xl border border-hairline bg-canvas/50 px-4 py-3 text-sm">
                <MapPin className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
                <span>
                  Active pilot operating area:{' '}
                  <strong className="font-mono text-brand-navy">
                    {autoSelectedPilotAreaCode}
                  </strong>
                </span>
              </div>
            )}

            {authError && (
              <NoticeBanner tone="warning" title="Authentication notice">
                {authError}
              </NoticeBanner>
            )}
          </div>

          <form onSubmit={handleApplicationCompletionSubmit} className="space-y-5">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                id="reg-full-name"
                label="Full legal name"
                required
                minLength={2}
                maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Tunde Adebayo"
              />
              <FormField
                id="reg-phone"
                label="Active Nigerian phone number"
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 08031234567 or +2348031234567"
                helperText="Normalized to E.164 (+234...) for administrator contact review."
              />
            </div>

            {pilotAreaStatus === 'multiple' && (
              <div>
                <label
                  htmlFor="reg-pilot-area"
                  className="mb-1.5 block text-sm font-medium text-ink"
                >
                  Active pilot operating area <span className="text-status-danger">*</span>
                </label>
                <select
                  id="reg-pilot-area"
                  required
                  value={selectedPilotArea}
                  onChange={(e) => setSelectedPilotArea(e.target.value)}
                  className="w-full min-h-[44px] rounded-xl border border-hairline bg-surface px-3.5 text-sm text-ink focus:border-brand-navy focus:outline-none"
                >
                  <option value="">Select an active operating area</option>
                  {activePilotAreas.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="border-t border-hairline pt-4">
              <p className="mb-3 text-xs font-semibold tracking-wider text-ink-muted uppercase">
                Okada Motorcycle Details
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <FormField
                  id="reg-plate"
                  label="Plate number"
                  required
                  minLength={4}
                  maxLength={20}
                  value={plateNumber}
                  onChange={(e) => setPlateNumber(e.target.value)}
                  placeholder="e.g. KW-123-AA"
                />
                <FormField
                  id="reg-bike-model"
                  label="Motorcycle model"
                  required
                  minLength={2}
                  maxLength={80}
                  value={bikeModel}
                  onChange={(e) => setBikeModel(e.target.value)}
                  placeholder="e.g. Bajaj Boxer 125"
                />
                <FormField
                  id="reg-bike-color"
                  label="Bike colour"
                  required
                  minLength={2}
                  maxLength={40}
                  value={bikeColor}
                  onChange={(e) => setBikeColor(e.target.value)}
                  placeholder="e.g. Red / Dark blue"
                />
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-hairline bg-canvas/50 p-4">
              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={confirmPilotArea}
                  onChange={(e) => setConfirmPilotArea(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-hairline accent-brand-navy"
                />
                <span>
                  I operate an okada motorcycle within the {BRAND_CONFIG.pilotArea.city} pilot service area and agree to ZOGBEM&apos;s mutual fare agreement rules.
                </span>
              </label>
              <label className="flex min-h-[44px] cursor-pointer items-start gap-3 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={confirmSafetyRules}
                  onChange={(e) => setConfirmSafetyRules(e.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-hairline accent-brand-navy"
                />
                <span>
                  I understand registration does not grant immediate access and that identity, contact, and helmet/operating eligibility must be verified by an administrator.
                </span>
              </label>
            </div>

            <NoticeBanner tone="info" title="Verification & administrator approval required">
              Approved riders only: applicants remain in pending review with zero access to Free/Busy mode or customer requests until verified and approved by an active administrator.
            </NoticeBanner>

            {applicationError && (
              <NoticeBanner tone="danger" title="Application not submitted">
                {applicationError}
              </NoticeBanner>
            )}

            {applicationSubmittedMessage && (
              <NoticeBanner tone="success" title="Application submitted for review">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {applicationSubmittedMessage}
                </span>
              </NoticeBanner>
            )}

            <div className="flex flex-col-reverse gap-3 border-t border-hairline pt-4 sm:flex-row sm:items-center sm:justify-between">
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  disabled={busy || submittingApplication}
                  className="min-h-[44px] text-sm font-semibold text-ink-muted underline-offset-4 hover:text-brand-navy hover:underline"
                >
                  Sign out and use another account
                </button>
              )}
              <Button
                type="submit"
                variant="accent"
                size="lg"
                disabled={
                  busy || submittingApplication || registrationBlockedByPilotArea
                }
              >
                <span>
                  {submittingApplication
                    ? 'Submitting application...'
                    : 'Submit rider application'}
                </span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </form>
        </SurfaceCard>
      </div>
    );
  }

  // R02 Step 1 — Unauthenticated Public Rider Registration (NO invitation code)
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <section className="rounded-2xl bg-brand-navy p-5 text-white sm:p-6">
        <p className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
          Open Rider Application · {BRAND_CONFIG.pilotArea.city} Pilot
        </p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-balance sm:text-3xl">
          Apply to ride with ZOGBEM.
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-white/80">
          Public rider registration is open without an invitation code. Verify your email or Google account first, then complete your phone number and okada details for administrator review.
        </p>
      </section>

      <SurfaceCard
        kicker="Step 1 of 2 · Verify Account"
        title="Create or verify your rider login"
        description="Use email confirmation or Google sign-in. Phone OTP is not required—your active Nigerian phone number is collected in Step 2 for administrator verification."
      >
        <div className="mb-5 space-y-3">
          {!dbConfigured && (
            <StatusIndicator
              tone="warning"
              label="Supabase Auth not configured"
              detail="Configure Supabase connection variables in your environment to register."
            />
          )}

          {registrationBlockedByPilotArea ? (
            <NoticeBanner tone="warning" title="Rider registration currently unavailable">
              No active pilot service area is configured yet. New rider registration is disabled until an administrator activates a service zone.
            </NoticeBanner>
          ) : pilotAreaStatus === 'single' && autoSelectedPilotAreaCode ? (
            <div className="flex items-center gap-2.5 rounded-xl border border-hairline bg-canvas/50 px-4 py-3 text-sm">
              <MapPin className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
              <span>
                Accepting applications for active pilot area:{' '}
                <strong className="font-mono text-brand-navy">
                  {autoSelectedPilotAreaCode}
                </strong>
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-xl border border-hairline bg-canvas/50 px-4 py-3 text-sm">
              <MapPin className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
              <span>
                {activePilotAreas.length} active pilot operating areas available. You will select your area in Step 2 after verifying your account.
              </span>
            </div>
          )}

          {authError && (
            <NoticeBanner tone="danger" title="Registration notice">
              {authError}
            </NoticeBanner>
          )}

          {verificationEmailSentTo && (
            <NoticeBanner tone="success" title="Check your email to continue">
              We sent a verification link to <strong>{verificationEmailSentTo}</strong>. Open the link in your inbox to verify your email and complete your phone and motorcycle details.
            </NoticeBanner>
          )}
        </div>

        <div className="space-y-5">
          <div>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              fullWidth
              onClick={handleGoogleSignup}
              disabled={
                !dbConfigured ||
                registrationBlockedByPilotArea ||
                authSubmitting ||
                oauthSubmitting
              }
            >
              <span>
                {oauthSubmitting
                  ? 'Redirecting to Google...'
                  : 'Continue with Google'}
              </span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
            <p className="mt-1.5 text-center text-xs text-ink-muted">
              Verified Google sign-in returns here so you can submit your phone and okada details.
            </p>
          </div>

          <div className="relative flex items-center py-1">
            <div className="grow border-t border-hairline" />
            <span className="mx-3 text-xs font-medium text-ink-muted uppercase">
              or register with email
            </span>
            <div className="grow border-t border-hairline" />
          </div>

          <form onSubmit={handleEmailSignupSubmit} className="space-y-4">
            <FormField
              id="reg-signup-name"
              label="Full legal name"
              required
              minLength={2}
              maxLength={120}
              value={signupFullName}
              onChange={(e) => setSignupFullName(e.target.value)}
              placeholder="e.g. Tunde Adebayo"
              disabled={registrationBlockedByPilotArea}
            />

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <FormField
                id="reg-email"
                label="Email address"
                type="email"
                autoComplete="email"
                required
                value={signupEmail}
                onChange={(e) => setSignupEmail(e.target.value)}
                placeholder="rider@example.com"
                helperText="You must confirm this email before submitting Step 2."
                disabled={registrationBlockedByPilotArea}
              />
              <FormField
                id="reg-password"
                label="Create password"
                type={showRegPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                minLength={8}
                value={signupPassword}
                onChange={(e) => setSignupPassword(e.target.value)}
                placeholder="Minimum 8 characters"
                disabled={registrationBlockedByPilotArea}
                rightSlot={
                  <button
                    type="button"
                    onClick={() => setShowRegPassword((prev) => !prev)}
                    aria-label={showRegPassword ? 'Hide password' : 'Show password'}
                    className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                  >
                    {showRegPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                }
              />
            </div>

            <NoticeBanner tone="info" title="Verification & administrator approval required">
              Creating an account or verifying your email does not grant operational access. Your application enters pending review until verified and approved by an active administrator.
            </NoticeBanner>

            <div className="flex flex-col-reverse gap-3 border-t border-hairline pt-4 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => onSwitchScreen('R04')}
                className="min-h-[44px] text-sm font-semibold text-brand-navy underline-offset-4 hover:underline"
              >
                Already registered? Sign in
              </button>
              <Button
                type="submit"
                variant="accent"
                size="lg"
                disabled={
                  !dbConfigured ||
                  registrationBlockedByPilotArea ||
                  authSubmitting ||
                  oauthSubmitting
                }
              >
                <span>
                  {authSubmitting
                    ? 'Sending verification email...'
                    : 'Create account & send verification email'}
                </span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </form>
        </div>
      </SurfaceCard>
    </div>
  );
}
