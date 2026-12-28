'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Phone,
  Star,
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
  formatRiderNaira,
  type RiderActiveRideView,
  type RiderRideStage,
} from '@/components/rider/types';
import type { TripProblemCategory } from '@/types/database';

interface RiderTripOperationsProps {
  stage: Extract<RiderRideStage, 'R09' | 'R10' | 'R11' | 'R12'>;
  ride: RiderActiveRideView;
  busy?: boolean;
  actionError?: string | null;
  actionSuccess?: string | null;
  onMarkArrived: () => Promise<void>;
  onStartTrip: () => Promise<void>;
  onCompleteTrip: () => Promise<void>;
  onCancelRide: (reason: string) => Promise<void>;
  onReportProblem: (category: TripProblemCategory, description: string) => Promise<boolean>;
  onSubmitFeedback: (rating: number, comment: string) => Promise<void>;
  onReturnDashboard: () => void;
}

const RIDER_PROBLEM_CATEGORIES: Array<{ value: TripProblemCategory; label: string }> = [
  { value: 'safety_concern', label: 'Safety concern' },
  { value: 'fare_dispute', label: 'Fare disagreement' },
  { value: 'pickup_issue', label: 'Pickup location issue' },
  { value: 'route_issue', label: 'Route or destination change issue' },
  { value: 'customer_no_show', label: 'Customer did not show up' },
  { value: 'stuck_trip', label: 'Trip stuck or needs admin review' },
  { value: 'other', label: 'Other incident' },
];

export function RiderTripOperations({
  stage,
  ride,
  busy = false,
  actionError = null,
  actionSuccess = null,
  onMarkArrived,
  onStartTrip,
  onCompleteTrip,
  onCancelRide,
  onReportProblem,
  onSubmitFeedback,
  onReturnDashboard,
}: RiderTripOperationsProps) {
  const [reachedDestination, setReachedDestination] = useState(false);
  const [confirmCompleteOpen, setConfirmCompleteOpen] = useState(false);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelReasonError, setCancelReasonError] = useState<string | null>(null);

  const [reportOpen, setReportOpen] = useState(false);
  const [reportCategory, setReportCategory] = useState<TripProblemCategory>('safety_concern');
  const [reportDescription, setReportDescription] = useState('');
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportSubmitted, setReportSubmitted] = useState(false);

  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');

  const customerName = ride.matchedCustomerName ?? 'Customer';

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
      onConfirm={() => void handleConfirmCancel()}
      title="Cancel before trip starts?"
      description="Provide a short reason for cancelling before pickup starts. Your status will return to Offline."
      confirmLabel="Confirm cancellation"
      confirmVariant="danger"
    >
      <div className="space-y-2">
        <label
          htmlFor="rider-trip-cancel-reason"
          className="block text-xs font-semibold text-ink"
        >
          Cancellation reason
        </label>
        <input
          id="rider-trip-cancel-reason"
          type="text"
          value={cancelReason}
          onChange={(e) => {
            setCancelReason(e.target.value);
            setCancelReasonError(null);
          }}
          placeholder="e.g. Customer unreachable at pickup"
          maxLength={240}
          className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
        />
        {cancelReasonError && (
          <p className="text-xs font-medium text-status-danger">{cancelReasonError}</p>
        )}
      </div>
    </ConfirmDialog>
  );

  // R09 — Heading to Pickup (01 / 04)
  if (stage === 'R09') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={1}
          totalSteps={4}
          tone="navy"
          title="Make your way to the pickup point."
          subtitle="The fare is agreed. Follow the unlocked pickup location and mark arrival once you get there."
          rightSlot={<StatusTag tone="success">En route</StatusTag>}
        />

        {actionError && (
          <NoticeBanner tone="danger" title="Action failed">
            {actionError}
          </NoticeBanner>
        )}

        <SurfaceCard padded={false} className="overflow-hidden p-3">
          <PilotMapShell
            heightClass="h-52 sm:h-60"
            pinPosition={
              ride.pickupLatitude !== null &&
              ride.pickupLatitude !== undefined &&
              ride.pickupLongitude !== null &&
              ride.pickupLongitude !== undefined
                ? [ride.pickupLatitude, ride.pickupLongitude]
                : null
            }
            pinLabel="Customer pickup"
            caption="Unlocked customer pickup coordinates in Ilorin."
          />
        </SurfaceCard>

        <SurfaceCard>
          <div className="space-y-4">
            <div className="rounded-xl border border-status-success-border bg-status-success-soft/60 p-4">
              <p className="text-[11px] font-semibold tracking-wider text-status-success uppercase">
                Exact Pickup · Shared After Agreement
              </p>
              <p className="mt-1 text-sm font-semibold text-ink">
                {ride.exactPickupNote ?? ride.pickupAreaLabel}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <p className="text-xs text-ink-muted">Agreed fare</p>
                <p className="mt-1 text-xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null
                    ? formatRiderNaira(ride.agreedFareNgn)
                    : '—'}
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <div className="min-w-0">
                  <p className="text-xs text-ink-muted">Matched customer</p>
                  <p className="mt-1 truncate text-sm font-bold text-ink">
                    {customerName}
                  </p>
                </div>
                {ride.matchedCustomerPhone && (
                  <a
                    href={`tel:${ride.matchedCustomerPhone}`}
                    aria-label="Call customer"
                    className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg bg-brand-navy text-white hover:bg-brand-navy-hover"
                  >
                    <Phone className="h-4 w-4" aria-hidden="true" />
                  </a>
                )}
              </div>
            </div>

            <NoticeBanner tone="info" title="Next: mark your arrival">
              The trip has not started. Mark arrival once you physically reach the pickup point — arrival is required before starting the trip.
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
                onClick={() => void onMarkArrived()}
              >
                <span>{busy ? 'Updating...' : 'Mark arrived at pickup'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // R10 — Arrived at Pickup (02 / 04)
  if (stage === 'R10') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={2}
          totalSteps={4}
          tone="success"
          title="You're at the pickup point."
          subtitle={`Confirm the agreed pickup with ${customerName} before starting the trip.`}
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
              <p className="text-[11px] font-semibold tracking-wider text-status-success uppercase">
                Confirm Pickup
              </p>
              <p className="mt-1 text-sm font-semibold text-ink">
                {ride.exactPickupNote ?? ride.pickupAreaLabel}
              </p>
              <p className="mt-1 text-xs text-ink-muted">
                Destination: {ride.destinationLabel}
              </p>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-hairline bg-canvas/50 p-4">
              <div>
                <p className="text-xs text-ink-muted">Confirmed by both parties</p>
                <p className="text-xl font-bold text-brand-navy tabular-nums">
                  {ride.agreedFareNgn !== null
                    ? formatRiderNaira(ride.agreedFareNgn)
                    : '—'}
                </p>
              </div>
              {ride.matchedCustomerPhone && (
                <a
                  href={`tel:${ride.matchedCustomerPhone}`}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-hairline bg-surface px-3.5 text-xs font-semibold text-brand-navy hover:bg-canvas"
                >
                  <Phone className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Call customer</span>
                </a>
              )}
            </div>

            <NoticeBanner tone="warning" title="Starting is a separate step">
              Only start once the customer is seated and ready at pickup. Ordinary cancellation closes once the trip starts.
            </NoticeBanner>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:justify-between">
              <Button
                variant="outline-danger"
                size="md"
                disabled={busy}
                onClick={() => setCancelOpen(true)}
              >
                Cancel before trip starts
              </Button>
              <Button
                variant="accent"
                size="lg"
                disabled={busy}
                onClick={() => void onStartTrip()}
              >
                <span>{busy ? 'Starting...' : 'Start agreed trip'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </SurfaceCard>

        {cancelModal}
      </div>
    );
  }

  // R11 — Trip in Progress (03 / 04) — Ordinary cancellation BLOCKED; private problem report available
  if (stage === 'R11') {
    return (
      <div className="mx-auto max-w-2xl space-y-5">
        <StepProgressHeader
          step={3}
          totalSteps={4}
          tone="navy"
          title="Keep the destination in view."
          subtitle="Your fare stays locked as agreed for this trip."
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
                  {ride.agreedFareNgn !== null
                    ? formatRiderNaira(ride.agreedFareNgn)
                    : '—'}
                </p>
              </div>
              <StatusTag tone="success">Fare locked</StatusTag>
            </div>

            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Customer</dt>
                <dd className="font-semibold text-ink">{customerName}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Destination</dt>
                <dd className="text-right font-semibold text-ink">
                  {ride.destinationLabel}
                </dd>
              </div>
            </dl>

            <NoticeBanner tone="warning" title="Complete only at the agreed destination">
              Ordinary cancellation is blocked during an active trip. Confirm completion only upon reaching the agreed destination.
            </NoticeBanner>

            <label className="flex min-h-[48px] cursor-pointer items-center gap-3 rounded-xl border border-hairline bg-canvas/40 px-4 py-3 text-sm font-medium text-ink">
              <input
                type="checkbox"
                checked={reachedDestination}
                onChange={(e) => setReachedDestination(e.target.checked)}
                className="h-4 w-4 rounded border-hairline accent-brand-navy"
              />
              <span>I&apos;ve reached the agreed destination</span>
            </label>

            <Button
              variant="accent"
              size="lg"
              fullWidth
              disabled={!reachedDestination || busy}
              onClick={() => setConfirmCompleteOpen(true)}
            >
              <span>{busy ? 'Completing...' : 'Complete trip'}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>

            {reportSubmitted && (
              <NoticeBanner tone="success" title="Private problem report submitted">
                Your incident report has been logged privately for ZOGBEM operations review.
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
                    Visible only to you and ZOGBEM administrators.
                  </p>
                  <select
                    aria-label="Problem category"
                    value={reportCategory}
                    onChange={(e) =>
                      setReportCategory(e.target.value as TripProblemCategory)
                    }
                    className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                  >
                    {RIDER_PROBLEM_CATEGORIES.map((c) => (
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
                    placeholder="Describe the incident (minimum 10 characters)..."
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
                      onClick={() => void handleSubmitReport()}
                    >
                      Submit private report
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </SurfaceCard>

        <ConfirmDialog
          open={confirmCompleteOpen}
          onClose={() => setConfirmCompleteOpen(false)}
          onConfirm={() => {
            setConfirmCompleteOpen(false);
            void onCompleteTrip();
          }}
          title="Confirm trip completion?"
          description="Confirm that you have reached the agreed destination. You and the customer settle the agreed cash fare directly offline, and your availability will reset to Offline until you capture fresh GPS."
          confirmLabel="Confirm completion"
          confirmVariant="success"
        />
      </div>
    );
  }

  // R12 — Trip Completed (04 / 04)
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <StepProgressHeader
        step={4}
        totalSteps={4}
        tone="success"
        title="This trip is complete."
        subtitle="You confirmed trip completion. Your status is now Offline until you refresh GPS and go Free again."
        rightSlot={<StatusTag tone="success">Completed</StatusTag>}
      />

      {actionError && (
        <NoticeBanner tone="danger" title="Action failed">
          {actionError}
        </NoticeBanner>
      )}
      {actionSuccess && (
        <NoticeBanner tone="success" title="Saved">
          {actionSuccess}
        </NoticeBanner>
      )}

      <SurfaceCard kicker="Trip Summary" title="Completed journey">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-status-success">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Fare agreed
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Trip started
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              Trip completed
            </span>
          </div>

          <dl className="space-y-2.5 text-sm">
            <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
              <dt className="text-ink-muted">Matched customer</dt>
              <dd className="font-medium text-ink">{customerName}</dd>
            </div>
            <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
              <dt className="text-ink-muted">Pickup</dt>
              <dd className="text-right font-medium text-ink">
                {ride.exactPickupNote ?? ride.pickupAreaLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
              <dt className="text-ink-muted">Destination</dt>
              <dd className="text-right font-medium text-ink">
                {ride.destinationLabel}
              </dd>
            </div>
            <div className="flex justify-between gap-4 pt-1">
              <dt className="font-medium text-ink">Final agreed fare</dt>
              <dd className="text-xl font-bold text-brand-navy tabular-nums">
                {ride.agreedFareNgn !== null
                  ? formatRiderNaira(ride.agreedFareNgn)
                  : '—'}
              </dd>
            </div>
          </dl>

          <NoticeBanner tone="warning" title="Payment is settled offline">
            The customer and rider arrange cash payment directly. ZOGBEM does not process or verify payment.
          </NoticeBanner>

          {!ride.hasSubmittedFeedback && (
            <div className="space-y-3 rounded-xl border border-hairline bg-canvas/40 p-4">
              <p className="text-sm font-semibold text-ink">
                Rate this completed trip (optional)
              </p>
              <div
                role="radiogroup"
                aria-label="Rider trip rating from 1 to 5"
                className="grid grid-cols-5 gap-2"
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
                      className={`flex min-h-[44px] flex-col items-center justify-center rounded-xl border text-xs font-bold tabular-nums transition-colors ${
                        selected
                          ? 'border-brand-amber bg-status-warning-soft text-brand-navy'
                          : 'border-hairline bg-surface text-ink-muted hover:bg-canvas'
                      }`}
                    >
                      <Star
                        className={`h-3.5 w-3.5 ${
                          selected ? 'fill-brand-amber text-brand-amber' : 'text-ink-muted'
                        }`}
                        aria-hidden="true"
                      />
                      <span>{score}</span>
                    </button>
                  );
                })}
              </div>
              <textarea
                rows={2}
                maxLength={500}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Optional note about pickup clarity or trip experience..."
                className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink"
              />
              <Button
                variant="accent"
                size="md"
                disabled={rating < 1 || busy}
                onClick={() => void onSubmitFeedback(rating, comment.trim())}
              >
                {busy ? 'Submitting...' : 'Submit rider feedback'}
              </Button>
            </div>
          )}

          <Button
            variant="primary"
            size="lg"
            fullWidth
            onClick={onReturnDashboard}
          >
            <span>Return to rider dashboard</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </SurfaceCard>
    </div>
  );
}
