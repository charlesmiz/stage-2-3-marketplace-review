'use client';

import { useState, type FormEvent } from 'react';
import { ArrowRight, Pencil, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterToolbar } from '@/components/ui/FilterToolbar';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SegmentedToggle } from '@/components/ui/SegmentedToggle';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  formatAdminNaira,
  type AdminFareRow,
  type AdminLandmarkRow,
  type AdminRouteFareRow,
  type AdminSectionId,
  type AdminZoneFareRow,
  type AdminZoneRow,
} from '@/components/admin/types';

interface AdminRouteFaresSectionProps {
  routePricesCount: number;
  routeFares: AdminRouteFareRow[];
  landmarks: AdminLandmarkRow[];
  onSwitchSection: (section: Extract<AdminSectionId, 'route-fares' | 'zone-fares'>) => void;
  onRefresh?: () => void;
}

/**
 * A07 — Directional Route Fares (A -> B stored independently from B -> A).
 */
export function AdminRouteFaresSection({
  routePricesCount,
  routeFares: initialFares,
  landmarks,
  onSwitchSection,
  onRefresh,
}: AdminRouteFaresSectionProps) {
  const [routeFares, setRouteFares] = useState<AdminRouteFareRow[]>(initialFares);
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRouteFareRow | null>(null);
  const [originId, setOriginId] = useState('');
  const [destinationId, setDestinationId] = useState('');
  const [minFare, setMinFare] = useState('');
  const [recFare, setRecFare] = useState('');
  const [maxFare, setMaxFare] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    tone: 'success' | 'danger';
    title: string;
    message: string;
  } | null>(null);

  const filtered = routeFares.filter((row) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      row.originLandmarkName.toLowerCase().includes(q) ||
      row.destinationLandmarkName.toLowerCase().includes(q)
    );
  });

  async function reloadFares() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/admin/route-fares', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.fares)) {
        setRouteFares(
          (data.fares as AdminFareRow[]).map((f) => ({
            id: f.id,
            originId: f.originId,
            destinationId: f.destinationId,
            originLandmarkName: f.originLabel,
            destinationLandmarkName: f.destinationLabel,
            minFareNgn: f.minFareNgn,
            recommendedFareNgn: f.recommendedFareNgn,
            maxFareNgn: f.maxFareNgn,
            isActive: f.isActive,
            updatedAt: f.updatedAt,
          }))
        );
      }
      onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  function openCreateDrawer() {
    setEditing(null);
    setOriginId(landmarks[0]?.id ?? '');
    setDestinationId(landmarks[1]?.id ?? '');
    setMinFare('');
    setRecFare('');
    setMaxFare('');
    setFormError(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(row: AdminRouteFareRow) {
    setEditing(row);
    setOriginId(row.originId ?? '');
    setDestinationId(row.destinationId ?? '');
    setMinFare(String(row.minFareNgn));
    setRecFare(String(row.recommendedFareNgn));
    setMaxFare(String(row.maxFareNgn));
    setFormError(null);
    setDrawerOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBanner(null);

    if (!editing && (!originId || !destinationId || originId === destinationId)) {
      setFormError('Select two distinct origin and destination landmarks.');
      return;
    }
    const min = Number.parseInt(minFare, 10);
    const rec = Number.parseInt(recFare, 10);
    const max = Number.parseInt(maxFare, 10);
    if (!Number.isFinite(min) || !Number.isFinite(rec) || !Number.isFinite(max) || min <= 0) {
      setFormError('Enter valid positive whole NGN amounts for min, recommended, and max.');
      return;
    }
    if (!(min <= rec && rec <= max)) {
      setFormError('Fare bounds must satisfy Minimum <= Recommended <= Maximum.');
      return;
    }

    setSaving(true);
    try {
      const url = editing
        ? `/api/admin/route-fares/${editing.id}`
        : '/api/admin/route-fares';
      const method = editing ? 'PATCH' : 'POST';
      const body = editing
        ? { minFareNgn: min, recommendedFareNgn: rec, maxFareNgn: max }
        : {
            originLandmarkId: originId,
            destinationLandmarkId: destinationId,
            minFareNgn: min,
            recommendedFareNgn: rec,
            maxFareNgn: max,
          };

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setFormError(data?.error || 'Could not save directional route fare.');
        return;
      }

      setDrawerOpen(false);
      await reloadFares();
      setBanner({
        tone: 'success',
        title: editing ? 'Route fare updated' : 'Route fare saved',
        message: 'Directional route fare guidance saved and logged in admin_audit_logs.',
      });
    } catch {
      setFormError('Network error while saving route fare.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(row: AdminRouteFareRow) {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/route-fares/${row.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ isActive: !row.isActive }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Update failed',
          message: data?.error || 'Could not toggle route fare status.',
        });
        return;
      }
      await reloadFares();
    } finally {
      setSaving(false);
    }
  }

  const columns: DataTableColumn<AdminRouteFareRow>[] = [
    {
      key: 'direction',
      header: 'Directional Route (A → B)',
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
          <span>{row.originLandmarkName}</span>
          <ArrowRight className="h-3.5 w-3.5 text-brand-amber" aria-hidden="true" />
          <span>{row.destinationLandmarkName}</span>
        </div>
      ),
    },
    {
      key: 'min',
      header: 'Min (NGN)',
      align: 'right',
      render: (row) => formatAdminNaira(row.minFareNgn),
    },
    {
      key: 'rec',
      header: 'Recommended',
      align: 'right',
      render: (row) => (
        <span className="font-semibold text-brand-navy">
          {formatAdminNaira(row.recommendedFareNgn)}
        </span>
      ),
    },
    {
      key: 'max',
      header: 'Max (NGN)',
      align: 'right',
      render: (row) => formatAdminNaira(row.maxFareNgn),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusTag tone={row.isActive ? 'success' : 'neutral'}>
          {row.isActive ? 'Active' : 'Inactive'}
        </StatusTag>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="flex justify-end gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              openEditDrawer(row);
            }}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit</span>
          </Button>
          <Button
            variant={row.isActive ? 'outline-danger' : 'secondary'}
            size="sm"
            disabled={saving}
            onClick={(e) => {
              e.stopPropagation();
              void handleToggleActive(row);
            }}
          >
            {row.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Indicative Fare Guidance ({routeFares.length || routePricesCount} configured)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Directional Route Fares
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Landmark-to-landmark NGN guidance ranges. Direction A → B is stored independently from B → A.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedToggle<'route-fares' | 'zone-fares'>
            ariaLabel="Switch fare guidance table"
            size="sm"
            value="route-fares"
            onChange={onSwitchSection}
            options={[
              { value: 'route-fares', label: 'Route Fares' },
              { value: 'zone-fares', label: 'Zone Fares' },
            ]}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={() => void reloadFares()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="accent" onClick={openCreateDrawer}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add route fare</span>
          </Button>
        </div>
      </div>

      {banner && (
        <NoticeBanner tone={banner.tone} title={banner.title}>
          {banner.message}
        </NoticeBanner>
      )}

      <NoticeBanner tone="warning" title="Asymmetric directional pricing (A → B ≠ B → A)">
        PostgreSQL enforces unique directional pairs (<code className="font-mono text-xs">origin_landmark_id, destination_landmark_id</code>) and checks <code className="font-mono text-xs">min &lt;= recommended &lt;= max</code>.
      </NoticeBanner>

      <SurfaceCard padded={false}>
        <div className="border-b border-hairline p-4 sm:p-5">
          <FilterToolbar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search origin or destination landmark..."
          />
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => openEditDrawer(row)}
          emptyTitle="No directional route fares configured yet"
          emptyDescription="Zero fabricated fare records are seeded. Create verified landmarks first, then click 'Add route fare' to publish directional NGN guidance bounds."
        />
      </SurfaceCard>

      <SlideOverDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? 'Edit directional route fare' : 'Add directional route fare'}
        subtitle="Origin Landmark → Destination Landmark · Whole NGN"
      >
        <form onSubmit={handleSave} className="space-y-4">
          {editing ? (
            <div className="rounded-xl border border-hairline bg-canvas/60 p-3.5 text-sm font-semibold text-ink">
              {editing.originLandmarkName} → {editing.destinationLandmarkName}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="route-origin-select"
                  className="block text-sm font-medium text-ink"
                >
                  Origin landmark
                </label>
                <select
                  id="route-origin-select"
                  required
                  value={originId}
                  onChange={(e) => setOriginId(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">Select origin landmark</option>
                  {landmarks.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.zoneName})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="route-dest-select"
                  className="block text-sm font-medium text-ink"
                >
                  Destination landmark
                </label>
                <select
                  id="route-dest-select"
                  required
                  value={destinationId}
                  onChange={(e) => setDestinationId(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">Select destination landmark</option>
                  {landmarks.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.zoneName})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField
              id="route-min"
              label="Min (₦)"
              inputMode="numeric"
              required
              value={minFare}
              onChange={(e) => setMinFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
            <FormField
              id="route-rec"
              label="Recommended (₦)"
              inputMode="numeric"
              required
              value={recFare}
              onChange={(e) => setRecFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
            <FormField
              id="route-max"
              label="Max (₦)"
              inputMode="numeric"
              required
              value={maxFare}
              onChange={(e) => setMaxFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
          </div>
          {formError && (
            <NoticeBanner tone="danger" title="Validation error">
              {formError}
            </NoticeBanner>
          )}
          <Button type="submit" variant="accent" size="lg" fullWidth disabled={saving}>
            {saving ? 'Saving...' : editing ? 'Update route fare' : 'Save route fare'}
          </Button>
        </form>
      </SlideOverDrawer>
    </div>
  );
}

interface AdminZoneFaresSectionProps {
  zonePricesCount: number;
  zoneFares: AdminZoneFareRow[];
  zones: AdminZoneRow[];
  onSwitchSection: (section: Extract<AdminSectionId, 'route-fares' | 'zone-fares'>) => void;
  onRefresh?: () => void;
}

/**
 * A08 — Zone-Based Fares aligned to PostgreSQL directional_zone_prices
 * (Origin Zone -> Destination Zone + min/recommended/max NGN).
 */
export function AdminZoneFaresSection({
  zonePricesCount,
  zoneFares: initialFares,
  zones,
  onSwitchSection,
  onRefresh,
}: AdminZoneFaresSectionProps) {
  const [zoneFares, setZoneFares] = useState<AdminZoneFareRow[]>(initialFares);
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<AdminZoneFareRow | null>(null);
  const [originZoneId, setOriginZoneId] = useState('');
  const [destZoneId, setDestZoneId] = useState('');
  const [minFare, setMinFare] = useState('');
  const [recFare, setRecFare] = useState('');
  const [maxFare, setMaxFare] = useState('');
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    tone: 'success' | 'danger';
    title: string;
    message: string;
  } | null>(null);

  const filtered = zoneFares.filter((row) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      row.originZoneName.toLowerCase().includes(q) ||
      row.destinationZoneName.toLowerCase().includes(q)
    );
  });

  async function reloadFares() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/admin/zone-fares', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.fares)) {
        setZoneFares(
          (data.fares as AdminFareRow[]).map((f) => ({
            id: f.id,
            originId: f.originId,
            destinationId: f.destinationId,
            originZoneName: f.originLabel,
            destinationZoneName: f.destinationLabel,
            minFareNgn: f.minFareNgn,
            recommendedFareNgn: f.recommendedFareNgn,
            maxFareNgn: f.maxFareNgn,
            isActive: f.isActive,
            updatedAt: f.updatedAt,
          }))
        );
      }
      onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  function openCreateDrawer() {
    setEditing(null);
    setOriginZoneId(zones[0]?.id ?? '');
    setDestZoneId(zones[0]?.id ?? '');
    setMinFare('');
    setRecFare('');
    setMaxFare('');
    setFormError(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(row: AdminZoneFareRow) {
    setEditing(row);
    setOriginZoneId(row.originId ?? '');
    setDestZoneId(row.destinationId ?? '');
    setMinFare(String(row.minFareNgn));
    setRecFare(String(row.recommendedFareNgn));
    setMaxFare(String(row.maxFareNgn));
    setFormError(null);
    setDrawerOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setBanner(null);

    if (!editing && (!originZoneId || !destZoneId)) {
      setFormError('Select both origin and destination service zones.');
      return;
    }
    const min = Number.parseInt(minFare, 10);
    const rec = Number.parseInt(recFare, 10);
    const max = Number.parseInt(maxFare, 10);
    if (!Number.isFinite(min) || !Number.isFinite(rec) || !Number.isFinite(max) || min <= 0) {
      setFormError('Enter valid positive whole NGN amounts.');
      return;
    }
    if (!(min <= rec && rec <= max)) {
      setFormError('Zone fare bounds must satisfy Minimum <= Recommended <= Maximum.');
      return;
    }

    setSaving(true);
    try {
      const url = editing
        ? `/api/admin/zone-fares/${editing.id}`
        : '/api/admin/zone-fares';
      const method = editing ? 'PATCH' : 'POST';
      const body = editing
        ? { minFareNgn: min, recommendedFareNgn: rec, maxFareNgn: max }
        : {
            originZoneId,
            destinationZoneId: destZoneId,
            minFareNgn: min,
            recommendedFareNgn: rec,
            maxFareNgn: max,
          };

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setFormError(data?.error || 'Could not save directional zone fare.');
        return;
      }

      setDrawerOpen(false);
      await reloadFares();
      setBanner({
        tone: 'success',
        title: editing ? 'Zone fare updated' : 'Zone fare saved',
        message: 'Directional zone fare guidance saved and logged in admin_audit_logs.',
      });
    } catch {
      setFormError('Network error while saving zone fare.');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive(row: AdminZoneFareRow) {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/zone-fares/${row.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ isActive: !row.isActive }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Update failed',
          message: data?.error || 'Could not toggle zone fare status.',
        });
        return;
      }
      await reloadFares();
    } finally {
      setSaving(false);
    }
  }

  const columns: DataTableColumn<AdminZoneFareRow>[] = [
    {
      key: 'zones',
      header: 'Directional Zone Pair (Origin → Destination)',
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
          <span>{row.originZoneName}</span>
          <ArrowRight className="h-3.5 w-3.5 text-brand-amber" aria-hidden="true" />
          <span>{row.destinationZoneName}</span>
        </div>
      ),
    },
    {
      key: 'min',
      header: 'Min (NGN)',
      align: 'right',
      render: (row) => formatAdminNaira(row.minFareNgn),
    },
    {
      key: 'rec',
      header: 'Recommended',
      align: 'right',
      render: (row) => (
        <span className="font-semibold text-brand-navy">
          {formatAdminNaira(row.recommendedFareNgn)}
        </span>
      ),
    },
    {
      key: 'max',
      header: 'Max (NGN)',
      align: 'right',
      render: (row) => formatAdminNaira(row.maxFareNgn),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusTag tone={row.isActive ? 'success' : 'neutral'}>
          {row.isActive ? 'Active' : 'Inactive'}
        </StatusTag>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="flex justify-end gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              openEditDrawer(row);
            }}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit</span>
          </Button>
          <Button
            variant={row.isActive ? 'outline-danger' : 'secondary'}
            size="sm"
            disabled={saving}
            onClick={(e) => {
              e.stopPropagation();
              void handleToggleActive(row);
            }}
          >
            {row.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Fallback Zone Pricing ({zoneFares.length || zonePricesCount} configured)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Zone-Based Fares
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Directional origin-zone to destination-zone fallback guidance when no exact landmark route fare exists. Same-zone trips (Zone A → Zone A) are supported.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <SegmentedToggle<'route-fares' | 'zone-fares'>
            ariaLabel="Switch fare guidance table"
            size="sm"
            value="zone-fares"
            onChange={onSwitchSection}
            options={[
              { value: 'route-fares', label: 'Route Fares' },
              { value: 'zone-fares', label: 'Zone Fares' },
            ]}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={refreshing}
            onClick={() => void reloadFares()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button variant="accent" onClick={openCreateDrawer}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add zone fare</span>
          </Button>
        </div>
      </div>

      {banner && (
        <NoticeBanner tone={banner.tone} title={banner.title}>
          {banner.message}
        </NoticeBanner>
      )}

      <NoticeBanner tone="info" title="Schema-aligned directional zone pairs">
        Zone fares use directional pairs (<code className="font-mono text-xs">origin_zone_id → destination_zone_id</code>) with explicit Min, Recommended, and Max NGN guidance bounds.
      </NoticeBanner>

      <SurfaceCard padded={false}>
        <div className="border-b border-hairline p-4 sm:p-5">
          <FilterToolbar
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Search origin or destination zone..."
          />
        </div>
        <DataTable
          columns={columns}
          rows={filtered}
          rowKey={(row) => row.id}
          onRowClick={(row) => openEditDrawer(row)}
          emptyTitle="No directional zone fares configured yet"
          emptyDescription="Zero fabricated zone fares are seeded. Configure service zones and click 'Add zone fare' to publish fallback zone bands."
        />
      </SurfaceCard>

      <SlideOverDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editing ? 'Edit directional zone fare' : 'Add directional zone fare'}
        subtitle="Origin Zone → Destination Zone · Whole NGN"
      >
        <form onSubmit={handleSave} className="space-y-4">
          {editing ? (
            <div className="rounded-xl border border-hairline bg-canvas/60 p-3.5 text-sm font-semibold text-ink">
              {editing.originZoneName} → {editing.destinationZoneName}
            </div>
          ) : (
            <>
              <div className="space-y-1.5">
                <label
                  htmlFor="zone-origin-select"
                  className="block text-sm font-medium text-ink"
                >
                  Origin service zone
                </label>
                <select
                  id="zone-origin-select"
                  required
                  value={originZoneId}
                  onChange={(e) => setOriginZoneId(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">Select origin zone</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} ({z.code})
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <label
                  htmlFor="zone-dest-select"
                  className="block text-sm font-medium text-ink"
                >
                  Destination service zone
                </label>
                <select
                  id="zone-dest-select"
                  required
                  value={destZoneId}
                  onChange={(e) => setDestZoneId(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">Select destination zone</option>
                  {zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name} ({z.code})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FormField
              id="zone-min"
              label="Min (₦)"
              inputMode="numeric"
              required
              value={minFare}
              onChange={(e) => setMinFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
            <FormField
              id="zone-rec"
              label="Recommended (₦)"
              inputMode="numeric"
              required
              value={recFare}
              onChange={(e) => setRecFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
            <FormField
              id="zone-max"
              label="Max (₦)"
              inputMode="numeric"
              required
              value={maxFare}
              onChange={(e) => setMaxFare(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="0"
            />
          </div>
          {formError && (
            <NoticeBanner tone="danger" title="Validation error">
              {formError}
            </NoticeBanner>
          )}
          <Button type="submit" variant="accent" size="lg" fullWidth disabled={saving}>
            {saving ? 'Saving...' : editing ? 'Update zone fare' : 'Save zone fare'}
          </Button>
        </form>
      </SlideOverDrawer>
    </div>
  );
}
