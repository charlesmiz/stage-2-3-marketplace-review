'use client';

import { useState } from 'react';
import { ArrowRight, History } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  formatNaira,
  type CustomerRideHistoryItem,
} from '@/components/customer/types';

interface CustomerRidesHistoryProps {
  rides: CustomerRideHistoryItem[];
  sessionAuthenticated: boolean;
  onStartRequest: () => void;
}

type HistoryFilter = 'all' | 'completed' | 'cancelled' | 'expired';

export function CustomerRidesHistory({
  rides,
  sessionAuthenticated,
  onStartRequest,
}: CustomerRidesHistoryProps) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [selectedRide, setSelectedRide] = useState<CustomerRideHistoryItem | null>(null);

  const terminalRides = rides.filter(
    (ride) =>
      ride.status === 'completed' ||
      ride.status === 'cancelled' ||
      ride.status === 'expired'
  );

  const filtered =
    filter === 'all'
      ? terminalRides
      : terminalRides.filter((ride) => ride.status === filter);

  const statusTone = (status: CustomerRideHistoryItem['status']) =>
    status === 'completed' ? 'success' : status === 'expired' ? 'warning' : 'danger';

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Customer Activity
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Ride history
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Review past okada requests, agreed fares, and trip outcomes scoped to your private session.
          </p>
        </div>

        <SegmentedToggle<HistoryFilter>
          ariaLabel="Filter ride history by status"
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All', count: terminalRides.length },
            {
              value: 'completed',
              label: 'Completed',
              count: terminalRides.filter((r) => r.status === 'completed').length,
            },
            {
              value: 'cancelled',
              label: 'Cancelled',
              count: terminalRides.filter((r) => r.status === 'cancelled').length,
            },
            {
              value: 'expired',
              label: 'Expired',
              count: terminalRides.filter((r) => r.status === 'expired').length,
            },
          ]}
        />
      </div>

      {!sessionAuthenticated && (
        <NoticeBanner tone="info" title="Anonymous session required for history">
          Start your private anonymous customer session in Profile to keep ride records scoped under Row Level Security.
        </NoticeBanner>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        <div className={selectedRide ? 'lg:col-span-7' : 'lg:col-span-12'}>
          <SurfaceCard padded={false}>
            {filtered.length === 0 ? (
              <div className="p-5 sm:p-6">
                <EmptyState
                  title="No rides recorded yet"
                  description="Your completed, cancelled, and expired okada requests will appear here automatically after you request a ride."
                  action={
                    <Button variant="accent" onClick={onStartRequest}>
                      <span>Plan an okada ride</span>
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {filtered.map((ride) => {
                  const isSelected = selectedRide?.id === ride.id;
                  return (
                    <button
                      key={ride.id}
                      type="button"
                      onClick={() => setSelectedRide(ride)}
                      className={`flex w-full flex-col gap-2.5 p-4 text-left transition-colors sm:p-5 ${
                        isSelected
                          ? 'bg-brand-navy-soft/70'
                          : 'bg-surface hover:bg-canvas/60'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <StatusTag tone={statusTone(ride.status)}>
                            {ride.status.toUpperCase()}
                          </StatusTag>
                          <span className="font-mono text-xs text-ink-muted tabular-nums">
                            {ride.referenceCode}
                          </span>
                        </div>
                        <span className="text-xs text-ink-muted tabular-nums">
                          {ride.occurredAt}
                        </span>
                      </div>

                      <div className="flex items-end justify-between gap-4">
                        <div className="min-w-0 space-y-0.5">
                          <p className="truncate text-sm font-semibold text-ink">
                            {ride.pickupAreaLabel} → {ride.destinationLabel}
                          </p>
                          {ride.cancellationSummary && (
                            <p className="text-xs text-ink-muted">
                              {ride.cancellationSummary}
                            </p>
                          )}
                        </div>
                        <p className="shrink-0 text-base font-bold text-brand-navy tabular-nums">
                          {ride.agreedFareNgn !== null
                            ? formatNaira(ride.agreedFareNgn)
                            : formatNaira(ride.proposedFareNgn)}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </SurfaceCard>
        </div>

        {/* Desktop Split Detail Pane */}
        {selectedRide && (
          <div className="hidden lg:col-span-5 lg:block">
            <SurfaceCard
              kicker={`Reference · ${selectedRide.referenceCode}`}
              title="Ride details"
              action={
                <StatusTag tone={statusTone(selectedRide.status)}>
                  {selectedRide.status.toUpperCase()}
                </StatusTag>
              }
            >
              <RideHistoryDetailBody ride={selectedRide} />
            </SurfaceCard>
          </div>
        )}
      </div>

      {/* Mobile / Tablet Slide-over Detail Drawer */}
      <SlideOverDrawer
        open={Boolean(selectedRide)}
        onClose={() => setSelectedRide(null)}
        title="Ride details"
        subtitle={selectedRide ? `Reference ${selectedRide.referenceCode}` : undefined}
        widthClass="w-full sm:max-w-md lg:hidden"
      >
        {selectedRide && <RideHistoryDetailBody ride={selectedRide} />}
      </SlideOverDrawer>
    </div>
  );
}

function RideHistoryDetailBody({ ride }: { ride: CustomerRideHistoryItem }) {
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-xs text-ink-muted">
        <History className="h-4 w-4 shrink-0 text-brand-navy" aria-hidden="true" />
        <span className="tabular-nums">{ride.occurredAt}</span>
      </div>
      <dl className="space-y-2.5 text-sm">
        <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
          <dt className="text-ink-muted">Pickup area</dt>
          <dd className="text-right font-medium text-ink">{ride.pickupAreaLabel}</dd>
        </div>
        <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
          <dt className="text-ink-muted">Destination</dt>
          <dd className="text-right font-medium text-ink">{ride.destinationLabel}</dd>
        </div>
        {ride.riderFirstName && (
          <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
            <dt className="text-ink-muted">Rider</dt>
            <dd className="text-right font-medium text-ink">{ride.riderFirstName}</dd>
          </div>
        )}
        <div className="flex justify-between gap-4">
          <dt className="text-ink-muted">
            {ride.agreedFareNgn !== null ? 'Final agreed fare' : 'Proposed fare'}
          </dt>
          <dd className="font-bold text-brand-navy tabular-nums">
            {ride.agreedFareNgn !== null
              ? formatNaira(ride.agreedFareNgn)
              : formatNaira(ride.proposedFareNgn)}
          </dd>
        </div>
      </dl>

      <NoticeBanner tone="info" title="Offline settlement">
        Customer and rider settle agreed fares directly in cash. ZOGBEM does not process payments.
      </NoticeBanner>
    </div>
  );
}
