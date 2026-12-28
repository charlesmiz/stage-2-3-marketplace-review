'use client';

import { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Phone,
  XCircle,
} from 'lucide-react';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { FareInput } from '@/components/ui/FareInput';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  formatRiderNaira,
  type RiderActiveRideView,
  type RiderRideStage,
} from '@/components/rider/types';

interface RiderRequestNegotiationProps {
  stage: Extract<RiderRideStage, 'R05' | 'R06' | 'R07' | 'R08'>;
  ride: RiderActiveRideView;
  busy?: boolean;
  actionError?: string | null;
  onReviewOffer: () => void;
  onBackToRequest: () => void;
  onAcceptOriginal: () => Promise<void>;
  onDeclineRequest: () => Promise<void>;
  onSendCounteroffer: (amountNgn: number, note?: string) => Promise<void>;
  onMarkEnRoute: () => Promise<void>;
  onCancelRide: (reason: string) => Promise<void>;
  onReturnDashboard: () => void;
}

/**
 * R05 (Incoming Ride Request - pre-agreement masked),
 * R06 (Accept / Decline / 1x Counteroffer),
 * R07 (Counteroffer Sent / Waiting),
 * R08 (Confirmed Ride - exact pickup coords/note & customer phone unlocked).
 */
export function RiderRequestNegotiation({
  stage,
  ride,
  busy = false,
  actionError = null,
  onReviewOffer,
  onBackToRequest,
  onAcceptOriginal,
  onDeclineRequest,
  onSendCounteroffer,
  onMarkEnRoute,
  onCancelRide,
  onReturnDashboard,
}: RiderRequestNegotiationProps) {
  const [counterFare, setCounterFare] = useState('');
  const [counterNote, setCounterNote] = useState('');
  const [counterError, setCounterError] = useState<string | null>(null);
  const [declineDialogOpen, setDeclineDialogOpen] = useState(false);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelReasonError, setCancelReasonError] = useState<string | null>(null);

  // R05 — Incoming Ride Request (Pre-Agreement Masked)
  if (stage === 'R05') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <button
          type="button"
          onClick={onReturnDashboard}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-semibold text-brand-navy hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to incoming queue</span>
        </button>

        <section className="rounded-2xl bg-brand-navy p-5 text-white sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-brand-amber uppercase">
              New Request · Ready for Review
            </span>
            <StatusTag tone="success">
              {ride.approxDistanceKm !== null && ride.approxDistanceKm !== undefined
                ? `~${ride.approxDistanceKm.toFixed(1)} km away`
                : 'Nearby'}
            </StatusTag>
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight">
            A ride request came in.
          </h1>
          <p className="mt-1.5 text-sm text-white/80">
            Review the general pickup area and the customer&apos;s proposed fare before choosing your response.
          </p>
        </section>

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard kicker="Requested Journey" title="Pickup area to destination">
          <div className="space-y-4">
            <PilotMapShell
              heightClass="h-48 sm:h-56"
              caption="Area context only. No exact pickup coordinates, pickup note, or customer phone are shown before fare agreement."
            />

            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-navy text-xs font-bold text-white tabular-nums">
                  01
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    Start · General Pickup Area
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-ink">
                    {ride.pickupAreaLabel}
                  </p>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    Exact pickup coordinates &amp; note unlock only after fare agreement
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-amber text-xs font-bold text-brand-navy tabular-nums">
                  02
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    End · Verified Destination
                  </p>
                  <p className="mt-0.5 text-sm font-semibold text-ink">
                    {ride.destinationLabel}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-status-warning-border bg-status-warning-soft p-4">
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-status-warning uppercase">
                  Customer&apos;s Proposed Fare
                </p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  {ride.guidanceMinFareNgn && ride.guidanceMaxFareNgn
                    ? `Guide: ${formatRiderNaira(ride.guidanceMinFareNgn)}–${formatRiderNaira(ride.guidanceMaxFareNgn)} · Offline cash`
                    : 'Offline cash settlement'}
                </p>
              </div>
              <p className="text-2xl font-bold text-brand-navy tabular-nums">
                {formatRiderNaira(ride.customerProposedFareNgn)}
              </p>
            </div>

            <Button variant="accent" size="lg" fullWidth onClick={onReviewOffer}>
              <span>Review and respond</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // R06 — Request Response / Counteroffer (1x rule)
  if (stage === 'R06') {
    async function handleSubmitCounter() {
      const parsed = Number.parseInt(counterFare, 10);
      if (!Number.isFinite(parsed) || parsed <= 0 || String(parsed) !== counterFare.trim()) {
        setCounterError('Enter an amount above zero in whole Nigerian Naira.');
        return;
      }
      setCounterError(null);
      await onSendCounteroffer(parsed, counterNote.trim() || undefined);
    }

    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <div>
          <button
            type="button"
            onClick={onBackToRequest}
            className="inline-flex min-h-[40px] items-center gap-1.5 text-xs font-semibold text-brand-navy hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Request details</span>
          </button>
          <p className="mt-2 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Your Decision
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            How would you like to respond?
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Accept the customer&apos;s fare immediately, submit one counteroffer, or decline for yourself.
          </p>
        </div>

        {actionError && (
          <NoticeBanner tone="danger" title="Could not submit response">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard
          kicker="Customer's Offer"
          title="Original proposed fare"
          action={<StatusTag tone="navy">Original</StatusTag>}
        >
          <div className="space-y-4">
            <div className="flex items-baseline justify-between rounded-xl border border-hairline bg-canvas/50 p-4">
              <span className="text-xs font-medium text-ink-muted">
                Proposed before trip begins
              </span>
              <span className="text-2xl font-bold text-brand-navy tabular-nums">
                {formatRiderNaira(ride.customerProposedFareNgn)}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Button
                variant="accent"
                size="lg"
                fullWidth
                disabled={busy}
                onClick={() => void onAcceptOriginal()}
              >
                <span>{busy ? 'Confirming...' : 'Accept this fare'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button
                variant="outline-danger"
                size="lg"
                fullWidth
                disabled={busy}
                onClick={() => setDeclineDialogOpen(true)}
              >
                Decline the request
              </Button>
            </div>
          </div>
        </SurfaceCard>

        <SurfaceCard
          kicker="Or Suggest a Different Fare"
          title="Make one counteroffer"
          description="The customer will decide whether to accept or decline your suggested fare."
        >
          {ride.hasCounteroffered ? (
            <NoticeBanner tone="warning" title="1× counteroffer already used">
              You have already submitted your single allowed counteroffer on this ride request. You can still accept the customer&apos;s original fare or decline.
            </NoticeBanner>
          ) : (
            <div className="space-y-4">
              <FareInput
                id="rider-counteroffer-amount"
                label="Your counteroffer (NGN)"
                value={counterFare}
                onChange={(val) => {
                  setCounterFare(val);
                  setCounterError(null);
                }}
                placeholder="Enter whole Naira amount"
                guidanceLabel={`Original: ${formatRiderNaira(ride.customerProposedFareNgn)}`}
                helperText="Enter a whole amount in naira. Check the amount before sending."
                error={counterError ?? undefined}
              />

              <div className="space-y-1.5">
                <label
                  htmlFor="rider-counteroffer-note"
                  className="block text-xs font-medium text-ink"
                >
                  Short note (optional)
                </label>
                <input
                  id="rider-counteroffer-note"
                  type="text"
                  maxLength={160}
                  value={counterNote}
                  onChange={(e) => setCounterNote(e.target.value)}
                  placeholder="e.g. Heavy traffic along Taiwo road"
                  className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                />
              </div>

              <NoticeBanner tone="warning" title="1× counteroffer rule">
                Only one counteroffer is permitted per request. Sending it does not confirm the ride — wait for the customer to accept before heading to pickup.
              </NoticeBanner>

              <Button
                variant="primary"
                size="lg"
                fullWidth
                disabled={busy}
                onClick={() => void handleSubmitCounter()}
              >
                <span>{busy ? 'Sending...' : 'Send counteroffer'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          )}
        </SurfaceCard>

        <ConfirmDialog
          open={declineDialogOpen}
          onClose={() => setDeclineDialogOpen(false)}
          onConfirm={() => {
            setDeclineDialogOpen(false);
            void onDeclineRequest();
          }}
          title="Decline this ride request?"
          description="Declining removes this request from your queue. The customer's request stays open for other nearby riders."
          confirmLabel="Decline request"
          confirmVariant="danger"
        />
      </div>
    );
  }

  // R07 — Counteroffer Sent / Waiting
  if (stage === 'R07') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <section className="rounded-2xl border border-status-warning-border bg-status-warning-soft p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold tracking-wider text-status-warning uppercase">
              Counteroffer Sent
            </span>
            <StatusTag tone="warning">Waiting</StatusTag>
          </div>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-ink">
            Waiting on the customer&apos;s decision.
          </h1>
          <p className="mt-1.5 text-sm text-ink-muted">
            You&apos;ve sent your one counteroffer. There is no agreement yet — do not head to pickup until accepted.
          </p>
        </section>

        <SurfaceCard kicker="Fare Offers" title="Same ride request">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-hairline bg-canvas/60 p-4">
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Their offer · Original
              </p>
              <p className="mt-2 text-2xl font-bold text-ink tabular-nums">
                {formatRiderNaira(ride.customerProposedFareNgn)}
              </p>
            </div>
            <div className="rounded-xl border border-brand-navy-border bg-brand-navy-soft p-4">
              <p className="text-[11px] font-semibold tracking-wider text-brand-navy uppercase">
                Your counteroffer · Sent
              </p>
              <p className="mt-2 text-2xl font-bold text-brand-navy tabular-nums">
                {ride.riderCounterofferFareNgn !== null
                  ? formatRiderNaira(ride.riderCounterofferFareNgn)
                  : '—'}
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-2.5 border-t border-hairline pt-4">
            <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
              What happens next
            </p>
            <ul className="space-y-2 text-sm text-ink-muted">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
                <span><strong className="text-ink">They accept:</strong> Fare agreed — you move to Busy and exact pickup &amp; phone unlock.</span>
              </li>
              <li className="flex items-center gap-2">
                <XCircle className="h-4 w-4 shrink-0 text-status-danger" aria-hidden="true" />
                <span><strong className="text-ink">They decline:</strong> Only your counteroffer closes and you stay Free for other requests.</span>
              </li>
              <li className="flex items-center gap-2">
                <Clock className="h-4 w-4 shrink-0 text-status-warning" aria-hidden="true" />
                <span><strong className="text-ink">Request expires:</strong> Request closes automatically without agreement.</span>
              </li>
            </ul>
          </div>

          <div className="mt-6">
            <Button variant="secondary" fullWidth onClick={onReturnDashboard}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>Return to dashboard</span>
            </Button>
          </div>
        </SurfaceCard>
      </div>
    );
  }

  // R08 — Confirmed Ride (Exact pickup coords/note & customer phone unlocked)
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

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <section className="rounded-2xl bg-status-success p-5 text-white sm:p-6">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold tracking-wider text-white/90 uppercase">
            Fare Agreement Complete
          </span>
          <StatusTag tone="success">Confirmed</StatusTag>
        </div>
        <h1 className="mt-2 text-2xl font-bold tracking-tight">
          It&apos;s a confirmed ride.
        </h1>
        <p className="mt-1.5 text-sm text-white/90">
          You and the customer agreed on the fare. Your status is now Busy and the exact pickup details are unlocked below.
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
            <span>CUSTOMER</span>
            <span className="rounded-md bg-status-success px-2 py-1 text-white">
              AGREED
            </span>
            <span>YOU</span>
          </div>

          <div className="flex items-baseline justify-between rounded-xl border border-hairline bg-canvas/50 p-4">
            <div>
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Agreed fare
              </p>
              <p className="mt-0.5 text-xs text-ink-muted">
                Payment is settled offline in cash at trip end
              </p>
            </div>
            <p className="text-3xl font-bold text-brand-navy tabular-nums">
              {ride.agreedFareNgn !== null ? formatRiderNaira(ride.agreedFareNgn) : '—'}
            </p>
          </div>

          <div className="space-y-3">
            <div className="rounded-xl border border-status-success-border bg-status-success-soft/60 p-4">
              <p className="text-[11px] font-semibold tracking-wider text-status-success uppercase">
                Exact Pickup · Unlocked After Agreement
              </p>
              <p className="mt-1 text-sm font-semibold text-ink">
                {ride.exactPickupNote ?? ride.pickupAreaLabel}
              </p>
              {ride.pickupLatitude !== null &&
                ride.pickupLatitude !== undefined &&
                ride.pickupLongitude !== null &&
                ride.pickupLongitude !== undefined && (
                  <p className="mt-1 font-mono text-xs text-ink-muted tabular-nums">
                    GPS: {ride.pickupLatitude.toFixed(5)}, {ride.pickupLongitude.toFixed(5)}
                  </p>
                )}
            </div>

            <div className="rounded-xl border border-hairline p-4">
              <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Destination
              </p>
              <p className="mt-1 text-sm font-semibold text-ink">
                {ride.destinationLabel}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-hairline p-4">
              <div>
                <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  Matched Customer · Visible After Agreement
                </p>
                <p className="mt-1 text-sm font-bold text-ink">
                  {ride.matchedCustomerName ?? 'Matched Customer'}
                </p>
                <p className="text-xs text-ink-muted tabular-nums">
                  {ride.matchedCustomerPhone ?? 'Phone number not supplied'}
                </p>
              </div>
              {ride.matchedCustomerPhone && (
                <a
                  href={`tel:${ride.matchedCustomerPhone}`}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand-navy px-4 text-xs font-semibold text-white hover:bg-brand-navy-hover"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Call customer</span>
                </a>
              )}
            </div>
          </div>

          <NoticeBanner tone="warning" title="Before the trip">
            Tap below once you begin heading to pickup. You must mark arrival at pickup before starting the trip.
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
              disabled={busy}
              onClick={() => void onMarkEnRoute()}
            >
              <span>{busy ? 'Updating...' : 'Head to pickup'}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      </SurfaceCard>

      <ConfirmDialog
        open={cancelOpen}
        onClose={() => {
          setCancelOpen(false);
          setCancelReasonError(null);
        }}
        onConfirm={() => void handleConfirmCancel()}
        title="Cancel this confirmed ride?"
        description="Provide a short reason for cancelling before pickup. Your status will return to Offline."
        confirmLabel="Confirm cancellation"
        confirmVariant="danger"
      >
        <div className="space-y-2">
          <label
            htmlFor="rider-r08-cancel-reason"
            className="block text-xs font-semibold text-ink"
          >
            Cancellation reason
          </label>
          <input
            id="rider-r08-cancel-reason"
            type="text"
            value={cancelReason}
            onChange={(e) => {
              setCancelReason(e.target.value);
              setCancelReasonError(null);
            }}
            placeholder="e.g. Bike issue, unable to reach pickup"
            maxLength={240}
            className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
          />
          {cancelReasonError && (
            <p className="text-xs font-medium text-status-danger">{cancelReasonError}</p>
          )}
        </div>
      </ConfirmDialog>
    </div>
  );
}
