'use client';

import { useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  CircleDot,
  Compass,
  Globe2,
  Layers,
  MapPin,
  Pencil,
  PenTool,
  Plus,
  Power,
  PowerOff,
  RefreshCw,
  Search,
  Shapes,
  Upload,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { PilotMapShell } from '@/components/map/PilotMapShell';
import { ZoneBoundaryEditor } from '@/components/map/ZoneBoundaryEditor';
import type { ReferenceWardOverlay } from '@/components/map/ZoneBoundaryEditorCanvas';
import { GeographyImportPanel } from '@/components/admin/GeographyImportPanel';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { DataTable, type DataTableColumn } from '@/components/ui/DataTable';
import { FilterToolbar } from '@/components/ui/FilterToolbar';
import { FormField } from '@/components/ui/FormField';
import { KpiMetricCard } from '@/components/ui/KpiMetricCard';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusTag } from '@/components/ui/StatusTag';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  INITIAL_PILOT_ZONE_PRESET,
  geoJsonPolygonToLatLngVertices,
  latLngVerticesToGeoJsonPolygon,
  validateGeoJsonPolygon,
} from '@/lib/admin/zones';
import {
  bboxToLeafletCenter,
  extractPrimaryPolygonFromWardGeometry,
  referenceWardGeometryToLeafletPolygons,
  type AdminGeoWardSummary,
  type GeoImportCommitCounts,
} from '@/lib/admin/geography';
import {
  formatAdminDateTime,
  type AdminGeographyCatalogueState,
  type AdminLandmarkRow,
  type AdminZoneRow,
} from '@/components/admin/types';

interface AdminLandmarksSectionProps {
  landmarksCount: number;
  zonesCount: number;
  landmarks: AdminLandmarkRow[];
  zones: AdminZoneRow[];
  onRefresh?: () => void;
}

/**
 * A05 — Landmarks Management (Live Stage 2 CRUD: create, edit, verify, activate/deactivate).
 */
export function AdminLandmarksSection({
  landmarksCount,
  zonesCount,
  landmarks: initialLandmarks,
  zones,
  onRefresh,
}: AdminLandmarksSectionProps) {
  const [landmarks, setLandmarks] = useState<AdminLandmarkRow[]>(initialLandmarks);
  const [search, setSearch] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editingLandmark, setEditingLandmark] = useState<AdminLandmarkRow | null>(null);
  const [toggleTarget, setToggleTarget] = useState<AdminLandmarkRow | null>(null);

  const [zoneId, setZoneId] = useState(zones[0]?.id ?? '');
  const [landmarkName, setLandmarkName] = useState('');
  const [landmarkType, setLandmarkType] = useState('junction');
  const [addressNote, setAddressNote] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [markVerified, setMarkVerified] = useState(true);

  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{
    tone: 'success' | 'warning' | 'danger';
    title: string;
    message: string;
  } | null>(null);

  const filtered = landmarks.filter((item) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.zoneName.toLowerCase().includes(q) ||
      item.landmarkType.toLowerCase().includes(q)
    );
  });

  async function reloadLandmarks() {
    setRefreshing(true);
    try {
      const res = await fetch('/api/admin/landmarks', { cache: 'no-store' });
      const data = await res.json().catch(() => null);
      if (res.ok && Array.isArray(data?.landmarks)) {
        setLandmarks(data.landmarks as AdminLandmarkRow[]);
      }
      onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  function openCreateDrawer() {
    setEditingLandmark(null);
    setZoneId(zones.find((z) => z.isActive)?.id ?? zones[0]?.id ?? '');
    setLandmarkName('');
    setLandmarkType('junction');
    setAddressNote('');
    setLatitude('');
    setLongitude('');
    setMarkVerified(true);
    setBanner(null);
    setDrawerOpen(true);
  }

  function openEditDrawer(row: AdminLandmarkRow) {
    setEditingLandmark(row);
    setZoneId(row.zoneId ?? zones[0]?.id ?? '');
    setLandmarkName(row.name);
    setLandmarkType(row.landmarkType);
    setAddressNote(row.addressNote ?? '');
    setLatitude(String(row.latitude));
    setLongitude(String(row.longitude));
    setMarkVerified(row.isVerified);
    setBanner(null);
    setDrawerOpen(true);
  }

  async function handleSaveLandmark(e: FormEvent) {
    e.preventDefault();
    setBanner(null);
    const lat = Number.parseFloat(latitude);
    const lng = Number.parseFloat(longitude);
    if (!zoneId) {
      setBanner({
        tone: 'danger',
        title: 'Service zone required',
        message: 'Create and select a ZOGBEM service zone before saving a landmark.',
      });
      return;
    }
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      setBanner({
        tone: 'danger',
        title: 'Invalid coordinates',
        message: 'Enter valid numeric latitude and longitude values.',
      });
      return;
    }

    setSaving(true);
    try {
      const url = editingLandmark
        ? `/api/admin/landmarks/${editingLandmark.id}`
        : '/api/admin/landmarks';
      const method = editingLandmark ? 'PATCH' : 'POST';

      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          zoneId,
          name: landmarkName.trim(),
          landmarkType: landmarkType.trim(),
          addressNote: addressNote.trim() || null,
          latitude: lat,
          longitude: lng,
          isVerified: markVerified,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Could not save landmark',
          message: data?.error || 'Check landmark details and coordinates.',
        });
        return;
      }

      setDrawerOpen(false);
      await reloadLandmarks();
      setBanner({
        tone: 'success',
        title: editingLandmark ? 'Landmark updated' : 'Landmark created',
        message: `"${landmarkName.trim()}" was saved to PostgreSQL and logged in admin_audit_logs.`,
      });
    } catch {
      setBanner({
        tone: 'danger',
        title: 'Network error',
        message: 'Unable to reach /api/admin/landmarks.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmToggleActive() {
    if (!toggleTarget) return;
    setSaving(true);
    setBanner(null);
    try {
      const nextActive = !toggleTarget.isActive;
      const res = await fetch(`/api/admin/landmarks/${toggleTarget.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setBanner({
          tone: 'danger',
          title: 'Status change failed',
          message: data?.error || 'Could not update landmark status.',
        });
        return;
      }
      setToggleTarget(null);
      await reloadLandmarks();
      setBanner({
        tone: 'success',
        title: nextActive ? 'Landmark activated' : 'Landmark deactivated',
        message: `"${toggleTarget.name}" is now ${nextActive ? 'active' : 'inactive'}.`,
      });
    } catch {
      setBanner({
        tone: 'danger',
        title: 'Network error',
        message: 'Unable to update landmark status.',
      });
    } finally {
      setSaving(false);
    }
  }

  const columns: DataTableColumn<AdminLandmarkRow>[] = [
    {
      key: 'name',
      header: 'Landmark',
      render: (row) => (
        <div>
          <p className="font-semibold text-ink">{row.name}</p>
          <p className="text-xs text-ink-muted">{row.landmarkType}</p>
        </div>
      ),
    },
    {
      key: 'zone',
      header: 'Service Zone',
      render: (row) => <span className="text-sm text-ink">{row.zoneName}</span>,
    },
    {
      key: 'coords',
      header: 'Coordinates',
      render: (row) => (
        <span className="font-mono text-xs text-ink-muted tabular-nums">
          {row.latitude.toFixed(5)}, {row.longitude.toFixed(5)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <StatusTag
          tone={
            row.isActive && row.isVerified
              ? 'success'
              : row.isActive
                ? 'warning'
                : 'neutral'
          }
        >
          {row.isActive && row.isVerified
            ? 'Verified active'
            : row.isActive
              ? 'Unverified'
              : 'Inactive'}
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
            onClick={(e) => {
              e.stopPropagation();
              setToggleTarget(row);
            }}
          >
            {row.isActive ? 'Deactivate' : 'Activate'}
          </Button>
        </div>
      ),
    },
  ];

  const verifiedActiveCount = landmarks.filter((l) => l.isVerified && l.isActive).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Pilot Geography
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Landmarks Management
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Only administrator-verified active {BRAND_CONFIG.pilotArea.city} landmarks inside active service zones appear to customers.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={refreshing}
            onClick={() => void reloadLandmarks()}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </Button>
          <Button variant="accent" onClick={openCreateDrawer}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add landmark</span>
          </Button>
        </div>
      </div>

      {banner && (
        <NoticeBanner tone={banner.tone} title={banner.title}>
          {banner.message}
        </NoticeBanner>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Verified Active"
          value={verifiedActiveCount || landmarksCount}
          detail="Visible to customers"
          icon={<MapPin className="h-4 w-4 text-status-success" aria-hidden="true" />}
          tone="success"
        />
        <KpiMetricCard
          label="Service Zones"
          value={zones.length || zonesCount}
          detail="Live DB count"
          icon={<Compass className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Pending Verification"
          value={landmarks.filter((l) => !l.isVerified).length}
          tone="warning"
        />
        <KpiMetricCard
          label="Inactive Landmarks"
          value={landmarks.filter((l) => !l.isActive).length}
        />
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
        <div className="xl:col-span-8">
          <SurfaceCard padded={false}>
            <div className="border-b border-hairline p-4 sm:p-5">
              <FilterToolbar
                searchValue={search}
                onSearchChange={setSearch}
                searchPlaceholder="Search landmarks or zones..."
              />
            </div>
            <DataTable
              columns={columns}
              rows={filtered}
              rowKey={(row) => row.id}
              onRowClick={(row) => openEditDrawer(row)}
              emptyTitle="No verified landmarks configured yet"
              emptyDescription="Zero fabricated Ilorin landmarks are seeded. Click 'Add landmark' to publish real verified destinations inside your active service zones."
            />
          </SurfaceCard>
        </div>

        <div className="xl:col-span-4">
          <SurfaceCard
            kicker="Pin Picker Helper"
            title={`${BRAND_CONFIG.pilotArea.city} Reference Viewport`}
          >
            <PilotMapShell
              heightClass="h-72"
              interactivePickup
              pinPosition={
                Number.isFinite(Number.parseFloat(latitude)) &&
                Number.isFinite(Number.parseFloat(longitude))
                  ? [Number.parseFloat(latitude), Number.parseFloat(longitude)]
                  : null
              }
              onPinChange={(coords) => {
                setLatitude(coords[0].toFixed(6));
                setLongitude(coords[1].toFixed(6));
              }}
              caption="Tap on the map to populate latitude/longitude when adding or editing a landmark."
            />
          </SurfaceCard>
        </div>
      </div>

      <SlideOverDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title={editingLandmark ? 'Edit landmark' : 'Add verified landmark'}
        subtitle="Coordinates must fall within an active ZOGBEM service zone to be verified"
      >
        <form onSubmit={handleSaveLandmark} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="admin-landmark-zone"
              className="block text-sm font-medium text-ink"
            >
              Service zone
            </label>
            <select
              id="admin-landmark-zone"
              required
              value={zoneId}
              onChange={(e) => setZoneId(e.target.value)}
              className="min-h-[44px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
            >
              <option value="">Select service zone</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name} ({z.code}){z.isActive ? '' : ' — Draft'}
                </option>
              ))}
            </select>
          </div>
          <FormField
            id="admin-landmark-name"
            label="Landmark name"
            required
            value={landmarkName}
            onChange={(e) => setLandmarkName(e.target.value)}
            placeholder="Official landmark name"
          />
          <FormField
            id="admin-landmark-type"
            label="Landmark type"
            required
            value={landmarkType}
            onChange={(e) => setLandmarkType(e.target.value)}
            placeholder="e.g. junction, campus_gate, market, hospital"
          />
          <FormField
            id="admin-landmark-note"
            label="Address / orientation note (optional)"
            value={addressNote}
            onChange={(e) => setAddressNote(e.target.value)}
            placeholder="e.g. Main entrance along University Road"
          />
          <div className="grid grid-cols-2 gap-3">
            <FormField
              id="admin-landmark-lat"
              label="Latitude"
              required
              value={latitude}
              onChange={(e) => setLatitude(e.target.value)}
              placeholder="8.49660"
            />
            <FormField
              id="admin-landmark-lng"
              label="Longitude"
              required
              value={longitude}
              onChange={(e) => setLongitude(e.target.value)}
              placeholder="4.54210"
            />
          </div>
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-xl border border-hairline bg-canvas/40 px-3.5 text-sm font-medium text-ink">
            <input
              type="checkbox"
              checked={markVerified}
              onChange={(e) => setMarkVerified(e.target.checked)}
              className="h-4 w-4 accent-brand-navy"
            />
            <span>Mark as administrator-verified</span>
          </label>
          <Button type="submit" variant="accent" size="lg" fullWidth disabled={saving}>
            {saving
              ? 'Saving...'
              : editingLandmark
                ? 'Update landmark'
                : 'Save landmark'}
          </Button>
        </form>
      </SlideOverDrawer>

      <ConfirmDialog
        open={Boolean(toggleTarget)}
        onClose={() => setToggleTarget(null)}
        onConfirm={() => void handleConfirmToggleActive()}
        title={
          toggleTarget?.isActive ? 'Deactivate landmark?' : 'Activate landmark?'
        }
        description={
          toggleTarget?.isActive
            ? 'Deactivated landmarks remain in historical ride records but are hidden from new customer requests.'
            : 'Reactivating makes this landmark selectable again if it is verified and inside an active service zone.'
        }
        confirmLabel={toggleTarget?.isActive ? 'Deactivate landmark' : 'Activate landmark'}
        confirmVariant={toggleTarget?.isActive ? 'danger' : 'success'}
        busy={saving}
      />
    </div>
  );
}

interface AdminZonesSectionProps {
  zonesCount: number;
  zones: AdminZoneRow[];
  initialGeographyCatalogue?: AdminGeographyCatalogueState;
  onRefresh?: () => void;
}

type ZoneEditorMode = 'browse' | 'create' | 'edit';

const DEFAULT_EMPTY_CATALOGUE: AdminGeographyCatalogueState = {
  migrationReady: false,
  datasets: [],
  states: [],
  lgas: [],
  wards: [],
};

function formatShortTimestamp(iso: string | null | undefined): string {
  return formatAdminDateTime(iso);
}

function slugifyZoneCode(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/**
 * A06 — Hierarchical Geography Catalogue & Service Zones Management (Batch 2A + 2B).
 * Hierarchy: Nigeria -> State -> LGA -> Electoral/Operational Ward -> ZOGBEM Service Zone.
 * Reference geography is strictly read-only administrative context; only ZOGBEM service
 * zones carry operational boundaries and independent activation switches.
 */
export function AdminZonesSection({
  zonesCount,
  zones: initialZones,
  initialGeographyCatalogue,
  onRefresh,
}: AdminZonesSectionProps) {
  const [zones, setZones] = useState<AdminZoneRow[]>(initialZones);
  const [catalogue, setCatalogue] = useState<AdminGeographyCatalogueState>(
    initialGeographyCatalogue ?? DEFAULT_EMPTY_CATALOGUE
  );
  const [showImportPanel, setShowImportPanel] = useState(false);

  // Geographical hierarchy filter state
  const [selectedStateId, setSelectedStateId] = useState<string>(
    initialGeographyCatalogue?.states[0]?.id ?? ''
  );
  const [selectedLgaId, setSelectedLgaId] = useState<string>('');
  const [wardSearch, setWardSearch] = useState('');
  const [selectedWardId, setSelectedWardId] = useState<string | null>(null);
  const [focusBounds, setFocusBounds] = useState<
    [[number, number], [number, number]] | null
  >(null);
  const [focusSignal, setFocusSignal] = useState(0);

  // Zone editor state
  const [mode, setMode] = useState<ZoneEditorMode>('browse');
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(
    initialZones[0]?.id ?? null
  );
  const [editingZoneId, setEditingZoneId] = useState<string | null>(null);
  const [editorToolMode, setEditorToolMode] = useState<'polygon' | 'radius'>('polygon');
  const [editorModeSignal, setEditorModeSignal] = useState(0);
  const [defaultRadiusCenter, setDefaultRadiusCenter] = useState<
    [number, number] | null
  >(null);

  // Form + polygon editor state
  const [zoneName, setZoneName] = useState('');
  const [zoneCode, setZoneCode] = useState('');
  const [pilotAreaCode, setPilotAreaCode] = useState('');
  const [zoneDescription, setZoneDescription] = useState('');
  const [selectedWardIdsForZone, setSelectedWardIdsForZone] = useState<string[]>([]);
  const [vertices, setVertices] = useState<Array<[number, number]>>([]);
  const [fitSignal, setFitSignal] = useState(0);

  // Mutation & confirmation dialog state
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{
    tone: 'success' | 'warning' | 'danger' | 'info';
    title: string;
    message: string;
  } | null>(null);
  const [activateTarget, setActivateTarget] = useState<AdminZoneRow | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<AdminZoneRow | null>(null);

  const activeZones = zones.filter((z) => z.isActive);
  const draftZones = zones.filter((z) => !z.isActive);
  const validBoundariesCount = zones.filter((z) => z.hasValidBoundary).length;
  const distinctActivePilotAreas = Array.from(
    new Set(activeZones.map((z) => z.pilotAreaCode))
  ).sort();
  const hasTankeZone = zones.some(
    (z) => z.code === INITIAL_PILOT_ZONE_PRESET.code
  );
  const editingZone =
    editingZoneId ? zones.find((z) => z.id === editingZoneId) ?? null : null;
  const selectedZone =
    selectedZoneId ? zones.find((z) => z.id === selectedZoneId) ?? null : null;

  // Derived hierarchy lists
  const lgasInSelectedState = useMemo(() => {
    if (!selectedStateId) return catalogue.lgas;
    return catalogue.lgas.filter((l) => l.stateId === selectedStateId);
  }, [catalogue.lgas, selectedStateId]);

  const filteredWards = useMemo(() => {
    const q = wardSearch.trim().toLowerCase();
    return catalogue.wards.filter((w) => {
      if (selectedStateId && w.stateId !== selectedStateId) return false;
      if (selectedLgaId && w.lgaId !== selectedLgaId) return false;
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.wardCode.toLowerCase().includes(q) ||
        (w.inecWardCode ?? '').toLowerCase().includes(q) ||
        (w.lgaName ?? '').toLowerCase().includes(q)
      );
    });
  }, [catalogue.wards, selectedStateId, selectedLgaId, wardSearch]);

  const selectedWard: AdminGeoWardSummary | null = useMemo(
    () => catalogue.wards.find((w) => w.id === selectedWardId) ?? null,
    [catalogue.wards, selectedWardId]
  );

  const zonesLinkedToSelectedWard = useMemo(() => {
    if (!selectedWardId) return [];
    return zones.filter((z) =>
      z.wardLinks.some((link) => link.wardId === selectedWardId)
    );
  }, [zones, selectedWardId]);

  // Build map ward overlays: show wards for the selected LGA (capped at 40 for smooth rendering),
  // plus any currently selected ward or wards linked to the active editor zone
  const visibleWardOverlays: ReferenceWardOverlay[] = useMemo(() => {
    const visibleMap = new Map<string, AdminGeoWardSummary>();
    const candidateList = selectedLgaId
      ? filteredWards
      : filteredWards.slice(0, 35);
    for (const w of candidateList) {
      visibleMap.set(w.id, w);
    }
    if (selectedWard) {
      visibleMap.set(selectedWard.id, selectedWard);
    }
    for (const linkedId of selectedWardIdsForZone) {
      const found = catalogue.wards.find((w) => w.id === linkedId);
      if (found) visibleMap.set(found.id, found);
    }

    return Array.from(visibleMap.values())
      .map((ward) => ({
        id: ward.id,
        name: ward.name,
        code: ward.wardCode,
        polygons: referenceWardGeometryToLeafletPolygons(ward.boundaryGeojson),
        selected:
          ward.id === selectedWardId ||
          (mode !== 'browse' && selectedWardIdsForZone.includes(ward.id)),
      }))
      .filter((overlay) => overlay.polygons.length > 0);
  }, [
    filteredWards,
    selectedLgaId,
    selectedWard,
    selectedWardId,
    selectedWardIdsForZone,
    catalogue.wards,
    mode,
  ]);

  function focusMapOnWard(ward: AdminGeoWardSummary) {
    if (ward.bbox) {
      const [minLng, minLat, maxLng, maxLat] = ward.bbox;
      setFocusBounds([
        [minLat, minLng],
        [maxLat, maxLng],
      ]);
      setFocusSignal((n) => n + 1);
    }
  }

  function handleSelectWard(wardId: string) {
    const ward = catalogue.wards.find((w) => w.id === wardId);
    if (!ward) return;
    setSelectedWardId(ward.id);
    if (ward.stateId) setSelectedStateId(ward.stateId);
    if (ward.lgaId) setSelectedLgaId(ward.lgaId);
    focusMapOnWard(ward);
  }

  async function reloadAllFromServer() {
    setRefreshing(true);
    try {
      const [zonesRes, geoRes] = await Promise.all([
        fetch('/api/admin/zones', { method: 'GET', cache: 'no-store' }),
        fetch('/api/admin/geography', { method: 'GET', cache: 'no-store' }),
      ]);
      const zonesData = await zonesRes.json().catch(() => null);
      if (zonesRes.ok && Array.isArray(zonesData?.zones)) {
        setZones(zonesData.zones as AdminZoneRow[]);
      }
      const geoData = await geoRes.json().catch(() => null);
      if (geoRes.ok && geoData && typeof geoData.migrationReady === 'boolean') {
        const nextCatalogue = geoData as AdminGeographyCatalogueState;
        setCatalogue(nextCatalogue);
        if (!selectedStateId && nextCatalogue.states[0]?.id) {
          setSelectedStateId(nextCatalogue.states[0].id);
        }
      }
      onRefresh?.();
    } finally {
      setRefreshing(false);
    }
  }

  function startCreateZone(useTankePreset: boolean) {
    setBanner(null);
    setEditingZoneId(null);
    setEditorToolMode('polygon');
    setEditorModeSignal((n) => n + 1);
    setDefaultRadiusCenter(null);
    if (useTankePreset) {
      setZoneName(INITIAL_PILOT_ZONE_PRESET.name);
      setZoneCode(INITIAL_PILOT_ZONE_PRESET.code);
      setPilotAreaCode(INITIAL_PILOT_ZONE_PRESET.pilotAreaCode);
      setZoneDescription(INITIAL_PILOT_ZONE_PRESET.description);
    } else {
      setZoneName('');
      setZoneCode('');
      setPilotAreaCode(INITIAL_PILOT_ZONE_PRESET.pilotAreaCode);
      setZoneDescription('');
    }
    setSelectedWardIdsForZone(selectedWardId ? [selectedWardId] : []);
    // Never invent or prepopulate Tanke polygon vertices — admin draws manually
    setVertices([]);
    setMode('create');
  }

  /**
   * Option A: Create an inactive ZOGBEM service zone draft starting from a selected ward polygon.
   */
  function startCreateZoneFromWardBoundary(ward: AdminGeoWardSummary) {
    setBanner(null);
    const extracted = extractPrimaryPolygonFromWardGeometry(ward.boundaryGeojson);
    if (!extracted.ok || !extracted.polygon) {
      setBanner({
        tone: 'danger',
        title: 'Unable to preload ward boundary',
        message:
          extracted.error ||
          'Use "Draw neighbourhood zone" to trace the service boundary manually over this ward.',
      });
      return;
    }

    setEditingZoneId(null);
    setZoneName(`${ward.name} Service Zone`);
    setZoneCode(slugifyZoneCode(ward.name) || 'ward-zone');
    setPilotAreaCode(
      distinctActivePilotAreas[0] ?? INITIAL_PILOT_ZONE_PRESET.pilotAreaCode
    );
    setZoneDescription(
      `Operational ZOGBEM service zone created from reference ward ${ward.name} (${ward.wardCode}).`
    );
    setSelectedWardIdsForZone([ward.id]);
    setVertices(geoJsonPolygonToLatLngVertices(extracted.polygon));
    setEditorToolMode('polygon');
    setEditorModeSignal((n) => n + 1);
    setMode('create');
    focusMapOnWard(ward);
    setFitSignal((n) => n + 1);

    if (extracted.wasMultiPolygon || extracted.wasSimplified) {
      setBanner({
        tone: 'info',
        title: 'Ward boundary loaded as editable draft',
        message: [
          extracted.wasMultiPolygon
            ? 'This ward contains multiple polygons; the largest exterior ring was loaded for editing.'
            : null,
          extracted.wasSimplified
            ? `Simplified from ${extracted.originalVertexCount} points for smooth map editing.`
            : null,
          'Review and refine vertices, then save as an inactive draft before activating.',
        ]
          .filter(Boolean)
          .join(' '),
      });
    }
  }

  /**
   * Option B: Draw a smaller or cross-ward neighbourhood service zone over the selected ward.
   */
  function startDrawNeighbourhoodOverWard(ward: AdminGeoWardSummary) {
    setBanner(null);
    setEditingZoneId(null);
    setZoneName('');
    setZoneCode('');
    setPilotAreaCode(
      distinctActivePilotAreas[0] ?? INITIAL_PILOT_ZONE_PRESET.pilotAreaCode
    );
    setZoneDescription('');
    setSelectedWardIdsForZone([ward.id]);
    setVertices([]);
    setEditorToolMode('polygon');
    setEditorModeSignal((n) => n + 1);
    setDefaultRadiusCenter(null);
    setMode('create');
    focusMapOnWard(ward);
  }

  /**
   * Option C: Create a neighbourhood service zone using Centre & Radius over the selected ward.
   */
  function startRadiusZoneOverWard(ward: AdminGeoWardSummary) {
    setBanner(null);
    setEditingZoneId(null);
    setZoneName('');
    setZoneCode('');
    setPilotAreaCode(
      distinctActivePilotAreas[0] ?? INITIAL_PILOT_ZONE_PRESET.pilotAreaCode
    );
    setZoneDescription('');
    setSelectedWardIdsForZone([ward.id]);
    setVertices([]);
    setDefaultRadiusCenter(bboxToLeafletCenter(ward.bbox));
    setEditorToolMode('radius');
    setEditorModeSignal((n) => n + 1);
    setMode('create');
    focusMapOnWard(ward);
  }

  function startEditZone(zone: AdminZoneRow) {
    setBanner(null);
    setEditingZoneId(zone.id);
    setSelectedZoneId(zone.id);
    setZoneName(zone.name);
    setZoneCode(zone.code);
    setPilotAreaCode(zone.pilotAreaCode);
    setZoneDescription(zone.description ?? '');
    setSelectedWardIdsForZone(zone.wardLinks.map((w) => w.wardId));
    setVertices(geoJsonPolygonToLatLngVertices(zone.boundaryGeojson));
    setEditorToolMode('polygon');
    setEditorModeSignal((n) => n + 1);
    setMode('edit');
    setFitSignal((n) => n + 1);
  }

  function handleCancelEditor() {
    setMode('browse');
    setEditingZoneId(null);
    setBanner(null);
  }

  function toggleWardLinkForZone(wardId: string) {
    setSelectedWardIdsForZone((prev) =>
      prev.includes(wardId)
        ? prev.filter((id) => id !== wardId)
        : [...prev, wardId]
    );
  }

  async function handleSaveZoneDraft(e: FormEvent) {
    e.preventDefault();
    setBanner(null);

    let boundaryGeojson: ReturnType<typeof latLngVerticesToGeoJsonPolygon> = null;
    if (vertices.length > 0) {
      if (vertices.length < 3) {
        setBanner({
          tone: 'danger',
          title: 'Incomplete boundary polygon',
          message:
            'Place at least 3 distinct points on the map to save a boundary, or clear the partial points to save a metadata-only draft.',
        });
        return;
      }
      const candidate = latLngVerticesToGeoJsonPolygon(vertices);
      const check = validateGeoJsonPolygon(candidate);
      if (!check.ok || !check.polygon) {
        setBanner({
          tone: 'danger',
          title: 'Invalid boundary geometry',
          message:
            check.error || 'Adjust polygon vertices before saving the boundary.',
        });
        return;
      }
      boundaryGeojson = check.polygon;
    }

    setSaving(true);
    try {
      if (mode === 'create') {
        const res = await fetch('/api/admin/zones', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify({
            name: zoneName.trim(),
            code: zoneCode.trim().toLowerCase(),
            pilotAreaCode: pilotAreaCode.trim().toLowerCase(),
            description: zoneDescription.trim() || null,
            boundaryGeojson,
            ...(catalogue.migrationReady && selectedWardIdsForZone.length > 0
              ? {
                  wardIds: selectedWardIdsForZone,
                  primaryWardId: selectedWardIdsForZone[0],
                }
              : {}),
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.zone) {
          setBanner({
            tone: 'danger',
            title: 'Could not create zone draft',
            message:
              data?.error ||
              'Check the zone details and boundary geometry, then try again.',
          });
          return;
        }

        const createdZone = data.zone as AdminZoneRow;
        await reloadAllFromServer();
        setSelectedZoneId(createdZone.id);
        setEditingZoneId(null);
        setMode('browse');
        setFitSignal((n) => n + 1);
        setBanner({
          tone: 'success',
          title: 'Draft service zone saved',
          message: createdZone.hasValidBoundary
            ? `"${createdZone.name}" (${createdZone.code}) was saved as an inactive draft with a valid ${createdZone.vertexCount}-vertex boundary. Review and use "Activate zone" when ready.`
            : `"${createdZone.name}" (${createdZone.code}) was saved as an inactive draft. Draw and save a valid boundary polygon before activating it.`,
        });
      } else if (mode === 'edit' && editingZone) {
        const payload: Record<string, unknown> = {
          action: 'update',
          name: zoneName.trim(),
          description: zoneDescription.trim() || null,
          boundaryGeojson,
        };
        if (!editingZone.isActive) {
          payload.code = zoneCode.trim().toLowerCase();
          payload.pilotAreaCode = pilotAreaCode.trim().toLowerCase();
        }
        if (catalogue.migrationReady) {
          payload.wardIds = selectedWardIdsForZone;
          payload.primaryWardId = selectedWardIdsForZone[0] ?? null;
        }

        const res = await fetch(`/api/admin/zones/${editingZone.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.zone) {
          setBanner({
            tone: 'danger',
            title: 'Could not save zone changes',
            message:
              data?.error ||
              'Check the zone details and boundary geometry, then try again.',
          });
          return;
        }

        const updatedZone = data.zone as AdminZoneRow;
        await reloadAllFromServer();
        setSelectedZoneId(updatedZone.id);
        setMode('browse');
        setEditingZoneId(null);
        setFitSignal((n) => n + 1);
        setBanner({
          tone: 'success',
          title: 'Service zone updated',
          message: `"${updatedZone.name}" (${updatedZone.code}) was updated successfully.`,
        });
      }
    } catch {
      setBanner({
        tone: 'danger',
        title: 'Network error',
        message: 'Unable to reach the admin zones API right now.',
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmActivate() {
    if (!activateTarget) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/zones/${activateTarget.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          action: 'activate',
          confirmActivation: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.zone) {
        setBanner({
          tone: 'danger',
          title: 'Activation blocked',
          message: data?.error || 'Unable to activate this service zone.',
        });
        setActivateTarget(null);
        return;
      }

      const activated = data.zone as AdminZoneRow;
      const activePilots = Array.isArray(data.distinctActivePilotAreas)
        ? (data.distinctActivePilotAreas as string[])
        : [activated.pilotAreaCode];
      setActivateTarget(null);
      await reloadAllFromServer();
      setSelectedZoneId(activated.id);
      setBanner({
        tone: 'success',
        title: 'Service zone activated',
        message:
          activePilots.length > 1
            ? `"${activated.name}" is now active. Multiple pilot areas are now live (${activePilots.join(', ')}), so rider registration will prompt applicants to select their operating area.`
            : `"${activated.name}" is now active. Pilot area "${activated.pilotAreaCode}" is live for rider registration.`,
      });
    } catch {
      setBanner({
        tone: 'danger',
        title: 'Network error',
        message: 'Unable to reach the admin zones API while activating.',
      });
      setActivateTarget(null);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmDeactivate() {
    if (!deactivateTarget) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/zones/${deactivateTarget.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          action: 'deactivate',
          confirmDeactivation: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.zone) {
        setBanner({
          tone: 'danger',
          title: 'Deactivation failed',
          message: data?.error || 'Unable to deactivate this service zone.',
        });
        setDeactivateTarget(null);
        return;
      }

      const deactivated = data.zone as AdminZoneRow;
      const remaining =
        typeof data.remainingActiveZonesCount === 'number'
          ? data.remainingActiveZonesCount
          : Math.max(0, activeZones.length - 1);
      setDeactivateTarget(null);
      await reloadAllFromServer();
      setSelectedZoneId(deactivated.id);
      setBanner({
        tone: remaining === 0 ? 'warning' : 'success',
        title: 'Service zone deactivated',
        message:
          remaining === 0
            ? `"${deactivated.name}" is now inactive. No active service zones remain, so public rider registration is unavailable until a zone is activated.`
            : `"${deactivated.name}" is now inactive. All other active service zones remain unaffected.`,
      });
    } catch {
      setBanner({
        tone: 'danger',
        title: 'Network error',
        message: 'Unable to reach the admin zones API while deactivating.',
      });
      setDeactivateTarget(null);
    } finally {
      setSaving(false);
    }
  }

  async function handleGeographyImported(result: GeoImportCommitCounts) {
    await reloadAllFromServer();
    setBanner({
      tone: 'success',
      title: 'Reference geography imported',
      message: `Processed ${result.totalWardsProcessed} wards (${result.wardsCreated} new, ${result.wardsUpdated} updated), ${result.lgasCreated + result.lgasUpdated} LGAs, and ${result.statesCreated + result.statesUpdated} state(s). No ZOGBEM service zones were created or activated automatically.`,
    });
  }

  const previewVertices =
    selectedZone?.boundaryGeojson
      ? geoJsonPolygonToLatLngVertices(selectedZone.boundaryGeojson)
      : [];

  const referenceOverlays = zones
    .filter((z) => {
      if (mode === 'edit' && z.id === editingZoneId) return false;
      if (mode === 'browse' && z.id === selectedZoneId) return false;
      return z.hasValidBoundary && z.boundaryGeojson !== null;
    })
    .map((z) => ({
      id: z.id,
      vertices: geoJsonPolygonToLatLngVertices(z.boundaryGeojson),
      isActive: z.isActive,
    }));

  const isActivatingAdditionalPilotArea = Boolean(
    activateTarget &&
      distinctActivePilotAreas.length > 0 &&
      !distinctActivePilotAreas.includes(activateTarget.pilotAreaCode)
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold tracking-wider text-ink-muted uppercase">
            Geography Catalogue &amp; Operational Coverage
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">
            Service Zones Management
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            Browse Nigeria &rarr; State &rarr; LGA &rarr; Operational Ward reference boundaries, create neighbourhood ZOGBEM service zones (via ward boundary, polygon draw, or centre &amp; radius), and activate each zone independently.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="secondary"
            onClick={reloadAllFromServer}
            disabled={refreshing || saving}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setShowImportPanel((prev) => !prev)}
            disabled={saving}
          >
            <Upload className="h-4 w-4" aria-hidden="true" />
            <span>Import Geography</span>
          </Button>
          <Button
            type="button"
            variant="accent"
            onClick={() => startCreateZone(!hasTankeZone)}
            disabled={saving}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>
              {!hasTankeZone ? 'Create Tanke Urban Core' : 'Create service zone'}
            </span>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <KpiMetricCard
          label="Reference Wards"
          value={catalogue.wards.length}
          detail={
            catalogue.states.length > 0
              ? `${catalogue.states.length} state(s) · ${catalogue.lgas.length} LGAs`
              : catalogue.migrationReady
                ? 'Ready for GRID3 import'
                : 'Awaiting Migration 0012'
          }
          icon={<Globe2 className="h-4 w-4 text-blue-600" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="ZOGBEM Service Zones"
          value={zones.length || zonesCount}
          detail={`${validBoundariesCount} valid GeoJSON polygons`}
          icon={<Compass className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
        <KpiMetricCard
          label="Active Service Zones"
          value={activeZones.length}
          detail={
            distinctActivePilotAreas.length > 0
              ? `Active pilot(s): ${distinctActivePilotAreas.join(', ')}`
              : 'Rider signup paused'
          }
          icon={<CheckCircle2 className="h-4 w-4 text-status-success" aria-hidden="true" />}
          tone={activeZones.length > 0 ? 'success' : 'warning'}
        />
        <KpiMetricCard
          label="Draft / Inactive Zones"
          value={draftZones.length}
          detail="Not visible to public"
          icon={<Layers className="h-4 w-4 text-brand-navy" aria-hidden="true" />}
        />
      </div>

      {banner && (
        <NoticeBanner tone={banner.tone} title={banner.title}>
          {banner.message}
        </NoticeBanner>
      )}

      {/* Reference Geography Importer (Preview & Confirm Commit) */}
      {showImportPanel && (
        <GeographyImportPanel
          migrationReady={catalogue.migrationReady}
          onClose={() => setShowImportPanel(false)}
          onImported={handleGeographyImported}
        />
      )}

      {/* Hierarchical Geographical Reference Catalogue (Nigeria -> State -> LGA -> Ward) */}
      <SurfaceCard
        kicker="Reference Geography Catalogue (Non-Operational)"
        title="Nigeria → State → LGA → Operational Ward Explorer"
        description="States, LGAs, and electoral/operational wards provide administrative context and map outlines only. Selecting a ward never activates rides — create and activate a ZOGBEM Service Zone explicitly."
      >
        {!catalogue.migrationReady ? (
          <NoticeBanner tone="info" title="Geographical catalogue migration pending">
            Migration 0012 (`0012_geographic_catalogue_and_zone_ward_links.sql`) is ready in `supabase/migrations/` and has not yet been applied to Supabase. You can continue managing service zones below, or click &ldquo;Import Geography&rdquo; to preview and validate a GRID3 Kwara GeoJSON file.
          </NoticeBanner>
        ) : catalogue.wards.length === 0 ? (
          <div className="space-y-3">
            <NoticeBanner tone="info" title="No reference wards imported yet">
              Download GRID3 NGA Operational Wards v4.0 (October 2026) filtered to Kwara State (or any Nigerian state) as GeoJSON, then use &ldquo;Import Geography&rdquo; to validate and import reference states, LGAs, and ward polygons.
            </NoticeBanner>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setShowImportPanel(true)}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Open Geography Importer</span>
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Hierarchy filters */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label
                  htmlFor="geo-filter-state"
                  className="block text-xs font-semibold text-ink-muted"
                >
                  State (Nigeria)
                </label>
                <select
                  id="geo-filter-state"
                  value={selectedStateId}
                  onChange={(e) => {
                    setSelectedStateId(e.target.value);
                    setSelectedLgaId('');
                    setSelectedWardId(null);
                  }}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">All imported states ({catalogue.states.length})</option>
                  {catalogue.states.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.stateCode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="geo-filter-lga"
                  className="block text-xs font-semibold text-ink-muted"
                >
                  Local Government Area (LGA)
                </label>
                <select
                  id="geo-filter-lga"
                  value={selectedLgaId}
                  onChange={(e) => {
                    setSelectedLgaId(e.target.value);
                    setSelectedWardId(null);
                  }}
                  className="mt-1 min-h-[42px] w-full rounded-xl border border-hairline bg-surface px-3 text-sm text-ink"
                >
                  <option value="">All LGAs ({lgasInSelectedState.length})</option>
                  {lgasInSelectedState.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.lgaCode})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label
                  htmlFor="geo-filter-ward-search"
                  className="block text-xs font-semibold text-ink-muted"
                >
                  Search Wards (name or code)
                </label>
                <div className="relative mt-1">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
                    aria-hidden="true"
                  />
                  <input
                    id="geo-filter-ward-search"
                    type="search"
                    value={wardSearch}
                    onChange={(e) => setWardSearch(e.target.value)}
                    placeholder="e.g. Akanbi, Ilorin South, KW..."
                    className="min-h-[42px] w-full rounded-xl border border-hairline bg-surface pl-9 pr-3 text-sm text-ink"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Ward list */}
              <div className="lg:col-span-5">
                <div className="max-h-72 overflow-y-auto rounded-xl border border-hairline bg-canvas/40 divide-y divide-hairline">
                  {filteredWards.length === 0 ? (
                    <p className="p-4 text-xs text-ink-muted">
                      No reference wards match your current filter.
                    </p>
                  ) : (
                    filteredWards.map((ward) => {
                      const isPicked = ward.id === selectedWardId;
                      const linkedCount = zones.filter((z) =>
                        z.wardLinks.some((l) => l.wardId === ward.id)
                      ).length;
                      return (
                        <button
                          key={ward.id}
                          type="button"
                          onClick={() => handleSelectWard(ward.id)}
                          className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition ${
                            isPicked
                              ? 'bg-blue-50 text-brand-navy'
                              : 'hover:bg-canvas'
                          }`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm font-semibold text-ink">
                              {ward.name}
                            </p>
                            <p className="truncate text-[11px] text-ink-muted">
                              {ward.lgaName ?? 'LGA'} ·{' '}
                              <span className="font-mono">{ward.wardCode}</span>
                            </p>
                          </div>
                          <span className="shrink-0 rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-muted">
                            {linkedCount} zone{linkedCount === 1 ? '' : 's'}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Selected Ward inspector + Option A/B/C actions */}
              <div className="lg:col-span-7">
                {selectedWard ? (
                  <div className="space-y-4 rounded-xl border border-blue-200 bg-blue-50/40 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-blue-700">
                          Selected Reference Ward (Not Operational)
                        </p>
                        <h3 className="mt-0.5 text-base font-bold text-ink">
                          {selectedWard.name}
                        </h3>
                        <p className="text-xs text-ink-muted">
                          Nigeria &rarr; {selectedWard.stateName ?? 'State'} &rarr;{' '}
                          {selectedWard.lgaName ?? 'LGA'} · Code:{' '}
                          <span className="font-mono text-ink">
                            {selectedWard.wardCode}
                          </span>
                          {selectedWard.inecWardCode && (
                            <>
                              {' '}
                              · INEC:{' '}
                              <span className="font-mono text-ink">
                                {selectedWard.inecWardCode}
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                      <StatusTag tone="navy">Reference only</StatusTag>
                    </div>

                    {/* Three explicit service-zone creation options from this ward */}
                    <div className="space-y-2">
                      <p className="text-xs font-semibold text-ink">
                        Create a ZOGBEM Service Zone in or around this ward:
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="accent"
                          onClick={() => startCreateZoneFromWardBoundary(selectedWard)}
                          disabled={saving}
                        >
                          <Shapes className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Option A: Use ward boundary</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => startDrawNeighbourhoodOverWard(selectedWard)}
                          disabled={saving}
                        >
                          <PenTool className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Option B: Draw neighbourhood</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => startRadiusZoneOverWard(selectedWard)}
                          disabled={saving}
                        >
                          <CircleDot className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Option C: Centre &amp; radius</span>
                        </Button>
                      </div>
                    </div>

                    {/* Service zones linked to this ward */}
                    <div className="border-t border-blue-200/70 pt-3">
                      <p className="text-xs font-semibold text-ink">
                        ZOGBEM Service Zones linked to {selectedWard.name} (
                        {zonesLinkedToSelectedWard.length})
                      </p>
                      {zonesLinkedToSelectedWard.length === 0 ? (
                        <p className="mt-1 text-xs text-ink-muted">
                          No service zones linked to this ward yet. Use Option A, B, or C above, or edit an existing zone to associate it.
                        </p>
                      ) : (
                        <div className="mt-2 space-y-2">
                          {zonesLinkedToSelectedWard.map((z) => (
                            <div
                              key={z.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-surface px-3 py-2 text-xs"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold text-ink">{z.name}</span>
                                <span className="font-mono text-ink-muted">{z.code}</span>
                                <StatusTag tone={z.isActive ? 'success' : 'warning'}>
                                  {z.isActive ? 'Active' : 'Draft'}
                                </StatusTag>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => startEditZone(z)}
                                >
                                  Edit
                                </Button>
                                {!z.isActive ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="success"
                                    onClick={() => setActivateTarget(z)}
                                    disabled={!z.hasValidBoundary || saving}
                                  >
                                    Activate
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="danger"
                                    onClick={() => setDeactivateTarget(z)}
                                    disabled={saving}
                                  >
                                    Deactivate
                                  </Button>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full min-h-[180px] flex-col justify-center rounded-xl border border-dashed border-hairline bg-canvas/40 p-5 text-xs text-ink-muted">
                    <p className="font-semibold text-ink">
                      Select a ward from the list or click a dotted ward boundary on the map
                    </p>
                    <p className="mt-1">
                      Once a ward is selected, you can inspect its administrative hierarchy, see every ZOGBEM service zone inside it, and create new neighbourhood service zones using Option A (ward boundary), Option B (custom polygon), or Option C (centre &amp; radius).
                    </p>
                  </div>
                )}
              </div>
            </div>

            {catalogue.datasets[0] && (
              <p className="text-[11px] text-ink-muted">
                Dataset source: <strong className="text-ink">{catalogue.datasets[0].datasetName}</strong> ({catalogue.datasets[0].datasetVersion}) — {catalogue.datasets[0].licenseOrDisclaimer}
              </p>
            )}
          </div>
        )}
      </SurfaceCard>

      {/* Interactive Create / Edit & Polygon Boundary Workspace */}
      {mode !== 'browse' && (
        <SurfaceCard
          kicker={
            mode === 'create'
              ? 'New Inactive Draft Zone'
              : editingZone?.isActive
                ? 'Editing Active Service Zone'
                : 'Editing Draft Service Zone'
          }
          title={
            mode === 'create'
              ? 'Create service zone & define operational boundary'
              : `Edit ${editingZone?.name ?? 'service zone'}`
          }
          description={
            mode === 'create'
              ? 'New zones always save as inactive drafts first. Draw the boundary manually, start from a selected ward outline, or use Centre & Radius and refine vertices before activating.'
              : editingZone?.isActive
                ? 'Zone code and pilot area code are locked while active. Deactivate the zone first if those codes must change.'
                : 'Update zone metadata, reference ward associations, or boundary vertices, then save your draft.'
          }
        >
          <form onSubmit={handleSaveZoneDraft} className="space-y-6">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <FormField
                id="admin-zone-name"
                label="Zone name"
                required
                minLength={2}
                maxLength={100}
                value={zoneName}
                onChange={(e) => setZoneName(e.target.value)}
                placeholder="e.g. Tanke Urban Core"
              />
              <FormField
                id="admin-zone-code"
                label="Zone code"
                required
                minLength={2}
                maxLength={49}
                value={zoneCode}
                onChange={(e) => setZoneCode(e.target.value.toLowerCase())}
                placeholder="e.g. tanke"
                disabled={mode === 'edit' && Boolean(editingZone?.isActive)}
                helperText={
                  mode === 'edit' && editingZone?.isActive
                    ? 'Locked while zone is active.'
                    : 'Lowercase letters, numbers, hyphens, or underscores.'
                }
              />
              <FormField
                id="admin-zone-pilot-area"
                label="Pilot area code"
                required
                minLength={2}
                maxLength={64}
                value={pilotAreaCode}
                onChange={(e) => setPilotAreaCode(e.target.value.toLowerCase())}
                placeholder="e.g. tanke-pilot-1"
                disabled={mode === 'edit' && Boolean(editingZone?.isActive)}
                helperText={
                  mode === 'edit' && editingZone?.isActive
                    ? 'Deactivate zone first to change pilot area code.'
                    : 'Multiple zones may share a pilot area code, or operate under separate active pilot area codes.'
                }
              />
            </div>

            <FormField
              id="admin-zone-desc"
              label="Coverage description"
              maxLength={500}
              value={zoneDescription}
              onChange={(e) => setZoneDescription(e.target.value)}
              placeholder="Describe the operating neighbourhood coverage and exclusions"
            />

            {/* Optional Multi-Ward Association Selector */}
            {catalogue.migrationReady && catalogue.wards.length > 0 && (
              <div className="space-y-2 rounded-xl border border-hairline bg-canvas/50 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-semibold text-ink">
                      Associated Reference Ward(s) (Optional — supports multi-ward neighbourhoods)
                    </p>
                    <p className="text-[11px] text-ink-muted">
                      The first linked ward is marked as primary. Linking a ward provides administrative hierarchy only and never activates the ward.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-ink-muted">
                    {selectedWardIdsForZone.length} linked
                  </span>
                </div>
                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pt-1">
                  {filteredWards.slice(0, 60).map((ward) => {
                    const checked = selectedWardIdsForZone.includes(ward.id);
                    const isPrimary = selectedWardIdsForZone[0] === ward.id;
                    return (
                      <button
                        key={ward.id}
                        type="button"
                        onClick={() => toggleWardLinkForZone(ward.id)}
                        className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          checked
                            ? 'border-blue-600 bg-blue-600 text-white'
                            : 'border-hairline bg-surface text-ink-muted hover:text-ink'
                        }`}
                      >
                        {ward.name}
                        {isPrimary ? ' (Primary)' : ''}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-hairline pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold text-ink">
                    Service Zone Operational Boundary Polygon
                  </p>
                  <p className="text-xs text-ink-muted">
                    Use Polygon Draw or Centre &amp; Radius. Reference ward boundaries appear as dotted blue context lines beneath your service zone.
                  </p>
                </div>
                {mode === 'create' && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setZoneName(INITIAL_PILOT_ZONE_PRESET.name);
                      setZoneCode(INITIAL_PILOT_ZONE_PRESET.code);
                      setPilotAreaCode(INITIAL_PILOT_ZONE_PRESET.pilotAreaCode);
                      setZoneDescription(INITIAL_PILOT_ZONE_PRESET.description);
                    }}
                  >
                    Reset to Tanke Urban Core details
                  </Button>
                )}
              </div>

              <ZoneBoundaryEditor
                vertices={vertices}
                onChange={setVertices}
                editable
                initialEditorMode={editorToolMode}
                editorModeSignal={editorModeSignal}
                defaultRadiusCenter={defaultRadiusCenter}
                isActiveZone={Boolean(editingZone?.isActive)}
                referenceZones={referenceOverlays}
                wardOverlays={visibleWardOverlays}
                heightClass="h-[360px] sm:h-[440px]"
                fitSignal={fitSignal}
                focusBounds={focusBounds}
                focusSignal={focusSignal}
              />
            </div>

            <div className="flex flex-col-reverse gap-3 border-t border-hairline pt-4 sm:flex-row sm:items-center sm:justify-between">
              <Button
                type="button"
                variant="secondary"
                onClick={handleCancelEditor}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant="accent"
                size="lg"
                disabled={saving}
              >
                <span>
                  {saving
                    ? 'Saving...'
                    : mode === 'create'
                      ? 'Save inactive draft'
                      : editingZone?.isActive
                        ? 'Save zone changes'
                        : 'Save draft changes'}
                </span>
              </Button>
            </div>
          </form>
        </SurfaceCard>
      )}

      {/* Main Split View: Real Zones List + Interactive Preview Map */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12 xl:items-start">
        <div className="xl:col-span-7">
          <SurfaceCard
            kicker="Configured Operational Zones"
            title={`ZOGBEM Service Zones (${zones.length})`}
            description="Each service zone is activated and deactivated independently. Multiple service zones may exist inside the same ward and may share or use distinct pilot area codes."
          >
            {zones.length === 0 ? (
              <div className="space-y-4">
                <NoticeBanner tone="info" title="No service zones configured yet">
                  Create the initial Tanke Urban Core draft zone (or select an imported ward above), draw its operational boundary polygon on OpenStreetMap, save the draft, and deliberately activate it when ready.
                </NoticeBanner>
                <Button
                  type="button"
                  variant="accent"
                  onClick={() => startCreateZone(true)}
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>Start Tanke Urban Core draft</span>
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-hairline">
                {zones.map((zone) => {
                  const isSelected = selectedZoneId === zone.id;
                  return (
                    <div
                      key={zone.id}
                      className={`space-y-3 py-4 first:pt-0 last:pb-0 ${
                        isSelected ? 'rounded-xl bg-canvas/50 px-3 -mx-3' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedZoneId(zone.id);
                                setFitSignal((n) => n + 1);
                              }}
                              className="text-left font-semibold text-ink hover:text-brand-navy hover:underline"
                            >
                              {zone.name}
                            </button>
                            <span className="rounded bg-canvas px-1.5 py-0.5 font-mono text-xs text-ink-muted">
                              {zone.code}
                            </span>
                            <StatusTag tone={zone.isActive ? 'success' : 'warning'}>
                              {zone.isActive ? 'Active' : 'Draft'}
                            </StatusTag>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-muted">
                            <span>
                              Pilot area:{' '}
                              <strong className="font-mono text-ink">
                                {zone.pilotAreaCode}
                              </strong>
                            </span>
                            <span
                              className={
                                zone.hasValidBoundary
                                  ? 'font-medium text-status-success'
                                  : 'font-medium text-status-warning'
                              }
                            >
                              {zone.hasValidBoundary
                                ? `Valid boundary (${zone.vertexCount} vertices)`
                                : 'No valid boundary saved'}
                            </span>
                            <span className="tabular-nums">
                              {zone.linkedLandmarksCount} linked landmarks
                            </span>
                          </div>

                          {zone.wardLinks.length > 0 && (
                            <p className="mt-1 text-xs text-ink-muted">
                              Reference ward{zone.wardLinks.length === 1 ? '' : 's'}:{' '}
                              <span className="font-medium text-ink">
                                {zone.wardLinks
                                  .map(
                                    (w) =>
                                      `${w.wardName}${w.lgaName ? ` (${w.lgaName})` : ''}`
                                  )
                                  .join(', ')}
                              </span>
                            </p>
                          )}

                          {zone.description && (
                            <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                              {zone.description}
                            </p>
                          )}

                          <p className="mt-1.5 text-[11px] text-ink-muted">
                            Created {formatShortTimestamp(zone.createdAt)} · Updated{' '}
                            {formatShortTimestamp(zone.updatedAt)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          onClick={() => startEditZone(zone)}
                          disabled={saving}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {zone.hasValidBoundary
                              ? 'Edit zone & boundary'
                              : 'Draw boundary'}
                          </span>
                        </Button>

                        {!zone.isActive ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="success"
                            onClick={() => setActivateTarget(zone)}
                            disabled={saving || !zone.hasValidBoundary}
                            title={
                              !zone.hasValidBoundary
                                ? 'Draw and save a valid boundary polygon before activating'
                                : undefined
                            }
                          >
                            <Power className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Activate zone</span>
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            onClick={() => setDeactivateTarget(zone)}
                            disabled={saving}
                          >
                            <PowerOff className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Deactivate zone</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </SurfaceCard>
        </div>

        <div className="xl:col-span-5">
          <SurfaceCard
            kicker="Interactive Coverage & Reference Map"
            title={
              selectedZone
                ? `${selectedZone.name} (${selectedZone.isActive ? 'Active' : 'Draft'})`
                : selectedWard
                  ? `Ward: ${selectedWard.name} (Reference)`
                  : 'Tanke Urban Core Viewport'
            }
            description={
              selectedZone
                ? selectedZone.hasValidBoundary
                  ? `Showing saved ${selectedZone.vertexCount}-vertex GeoJSON Polygon for ${selectedZone.pilotAreaCode}. Click any dotted reference ward on the map to inspect it.`
                  : 'This zone has no saved boundary yet. Click "Draw boundary" to place polygon vertices.'
                : 'Centered on Tanke Urban Core (8.4881, 4.6069). Reference wards appear dotted in blue; active zones solid green; draft zones dashed amber.'
            }
          >
            <ZoneBoundaryEditor
              vertices={previewVertices}
              editable={false}
              isActiveZone={Boolean(selectedZone?.isActive)}
              referenceZones={referenceOverlays}
              wardOverlays={visibleWardOverlays}
              heightClass="h-80"
              fitSignal={fitSignal}
              focusBounds={focusBounds}
              focusSignal={focusSignal}
              onSelectWard={handleSelectWard}
            />
          </SurfaceCard>
        </div>
      </div>

      {/* Deliberate Activation Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(activateTarget)}
        onClose={() => setActivateTarget(null)}
        onConfirm={handleConfirmActivate}
        busy={saving}
        title={`Activate "${activateTarget?.name ?? 'service zone'}"?`}
        description={`Activating this zone makes pilot area "${activateTarget?.pilotAreaCode ?? ''}" live and available for rider registration on /rider. Only this zone changes status; reference wards and other zones are unaffected.`}
        confirmLabel="Confirm & activate zone"
        confirmVariant="success"
      >
        {activateTarget && (
          <div className="space-y-2.5">
            <div className="rounded-xl border border-hairline bg-canvas/70 p-3.5 text-xs text-ink-muted space-y-1">
              <p>
                <strong className="text-ink">Zone:</strong> {activateTarget.name} (
                <span className="font-mono">{activateTarget.code}</span>)
              </p>
              <p>
                <strong className="text-ink">Pilot area code:</strong>{' '}
                <span className="font-mono">{activateTarget.pilotAreaCode}</span>
              </p>
              <p>
                <strong className="text-ink">Saved boundary:</strong>{' '}
                {activateTarget.vertexCount} vertices (GeoJSON Polygon)
              </p>
              {activateTarget.wardLinks.length > 0 && (
                <p>
                  <strong className="text-ink">Reference ward(s):</strong>{' '}
                  {activateTarget.wardLinks.map((w) => w.wardName).join(', ')}
                </p>
              )}
            </div>
            {isActivatingAdditionalPilotArea && (
              <NoticeBanner tone="info" title="Multiple active pilot areas">
                Other active zone(s) currently use{' '}
                <span className="font-mono">
                  {distinctActivePilotAreas.join(', ')}
                </span>
                . Activating{' '}
                <span className="font-mono">{activateTarget.pilotAreaCode}</span>{' '}
                will automatically switch public rider registration into explicit pilot-area selection mode.
              </NoticeBanner>
            )}
          </div>
        )}
      </ConfirmDialog>

      {/* Deliberate Deactivation Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deactivateTarget)}
        onClose={() => setDeactivateTarget(null)}
        onConfirm={handleConfirmDeactivate}
        busy={saving}
        title={`Deactivate "${deactivateTarget?.name ?? 'service zone'}"?`}
        description={
          activeZones.length <= 1
            ? `This is the last active service zone. Deactivating "${deactivateTarget?.name ?? ''}" will immediately make public rider registration unavailable until an active service zone is configured again.`
            : `Deactivating "${deactivateTarget?.name ?? ''}" removes only this zone from active coverage while keeping all other active zones, saved boundaries, and historical records intact.`
        }
        confirmLabel="Confirm deactivation"
        confirmVariant="danger"
      />
    </div>
  );
}
