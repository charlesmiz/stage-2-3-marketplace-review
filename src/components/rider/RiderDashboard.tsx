'use client';

import {
  ArrowRight,
  Bike,
  CheckCircle2,
  Clock,
  MapPin,
  Radio,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import { Button } from '@/components/ui/Button';
import { KpiMetricCard } from '@/components/ui/KpiMetricCard';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { formatRiderNaira } from '@/components/rider/types';
import type { RiderPreAgreementRequestView } from '@/lib/marketplace/projections';
import type { RiderAvailabilityStatus } from '@/types/database';

interface RiderDashboardProps {
  fullName: string | null;
  plateNumber: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  freeExpiresAt: string | null;
  locationUpdatedAt: string | null;
  requiresFreshLocationForFree: boolean;
  availabilityBusy: boolean;
  locationBusy: boolean;
  availabilityError: string | null;
  availabilityNotice: string | null;
  incomingRequests: RiderPreAgreementRequestView[];
  completedTodayCount: number;
  onChangeAvailability: (next: RiderAvailabilityStatus) => Promise<void>;
  onRenewFree: () => Promise<void>;
  onRefreshLocation: () => Promise<void>;
  onRefreshQueue: () => Promise<void>;
  onSelectIncomingRequest: (rideRequestId: string) => void;
}

function formatRemainingMinutes(iso: string | null): string | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  if (!Number.isFinite(ms)) return null;
  if (ms <= 0) return 'Expired';
  const mins = Math.ceil(ms / 60_000);
  return `${mins} min left`;
}

function getLocationFreshness(locationUpdatedAt: string | null): {
  label: string;
  tone: 'success' | 'warning' | 'neutral';
  detail: string;
} {
  if (!locationUpdatedAt) {
    return {
      label: 'Not shared',
      tone: 'warning',
      detail: 'Share a foreground GPS fix to become eligible in Free mode.',
    };
  }
  const ageMs = Date.now() - new Date(locationUpdatedAt).getTime();
  const ageMins = Math.max(0, Math.floor(ageMs / 60_000));
  if (ageMs <= 10 * 60_000) {
    return {
      label: 'Fresh',
      tone: 'success',
      detail:
        ageMins === 0
          ? 'Updated just now · Foreground GPS refreshes every 90s while Free.'
          : `Updated ${ageMins} min ago · Within 10-minute matching freshness window.`,
    };
  }
  return {
    label: 'Stale (>10m)',
    tone: 'warning',
    detail: `Last GPS fix was ${ageMins} min ago. Refresh GPS to receive new ride matches.`,
  };
}

export function RiderDashboard({
  fullName,
  plateNumber,
  availabilityStatus,
  freeExpiresAt,
  locationUpdatedAt,
  requiresFreshLocationForFree,
  availabilityBusy,
  locationBusy,
  availabilityError,
  availabilityNotice,
  incomingRequests,
  completedTodayCount,
  onChangeAvailability,
  onRenewFree,
  onRefreshLocation,
  onRefreshQueue,
  onSelectIncomingRequest,
}: RiderDashboardProps) {
  const remainingFree = formatRemainingMinutes(freeExpiresAt);
  const gpsState = getLocationFreshness(locationUpdatedAt);

  const statusTagLabel =
    availabilityStatus === 'free'
      ? 'Free · Ready'
      : availabilityStatus === 'busy'
        ? 'Busy · On Trip / Paused'
        : 'Offline';
  const statusTagTone =
    availabilityStatus === 'free'
      ? 'success'
      : availabilityStatus === 'busy'
        ? 'warning'
        : 'neutral';

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      {/* Navy Top Rider Profile Header */}
      <section className="rounded-2xl bg-brand-navy p-5 text-white sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-white/12 text-brand-amber">
              <Bike className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-lg font-bold tracking-tight sm:text-xl">
                  {fullName ?? 'Approved Rider'}
                </h1>
                <span className="rounded bg-brand-amber px-1.5 py-0.5 text-[10px] font-bold tracking-wider text-brand-navy uppercase">
                  Rider
                </span>
              </div>
              <p className="mt-0.5 text-xs text-white/80">
                Okada {plateNumber ? `#${plateNumber}` : '· Plate pending'} ·{' '}
                {BRAND_CONFIG.pilotArea.city} Pilot
              </p>
            </div>
          </div>

          <StatusTag tone={statusTagTone}>{statusTagLabel}</StatusTag>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        <div className="space-y-5 lg:col-span-7">
          {/* Availability Status Card */}
          <SurfaceCard
            kicker="Availability Status"
            title={
              availabilityStatus === 'free'
                ? 'Free · Ready for Rides'
                : availabilityStatus === 'busy'
                  ? 'Busy · Paused from New Matches'
                  : 'Offline · Not Receiving Requests'
            }
            action={
              availabilityStatus === 'free' && remainingFree ? (
                <StatusTag tone={remainingFree === 'Expired' ? 'warning' : 'success'}>
                  {remainingFree}
                </StatusTag>
              ) : (
                <StatusTag tone={statusTagTone}>
                  {availabilityStatus.toUpperCase()}
                </StatusTag>
              )
            }
          >
            <div className="space-y-4">
              <SegmentedToggle<RiderAvailabilityStatus>
                ariaLabel="Rider availability status"
                fullWidth
                activeTone={availabilityStatus === 'free' ? 'success' : 'navy'}
                value={availabilityStatus}
                onChange={(next) => {
                  if (!availabilityBusy && next !== availabilityStatus) {
                    void onChangeAvailability(next);
                  }
                }}
                options={[
                  { value: 'offline', label: 'Offline' },
                  { value: 'free', label: 'Free (30m)' },
                  { value: 'busy', label: 'Busy' },
                ]}
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs leading-relaxed text-ink-muted">
                  Free mode expires automatically after 30 minutes on the server unless manually renewed with a fresh foreground GPS fix.
                </p>
                {availabilityStatus === 'free' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={availabilityBusy}
                    onClick={() => void onRenewFree()}
                  >
                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Renew 30m Free</span>
                  </Button>
                )}
              </div>

              {requiresFreshLocationForFree && availabilityStatus !== 'free' && (
                <NoticeBanner tone="info" title="Fresh GPS required before going Free">
                  After completing a trip or expiry, capture a fresh foreground GPS signal to switch back to Free mode.
                </NoticeBanner>
              )}

              {availabilityError && (
                <NoticeBanner tone="danger" title="Availability update failed">
                  {availabilityError}
                </NoticeBanner>
              )}
              {availabilityNotice && (
                <NoticeBanner tone="success" title="Status updated">
                  {availabilityNotice}
                </NoticeBanner>
              )}
            </div>
          </SurfaceCard>

          {/* Foreground GPS Signal Card */}
          <SurfaceCard>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-brand-navy-soft text-brand-navy">
                  <Radio className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-ink">
                    Foreground GPS · {BRAND_CONFIG.pilotArea.city}
                  </p>
                  <p className="text-xs text-ink-muted">{gpsState.detail}</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <StatusTag tone={gpsState.tone}>{gpsState.label}</StatusTag>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={locationBusy}
                  onClick={() => void onRefreshLocation()}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{locationBusy ? 'Locating...' : 'Refresh GPS'}</span>
                </Button>
              </div>
            </div>
          </SurfaceCard>

          {/* Incoming Notified Requests Queue (Pre-Agreement Masked) */}
          <SurfaceCard
            kicker="Incoming Queue"
            title={
              incomingRequests.length > 0
                ? `${incomingRequests.length} notified ${incomingRequests.length === 1 ? 'request' : 'requests'}`
                : 'No active ride requests right now'
            }
            description={
              incomingRequests.length > 0
                ? 'Tap a request to review the general pickup area, destination, and proposed fare. Exact pickup coordinates and customer contact unlock only after agreement.'
                : 'Stay in Free mode with a fresh foreground GPS fix. Nearby customer fare proposals will appear here automatically.'
            }
            action={
              <Button variant="secondary" size="sm" onClick={() => void onRefreshQueue()}>
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Refresh</span>
              </Button>
            }
          >
            {incomingRequests.length === 0 ? (
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-xl border border-hairline bg-canvas/60 p-3 text-center">
                  <p className="text-[11px] font-medium text-ink-muted">Mode</p>
                  <p className="mt-1 text-sm font-bold text-ink capitalize">
                    {availabilityStatus}
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas/60 p-3 text-center">
                  <p className="text-[11px] font-medium text-ink-muted">GPS</p>
                  <p className="mt-1 text-sm font-bold text-ink">{gpsState.label}</p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas/60 p-3 text-center">
                  <p className="text-[11px] font-medium text-ink-muted">Settlement</p>
                  <p className="mt-1 text-sm font-bold text-ink">Cash</p>
                </div>
              </div>
            ) : (
              <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline">
                {incomingRequests.map((req) => (
                  <button
                    key={req.id}
                    type="button"
                    onClick={() => onSelectIncomingRequest(req.id)}
                    className="flex w-full items-center justify-between gap-3 bg-surface p-4 text-left transition-colors hover:bg-canvas/60"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusTag tone={req.myOffer?.status === 'pending' ? 'warning' : 'navy'}>
                          {req.myOffer?.status === 'pending'
                            ? 'Counteroffer Sent'
                            : 'Open Request'}
                        </StatusTag>
                        {req.approxDistanceKm !== null && (
                          <span className="text-xs font-medium text-ink-muted tabular-nums">
                            ~{req.approxDistanceKm.toFixed(1)} km away
                          </span>
                        )}
                      </div>
                      <p className="truncate text-sm font-semibold text-ink">
                        {req.pickupAreaLabel} → {req.dropoffLandmarkName}
                      </p>
                      <p className="text-xs text-ink-muted">
                        Customer offer:{' '}
                        <strong className="text-brand-navy tabular-nums">
                          {formatRiderNaira(req.proposedFareNgn)}
                        </strong>
                        {req.guidanceMinFareNgn && req.guidanceMaxFareNgn
                          ? ` · Guide ${formatRiderNaira(req.guidanceMinFareNgn)}–${formatRiderNaira(req.guidanceMaxFareNgn)}`
                          : ''}
                      </p>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  </button>
                ))}
              </div>
            )}
          </SurfaceCard>
        </div>

        {/* Right Column: KPIs & Pilot Map */}
        <div className="space-y-5 lg:col-span-5">
          <div className="grid grid-cols-2 gap-3">
            <KpiMetricCard
              label="Completed Today"
              value={completedTodayCount}
              detail="Okada trips settled"
              icon={<CheckCircle2 className="h-4 w-4 text-status-success" aria-hidden="true" />}
              tone="navy"
            />
            <KpiMetricCard
              label="Account Status"
              value="Approved"
              detail={`${BRAND_CONFIG.pilotArea.city} Pilot Active`}
              icon={<ShieldCheck className="h-4 w-4 text-status-success" aria-hidden="true" />}
              tone="success"
            />
          </div>

          <SurfaceCard
            kicker="Pilot Boundary"
            title={`${BRAND_CONFIG.pilotArea.city} Service Area`}
            action={<MapPin className="h-4 w-4 text-ink-muted" aria-hidden="true" />}
          >
            <PilotMapShell
              heightClass="h-56"
              caption="General Ilorin okada pilot viewport. Exact customer pickup points remain masked until fare agreement."
            />
          </SurfaceCard>
        </div>
      </div>
    </div>
  );
}
