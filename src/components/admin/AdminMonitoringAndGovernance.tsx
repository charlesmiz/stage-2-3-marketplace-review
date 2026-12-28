'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRight,
  Download,
  Lock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterToolbar } from '@/components/ui/FilterToolbar';
import { KpiMetricCard } from '@/components/ui/KpiMetricCard';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { TimelineStepper } from '@/components/ui/TimelineStepper';
import {
  formatAdminDateTime,
  formatAdminNaira,
  type AdminAuditRow,
  type AdminMonitoringBundle,
  type AdminProblemReportRow,
  type AdminRideRow,
  type AdminSectionId,
} from '@/components/admin/types';

interface AdminRideMonitoringSectionProps {
  initialMonitoring: AdminMonitoringBundle | null;
  onRefresh: () => void;
}

const EMPTY_MONITORING: AdminMonitoringBundle = {
  rides: [],
  problemReports: [],
  riderSupply: {
    approvedTotal: 0,
    freeEligible: 0,
    busy: 0,
    offline: 0,
    staleLocation: 0,
  },
  metrics: {
    totalRequests: 0,
    activeRequests: 0,
    matchedCount: 0,
    completedCount: 0,
    cancelledCount: 0,
    expiredCount: 0,
    openReportsCount: 0,
    avgSecondsToAgreement: null,
    agreementSampleSize: 0,
  },
};

/**
 * A09 — Live Operational Monitoring:
 * live rides, matching stage/radius, rider supply & stale GPS counts, pilot metrics
 * with transparent sample sizes, private problem reports triage, and audited stuck-trip closure.
 */
export function AdminRideMonitoringSection({
  initialMonitoring,
  onRefresh,
}: AdminRideMonitoringSectionProps) {
  const [monitoring, setMonitoring] = useState<AdminMonitoringBundle>(
    initialMonitoring ?? EMPTY_MONITORING
  );
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selected, setSelected] = useState<AdminRideRow | null>(null);
  const [selectedReport, setSelectedReport] = useState<AdminProblemReportRow | null>(
    null
  );

  // Audited stuck-trip closure state
  const [closeStatus, setCloseStatus] = useState<'cancelled' | 'expired'>('cancelled');
  const [closeReason, setCloseReason] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [banner, setBanner] = useState<{
    tone: 'success' | 'danger' | 'warning';
    title: string;
    message: string;
  } | null>(null);

  // Problem report triage state
  const [reportStatus, setReportStatus] = useState<'reviewing' | 'resolved'>('reviewing');
  const [reportNotes, setReportNotes] = useState('');

  const fetchMonitoring = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/monitoring', {
        credentials: 'same-origin',
        cache: 'no-store',
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.monitoring) {
        setMonitoring(data.monitoring as AdminMonitoringBundle);
      }
      onRefresh();
    } finally {
      setLoading(false);
    }
  }, [onRefresh]);

  const filtered = monitoring.rides.filter((row) => {
    if (statusFilter !== 'all' && row.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      (row.referenceCode ?? row.id).toLowerCase().includes(q) ||
      (row.pickupAreaLabel ?? row.pickupLabel).toLowerCase().includes(q) ||
      row.destinationLabel.toLowerCase().includes(q) ||
      (row.matchedRiderName ?? '').toLowerCase().includes(q)
    );
  });

  async function handleAdminCloseStuckRide() {
    if (!selected) return;
    const trimmed = closeReason.trim();
    if (trimmed.length < 10) {
      setBanner({
        tone: 'danger',
        title: 'Written audit reason required',
        message: 'Provide a clear operational reason of at least 10 characters.',
      });
      return;
    }

    setActionBusy(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/monitoring/${selected.id}/close`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          targetStatus: closeStatus,
          reason: trimmed,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Admin closure blocked',
          message: data?.error || 'Could not close ride request.',
        });
        return;
      }
      setCloseReason('');
      setSelected(null);
      await fetchMonitoring();
      setBanner({
        tone: 'success',
        title: 'Ride closed & audited',
        message: `Ride was closed as "${closeStatus}" and recorded in admin_audit_logs.`,
      });
    } finally {
      setActionBusy(false);
    }
  }

  async function handleUpdateReport() {
    if (!selectedReport) return;
    setActionBusy(true);
    setBanner(null);
    try {
      const res = await fetch(
        `/api/admin/monitoring/reports/${selectedReport.id}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify({
            status: reportStatus,
            adminNotes: reportNotes.trim() || undefined,
          }),
        }
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Report update failed',
          message: data?.error || 'Could not update problem report.',
        });
        return;
      }
      setSelectedReport(null);
      setReportNotes('');
      await fetchMonitoring();
      setBanner({
        tone: 'success',
        title: 'Problem report updated',
        message: `Report status set to "${reportStatus}" and logged in admin_audit_logs.`,
      });
    } finally {
      setActionBusy(false);
    }
  }

  const columns: DataTableColumn<AdminRideRow>[] = [
    {
      key: 'ref',
      header: 'Ride Ref',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-brand-navy tabular-nums">
          {row.referenceCode ?? `ZGB-${row.id.slice(0, 6).toUpperCase()}`}
        </span>
      ),
    },
    {
      key: 'journey',
      header: 'Route',
      render: (row) => (
        <div>
          <p className="font-medium text-ink">
            {row.pickupAreaLabel ?? row.pickupLabel} → {row.destinationLabel}
          </p>
          <p className="text-xs text-ink-muted">
            Stage {row.matchingStage ?? 1}/3 · {((row.searchRadiusMeters ?? 1000) / 1000).toFixed(1)} km ·{' '}
            {row.notifiedCount ?? 0} notified · {row.offersCount ?? 0} offers
          </p>
        </div>
      ),
    },
    {
      key: 'rider',
      header: 'Matched Rider',
      render: (row) => (
        <span className="text-sm">{row.matchedRiderName ?? 'Unmatched'}</span>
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

  const reportColumns: DataTableColumn<AdminProblemReportRow>[] = [
    {
      key: 'role',
      header: 'Reporter',
      render: (row) => (
        <div>
          <p className="font-semibold text-ink capitalize">{row.reporterRole}</p>
          <p className="font-mono text-xs text-ink-muted">
            ZGB-{row.rideRequestId.slice(0, 6).toUpperCase()}
          </p>
        </div>
      ),
    },
    {
      key: 'category',
      header: 'Category & Summary',
      render: (row) => (
        <div>
          <p className="font-medium text-ink">{row.category.replace('_', ' ')}</p>
          <p className="line-clamp-1 text-xs text-ink-muted">{row.description}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusTag
          tone={
            row.status === 'resolved'
              ? 'success'
              : row.status === 'reviewing'
                ? 'warning'
                : 'danger'
          }
        >
          {row.status}
        </StatusTag>
      ),
    },
    {
      key: 'created',
      header: 'Reported',
      align: 'right',
      render: (row) => (
        <span className="text-xs text-ink-muted tabular-nums">
          {formatAdminDateTime(row.createdAt, '—', false)}
        </span>
      ),
    },
  ];

  const { riderSupply, metrics } = monitoring;
  const selectedIsNonTerminal =
    selected !== null &&
    selected.status !== 'completed' &&
    selected.status !== 'cancelled' &&
    selected.status !== 'expired';

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Live Operations · A09
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Ride Monitoring &amp; Rider Supply
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Live visibility across Ilorin ride requests, matching batches, rider availability, pilot metrics, and private problem reports.
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={loading}
          onClick={() => void fetchMonitoring()}
        >
          <RefreshCw
            className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{loading ? 'Refreshing...' : 'Refresh live data'}</span>
        </Button>
      </div>

      {banner && (
        <NoticeBanner tone={banner.tone} title={banner.title}>
          {banner.message}
        </NoticeBanner>
      )}

      {/* Rider Supply Breakdown */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <KpiMetricCard
          label="Approved Riders"
          value={riderSupply.approvedTotal}
          detail="Total approved pool"
        />
        <KpiMetricCard
          label="Free & Eligible"
          value={riderSupply.freeEligible}
          detail="Fresh GPS + active zone"
          tone="success"
        />
        <KpiMetricCard
          label="Busy (On Trip)"
          value={riderSupply.busy}
          detail="Matched or paused"
          tone="navy"
        />
        <KpiMetricCard
          label="Offline / Expired"
          value={riderSupply.offline}
          detail="Not dispatchable"
        />
        <KpiMetricCard
          label="Stale GPS (>10m)"
          value={riderSupply.staleLocation}
          detail="Free with stale fix"
          tone={riderSupply.staleLocation > 0 ? 'warning' : undefined}
        />
      </div>

      {/* Pilot Operational Metrics with Transparent Sample Sizes */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Active Rides"
          value={metrics.activeRequests}
          detail={`Out of ${metrics.totalRequests} sampled`}
          tone="navy"
        />
        <KpiMetricCard
          label="Completed / Matched"
          value={`${metrics.completedCount} / ${metrics.matchedCount}`}
          detail={`${metrics.cancelledCount} cancelled · ${metrics.expiredCount} expired`}
          tone="success"
        />
        <KpiMetricCard
          label="Avg Time to Agree"
          value={
            metrics.avgSecondsToAgreement !== null
              ? `${metrics.avgSecondsToAgreement}s`
              : '—'
          }
          detail={`Sample size n=${metrics.agreementSampleSize}`}
        />
        <KpiMetricCard
          label="Open Problem Reports"
          value={metrics.openReportsCount}
          detail={`${monitoring.problemReports.length} total logged`}
          tone={metrics.openReportsCount > 0 ? 'warning' : undefined}
        />
      </div>

      {/* Live Rides Table */}
      <SurfaceCard padded={false}>
        <div className="flex flex-col gap-3 border-b border-hairline p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <FilterToolbar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search by reference, pickup, destination, or rider..."
          />
          <select
            aria-label="Filter rides by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="min-h-[40px] rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
          >
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="negotiating">Negotiating</option>
            <option value="agreed">Agreed</option>
            <option value="rider_en_route">Rider en route</option>
            <option value="in_progress">In progress</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
            <option value="expired">Expired</option>
          </select>
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => {
            setSelected(row);
            setCloseReason('');
          }}
          emptyTitle="No ride requests recorded yet"
          emptyDescription="Live ride monitoring rows will populate automatically as customers submit requests."
        />
      </SurfaceCard>

      {/* Private Problem Reports Triage Table */}
      <SurfaceCard
        kicker="Safety & Incidents"
        title={`Private Problem Reports (${monitoring.problemReports.length})`}
        padded={false}
      >
        <DataTable
          columns={reportColumns}
          rows={monitoring.problemReports}
          rowKey={(row) => row.id}
          onRowClick={(row) => {
            setSelectedReport(row);
            setReportStatus(row.status === 'resolved' ? 'resolved' : 'reviewing');
            setReportNotes(row.adminNotes ?? '');
          }}
          emptyTitle="No problem reports submitted"
          emptyDescription="Private incident reports filed during or after rides appear here for administrator review."
        />
      </SurfaceCard>

      {/* Ride Detail & Audited Stuck-Trip Closure Drawer */}
      <SlideOverDrawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={
          selected
            ? `Ride ${selected.referenceCode ?? `ZGB-${selected.id.slice(0, 6).toUpperCase()}`}`
            : 'Ride Details'
        }
        subtitle="Customer contact masked · Offline cash settlement"
      >
        {selected && (
          <div className="space-y-5">
            <dl className="space-y-2.5 text-sm">
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Pickup</dt>
                <dd className="text-right font-medium text-ink">
                  {selected.pickupAreaLabel ?? selected.pickupLabel}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Destination</dt>
                <dd className="text-right font-medium text-ink">
                  {selected.destinationLabel}
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Matching Batch</dt>
                <dd className="text-right font-medium text-ink tabular-nums">
                  Stage {selected.matchingStage ?? 1}/3 ·{' '}
                  {((selected.searchRadiusMeters ?? 1000) / 1000).toFixed(1)} km ·{' '}
                  {selected.notifiedCount ?? 0} notified
                </dd>
              </div>
              <div className="flex justify-between gap-4 border-b border-hairline pb-2.5">
                <dt className="text-ink-muted">Matched Rider</dt>
                <dd className="text-right font-medium text-ink">
                  {selected.matchedRiderName ?? 'Unmatched'}
                </dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Agreed / Proposed fare</dt>
                <dd className="font-bold text-brand-navy tabular-nums">
                  {selected.agreedFareNgn !== null
                    ? formatAdminNaira(selected.agreedFareNgn)
                    : formatAdminNaira(selected.proposedFareNgn)}
                </dd>
              </div>
            </dl>

            <div className="border-t border-hairline pt-4">
              <p className="mb-3 text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                Lifecycle Timeline
              </p>
              <TimelineStepper
                steps={[
                  {
                    id: 'created',
                    label: 'Request created',
                    timestamp: formatAdminDateTime(selected.createdAt, '—', false),
                    state: 'complete',
                  },
                  {
                    id: 'agreed',
                    label: 'Mutual fare agreement',
                    state: selected.agreedFareNgn !== null ? 'complete' : 'current',
                  },
                  {
                    id: 'arrived',
                    label: 'Pickup arrival confirmed',
                    timestamp: selected.arrivedAt
                      ? formatAdminDateTime(selected.arrivedAt, '—', false)
                      : undefined,
                    state: selected.arrivedAt ? 'complete' : 'upcoming',
                  },
                  {
                    id: 'trip',
                    label: 'Trip execution',
                    timestamp: selected.completedAt
                      ? formatAdminDateTime(selected.completedAt, '—', false)
                      : undefined,
                    state:
                      selected.status === 'completed'
                        ? 'complete'
                        : selected.status === 'in_progress'
                          ? 'current'
                          : 'upcoming',
                  },
                ]}
              />
            </div>

            {selectedIsNonTerminal && (
              <div className="space-y-3 rounded-xl border border-status-danger-border bg-status-danger-soft/50 p-4">
                <p className="text-xs font-bold tracking-wider text-status-danger uppercase">
                  Protected Admin Intervention · Close Stuck Trip
                </p>
                <p className="text-xs text-ink-muted">
                  Releases any matched busy rider back to offline and writes an immutable entry to <code className="font-mono">admin_audit_logs</code>.
                </p>
                <select
                  aria-label="Target closure status"
                  value={closeStatus}
                  onChange={(e) =>
                    setCloseStatus(e.target.value as 'cancelled' | 'expired')
                  }
                  className="min-h-[40px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="cancelled">Close as Cancelled</option>
                  <option value="expired">Close as Expired</option>
                </select>
                <textarea
                  rows={3}
                  value={closeReason}
                  onChange={(e) => setCloseReason(e.target.value)}
                  placeholder="Required written operational reason (min 10 characters)..."
                  className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink"
                />
                <Button
                  variant="outline-danger"
                  size="md"
                  fullWidth
                  disabled={actionBusy}
                  onClick={() => void handleAdminCloseStuckRide()}
                >
                  {actionBusy ? 'Closing...' : 'Force-close & audit ride'}
                </Button>
              </div>
            )}

            <NoticeBanner tone="info" title="Offline cash settlement">
              ZOGBEM does not process or verify customer-to-rider payments.
            </NoticeBanner>
          </div>
        )}
      </SlideOverDrawer>

      {/* Problem Report Triage Drawer */}
      <SlideOverDrawer
        open={Boolean(selectedReport)}
        onClose={() => setSelectedReport(null)}
        title="Private Problem Report"
        subtitle={
          selectedReport
            ? `Ride ZGB-${selectedReport.rideRequestId.slice(0, 6).toUpperCase()} · ${selectedReport.reporterRole}`
            : undefined
        }
      >
        {selectedReport && (
          <div className="space-y-4">
            <div className="rounded-xl border border-hairline bg-canvas/50 p-3.5 text-sm">
              <p className="text-xs font-semibold tracking-wider text-ink-muted uppercase">
                {selectedReport.category.replace('_', ' ')}
              </p>
              <p className="mt-1.5 whitespace-pre-wrap text-ink">
                {selectedReport.description}
              </p>
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="admin-report-status"
                className="block text-xs font-semibold text-ink"
              >
                Triage status
              </label>
              <select
                id="admin-report-status"
                value={reportStatus}
                onChange={(e) =>
                  setReportStatus(e.target.value as 'reviewing' | 'resolved')
                }
                className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
              >
                <option value="reviewing">Reviewing</option>
                <option value="resolved">Resolved</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label
                htmlFor="admin-report-notes"
                className="block text-xs font-semibold text-ink"
              >
                Administrator review notes
              </label>
              <textarea
                id="admin-report-notes"
                rows={4}
                value={reportNotes}
                onChange={(e) => setReportNotes(e.target.value)}
                placeholder="Document follow-up steps or resolution..."
                className="w-full rounded-xl border border-hairline bg-surface px-3 py-2 text-sm text-ink"
              />
            </div>
            <Button
              variant="primary"
              size="lg"
              fullWidth
              disabled={actionBusy}
              onClick={() => void handleUpdateReport()}
            >
              {actionBusy ? 'Saving...' : 'Save triage decision'}
            </Button>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}

interface AdminSettingsSectionProps {
  onNavigate: (section: AdminSectionId) => void;
}

/**
 * A10 — Application Settings (read-only Phase 1 product identity & fixed invariants).
 */
export function AdminSettingsSection({ onNavigate }: AdminSettingsSectionProps) {
  const invariants = [
    { label: 'Transport Mode', value: 'Okada (motorcycle) only — DB CHECK enforced' },
    { label: 'Pilot Service Area', value: `${BRAND_CONFIG.pilotArea.city} (${BRAND_CONFIG.pilotArea.code})` },
    { label: 'Fare Negotiation Rule', value: 'Mutual agreement required · Maximum 1× counteroffer' },
    { label: 'Settlement Model', value: 'Offline cash settlement only · Zero wallets or commissions' },
    { label: 'Rider Access Control', value: 'Open registration live · Mandatory verification & admin approval' },
    { label: 'Audit Trail Policy', value: 'Append-only PostgreSQL admin_audit_logs (UPDATE/DELETE blocked)' },
  ];

  return (
    <div className="space-y-6">
      <div>
        <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
          Governance &amp; Configuration
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
          Application Settings
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Core ZOGBEM Phase 1 operational invariants and links to pilot area configuration.
        </p>
      </div>

      <SurfaceCard
        kicker="Fixed Operational Rules"
        title="Enforced product & security invariants"
        description="These constraints are enforced across both application guards and PostgreSQL Row Level Security."
      >
        <dl className="divide-y divide-hairline text-sm">
          {invariants.map((item) => (
            <div
              key={item.label}
              className="flex flex-col gap-1 py-3 first:pt-0 last:pb-0 sm:flex-row sm:justify-between sm:gap-4"
            >
              <dt className="font-medium text-ink-muted">{item.label}</dt>
              <dd className="font-semibold text-ink sm:text-right">{item.value}</dd>
            </div>
          ))}
        </dl>
      </SurfaceCard>

      <SurfaceCard
        kicker="Pilot Area & Fare Links"
        title="Operational configuration sections"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(
            [
              ['landmarks', 'Manage Verified Landmarks (A05)'],
              ['zones', 'Manage Service Zones (A06)'],
              ['route-fares', 'Configure Directional Route Fares (A07)'],
              ['zone-fares', 'Configure Zone-Based Fares (A08)'],
            ] as [AdminSectionId, string][]
          ).map(([id, label]) => (
            <Button
              key={id}
              variant="secondary"
              fullWidth
              onClick={() => onNavigate(id)}
              className="justify-between"
            >
              <span>{label}</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          ))}
        </div>
      </SurfaceCard>
    </div>
  );
}

function formatAuditTimestamp(iso: string): string {
  return formatAdminDateTime(iso);
}

interface AdminAuditActivitySectionProps {
  auditCount: number;
  entries: AdminAuditRow[];
}

/**
 * A11 — Audit Activity (live immutable history from GET /api/admin/audit-logs, diff drawer, CSV export).
 */
export function AdminAuditActivitySection({
  auditCount,
  entries: initialEntries,
}: AdminAuditActivitySectionProps) {
  const [entries, setEntries] = useState<AdminAuditRow[]>(initialEntries);
  const [totalCount, setTotalCount] = useState<number>(auditCount);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<AdminAuditRow | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  useEffect(() => {
    setEntries(initialEntries);
    setTotalCount(auditCount);
  }, [initialEntries, auditCount]);

  const fetchAuditLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/audit-logs?limit=100', {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const text = await res.text();
      let payload:
        | { entries?: AdminAuditRow[]; totalCount?: number; error?: string }
        | null = null;
      if (text) {
        try {
          payload = JSON.parse(text) as {
            entries?: AdminAuditRow[];
            totalCount?: number;
            error?: string;
          };
        } catch {
          payload = null;
        }
      }
      if (!res.ok || !payload || !Array.isArray(payload.entries)) {
        setError(
          payload?.error || `Unable to load audit activity (HTTP ${res.status}).`
        );
        return;
      }
      setEntries(payload.entries);
      setTotalCount(
        typeof payload.totalCount === 'number'
          ? payload.totalCount
          : payload.entries.length
      );
    } catch {
      setError('Network error while loading administrative audit activity.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchAuditLogs();
  }, [fetchAuditLogs]);

  const filtered = entries.filter((entry) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      entry.action.toLowerCase().includes(q) ||
      entry.targetTable.toLowerCase().includes(q) ||
      entry.adminLabel.toLowerCase().includes(q) ||
      (entry.reason ?? '').toLowerCase().includes(q) ||
      (entry.targetId ?? '').toLowerCase().includes(q)
    );
  });

  function handleExportCsv() {
    if (filtered.length === 0) {
      setExportNotice('No audit log records are loaded to export yet.');
      return;
    }
    setExportNotice(null);
    const header = [
      'id',
      'action',
      'target_table',
      'target_id',
      'admin',
      'reason',
      'created_at',
    ];
    const lines = [
      header.join(','),
      ...filtered.map((row) =>
        [
          row.id,
          row.action,
          row.targetTable,
          row.targetId ?? '',
          row.adminLabel,
          row.reason ?? '',
          row.createdAt,
        ]
          .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'zogbem-audit-activity.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const columns: DataTableColumn<AdminAuditRow>[] = [
    {
      key: 'action',
      header: 'Action',
      render: (row) => (
        <div>
          <p className="font-semibold text-ink">{row.action}</p>
          <p className="text-xs text-ink-muted">{row.adminLabel}</p>
        </div>
      ),
    },
    {
      key: 'table',
      header: 'Target Table',
      render: (row) => (
        <span className="font-mono text-xs text-brand-navy">{row.targetTable}</span>
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      render: (row) => (
        <span className="text-xs text-ink-muted">{row.reason ?? '—'}</span>
      ),
    },
    {
      key: 'created',
      header: 'Timestamp',
      align: 'right',
      render: (row) => (
        <span className="text-xs text-ink-muted tabular-nums">
          {formatAuditTimestamp(row.createdAt)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Immutable Governance Trail ({totalCount} total)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Audit Activity
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Inspect privileged administrative mutations and before/after state snapshots.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => void fetchAuditLogs()}
            disabled={loading}
          >
            <RefreshCw
              className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </Button>
          <Button variant="secondary" onClick={handleExportCsv}>
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export view</span>
          </Button>
        </div>
      </div>

      <NoticeBanner tone="info" title="Immutable append-only history">
        <span className="inline-flex items-center gap-1.5">
          <Lock className="h-3.5 w-3.5 shrink-0 text-brand-navy" aria-hidden="true" />
          PostgreSQL triggers and RLS prohibit UPDATE and DELETE on <code className="font-mono text-xs">admin_audit_logs</code> for all roles.
        </span>
      </NoticeBanner>

      {error && (
        <NoticeBanner tone="danger" title="Could not load audit activity">
          {error}
        </NoticeBanner>
      )}

      {exportNotice && (
        <NoticeBanner tone="warning" title="Nothing to export">
          {exportNotice}
        </NoticeBanner>
      )}

      <SurfaceCard padded={false}>
        <div className="border-b border-hairline p-4 sm:p-5">
          <FilterToolbar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search action, table, reason, or administrator..."
          />
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => setSelected(row)}
          emptyTitle={loading ? 'Loading audit activity...' : 'No audit activity records found'}
          emptyDescription={
            search.trim()
              ? 'No audit entries match your current search filter.'
              : 'Privileged admin actions such as rider verifications, approvals, rejections, or zone updates will appear here automatically.'
          }
        />
      </SurfaceCard>

      <SlideOverDrawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title="Activity Record"
        subtitle={selected ? `${selected.action} · ${selected.targetTable}` : undefined}
      >
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs text-status-success font-semibold">
              <ShieldCheck className="h-4 w-4" aria-hidden="true" />
              <span>Immutable audit snapshot</span>
            </div>
            <dl className="space-y-2 rounded-xl border border-hairline bg-canvas/50 p-3.5 text-xs">
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Administrator</dt>
                <dd className="font-semibold text-ink">{selected.adminLabel}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-ink-muted">Timestamp</dt>
                <dd className="font-mono text-ink tabular-nums">
                  {formatAuditTimestamp(selected.createdAt)}
                </dd>
              </div>
              {selected.targetId && (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Target ID</dt>
                  <dd className="font-mono text-ink break-all text-right">
                    {selected.targetId}
                  </dd>
                </div>
              )}
              {selected.reason && (
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-muted">Reason</dt>
                  <dd className="text-ink text-right">{selected.reason}</dd>
                </div>
              )}
            </dl>
            <div className="grid grid-cols-1 gap-3">
              <div className="rounded-xl border border-hairline bg-canvas/60 p-3.5">
                <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
                  Previous state
                </p>
                <pre className="mt-2 overflow-x-auto font-mono text-xs text-ink">
                  {JSON.stringify(selected.beforeState ?? {}, null, 2)}
                </pre>
              </div>
              <div className="rounded-xl border border-status-success-border bg-status-success-soft/60 p-3.5">
                <p className="text-[11px] font-semibold tracking-wider text-status-success uppercase">
                  Updated state
                </p>
                <pre className="mt-2 overflow-x-auto font-mono text-xs text-ink">
                  {JSON.stringify(selected.afterState ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          </div>
        )}
      </SlideOverDrawer>
    </div>
  );
}
