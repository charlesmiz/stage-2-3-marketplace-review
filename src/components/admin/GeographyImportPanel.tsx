'use client';

import { useState, type ChangeEvent } from 'react';
import {
  CheckCircle2,
  FileUp,
  ShieldAlert,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import {
  GRID3_WARDS_V4_DATASET_DEFAULTS,
  MAX_GEO_IMPORT_BYTES,
  type GeoImportCommitCounts,
  type GeoImportPreviewSummary,
} from '@/lib/admin/geography';

interface GeographyImportPanelProps {
  migrationReady: boolean;
  onClose: () => void;
  onImported: (result: GeoImportCommitCounts) => Promise<void> | void;
}

export function GeographyImportPanel({
  migrationReady,
  onClose,
  onImported,
}: GeographyImportPanelProps) {
  const [datasetKey, setDatasetKey] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetKey
  );
  const [datasetName, setDatasetName] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetName
  );
  const [datasetVersion, setDatasetVersion] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.datasetVersion
  );
  const [sourceName, setSourceName] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.sourceName
  );
  const [attribution, setAttribution] = useState<string>(
    GRID3_WARDS_V4_DATASET_DEFAULTS.attribution
  );

  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedGeoJson, setParsedGeoJson] = useState<unknown | null>(null);
  const [preview, setPreview] = useState<GeoImportPreviewSummary | null>(null);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    setErrorMessage(null);
    setPreview(null);
    setConfirmChecked(false);
    setParsedGeoJson(null);
    setFileName(null);

    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_GEO_IMPORT_BYTES) {
      setErrorMessage(
        `File exceeds the ${Math.round(MAX_GEO_IMPORT_BYTES / (1024 * 1024))} MB limit. Filter the GRID3 dataset to a single state (e.g. Kwara) before uploading.`
      );
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      setFileName(file.name);
      setParsedGeoJson(parsed);
    } catch {
      setErrorMessage(
        'Could not parse JSON. Upload a valid GeoJSON (.geojson or .json) FeatureCollection exported from GRID3 NGA Operational Wards v4.0.'
      );
    }
  }

  function buildDatasetPayload() {
    return {
      datasetKey: datasetKey.trim().toLowerCase(),
      datasetName: datasetName.trim(),
      datasetVersion: datasetVersion.trim(),
      sourceName: sourceName.trim(),
      sourceUrl: GRID3_WARDS_V4_DATASET_DEFAULTS.sourceUrl,
      attribution: attribution.trim(),
      licenseOrDisclaimer: GRID3_WARDS_V4_DATASET_DEFAULTS.licenseOrDisclaimer,
    };
  }

  async function handleRunPreview() {
    if (!parsedGeoJson) {
      setErrorMessage('Select a GeoJSON FeatureCollection file first.');
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setPreview(null);
    setConfirmChecked(false);
    try {
      const res = await fetch('/api/admin/geography/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          mode: 'preview',
          dataset: buildDatasetPayload(),
          geojson: parsedGeoJson,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.preview) {
          setPreview(data.preview as GeoImportPreviewSummary);
        }
        setErrorMessage(
          data?.error || 'Validation failed for the uploaded GeoJSON dataset.'
        );
        return;
      }
      setPreview(data.preview as GeoImportPreviewSummary);
    } catch {
      setErrorMessage('Network error while validating GeoJSON dataset.');
    } finally {
      setBusy(false);
    }
  }

  async function handleCommitImport() {
    if (!parsedGeoJson || !preview?.valid || !confirmChecked) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch('/api/admin/geography/import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          mode: 'commit',
          confirmImport: true,
          dataset: buildDatasetPayload(),
          geojson: parsedGeoJson,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.commitResult) {
        if (data?.preview) {
          setPreview(data.preview as GeoImportPreviewSummary);
        }
        setErrorMessage(
          data?.error || 'Could not import reference geography right now.'
        );
        return;
      }
      await onImported(data.commitResult as GeoImportCommitCounts);
      onClose();
    } catch {
      setErrorMessage('Network error while committing reference geography.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <SurfaceCard
      kicker="Reference Geography Importer"
      title="Import Nigerian States, LGAs & Operational Wards (GeoJSON)"
      description="Upload official GRID3 NGA Operational Wards v4.0 GeoJSON (starting with Kwara State or any Nigerian state). Imported wards provide reference boundaries only and never create or activate ZOGBEM service zones."
      action={
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          <X className="h-4 w-4" aria-hidden="true" />
          <span>Close</span>
        </Button>
      }
    >
      <div className="space-y-5">
        {!migrationReady && (
          <NoticeBanner tone="warning" title="Migration 0012 required before commit">
            You can preview and validate a GeoJSON file right now, but committing to the database requires applying Migration 0012 (`0012_geographic_catalogue_and_zone_ward_links.sql`) in Supabase first.
          </NoticeBanner>
        )}

        <NoticeBanner tone="info" title="Operational boundary disclaimer">
          GRID3 NGA Operational Wards v4.0 (October 2026, CIESIN Columbia University, DOI: 10.7916/3v3g-f998) supplies operational reference boundaries — not legally certified cadastral boundaries. Re-importing updates reference metadata by stable codes without touching existing ZOGBEM service zones.
        </NoticeBanner>

        {/* Dataset metadata */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <FormField
            id="geo-import-dataset-name"
            label="Dataset name"
            required
            value={datasetName}
            onChange={(e) => setDatasetName(e.target.value)}
          />
          <FormField
            id="geo-import-dataset-version"
            label="Dataset version"
            required
            value={datasetVersion}
            onChange={(e) => setDatasetVersion(e.target.value)}
          />
          <FormField
            id="geo-import-dataset-key"
            label="Dataset key"
            required
            value={datasetKey}
            onChange={(e) => setDatasetKey(e.target.value.toLowerCase())}
            helperText="Stable lowercase key used for idempotent provenance updates."
          />
          <FormField
            id="geo-import-source-name"
            label="Source organisation"
            required
            value={sourceName}
            onChange={(e) => setSourceName(e.target.value)}
          />
        </div>

        <FormField
          id="geo-import-attribution"
          label="Attribution"
          required
          value={attribution}
          onChange={(e) => setAttribution(e.target.value)}
        />

        {/* File picker */}
        <div className="rounded-xl border border-dashed border-hairline bg-canvas/60 p-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <FileUp className="mt-0.5 h-5 w-5 shrink-0 text-brand-navy" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-ink">
                  {fileName ? `Loaded: ${fileName}` : 'Choose a GeoJSON FeatureCollection (.geojson / .json)'}
                </p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Expected GRID3 attributes per feature: <span className="font-mono">statecode</span>, <span className="font-mono">statename</span>, <span className="font-mono">lgacode</span>, <span className="font-mono">lganame</span>, <span className="font-mono">wardcode</span>, <span className="font-mono">wardname</span> (Polygon or MultiPolygon). Max 10 MB / 2,000 features per import.
                </p>
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-hairline bg-surface px-3.5 py-2 text-xs font-semibold text-ink hover:bg-canvas shrink-0">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Select file</span>
              <input
                type="file"
                accept=".geojson,.json,application/geo+json,application/json"
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
          </div>
        </div>

        {errorMessage && (
          <NoticeBanner tone="danger" title="Import validation error">
            {errorMessage}
          </NoticeBanner>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            variant="secondary"
            onClick={handleRunPreview}
            disabled={!parsedGeoJson || busy}
          >
            <span>{busy && !preview ? 'Validating...' : '1. Preview & validate file'}</span>
          </Button>
        </div>

        {/* Preview Summary */}
        {preview && (
          <div className="space-y-4 rounded-xl border border-hairline bg-canvas/50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {preview.valid ? (
                  <CheckCircle2 className="h-4 w-4 text-status-success" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="h-4 w-4 text-status-danger" aria-hidden="true" />
                )}
                <p className="text-sm font-semibold text-ink">
                  {preview.valid
                    ? 'Validation passed — ready to import reference geography'
                    : `Validation found ${preview.errors.length} issue${preview.errors.length === 1 ? '' : 's'}`}
                </p>
              </div>
              <span className="text-xs font-mono text-ink-muted">
                {preview.validFeatureCount} / {preview.totalFeatures} valid features
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">States detected</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {preview.states.length}
                </p>
                <p className="mt-0.5 truncate text-[11px] text-ink-muted">
                  {preview.states.map((s) => s.name).join(', ') || '—'}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">LGAs detected</p>
                <p className="mt-1 text-base font-bold text-ink tabular-nums">
                  {preview.lgas.length}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Valid wards</p>
                <p className="mt-1 text-base font-bold text-status-success tabular-nums">
                  {preview.validFeatureCount}
                </p>
              </div>
              <div className="rounded-lg border border-hairline bg-surface p-2.5">
                <p className="text-ink-muted">Invalid / Duplicate</p>
                <p
                  className={`mt-1 text-base font-bold tabular-nums ${
                    preview.invalidFeatureCount > 0 ? 'text-status-danger' : 'text-ink'
                  }`}
                >
                  {preview.invalidFeatureCount}
                </p>
              </div>
            </div>

            {preview.errors.length > 0 && (
              <div className="max-h-40 overflow-y-auto rounded-lg border border-status-danger/30 bg-surface p-3 text-xs text-status-danger space-y-1">
                {preview.errors.slice(0, 20).map((err, idx) => (
                  <p key={idx}>• {err.message}</p>
                ))}
                {preview.errors.length > 20 && (
                  <p className="font-semibold">
                    ...and {preview.errors.length - 20} more errors.
                  </p>
                )}
              </div>
            )}

            {preview.valid && (
              <div className="space-y-3 border-t border-hairline pt-3">
                <label className="flex items-start gap-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={confirmChecked}
                    onChange={(e) => setConfirmChecked(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-hairline"
                  />
                  <span>
                    I confirm this dataset contains reference Nigerian administrative boundaries. Importing will upsert states, LGAs, and wards by stable codes and will <strong>not</strong> create or activate any ZOGBEM service zones.
                  </span>
                </label>

                <Button
                  type="button"
                  variant="accent"
                  onClick={handleCommitImport}
                  disabled={!confirmChecked || !migrationReady || busy}
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {busy ? 'Importing reference geography...' : '2. Confirm & import into catalogue'}
                  </span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </SurfaceCard>
  );
}
