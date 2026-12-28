'use client';

import { useState } from 'react';
import { Bike, LogOut, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { formatRiderNaira, type RiderHistoryItem } from '@/components/rider/types';
import type { RiderAvailabilityStatus } from '@/types/database';

interface RiderHistoryViewProps {
  rides: RiderHistoryItem[];
}

export function RiderHistoryView({ rides }: RiderHistoryViewProps) {
  const [selected, setSelected] = useState<RiderHistoryItem | null>(null);

  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <div>
        <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          Rider Account
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          Ride history
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Review your completed and cancelled okada journeys and final agreed fares.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        <div className={selected ? 'lg:col-span-7' : 'lg:col-span-12'}>
          <SurfaceCard padded={false}>
            {rides.length === 0 ? (
              <div className="p-5 sm:p-6">
                <EmptyState
                  title="No completed rides yet"
                  description="Your completed and cancelled okada journeys will appear here automatically once you match and finish a ride."
                />
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {rides.map((ride) => (
                  <button
                    key={ride.id}
                    type="button"
                    onClick={() => setSelected(ride)}
                    className={`flex w-full flex-col gap-2.5 p-4 text-left transition-colors sm:p-5 ${
                      selected?.id === ride.id
                        ? 'bg-brand-navy-soft/70'
                        : 'bg-surface hover:bg-canvas/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <StatusTag
                        tone={
                          ride.status === 'completed'
                            ? 'success'
                            : ride.status === 'expired'
                              ? 'warning'
                              : 'danger'
                        }
                      >
                        {ride.status.toUpperCase()}
                      </StatusTag>
                      <span className="text-xs text-ink-muted tabular-nums">
                        {ride.occurredAt ?? ride.completedAt ?? ''}
                      </span>
                    </div>
                    <div className="flex items-end justify-between gap-4">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-ink">
                          {ride.pickupAreaLabel} → {ride.destinationLabel}
                        </p>
                        {ride.cancellationNote && (
                          <p className="mt-0.5 text-xs text-ink-muted">
                            {ride.cancellationNote}
                          </p>
                        )}
                      </div>
                      <p className="shrink-0 text-base font-bold text-brand-navy tabular-nums">
                        {ride.agreedFareNgn !== null
                          ? formatRiderNaira(ride.agreedFareNgn)
                          : 'Closed'}
                      </p>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </SurfaceCard>
        </div>

        {selected && (
          <div className="hidden lg:col-span-5 lg:block">
            <SurfaceCard
              kicker={`REF · ${selected.referenceCode ?? `ZGB-${selected.id.slice(0, 6).toUpperCase()}`}`}
              title="Selected ride details"
              action={
                <StatusTag
                  tone={selected.status === 'completed' ? 'success' : 'danger'}
                >
                  {selected.status.toUpperCase()}
                </StatusTag>
              }
            >
              <RiderHistoryDetail ride={selected} />
            </SurfaceCard>
          </div>
        )}
      </div>

      <SlideOverDrawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Ride details"
        subtitle={
          selected
            ? `REF · ${selected.referenceCode ?? `ZGB-${selected.id.slice(0, 6).toUpperCase()}`}`
            : undefined
        }
        widthClass="w-full sm:max-w-md lg:hidden"
      >
        {selected && <RiderHistoryDetail ride={selected} />}
      </SlideOverDrawer>
    </div>
  );
}

function RiderHistoryDetail({ ride }: { ride: RiderHistoryItem }) {
  return (
    <div className="space-y-4">
      <dl className="space-y-2.5 text-sm">
        <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
          <dt className="text-ink-muted">Date</dt>
          <dd className="font-medium text-ink tabular-nums">
            {ride.occurredAt ?? ride.completedAt ?? '—'}
          </dd>
        </div>
        <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
          <dt className="text-ink-muted">Pickup</dt>
          <dd className="text-right font-medium text-ink">{ride.pickupAreaLabel}</dd>
        </div>
        <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
          <dt className="text-ink-muted">Destination</dt>
          <dd className="text-right font-medium text-ink">{ride.destinationLabel}</dd>
        </div>
        <div className="flex justify-between gap-4">
          <dt className="text-ink-muted">Final agreed fare</dt>
          <dd className="font-bold text-brand-navy tabular-nums">
            {ride.agreedFareNgn !== null
              ? formatRiderNaira(ride.agreedFareNgn)
              : 'No agreement'}
          </dd>
        </div>
      </dl>

      <NoticeBanner tone="info" title="Offline cash settlement">
        Customer and rider settle agreed fares directly in cash.
      </NoticeBanner>
    </div>
  );
}

interface RiderProfileViewProps {
  fullName: string | null;
  plateNumber: string | null;
  bikeModel?: string | null;
  bikeColor?: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  availabilityBusy?: boolean;
  availabilityError?: string | null;
  onChangeAvailability: (next: RiderAvailabilityStatus) => Promise<void>;
  busy: boolean;
  onSignOut: () => void;
}

export function RiderProfileView({
  fullName,
  plateNumber,
  bikeModel,
  bikeColor,
  availabilityStatus,
  availabilityBusy = false,
  availabilityError = null,
  onChangeAvailability,
  busy,
  onSignOut,
}: RiderProfileViewProps) {
  const [signOutDialogOpen, setSignOutDialogOpen] = useState(false);

  const initials = (fullName ?? 'ZR')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <div>
        <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          Account Information
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          Your rider profile
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Server-verified rider account details and availability settings.
        </p>
      </div>

      <SurfaceCard
        kicker="Rider Profile"
        title={fullName ?? 'Approved Rider'}
        action={<StatusTag tone="success">Approved rider</StatusTag>}
      >
        <div className="flex items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-brand-navy text-sm font-bold text-white">
            {initials || 'ZR'}
          </div>
          <div>
            <p className="text-sm font-semibold text-ink">
              {fullName ?? 'Verified Rider'}
            </p>
            <p className="text-xs text-ink-muted">
              Active approved okada rider account
            </p>
          </div>
        </div>
      </SurfaceCard>

      <SurfaceCard
        kicker="Registered Motorcycle"
        title="Okada bike details"
        action={<Bike className="h-4 w-4 text-ink-muted" aria-hidden="true" />}
      >
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5">
            <dt className="text-xs text-ink-muted">Vehicle category</dt>
            <dd className="mt-1 font-semibold text-ink">Okada only</dd>
          </div>
          <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5">
            <dt className="text-xs text-ink-muted">Plate number</dt>
            <dd className="mt-1 font-mono font-semibold text-ink">
              {plateNumber ?? 'Not assigned'}
            </dd>
          </div>
          <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5">
            <dt className="text-xs text-ink-muted">Model &amp; colour</dt>
            <dd className="mt-1 font-semibold text-ink">
              {bikeModel || bikeColor
                ? [bikeModel, bikeColor].filter(Boolean).join(' · ')
                : 'On file after verification'}
            </dd>
          </div>
        </dl>
      </SurfaceCard>

      <SurfaceCard
        kicker="Ride Request Availability"
        title="Set your rider status"
        description="Your status controls whether you receive notified customer ride requests. Going Free requires a fresh foreground GPS fix and expires after 30 minutes."
      >
        <div className="space-y-4">
          <SegmentedToggle<RiderAvailabilityStatus>
            ariaLabel="Profile rider availability"
            fullWidth
            activeTone={availabilityStatus === 'free' ? 'success' : 'navy'}
            value={availabilityStatus}
            onChange={(val) => {
              if (!availabilityBusy && val !== availabilityStatus) {
                void onChangeAvailability(val);
              }
            }}
            options={[
              { value: 'offline', label: 'Offline' },
              { value: 'free', label: 'Free · 30m' },
              { value: 'busy', label: 'Busy' },
            ]}
          />

          {availabilityError && (
            <NoticeBanner tone="warning" title="Availability update failed">
              {availabilityError}
            </NoticeBanner>
          )}

          <NoticeBanner tone="info" title="Approved rider account">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand-navy" aria-hidden="true" />
              Only approved riders can participate in customer ride requests.
            </span>
          </NoticeBanner>
        </div>
      </SurfaceCard>

      <div className="pt-1">
        <Button
          variant="outline-danger"
          size="lg"
          fullWidth
          disabled={busy}
          onClick={() => setSignOutDialogOpen(true)}
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>Sign out</span>
        </Button>
      </div>

      <ConfirmDialog
        open={signOutDialogOpen}
        onClose={() => setSignOutDialogOpen(false)}
        onConfirm={() => {
          setSignOutDialogOpen(false);
          onSignOut();
        }}
        title="Sign out of ZOGBEM?"
        description="You'll need to sign in again to access your rider account."
        confirmLabel="Sign out"
        cancelLabel="Stay signed in"
        confirmVariant="danger"
        busy={busy}
      />
    </div>
  );
}
