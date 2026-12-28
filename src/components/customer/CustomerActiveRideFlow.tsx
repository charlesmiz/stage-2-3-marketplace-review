'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Phone,
  RefreshCw,
  ShieldCheck,
  Star,
  XCircle,
} from 'lucide-react';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { StepProgressHeader } from '@/components/ui/StepProgressHeader';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { TimelineStepper } from '@/components/ui/TimelineStepper';
import {
  formatNaira,
  type CustomerActiveRideView,
  type CustomerActiveStage,
} from '@/components/customer/types';
import type { TripProblemCategory } from '@/types/database';

interface CustomerActiveRideFlowProps {
  stage: CustomerActiveStage;
  ride: CustomerActiveRideView;
  busy?: boolean;
  actionError?: string | null;
  actionSuccess?: string | null;
  onRefresh?: () => void;
  onAcceptCounteroffer: (offerId: string) => Promise<void>;
  onDeclineCounteroffer: (offerId: string) => Promise<void>;
  onCancelRide: (reason: string) => Promise<void>;
  onProceedToTracking?: () => void;
  onOpenFeedback?: () => void;
  onSubmitFeedback: (rating: number, comment: string) => Promise<void>;
  onReportProblem: (category: TripProblemCategory, description: string) => Promise<boolean>;
  onReturnHome: () => void;
}

export function deriveCustomerActiveStage(
  ride: CustomerActiveRideView
): CustomerActiveStage {
  if (ride.status === 'cancelled' || ride.status === 'expired') return 'C14';
  if (ride.status === 'completed') {
    return 'C12';
  }
  if (ride.status === 'in_progress') return 'C11';
  if (ride.status === 'rider_en_route') {
    return ride.pickupArrived || ride.arrivedAt ? 'C10' : 'C09';
  }
  if (ride.status === 'agreed') return 'C08';
  const pendingCount =
    ride.pendingCounteroffers?.length ?? (ride.pendingCounteroffer ? 1 : 0);
  if (pendingCount > 0) return 'C07';
  return 'C06';
}

const PROBLEM_CATEGORIES: Array<{ value: TripProblemCategory; label: string }> = [
  { value: 'safety_concern', label: 'Safety concern' },
  { value: 'fare_dispute', label: 'Fare disagreement' },
  { value: 'pickup_issue', label: 'Pickup location issue' },
  { value: 'route_issue', label: 'Route or destination issue' },
  { value: 'rider_no_show', label: 'Rider did not arrive' },
  { value: 'stuck_trip', label: 'Trip stuck or needs admin review' },
  { value: 'other', label: 'Other incident' },
];

export function CustomerActiveRideFlow({
  stage,
  ride,
  busy = false,
  actionError = null,
  actionSuccess = null,
  onRefresh,
  onAcceptCounteroffer,
  onDeclineCounteroffer,
  onCancelRide,
  onProceedToTracking,
  onOpenFeedback,
  onSubmitFeedback,
  onReportProblem,
  onReturnHome,
}: CustomerActiveRideFlowProps) {
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelReasonError, setCancelReasonError] = useState<string | null>(null);

  const [rating, setRating] = useState<number>(0);
  const [comment, setComment] = useState('');

  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<TripProblemCategory>('safety_concern');
  const [reportDescription, setReportDescription] = useState('');
  const [reportSubmitted, setReportSubmitted] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  const pickupDisplay = ride.pickupAreaLabel ?? ride.pickupLabel ?? 'Ilorin Pickup';
  const exactPickupDisplay = ride.exactPickupNote ?? ride.pickupNote ?? pickupDisplay;
  const proposedFare = ride.customerProposedFareNgn ?? ride.proposedFareNgn ?? 0;
  const matchedPhone = ride.matchedRider?.contactPhone ?? ride.matchedRider?.phone ?? null;
  const feedbackDone = Boolean(ride.feedbackSubmitted ?? ride.hasSubmittedFeedback);

  const pendingOffers =
    ride.pendingCounteroffers && ride.pendingCounteroffers.length > 0
      ? ride.pendingCounteroffers
      : ride.pendingCounteroffer
        ? [ride.pendingCounteroffer]
        : [];

  async function handleConfirmCancel() {
    const trimmed = cancelReason.trim();
    if (trimmed.length < 3) {
      setCancelReasonError('Please provide a brief cancellation reason (at least 3 characters).');
      return;
    }
    setCancelReasonError(null);
    setCancelOpen(false);
    await onCancelRide(trimmed);
    setCancelReason('');
  }

  async function handleSubmitReport() {
    const trimmed = reportDescription.trim();
    if (trimmed.length < 10) {
      setReportError('Please describe the problem in at least 10 characters.');
      return;
    }
    setReportError(null);
    const ok = await onReportProblem(reportCategory, trimmed);
    if (ok) {
      setReportSubmitted(true);
      setReportDescription('');
      setReportOpen(false);
    }
  }

  const cancelModal = (
    <ConfirmDialog
      open={cancelOpen}
      onClose={() => {
        setCancelOpen(false);
        setCancelReasonError(null);
      }}
      onConfirm={handleConfirmCancel}
      title="Cancel this ride request?"
      description="Cancelling closes your request before the trip begins. Please provide a short reason for operational transparency."
      confirmLabel={busy ? 'Cancelling...' : 'Confirm cancellation'}
      confirmVariant="danger"
    >
      <div className="space-y-2">
        <label
          htmlFor="customer-cancel-reason"
          className="block text-xs font-semibold text-ink"
        >
          Cancellation reason
        </label>
        <input
          id="customer-cancel-reason"
          type="text"
          value={cancelReason}
          onChange={(e) => {
            setCancelReason(e.target.value);
            setCancelReasonError(null);
          }}
          placeholder="e.g. Change of plans, wait time too long"
          maxLength={240}
          className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink placeholder:text-ink-muted/70 focus:border-brand-navy focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber"
        />
        {cancelReasonError && (
          <p className="text-xs font-medium text-status-danger">{cancelReasonError}</p>
        )}
      </div>
    </ConfirmDialog>
  );

  // C06 — Finding an Approved Rider (live batched radius expansion)
  if (stage === 'C06') {
    const radiusKm = ((ride.searchRadiusMeters ?? 1000) / 1000).toFixed(1);
    const matchingStage = ride.matchingStage ?? 1;
    const notifiedCount = ride.notifiedRiderCount ?? 0;

    return (
      <div className="mx-auto max-w-3xl space-y-5">
        <StepProgressHeader
          step={5}
          totalSteps={5}
          title="Finding an approved rider"
          subtitle="Nearby approved riders in Free mode are reviewing your fare proposal."
          rightSlot={
            <div className="flex items-center gap-2">
              <StatusTag tone="warning">Stage {matchingStage}/3 · {radiusKm} km</StatusTag>
              {onRefresh && (
                <Button variant="secondary" size="sm" onClick={onRefresh} disabled={busy}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Refresh</span>
                </Button>
              )}
            </div>
          }
        />

        {actionError && (
          <NoticeBanner tone="danger" title="Action could not be completed">
            {actionError}
          </NoticeBanner>
        )}
        {actionSuccess && (
          <NoticeBanner tone="success" title="Updated">
            {actionSuccess}
          </NoticeBanner>
        )}

        <SurfaceCard>
          <div className="flex flex-col items-center py-4 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full border-2 border-brand-amber bg-status-warning-soft text-brand-navy">
              <Clock className="h-7 w-7" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-bold text-ink">
              Waiting for rider response
            </h2>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-ink-muted">
              Search expands automatically from 1.0 km to 1.5 km and 2.0 km over 3 minutes. Match time is not guaranteed.
            </p>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-2.5 text-center">
            <div className="rounded-xl border border-hairline bg-canvas/50 p-3">
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Search radius
              </p>
              <p className="mt-1 text-base font-bold text-brand-navy tabular-nums">
                {radiusKm} km
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-canvas/50 p-3">
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Riders notified
              </p>
              <p className="mt-1 text-base font-bold text-brand-navy tabular-nums">
                {notifiedCount}
              </p>
            </div>
            <div className="rounded-xl border border-hairline bg-canvas/50 p-3">
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Your offer
              </p>
              <p className="mt-1 text-base font-bold text-brand-navy tabular-nums">
                {formatNaira(proposedFare)}
              </p>
            </div>
          </div>

          <dl className="mt-4 space-y-2.5 rounded-xl border border-hairline bg-canvas/40 p-4 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-ink-muted">Pickup area</dt>
              <dd className="text-right font-medium text-ink">{pickupDisplay}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-muted">Destination</dt>
              <dd className="text-right font-medium text-ink">{ride.destinationLabel}</dd>
            </div>
          </dl>

          <div className="mt-4 space-y-3">
            <NoticeBanner tone="success" title="Privacy active">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
                Exact pickup coordinates, pickup note, and phone remain hidden until mutual agreement.
              </span>
            </NoticeBanner>
          </div>

          <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-end">
            <Button
              variant="outline-danger"
              size="lg"
              disabled={busy}
              onClick={() => setCancelOpen(true)}
            >
              Cancel request
            </Button>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // C07 — Rider Counteroffer Review (Declining a counteroffer MUST NOT cancel the ride request)
  if (stage === 'C07') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <section className="rounded-2xl bg-brand-navy p-5 text-white sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
              Rider Counteroffer · 1× Final Round
            </span>
            <StatusTag tone="warning">
              {pendingOffers.length} pending {pendingOffers.length === 1 ? 'offer' : 'offers'}
            </StatusTag>
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-balance">
            A rider suggested a different fare.
          </h1>
          <p className="mt-1.5 text-sm text-white/80">
            Accepting creates an immediate confirmed fare agreement. Declining a counteroffer only declines that rider&apos;s offer — your ride request stays open for other nearby riders.
          </p>
        </section>

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}
        {actionSuccess && (
          <NoticeBanner tone="success" title="Updated">
            {actionSuccess}
          </NoticeBanner>
        )}

        <SurfaceCard kicker="Route & Your Original Proposal" title={`${pickupDisplay} → ${ride.destinationLabel}`}>
          <div className="flex items-center justify-between rounded-xl border border-hairline bg-canvas/60 p-4">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Your original proposal
              </p>
              <p className="mt-1 text-2xl font-bold text-ink tabular-nums">
                {formatNaira(proposedFare)}
              </p>
            </div>
            {onRefresh && (
              <Button variant="secondary" size="sm" onClick={onRefresh} disabled={busy}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            )}
          </div>

          <div className="mt-4 space-y-3">
            {pendingOffers.map((offer) => (
              <div
                key={offer.offerId}
                className="rounded-xl border border-status-warning-border bg-status-warning-soft p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold tracking-wider text-status-warning uppercase">
                      Counteroffer from {offer.riderFirstName}
                    </p>
                    <p className="mt-1 text-2xl font-bold text-brand-navy tabular-nums">
                      {formatNaira(offer.proposedFareNgn)}
                    </p>
                    {offer.bikeSummary && (
                      <p className="mt-0.5 text-xs text-ink-muted">
                        Okada · {offer.bikeSummary}
                      </p>
                    )}
                    {offer.note && (
                      <p className="mt-1.5 text-xs text-ink">
                        Note: &ldquo;{offer.note}&rdquo;
                      </p>
                    )}
                  </div>
                  <StatusTag tone="warning">1× Counteroffer</StatusTag>
                </div>

                <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:justify-end">
                  <Button
                    variant="secondary"
                    size="md"
                    disabled={busy}
                    onClick={() => onDeclineCounteroffer(offer.offerId)}
                  >
                    Decline counteroffer (keep searching)
                  </Button>
                  <Button
                    variant="accent"
                    size="md"
                    disabled={busy}
                    onClick={() => onAcceptCounteroffer(offer.offerId)}
                  >
                    <span>Accept {formatNaira(offer.proposedFareNgn)}</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 space-y-3">
            <NoticeBanner tone="success" title="Exact pickup still protected">
              Your exact pickup point and phone number remain masked until you accept an offer.
            </NoticeBanner>
          </div>

          <div className="mt-5 flex justify-end border-t border-hairline pt-4">
            <Button
              variant="outline-danger"
              size="sm"
              disabled={busy}
              onClick={() => setCancelOpen(true)}
            >
              Cancel entire ride request
            </Button>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // C08 — Confirmed Fare Agreement
  if (stage === 'C08') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <section className="rounded-2xl bg-status-success p-5 text-white sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-white/90 uppercase">
              Fare Agreement Complete
            </span>
            <CheckCircle2 className="h-5 w-5 text-white" aria-hidden="true" />
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">
            It&apos;s a confirmed okada ride.
          </h1>
          <p className="mt-1.5 text-sm text-white/90">
            Both you and your approved rider confirmed the fare. Your exact pickup details are now unlocked for your matched rider.
          </p>
        </section>

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard>
          <div className="space-y-5">
            <div className="grid grid-cols-3 items-center rounded-xl border border-status-success-border bg-status-success-soft px-4 py-3 text-center text-xs font-semibold text-status-success">
              <span>YOU</span>
              <span className="rounded-md bg-status-success px-2 py-1 text-white">
                AGREED
              </span>
              <span>RIDER</span>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-3 rounded-xl border border-hairline bg-canvas/50 p-4">
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  Confirmed fare
                </p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Settled offline in cash at trip completion
                </p>
              </div>
              <p className="text-3xl font-bold text-brand-navy tabular-nums">
                {ride.agreedFareNgn !== null ? formatNaira(ride.agreedFareNgn) : '—'}
              </p>
            </div>

            {ride.matchedRider && (
              <div className="rounded-xl border border-hairline p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                      Matched Approved Rider
                    </p>
                    <p className="mt-1 text-base font-bold text-ink">
                      {ride.matchedRider.firstName}
                    </p>
                    <p className="text-xs text-ink-muted">
                      Okada
                      {ride.matchedRider.plateNumber ? ` · ${ride.matchedRider.plateNumber}` : ''}
                      {ride.matchedRider.bikeModel ? ` · ${ride.matchedRider.bikeModel}` : ''}
                      {ride.matchedRider.bikeColor ? ` · ${ride.matchedRider.bikeColor}` : ''}
                    </p>
                  </div>
                  {matchedPhone ? (
                    <a
                      href={`tel:${matchedPhone}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 text-xs font-semibold text-brand-navy hover:bg-canvas"
                    >
                      <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Call {matchedPhone}</span>
                    </a>
                  ) : (
                    <StatusTag tone="success">Approved rider</StatusTag>
                  )}
                </div>
              </div>
            )}

            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Exact pickup (unlocked)</dt>
                <dd className="text-right font-medium text-ink">{exactPickupDisplay}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Destination</dt>
                <dd className="text-right font-medium text-ink">{ride.destinationLabel}</dd>
              </div>
            </dl>

            <NoticeBanner tone="info" title="Offline cash payment">
              Arrange payment directly at the end of the trip. ZOGBEM does not process or verify payments.
            </NoticeBanner>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-between">
              <Button
                variant="outline-danger"
                size="md"
                disabled={busy}
                onClick={() => setCancelOpen(true)}
              >
                Cancel before pickup
              </Button>
              <Button
                variant="accent"
                size="lg"
                onClick={onProceedToTracking ?? onRefresh ?? onReturnHome}
              >
                <span>Track rider arrival</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // C09 — Rider Heading to Pickup (01 / 04)
  if (stage === 'C09') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={1}
          totalSteps={4}
          tone="navy"
          title="Your rider is heading to pickup"
          subtitle="Stay near your confirmed pickup point. The trip has not started yet."
          rightSlot={
            <div className="flex items-center gap-2">
              <StatusTag tone="success">En route</StatusTag>
              {onRefresh && (
                <Button variant="secondary" size="sm" onClick={onRefresh} disabled={busy}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                </Button>
              )}
            </div>
          }
        />

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard padded={false} className="overflow-hidden p-3">
          <PilotMapShell
            heightClass="h-56 sm:h-64"
            pinPosition={
              ride.pickupLatitude !== null &&
              ride.pickupLatitude !== undefined &&
              ride.pickupLongitude !== null &&
              ride.pickupLongitude !== undefined
                ? [ride.pickupLatitude, ride.pickupLongitude]
                : null
            }
            pinLabel="Confirmed pickup"
            caption="Confirmed pickup point in Ilorin. Your matched rider now has access to your pickup coordinates and note."
          />
        </SurfaceCard>

        <SurfaceCard>
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 border-b border-hairline pb-4">
              <div>
                <p className="text-xs text-ink-muted">Confirmed fare</p>
                <p className="text-xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null ? formatNaira(ride.agreedFareNgn) : '—'}
                </p>
              </div>
              <StatusTag tone="navy">Offline cash</StatusTag>
            </div>

            {ride.matchedRider && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <div>
                  <p className="text-sm font-semibold text-ink">
                    {ride.matchedRider.firstName}
                  </p>
                  <p className="text-xs text-ink-muted">
                    Okada
                    {ride.matchedRider.plateNumber ? ` · ${ride.matchedRider.plateNumber}` : ''}
                    {ride.matchedRider.bikeColor ? ` · ${ride.matchedRider.bikeColor}` : ''}
                  </p>
                </div>
                {matchedPhone && (
                  <a
                    href={`tel:${matchedPhone}`}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 text-xs font-semibold text-brand-navy hover:bg-canvas"
                  >
                    <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Call rider</span>
                  </a>
                )}
              </div>
            )}

            <NoticeBanner tone="info" title="Next: rider marks arrival">
              Your rider will confirm arrival when they reach the pickup point. Only your matched rider can advance arrival and trip start states.
            </NoticeBanner>

            <div className="flex justify-end">
              <Button
                variant="outline-danger"
                size="sm"
                disabled={busy}
                onClick={() => setCancelOpen(true)}
              >
                Cancel before pickup
              </Button>
            </div>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // C10 — Rider Arrived at Pickup (02 / 04)
  if (stage === 'C10') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={2}
          totalSteps={4}
          tone="success"
          title="Your rider has arrived at pickup"
          subtitle="Meet your matched rider and verify the okada plate and color before starting."
          rightSlot={<StatusTag tone="warning">Trip not started</StatusTag>}
        />

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard>
          <div className="space-y-4">
            <div className="rounded-xl border border-status-success-border bg-status-success-soft p-4">
              <p className="text-xs font-semibold tracking-wider text-status-success uppercase">
                Confirm Pickup Details
              </p>
              <p className="mt-1 text-sm font-medium text-ink">{exactPickupDisplay}</p>
              <p className="mt-1 text-xs text-ink-muted">
                Destination: {ride.destinationLabel}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline p-4">
              <div>
                <p className="text-xs text-ink-muted">Agreed fare (locked)</p>
                <p className="text-xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null ? formatNaira(ride.agreedFareNgn) : '—'}
                </p>
              </div>
              {ride.matchedRider && (
                <div className="text-right">
                  <p className="text-sm font-semibold text-ink">
                    {ride.matchedRider.firstName}
                  </p>
                  <p className="text-xs text-ink-muted">
                    {ride.matchedRider.plateNumber ?? 'Okada'}
                    {ride.matchedRider.bikeColor ? ` · ${ride.matchedRider.bikeColor}` : ''}
                  </p>
                  {matchedPhone && (
                    <a
                      href={`tel:${matchedPhone}`}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-brand-navy underline"
                    >
                      <Phone className="h-3 w-3" aria-hidden="true" />
                      <span>{matchedPhone}</span>
                    </a>
                  )}
                </div>
              )}
            </div>

            <NoticeBanner tone="warning" title="Trip starts separately">
              The trip begins only once you and your rider confirm readiness at the pickup point. Your agreed fare will not change during the ride.
            </NoticeBanner>

            <div className="flex justify-end">
              <Button
                variant="outline-danger"
                size="sm"
                disabled={busy}
                onClick={() => setCancelOpen(true)}
              >
                Cancel before trip starts
              </Button>
            </div>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // C11 — Trip in Progress (03 / 04) — Ordinary cancellation BLOCKED; private problem report available
  if (stage === 'C11') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={3}
          totalSteps={4}
          tone="navy"
          title="Trip in progress"
          subtitle="Your fare stays locked at the mutually agreed amount."
          rightSlot={<StatusTag tone="navy">In progress</StatusTag>}
        />

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard>
          <div className="space-y-5">
            <TimelineStepper
              orientation="horizontal"
              steps={[
                { id: 'agreed', label: 'Agreed', state: 'complete' },
                { id: 'arrived', label: 'Arrived', state: 'complete' },
                { id: 'in_trip', label: 'In Trip', state: 'current' },
                { id: 'complete', label: 'Complete', state: 'upcoming' },
              ]}
            />

            <div className="flex items-center justify-between rounded-xl border border-hairline bg-canvas/50 p-4">
              <div>
                <p className="text-xs text-ink-muted">Agreed fare · Offline cash</p>
                <p className="mt-0.5 text-2xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null ? formatNaira(ride.agreedFareNgn) : '—'}
                </p>
              </div>
              <StatusTag tone="success">Fare locked</StatusTag>
            </div>

            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Destination</dt>
                <dd className="text-right font-semibold text-ink">
                  {ride.destinationLabel}
                </dd>
              </div>
              {ride.matchedRider && (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Rider</dt>
                  <dd className="text-right font-medium text-ink">
                    {ride.matchedRider.firstName}
                    {ride.matchedRider.plateNumber
                      ? ` · ${ride.matchedRider.plateNumber}`
                      : ''}
                  </dd>
                </div>
              )}
            </dl>

            <NoticeBanner tone="info" title="Destination completion">
              Ordinary cancellation is closed once the trip is underway. Your rider will confirm completion upon arriving at the agreed destination, and you settle the agreed cash fare directly afterward.
            </NoticeBanner>

            {reportSubmitted && (
              <NoticeBanner tone="success" title="Private problem report submitted">
                Your incident report has been recorded privately for ZOGBEM operations review.
              </NoticeBanner>
            )}

            <div className="border-t border-hairline pt-4">
              {!reportOpen ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setReportOpen(true)}
                >
                  <AlertTriangle className="h-4 w-4 text-status-warning" aria-hidden="true" />
                  <span>Report a problem privately</span>
                </Button>
              ) : (
                <div className="space-y-3 rounded-xl border border-status-warning-border bg-status-warning-soft/50 p-4">
                  <p className="text-sm font-semibold text-ink">
                    Private trip problem report
                  </p>
                  <p className="text-xs text-ink-muted">
                    Visible only to you and ZOGBEM administrators. Not shared publicly.
                  </p>
                  <select
                    aria-label="Problem category"
                    value={reportCategory}
                    onChange={(e) =>
                      setReportCategory(e.target.value as TripProblemCategory)
                    }
                    className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                  >
                    {PROBLEM_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                  <textarea
                    rows={3}
                    maxLength={1000}
                    value={reportDescription}
                    onChange={(e) => {
                      setReportDescription(e.target.value);
                      setReportError(null);
                    }}
                    placeholder="Describe what happened (minimum 10 characters)..."
                    className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink"
                  />
                  {reportError && (
                    <p className="text-xs font-medium text-status-danger">{reportError}</p>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setReportOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={handleSubmitReport}
                    >
                      Submit private report
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // C12 — Trip Completed (04 / 04)
  if (stage === 'C12') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={4}
          totalSteps={4}
          tone="success"
          title="This trip is complete"
          subtitle="Your okada journey is now closed."
          rightSlot={<StatusTag tone="success">Completed</StatusTag>}
        />

        {actionSuccess && (
          <NoticeBanner tone="success" title="Saved">
            {actionSuccess}
          </NoticeBanner>
        )}

        <SurfaceCard kicker="Trip Summary" title="Completed journey">
          <div className="space-y-4">
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Pickup</dt>
                <dd className="text-right font-medium text-ink">{exactPickupDisplay}</dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Destination</dt>
                <dd className="text-right font-medium text-ink">
                  {ride.destinationLabel}
                </dd>
              </div>
              {ride.matchedRider && (
                <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                  <dt className="text-ink-muted">Rider</dt>
                  <dd className="text-right font-medium text-ink">
                    {ride.matchedRider.firstName}
                  </dd>
                </div>
              )}
              <div className="flex justify-between gap-4 pt-1">
                <dt className="font-medium text-ink">Final agreed fare</dt>
                <dd className="text-xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null ? formatNaira(ride.agreedFareNgn) : '—'}
                </dd>
              </div>
            </dl>

            <NoticeBanner tone="warning" title="Payment is settled offline">
              Arrange cash payment directly with your rider. ZOGBEM does not process, hold, or verify payments.
            </NoticeBanner>

            <div className="flex flex-col gap-2.5 pt-2 sm:flex-row sm:justify-between">
              <Button variant="secondary" size="lg" onClick={onReturnHome}>
                Return home
              </Button>
              {!feedbackDone && onOpenFeedback && (
                <Button variant="accent" size="lg" onClick={onOpenFeedback}>
                  <span>Share trip feedback</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // C13 — Post-Trip Feedback
  if (stage === 'C13') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <SurfaceCard
          kicker="Post-Trip Feedback"
          title="How was your okada journey?"
          description="One immutable feedback record can be submitted per completed ride to help maintain Ilorin pilot quality."
        >
          <div className="space-y-5">
            <div>
              <p className="text-sm font-semibold text-ink">Overall rating</p>
              <div
                role="radiogroup"
                aria-label="Trip rating from 1 to 5"
                className="mt-2.5 grid grid-cols-5 gap-2"
              >
                {[1, 2, 3, 4, 5].map((score) => {
                  const selected = rating === score;
                  return (
                    <button
                      key={score}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setRating(score)}
                      className={`flex min-h-[48px] flex-col items-center justify-center rounded-xl border text-sm font-bold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber ${
                        selected
                          ? 'border-brand-amber bg-status-warning-soft text-brand-navy'
                          : 'border-hairline bg-surface text-ink-muted hover:bg-canvas'
                      }`}
                    >
                      <Star
                        className={`h-4 w-4 ${
                          selected ? 'fill-brand-amber text-brand-amber' : 'text-ink-muted'
                        }`}
                        aria-hidden="true"
                      />
                      <span className="mt-0.5 text-xs">{score}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="customer-feedback-comment"
                className="block text-sm font-medium text-ink"
              >
                Optional comment
              </label>
              <textarea
                id="customer-feedback-comment"
                rows={4}
                maxLength={500}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Share anything helpful about punctuality, pickup clarity, or ride safety..."
                className="w-full rounded-xl border border-hairline bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-brand-navy focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-amber"
              />
              <p className="text-right text-xs text-ink-muted tabular-nums">
                {comment.length} / 500
              </p>
            </div>

            {actionError && (
              <NoticeBanner tone="danger" title="Feedback could not be submitted">
                {actionError}
              </NoticeBanner>
            )}

            <div className="flex flex-col-reverse gap-2.5 border-t border-hairline pt-4 sm:flex-row sm:justify-between">
              <Button variant="secondary" onClick={onReturnHome}>
                Skip for now
              </Button>
              <Button
                variant="accent"
                size="lg"
                disabled={rating < 1 || busy}
                onClick={() => onSubmitFeedback(rating, comment.trim())}
              >
                {busy ? 'Submitting...' : 'Submit feedback'}
              </Button>
            </div>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // C14 — Cancelled or Expired Request
  const isExpired = ride.status === 'expired';
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <section
        className={`rounded-2xl border p-5 sm:p-6 ${
          isExpired
            ? 'border-status-warning-border bg-status-warning-soft'
            : 'border-status-danger-border bg-status-danger-soft'
        }`}
      >
        <div className="flex items-center gap-2.5">
          {isExpired ? (
            <Clock className="h-5 w-5 text-status-warning" aria-hidden="true" />
          ) : (
            <XCircle className="h-5 w-5 text-status-danger" aria-hidden="true" />
          )}
          <StatusTag tone={isExpired ? 'warning' : 'danger'}>
            {isExpired ? 'Request expired' : 'Request cancelled'}
          </StatusTag>
        </div>
        <h1 className="mt-3 text-2xl font-bold tracking-tight text-ink">
          {isExpired
            ? 'No rider matched before the request expired.'
            : 'This ride request was cancelled.'}
        </h1>
        <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">
          {ride.cancellationReason ??
            (isExpired
              ? 'Availability varies across the Ilorin pilot area. You can adjust your fare proposal and try again.'
              : 'This request closed without starting a trip.')}
        </p>
      </section>

      <SurfaceCard kicker="Closed Request" title="Request details">
        <dl className="space-y-2.5 text-sm">
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Pickup area</dt>
            <dd className="text-right font-medium text-ink">{pickupDisplay}</dd>
          </div>
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Destination</dt>
            <dd className="text-right font-medium text-ink">{ride.destinationLabel}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-muted">Proposed fare</dt>
            <dd className="font-semibold text-ink tabular-nums">
              {formatNaira(proposedFare)}
            </dd>
          </div>
        </dl>

        <div className="mt-4">
          <NoticeBanner tone="success" title="No payment obligation">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-status-success" aria-hidden="true" />
              No fare agreement or payment obligation applies to a cancelled or expired request.
            </span>
          </NoticeBanner>
        </div>

        <div className="mt-6">
          <Button variant="accent" size="lg" fullWidth onClick={onReturnHome}>
            Start a new request
          </Button>
        </div>
      </SurfaceCard>
    </div>
  );
}
