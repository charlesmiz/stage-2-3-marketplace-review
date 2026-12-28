'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterToolbar } from '@/components/ui/FilterToolbar';
import { KpiMetricCard } from '@/components/ui/KpiMetricCard';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { formatAdminDate } from '@/components/admin/types';
import { RiderReviewDrawer } from '@/components/admin/RiderReviewDrawer';
import {
  formatContactChannelLabel,
  formatReviewStageLabel,
  isContactOwnershipVerified,
  type AdminRiderApplicationDetail,
  type AdminRiderApplicationItem,
  type AdminRiderApplicationsListResponse,
  type AdminRiderDirectoryListResponse,
  type ApplicationQueueFilter,
  type RiderDirectoryApprovalFilter,
  type RiderDirectoryVerificationFilter,
} from '@/lib/admin/rider-review-types';

function formatShortDate(iso: string | null): string {
  return formatAdminDate(iso);
}

function getReviewStageTone(
  item: AdminRiderApplicationItem
): 'success' | 'warning' | 'danger' | 'navy' | 'neutral' {
  switch (item.reviewStage) {
    case 'ready_for_approval':
    case 'approved':
      return 'success';
    case 'ready_to_complete_verification':
      return 'navy';
    case 'rejected':
    case 'suspended':
      return 'danger';
    default:
      return 'warning';
  }
}

interface AdminRiderManagementProps {
  initialDirectory?: AdminRiderDirectoryListResponse | null;
  totalRidersCount: number;
  onDataMutated?: () => void;
}

/**
 * A03 — Live Rider Management & Directory connected to GET /api/admin/riders
 * and Migration 0011's authoritative admin_review_rider_application() RPC.
 */
export function AdminRiderManagementSection({
  initialDirectory = null,
  totalRidersCount,
  onDataMutated,
}: AdminRiderManagementProps) {
  const [search, setSearch] = useState('');
  const [approvalFilter, setApprovalFilter] =
    useState<RiderDirectoryApprovalFilter>('all');
  const [verificationFilter, setVerificationFilter] =
    useState<RiderDirectoryVerificationFilter>('all');
  const [pilotArea, setPilotArea] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminRiderDirectoryListResponse | null>(
    initialDirectory
  );
  const [loading, setLoading] = useState(!initialDirectory);
  const [error, setError] = useState<string | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const fetchRiders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('approvalStatus', approvalFilter);
      params.set('verificationStatus', verificationFilter);
      if (pilotArea) params.set('pilotArea', pilotArea);
      if (search.trim()) params.set('search', search.trim());
      params.set('page', String(page));
      params.set('pageSize', '20');

      const res = await fetch(`/api/admin/riders?${params.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const text = await res.text();
      let payload: (AdminRiderDirectoryListResponse & { error?: string }) | null = null;
      if (text) {
        try {
          payload = JSON.parse(text) as AdminRiderDirectoryListResponse & {
            error?: string;
          };
        } catch {
          payload = null;
        }
      }
      if (!res.ok || !payload || !Array.isArray(payload.riders)) {
        setError(
          payload?.error ||
            `Unable to load rider directory (HTTP ${res.status}).`
        );
        return;
      }
      setData(payload);
    } catch {
      setError('Network error while loading the live rider directory.');
    } finally {
      setLoading(false);
    }
  }, [approvalFilter, verificationFilter, pilotArea, search, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchRiders();
    }, search.trim().length > 0 ? 220 : 0);
    return () => clearTimeout(timer);
  }, [fetchRiders, search]);

  const summary = data?.summary ?? {
    totalRiders: totalRidersCount,
    pendingApproval: 0,
    approved: 0,
    rejected: 0,
    suspended: 0,
    verified: 0,
    legacyReview: 0,
  };
  const riders = data?.riders ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  };
  const pilotAreas = data?.pilotAreas ?? [];

  const columns: DataTableColumn<AdminRiderApplicationItem>[] = [
    {
      key: 'rider',
      header: 'Rider',
      render: (row) => (
        <div>
          <p className="font-semibold text-ink">{row.fullName}</p>
          <p className="text-xs text-ink-muted">
            {row.email ?? 'No Auth email'}
            {row.phone ? ` · ${row.phone}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'bike',
      header: 'Motorcycle',
      render: (row) => (
        <div>
          <p className="font-mono text-xs font-semibold text-ink">
            {row.plateNumber ?? 'Pending'}
          </p>
          <p className="text-xs text-ink-muted">
            {row.bikeModel ?? 'Model not supplied'}
            {row.bikeColor ? ` · ${row.bikeColor}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'pilotArea',
      header: 'Pilot Area',
      render: (row) => (
        <span className="font-mono text-xs text-ink">{row.pilotAreaCode}</span>
      ),
    },
    {
      key: 'verification',
      header: 'Verification',
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusTag
            tone={
              row.verificationStatus === 'verified'
                ? 'success'
                : row.verificationStatus === 'pending_review'
                  ? 'warning'
                  : 'danger'
            }
          >
            {row.verificationStatus.replace(/_/g, ' ')}
          </StatusTag>
          {row.legacyVerificationReviewRequired && (
            <StatusTag tone="warning">Legacy review</StatusTag>
          )}
        </div>
      ),
    },
    {
      key: 'approval',
      header: 'Approval',
      render: (row) => (
        <StatusTag
          tone={
            row.approvalStatus === 'approved'
              ? 'success'
              : row.approvalStatus === 'pending_approval'
                ? 'warning'
                : 'danger'
          }
        >
          {row.approvalStatus.replace(/_/g, ' ')}
        </StatusTag>
      ),
    },
    {
      key: 'online',
      header: 'Availability',
      render: (row) => (
        <StatusTag tone={row.isOnline ? 'success' : 'neutral'}>
          {row.isOnline ? 'Online' : 'Offline'}
        </StatusTag>
      ),
    },
    {
      key: 'approvedAt',
      header: 'Approved Date',
      align: 'right',
      render: (row) => (
        <span className="text-xs text-ink-muted tabular-nums">
          {formatShortDate(row.approvedAt)}
        </span>
      ),
    },
  ];

  function handleMutationComplete(
    _updated: AdminRiderApplicationDetail,
    message: string
  ) {
    setBannerMessage(message);
    void fetchRiders();
    onDataMutated?.();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Rider Directory
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Rider Management &amp; Approval
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Inspect live okada rider records, verify legacy accounts, and manage suspension or reinstatement through Migration 0011.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void fetchRiders()}
          disabled={loading}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh directory</span>
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Total Riders"
          value={summary.totalRiders}
          detail={`${summary.verified} fully verified`}
          icon={<UserCheck className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Pending Approval"
          value={summary.pendingApproval}
          detail="Awaiting review or approval"
          tone="warning"
        />
        <KpiMetricCard
          label="Approved"
          value={summary.approved}
          detail={
            summary.legacyReview > 0
              ? `${summary.legacyReview} legacy review flagged`
              : 'Operationally eligible'
          }
          tone="success"
        />
        <KpiMetricCard
          label="Suspended / Rejected"
          value={summary.suspended + summary.rejected}
          detail={`${summary.suspended} suspended · ${summary.rejected} rejected`}
          tone="danger"
        />
      </div>

      {bannerMessage && (
        <NoticeBanner tone="success" title="Rider record updated">
          {bannerMessage}
        </NoticeBanner>
      )}

      {error && (
        <NoticeBanner
          tone="danger"
          title="Could not load rider directory"
          action={
            <Button variant="secondary" size="sm" onClick={() => void fetchRiders()}>
              Retry
            </Button>
          }
        >
          {error}
        </NoticeBanner>
      )}

      <SurfaceCard padded={false}>
        <div className="space-y-3 border-b border-hairline p-4 sm:p-5">
          <FilterToolbar
            searchValue={search}
            onSearchChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            searchPlaceholder="Search by rider name, email, phone, or plate..."
            filters={
              <SegmentedToggle<RiderDirectoryApprovalFilter>
                ariaLabel="Filter riders by approval status"
                size="sm"
                value={approvalFilter}
                onChange={(val) => {
                  setApprovalFilter(val);
                  setPage(1);
                }}
                options={[
                  { value: 'all', label: 'All' },
                  { value: 'pending_approval', label: 'Pending' },
                  { value: 'approved', label: 'Approved' },
                  { value: 'rejected', label: 'Rejected' },
                  { value: 'suspended', label: 'Suspended' },
                ]}
              />
            }
          />

          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 text-ink-muted">
              <span className="font-semibold text-ink">Verification:</span>
              <select
                aria-label="Filter by verification status"
                value={verificationFilter}
                onChange={(e) => {
                  setVerificationFilter(
                    e.target.value as RiderDirectoryVerificationFilter
                  );
                  setPage(1);
                }}
                className="min-h-[36px] rounded-lg border border-hairline bg-surface px-2.5 text-xs text-ink"
              >
                <option value="all">All statuses</option>
                <option value="pending_review">Pending review</option>
                <option value="verified">Verified</option>
                <option value="rejected">Rejected</option>
              </select>
            </label>

            <label className="flex items-center gap-2 text-ink-muted">
              <span className="font-semibold text-ink">Pilot area:</span>
              <select
                aria-label="Filter riders by pilot area"
                value={pilotArea}
                onChange={(e) => {
                  setPilotArea(e.target.value);
                  setPage(1);
                }}
                className="min-h-[36px] rounded-lg border border-hairline bg-surface px-2.5 text-xs text-ink"
              >
                <option value="">All pilot areas</option>
                {pilotAreas.map((area) => (
                  <option key={area} value={area}>
                    {area}
                  </option>
                ))}
              </select>
            </label>

            <span className="ml-auto text-ink-muted tabular-nums">
              {loading ? 'Loading...' : `${pagination.total} matching rider(s)`}
            </span>
          </div>
        </div>

        <DataTable
          columns={columns}
          rows={riders}
          rowKey={(row) => row.profileId}
          onRowClick={(row) => {
            setBannerMessage(null);
            setSelectedProfileId(row.profileId);
          }}
          emptyTitle={loading ? 'Loading rider directory...' : 'No riders match these filters'}
          emptyDescription={
            loading
              ? 'Querying live PostgreSQL rider records under administrator RLS.'
              : 'Adjust the approval status, verification status, pilot area, or search query, or wait for applicants to register on /rider.'
          }
        />

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-hairline px-4 py-3 text-xs text-ink-muted sm:px-5">
            <span className="tabular-nums">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Previous</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}
      </SurfaceCard>

      <RiderReviewDrawer
        profileId={selectedProfileId}
        onClose={() => setSelectedProfileId(null)}
        onReviewCompleted={handleMutationComplete}
      />
    </div>
  );
}

interface AdminApplicationsSectionProps {
  initialQueue?: AdminRiderApplicationsListResponse | null;
  legacyInvitationsCount: number;
  onDataMutated?: () => void;
}

const APPLICATION_FILTER_TABS: {
  value: ApplicationQueueFilter;
  label: string;
  countKey: keyof AdminRiderApplicationsListResponse['summary'];
}[] = [
  { value: 'all', label: 'All applications', countKey: 'totalInQueue' },
  { value: 'contact_pending', label: 'Contact pending', countKey: 'contactPending' },
  { value: 'identity_pending', label: 'Identity review', countKey: 'identityPending' },
  {
    value: 'eligibility_pending',
    label: 'Eligibility review',
    countKey: 'eligibilityPending',
  },
  {
    value: 'ready_for_approval',
    label: 'Ready for approval',
    countKey: 'readyForApproval',
  },
  { value: 'rejected', label: 'Rejected', countKey: 'rejected' },
  { value: 'legacy_review', label: 'Legacy review', countKey: 'legacyReview' },
];

/**
 * A04 — Live Rider Applications & Verification Queue connected to
 * GET /api/admin/rider-applications and Migration 0011's authoritative RPC.
 */
export function AdminApplicationsSection({
  initialQueue = null,
  legacyInvitationsCount,
  onDataMutated,
}: AdminApplicationsSectionProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ApplicationQueueFilter>('all');
  const [pilotArea, setPilotArea] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<AdminRiderApplicationsListResponse | null>(
    initialQueue
  );
  const [loading, setLoading] = useState(!initialQueue);
  const [error, setError] = useState<string | null>(null);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);

  const fetchApplications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.set('filter', filter);
      if (pilotArea) params.set('pilotArea', pilotArea);
      if (search.trim()) params.set('search', search.trim());
      params.set('page', String(page));
      params.set('pageSize', '20');

      const res = await fetch(
        `/api/admin/rider-applications?${params.toString()}`,
        {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        }
      );
      const text = await res.text();
      let payload:
        | (AdminRiderApplicationsListResponse & { error?: string })
        | null = null;
      if (text) {
        try {
          payload = JSON.parse(text) as AdminRiderApplicationsListResponse & {
            error?: string;
          };
        } catch {
          payload = null;
        }
      }
      if (!res.ok || !payload || !Array.isArray(payload.applications)) {
        setError(
          payload?.error ||
            `Unable to load rider applications (HTTP ${res.status}).`
        );
        return;
      }
      setData(payload);
    } catch {
      setError('Network error while loading rider applications.');
    } finally {
      setLoading(false);
    }
  }, [filter, pilotArea, search, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchApplications();
    }, search.trim().length > 0 ? 220 : 0);
    return () => clearTimeout(timer);
  }, [fetchApplications, search]);

  const summary = data?.summary ?? {
    totalInQueue: 0,
    contactPending: 0,
    identityPending: 0,
    eligibilityPending: 0,
    readyForApproval: 0,
    rejected: 0,
    legacyReview: 0,
  };
  const applications = data?.applications ?? [];
  const pagination = data?.pagination ?? {
    page: 1,
    pageSize: 20,
    total: 0,
    totalPages: 1,
  };
  const pilotAreas = data?.pilotAreas ?? [];

  const columns: DataTableColumn<AdminRiderApplicationItem>[] = [
    {
      key: 'applicant',
      header: 'Rider',
      render: (row) => (
        <div>
          <p className="font-semibold text-ink">{row.fullName}</p>
          <p className="text-xs text-ink-muted">
            {row.email ?? 'No Auth email'}
            {row.phone ? ` · ${row.phone}` : ''}
          </p>
        </div>
      ),
    },
    {
      key: 'contact',
      header: 'Contact Verification',
      render: (row) => (
        <StatusTag tone={isContactOwnershipVerified(row) ? 'success' : 'warning'}>
          {formatContactChannelLabel(row.contactVerificationChannel)}
        </StatusTag>
      ),
    },
    {
      key: 'pilotArea',
      header: 'Pilot Area',
      render: (row) => (
        <span className="font-mono text-xs text-ink">{row.pilotAreaCode}</span>
      ),
    },
    {
      key: 'bike',
      header: 'Motorcycle',
      render: (row) => (
        <div>
          <p className="font-mono text-xs font-semibold text-ink">
            {row.plateNumber ?? 'Not supplied'}
          </p>
          <p className="text-xs text-ink-muted">
            {row.bikeModel ?? 'Model pending'}
          </p>
        </div>
      ),
    },
    {
      key: 'submitted',
      header: 'Applied',
      render: (row) => (
        <span className="text-xs text-ink-muted tabular-nums">
          {formatShortDate(row.applicationSubmittedAt)}
        </span>
      ),
    },
    {
      key: 'stage',
      header: 'Review Stage',
      align: 'right',
      render: (row) => (
        <div className="flex flex-wrap justify-end gap-1.5">
          <StatusTag tone={getReviewStageTone(row)}>
            {formatReviewStageLabel(row.reviewStage)}
          </StatusTag>
          {row.legacyVerificationReviewRequired && (
            <StatusTag tone="warning">Legacy</StatusTag>
          )}
        </div>
      ),
    },
  ];

  function handleMutationComplete(
    _updated: AdminRiderApplicationDetail,
    message: string
  ) {
    setBannerMessage(message);
    void fetchApplications();
    onDataMutated?.();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Open Rider Registration · Migration 0011
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Rider Applications &amp; Verification
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Verify Auth contact ownership, complete manual identity and motorcycle eligibility checks, and explicitly approve verified okada riders.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void fetchApplications()}
          disabled={loading}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh queue</span>
        </Button>
      </div>

      {/* Summary KPI strip */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Applications in Queue"
          value={summary.totalInQueue}
          detail="Live PostgreSQL queue"
          icon={<ShieldCheck className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Ready for Approval"
          value={summary.readyForApproval}
          detail="Fully verified, awaiting approval"
          tone="success"
        />
        <KpiMetricCard
          label="Manual Checks Pending"
          value={summary.identityPending + summary.eligibilityPending}
          detail={`${summary.identityPending} identity · ${summary.eligibilityPending} eligibility`}
          tone="warning"
        />
        <KpiMetricCard
          label="Legacy Reviews"
          value={summary.legacyReview}
          detail={`${legacyInvitationsCount} legacy invitation record(s) archived`}
          icon={
            <AlertTriangle className="h-4 w-4 text-status-warning" aria-hidden="true" />
          }
          tone={summary.legacyReview > 0 ? 'warning' : undefined}
        />
      </div>

      {bannerMessage && (
        <NoticeBanner tone="success" title="Verification queue updated">
          {bannerMessage}
        </NoticeBanner>
      )}

      {error && (
        <NoticeBanner
          tone="danger"
          title="Could not load rider applications"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void fetchApplications()}
            >
              Retry
            </Button>
          }
        >
          {error}
        </NoticeBanner>
      )}

      <SurfaceCard padded={false}>
        <div className="space-y-4 border-b border-hairline p-4 sm:p-5">
          {/* 7 Required Queue Filter Controls */}
          <div
            role="tablist"
            aria-label="Filter rider applications by review stage"
            className="flex flex-wrap gap-2"
          >
            {APPLICATION_FILTER_TABS.map((tab) => {
              const active = filter === tab.value;
              const count = summary[tab.countKey];
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setFilter(tab.value);
                    setPage(1);
                  }}
                  className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-brand-navy bg-brand-navy text-white'
                      : 'border-hairline bg-surface text-ink-muted hover:bg-canvas hover:text-ink'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] tabular-nums ${
                      active ? 'bg-white/20 text-white' : 'bg-canvas text-ink'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>

          <FilterToolbar
            searchValue={search}
            onSearchChange={(val) => {
              setSearch(val);
              setPage(1);
            }}
            searchPlaceholder="Search by rider name, email, or plate number..."
            filters={
              <label className="flex items-center gap-2 text-xs text-ink-muted">
                <span className="font-semibold text-ink">Pilot area:</span>
                <select
                  aria-label="Filter applications by pilot area"
                  value={pilotArea}
                  onChange={(e) => {
                    setPilotArea(e.target.value);
                    setPage(1);
                  }}
                  className="min-h-[38px] rounded-xl border border-hairline bg-surface px-2.5 text-xs text-ink"
                >
                  <option value="">All pilot areas</option>
                  {pilotAreas.map((area) => (
                    <option key={area} value={area}>
                      {area}
                    </option>
                  ))}
                </select>
              </label>
            }
          />
        </div>

        <DataTable
          columns={columns}
          rows={applications}
          rowKey={(row) => row.profileId}
          onRowClick={(row) => {
            setBannerMessage(null);
            setSelectedProfileId(row.profileId);
          }}
          emptyTitle={
            loading
              ? 'Loading rider applications...'
              : 'No rider applications match this filter'
          }
          emptyDescription={
            loading
              ? 'Loading live applications and legacy review records from Supabase.'
              : 'Public rider applications submitted on /rider and legacy riders requiring review appear here automatically. Click any row to open the step-by-step verification drawer.'
          }
        />

        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-hairline px-4 py-3 text-xs text-ink-muted sm:px-5">
            <span className="tabular-nums">
              Page {pagination.page} of {pagination.totalPages} ({pagination.total} total)
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Previous</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        )}
      </SurfaceCard>

      <RiderReviewDrawer
        profileId={selectedProfileId}
        onClose={() => setSelectedProfileId(null)}
        onReviewCompleted={handleMutationComplete}
      />
    </div>
  );
}
