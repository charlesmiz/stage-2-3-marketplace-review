'use client';

import { useState } from 'react';
import {
  ArrowRight,
  ClipboardList,
  Compass,
  MapPin,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { KpiMetricCard } from '@/components/ui/KpiMetricCard';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import type { AdminInitialCounts } from '@/components/shells/AdminShell';
import {
  formatAdminDateTime,
  formatAdminNaira,
  type AdminAuditRow,
  type AdminRideRow,
  type AdminSectionId,
} from '@/components/admin/types';

interface AdminOverviewSectionProps {
  counts: AdminInitialCounts;
  recentRides: AdminRideRow[];
  recentAudit: AdminAuditRow[];
  onNavigate: (section: AdminSectionId) => void;
}

type OverviewRideFilter = 'all' | 'active' | 'completed';

/**
 * Corrected A02 — Administrator Overview.
 * Displays live database head counts under admin RLS alongside ride activity,
 * open rider application review shortcuts, and recent audit activity.
 */
export function AdminOverviewSection({
  counts,
  recentRides,
  recentAudit,
  onNavigate,
}: AdminOverviewSectionProps) {
  const [rideFilter, setRideFilter] = useState<OverviewRideFilter>('all');

  const filteredRides = recentRides.filter((ride) => {
    if (rideFilter === 'all') return true;
    if (rideFilter === 'completed') return ride.status === 'completed';
    return (
      ride.status === 'open' ||
      ride.status === 'negotiating' ||
      ride.status === 'agreed' ||
      ride.status === 'rider_en_route' ||
      ride.status === 'in_progress'
    );
  });

  const rideColumns: DataTableColumn<AdminRideRow>[] = [
    {
      key: 'ref',
      header: 'Reference',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-brand-navy tabular-nums">
          {row.referenceCode}
        </span>
      ),
    },
    {
      key: 'route',
      header: 'Journey',
      render: (row) => (
        <div>
          <p className="font-medium text-ink">
            {row.pickupAreaLabel} → {row.destinationLabel}
          </p>
          <p className="text-xs text-ink-muted">{row.customerMaskedContact}</p>
        </div>
      ),
    },
    {
      key: 'fare',
      header: 'Fare',
      align: 'right',
      render: (row) => (
        <span className="font-semibold text-ink tabular-nums">
          {row.agreedFareNgn !== null
            ? formatAdminNaira(row.agreedFareNgn)
            : formatAdminNaira(row.proposedFareNgn)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusTag
          tone={
            row.status === 'completed'
              ? 'success'
              : row.status === 'cancelled' || row.status === 'expired'
                ? 'danger'
                : 'navy'
          }
        >
          {row.status.replace('_', ' ')}
        </StatusTag>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            {BRAND_CONFIG.pilotArea.city} Pilot Operations
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Administrator Overview
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Live database counts verified under administrator Row Level Security.
          </p>
        </div>
        <Button
          variant="accent"
          size="sm"
          onClick={() => onNavigate('applications')}
        >
          <span>Review Rider Applications</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>

      {/* Primary KPI Strip (2x2 mobile/tablet, 4-col desktop) */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Registered Riders"
          value={counts.riders}
          detail="Live PostgreSQL count"
          icon={<UserCheck className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Verified Landmarks"
          value={counts.landmarks}
          detail="Ilorin pilot destinations"
          icon={<MapPin className="h-4 w-4 text-status-success" aria-hidden="true" />}
          tone="success"
        />
        <KpiMetricCard
          label="Service Zones"
          value={counts.zones}
          detail="Configured pilot zones"
          icon={<Compass className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Audit Log Entries"
          value={counts.adminAuditLogs}
          detail="Immutable admin trail"
          icon={<ClipboardList className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
      </div>

      {/* Secondary Guidance Readiness Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <KpiMetricCard
          label="Directional Route Fares"
          value={counts.directionalRoutePrices}
          detail="Landmark-to-landmark (A → B)"
        />
        <KpiMetricCard
          label="Directional Zone Fares"
          value={counts.directionalZonePrices}
          detail="Origin zone → destination zone"
        />
        <KpiMetricCard
          label="Legacy Invitations"
          value={counts.invitations}
          detail="Retained read-only archive"
          tone="warning"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
        {/* Recent Ride Activity */}
        <div className="xl:col-span-8">
          <SurfaceCard
            kicker="Live Monitoring"
            title="Recent Ride Activity"
            padded={false}
            action={
              <SegmentedToggle<OverviewRideFilter>
                ariaLabel="Filter recent rides"
                size="sm"
                value={rideFilter}
                onChange={setRideFilter}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'active', label: 'Active' },
                  { value: 'completed', label: 'Completed' },
                ]}
              />
            }
          >
            <DataTable
              columns={rideColumns}
              rows={filteredRides}
              rowKey={(row) => row.id}
              onRowClick={() => onNavigate('rides')}
              emptyTitle="No ride requests recorded yet"
              emptyDescription="Live customer ride requests and agreed okada journeys will appear here once Stage 2/3 dispatch is enabled."
              emptyAction={
                <Button variant="secondary" size="sm" onClick={() => onNavigate('rides')}>
                  Open Ride Monitoring
                </Button>
              }
            />
          </SurfaceCard>
        </div>

        {/* Right Side Panels: Pending Applications + Recent Audit */}
        <div className="space-y-6 xl:col-span-4">
          <SurfaceCard
            kicker="Open Registration Queue"
            title="Rider Applications & Approvals"
          >
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5 text-sm">
                <div className="rounded-xl border border-hairline bg-canvas px-3 py-2.5">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    Pending Review
                  </p>
                  <p className="mt-1 text-xl font-bold text-ink tabular-nums">
                    {counts.pendingApplications}
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas px-3 py-2.5">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    Ready to Approve
                  </p>
                  <p className="mt-1 text-xl font-bold text-status-success tabular-nums">
                    {counts.readyForApproval}
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas px-3 py-2.5">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    Approved Riders
                  </p>
                  <p className="mt-1 text-xl font-bold text-ink tabular-nums">
                    {counts.approvedRiders}
                  </p>
                </div>
                <div className="rounded-xl border border-hairline bg-canvas px-3 py-2.5">
                  <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                    Legacy Review
                  </p>
                  <p className="mt-1 text-xl font-bold text-status-warning tabular-nums">
                    {counts.legacyReviewRequired}
                  </p>
                </div>
              </div>
              {counts.legacyReviewRequired > 0 && (
                <NoticeBanner
                  tone="warning"
                  title={`${counts.legacyReviewRequired} legacy approved rider${counts.legacyReviewRequired === 1 ? '' : 's'} flagged for verification`}
                >
                  Open Rider Applications (A04) to complete manual verification checks for legacy riders without interrupting approved status.
                </NoticeBanner>
              )}
              <div className="grid grid-cols-1 gap-2">
                <Button
                  variant="primary"
                  fullWidth
                  onClick={() => onNavigate('applications')}
                >
                  <span>Applications &amp; Verification (A04)</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
                <Button
                  variant="secondary"
                  fullWidth
                  onClick={() => onNavigate('riders')}
                >
                  <span>Rider Management (A03)</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </div>
          </SurfaceCard>

          <SurfaceCard
            kicker="Governance"
            title="Recent Audit Activity"
            action={
              <button
                type="button"
                onClick={() => onNavigate('audit')}
                className="text-xs font-semibold text-brand-navy hover:underline"
              >
                View all
              </button>
            }
          >
            {recentAudit.length === 0 ? (
              <div className="flex items-start gap-3 text-sm text-ink-muted">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
                <p>
                  No audit activity entries recorded yet. Every privileged approval, fare edit, or zone update will append an immutable record here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-hairline text-sm">
                {recentAudit.slice(0, 4).map((entry) => (
                  <li key={entry.id} className="py-2.5 first:pt-0 last:pb-0">
                    <p className="font-semibold text-ink">{entry.action}</p>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      {entry.targetTable} ·{' '}
                      <span className="tabular-nums">
                        {formatAdminDateTime(entry.createdAt, '—', false)}
                      </span>
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </SurfaceCard>
        </div>
      </div>
    </div>
  );
}
