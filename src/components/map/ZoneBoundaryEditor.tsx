'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CircleDot,
  Crosshair,
  Maximize2,
  MousePointerClick,
  PenTool,
  Trash2,
  Undo2,
} from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { NoticeBanner } from '@/components/ui/NoticeBanner';
import {
  INITIAL_PILOT_ZONE_PRESET,
  MAX_POLYGON_VERTICES,
  geoJsonPolygonToLatLngVertices,
  latLngVerticesToGeoJsonPolygon,
  validateGeoJsonPolygon,
} from '@/lib/admin/zones';
import {
  MAX_CIRCLE_RADIUS_METERS,
  MIN_CIRCLE_RADIUS_METERS,
  createCirclePolygonFromCenterAndRadius,
} from '@/lib/admin/geography';
import type {
  ReferenceWardOverlay,
  ReferenceZoneOverlay,
} from '@/components/map/ZoneBoundaryEditorCanvas';

const ZoneBoundaryEditorCanvas = dynamic(
  () =>
    import('@/components/map/ZoneBoundaryEditorCanvas').then(
      (mod) => mod.ZoneBoundaryEditorCanvas
    ),
  { ssr: false }
);

const RADIUS_PRESETS_METERS = [500, 1000, 1500, 2000] as const;

interface ZoneBoundaryEditorProps {
  vertices: Array<[number, number]>;
  onChange?: (nextVertices: Array<[number, number]>) => void;
  editable?: boolean;
  initialEditorMode?: 'polygon' | 'radius';
  editorModeSignal?: number;
  defaultRadiusCenter?: [number, number] | null;
  isActiveZone?: boolean;
  referenceZones?: ReferenceZoneOverlay[];
  wardOverlays?: ReferenceWardOverlay[];
  heightClass?: string;
  fitSignal?: number;
  focusBounds?: [[number, number], [number, number]] | null;
  focusSignal?: number;
  onSelectWard?: (wardId: string) => void;
}

export function ZoneBoundaryEditor({
  vertices,
  onChange,
  editable = true,
  initialEditorMode = 'polygon',
  editorModeSignal = 0,
  defaultRadiusCenter = null,
  isActiveZone = false,
  referenceZones = [],
  wardOverlays = [],
  heightClass = 'h-80 sm:h-96',
  fitSignal = 0,
  focusBounds = null,
  focusSignal = 0,
  onSelectWard,
}: ZoneBoundaryEditorProps) {
  const [mounted, setMounted] = useState(false);
  const [editorMode, setEditorMode] = useState<'polygon' | 'radius'>(
    initialEditorMode
  );
  const [drawingEnabled, setDrawingEnabled] = useState(editable);
  const [selectedVertexIndex, setSelectedVertexIndex] = useState<number | null>(
    null
  );
  const [radiusCenter, setRadiusCenter] = useState<[number, number] | null>(
    defaultRadiusCenter
  );
  const [radiusMetersInput, setRadiusMetersInput] = useState('1000');
  const [radiusError, setRadiusError] = useState<string | null>(null);
  const [internalFitSignal, setInternalFitSignal] = useState(0);
  const [centerSignal, setCenterSignal] = useState(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (editorModeSignal > 0) {
      setEditorMode(initialEditorMode);
      if (initialEditorMode === 'radius' && defaultRadiusCenter) {
        setRadiusCenter(defaultRadiusCenter);
      }
      if (initialEditorMode === 'polygon') {
        setDrawingEnabled(editable);
      }
      setRadiusError(null);
    }
  }, [editorModeSignal, initialEditorMode, defaultRadiusCenter, editable]);

  useEffect(() => {
    if (selectedVertexIndex !== null && selectedVertexIndex >= vertices.length) {
      setSelectedVertexIndex(null);
    }
  }, [vertices.length, selectedVertexIndex]);

  const parsedRadiusMeters = useMemo(() => {
    const n = Number(radiusMetersInput);
    if (!Number.isFinite(n)) return 1000;
    return Math.round(n);
  }, [radiusMetersInput]);

  const liveValidation = useMemo(() => {
    if (vertices.length === 0) {
      return { state: 'empty' as const, message: 'No boundary points placed yet.' };
    }
    if (vertices.length < 3) {
      const remaining = 3 - vertices.length;
      return {
        state: 'incomplete' as const,
        message: `${vertices.length} point${vertices.length === 1 ? '' : 's'} placed. Add at least ${remaining} more point${remaining === 1 ? '' : 's'} to form a closed polygon.`,
      };
    }
    const candidate = latLngVerticesToGeoJsonPolygon(vertices);
    const check = validateGeoJsonPolygon(candidate);
    if (!check.ok) {
      return {
        state: 'invalid' as const,
        message: check.error || 'Boundary polygon is invalid.',
      };
    }
    return {
      state: 'valid' as const,
      message: `${vertices.length} vertices · Valid closed GeoJSON Polygon ready to save.`,
    };
  }, [vertices]);

  function handleAddVertex(point: [number, number]) {
    if (!editable || !onChange) return;
    if (vertices.length >= MAX_POLYGON_VERTICES) return;
    onChange([...vertices, point]);
  }

  function handleMoveVertex(index: number, nextPoint: [number, number]) {
    if (!editable || !onChange) return;
    const next = vertices.map((v, i) => (i === index ? nextPoint : v));
    onChange(next);
  }

  function handleUndo() {
    if (!editable || !onChange || vertices.length === 0) return;
    onChange(vertices.slice(0, -1));
    setSelectedVertexIndex(null);
  }

  function handleRemoveSelectedVertex() {
    if (
      !editable ||
      !onChange ||
      selectedVertexIndex === null ||
      selectedVertexIndex < 0 ||
      selectedVertexIndex >= vertices.length
    ) {
      return;
    }
    onChange(vertices.filter((_, i) => i !== selectedVertexIndex));
    setSelectedVertexIndex(null);
  }

  function handleClearAll() {
    if (!editable || !onChange) return;
    onChange([]);
    setSelectedVertexIndex(null);
    setDrawingEnabled(true);
  }

  function handleGeneratePolygonFromRadius() {
    if (!editable || !onChange) return;
    setRadiusError(null);
    if (!radiusCenter) {
      setRadiusError(
        'Click or tap on the map first to place the centre point for the service area.'
      );
      return;
    }
    const generated = createCirclePolygonFromCenterAndRadius({
      centerLat: radiusCenter[0],
      centerLng: radiusCenter[1],
      radiusMeters: parsedRadiusMeters,
    });
    if (!generated.ok || !generated.polygon) {
      setRadiusError(
        generated.error || 'Unable to generate a valid boundary polygon.'
      );
      return;
    }
    const nextVertices = geoJsonPolygonToLatLngVertices(generated.polygon);
    onChange(nextVertices);
    setEditorMode('polygon');
    setDrawingEnabled(false);
    setSelectedVertexIndex(null);
    setInternalFitSignal((n) => n + 1);
  }

  return (
    <div className="space-y-3">
      {editable && (
        <div className="space-y-2.5">
          {/* Primary mode toggle: Polygon Draw vs Centre & Radius */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-hairline bg-canvas p-0.5">
              <button
                type="button"
                onClick={() => {
                  setEditorMode('polygon');
                  setRadiusError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  editorMode === 'polygon'
                    ? 'bg-brand-navy text-white'
                    : 'text-ink-muted hover:text-ink-primary'
                }`}
              >
                <PenTool className="h-3.5 w-3.5" aria-hidden="true" />
                Polygon Draw
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorMode('radius');
                  setRadiusError(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                  editorMode === 'radius'
                    ? 'bg-brand-navy text-white'
                    : 'text-ink-muted hover:text-ink-primary'
                }`}
              >
                <CircleDot className="h-3.5 w-3.5" aria-hidden="true" />
                Centre &amp; Radius
              </button>
            </div>

            {editorMode === 'polygon' && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant={drawingEnabled ? 'accent' : 'secondary'}
                  onClick={() => setDrawingEnabled((prev) => !prev)}
                >
                  {drawingEnabled ? (
                    <>
                      <PenTool className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Drawing points (On)</span>
                    </>
                  ) : (
                    <>
                      <MousePointerClick className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Refine / Pan mode</span>
                    </>
                  )}
                </Button>

                {drawingEnabled && vertices.length >= 3 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setDrawingEnabled(false)}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Finish drawing</span>
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={handleUndo}
                  disabled={vertices.length === 0}
                >
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Undo</span>
                </Button>

                {selectedVertexIndex !== null && (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    onClick={handleRemoveSelectedVertex}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Remove point #{selectedVertexIndex + 1}</span>
                  </Button>
                )}

                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={handleClearAll}
                  disabled={vertices.length === 0}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear</span>
                </Button>
              </>
            )}

            <div className="ml-auto flex items-center gap-2">
              {(vertices.length >= 2 || wardOverlays.some((w) => w.selected)) && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setInternalFitSignal((n) => n + 1)}
                >
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Fit view</span>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setCenterSignal((n) => n + 1)}
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Center Tanke</span>
              </Button>
            </div>
          </div>

          {/* Option C Centre & Radius controls */}
          {editorMode === 'radius' && (
            <div className="rounded-xl border border-hairline bg-canvas/80 p-3 space-y-2.5">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label
                    htmlFor="zone-radius-meters"
                    className="block text-[11px] font-semibold uppercase tracking-wide text-ink-muted"
                  >
                    Radius (metres)
                  </label>
                  <input
                    id="zone-radius-meters"
                    type="number"
                    min={MIN_CIRCLE_RADIUS_METERS}
                    max={MAX_CIRCLE_RADIUS_METERS}
                    step={50}
                    value={radiusMetersInput}
                    onChange={(e) => {
                      setRadiusMetersInput(e.target.value);
                      setRadiusError(null);
                    }}
                    className="mt-1 w-32 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-sm font-mono text-ink-primary"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {RADIUS_PRESETS_METERS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRadiusMetersInput(String(preset));
                        setRadiusError(null);
                      }}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                        parsedRadiusMeters === preset
                          ? 'border-brand-navy bg-brand-navy text-white'
                          : 'border-hairline bg-surface text-ink-secondary hover:bg-canvas'
                      }`}
                    >
                      {preset >= 1000 ? `${preset / 1000} km` : `${preset} m`}
                    </button>
                  ))}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="accent"
                  onClick={handleGeneratePolygonFromRadius}
                  disabled={!radiusCenter}
                  className="ml-auto"
                >
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Generate editable polygon</span>
                </Button>
              </div>

              <p className="text-xs text-ink-muted">
                {radiusCenter ? (
                  <>
                    Centre placed at{' '}
                    <span className="font-mono text-ink-primary">
                      {radiusCenter[0]}, {radiusCenter[1]}
                    </span>
                    . Drag the centre marker or click elsewhere on the map to move it, then
                    convert to an editable polygon so you can refine edges before saving.
                  </>
                ) : (
                  'Click or tap anywhere on the map to place the centre point of your service zone.'
                )}
              </p>

              {radiusError && (
                <NoticeBanner tone="danger" title="Centre & radius error">
                  {radiusError}
                </NoticeBanner>
              )}
            </div>
          )}
        </div>
      )}

      <div className="relative">
        {mounted ? (
          <ZoneBoundaryEditorCanvas
            vertices={vertices}
            editable={editable}
            drawingEnabled={editable && editorMode === 'polygon' && drawingEnabled}
            radiusMode={editable && editorMode === 'radius'}
            radiusCenter={radiusCenter}
            radiusMeters={parsedRadiusMeters}
            isActiveZone={isActiveZone}
            hasGeometryError={liveValidation.state === 'invalid'}
            selectedVertexIndex={selectedVertexIndex}
            referenceZones={referenceZones}
            wardOverlays={wardOverlays}
            heightClass={heightClass}
            fitSignal={fitSignal + internalFitSignal}
            centerOnTankeSignal={centerSignal}
            focusBounds={focusBounds}
            focusSignal={focusSignal}
            onAddVertex={handleAddVertex}
            onMoveVertex={handleMoveVertex}
            onSelectVertex={setSelectedVertexIndex}
            onCompletePolygon={() => setDrawingEnabled(false)}
            onPickRadiusCenter={(pt) => {
              setRadiusCenter(pt);
              setRadiusError(null);
            }}
            onSelectWard={onSelectWard}
          />
        ) : (
          <div
            className={`flex w-full items-center justify-center rounded-xl border border-hairline bg-canvas text-sm text-ink-muted ${heightClass}`}
          >
            Loading OpenStreetMap boundary editor...
          </div>
        )}
      </div>

      {/* Legend + Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-hairline bg-canvas/60 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3 text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full bg-blue-600"
              aria-hidden="true"
            />
            Reference ward (dotted)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full bg-status-success"
              aria-hidden="true"
            />
            Active service zone (solid)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2.5 w-2.5 rounded-full bg-brand-amber"
              aria-hidden="true"
            />
            Draft service zone (dashed)
          </span>
        </div>
        <span
          className={`font-medium ${
            liveValidation.state === 'valid'
              ? 'text-status-success'
              : liveValidation.state === 'invalid'
                ? 'text-status-danger'
                : 'text-ink-muted'
          }`}
        >
          {liveValidation.message}
        </span>
      </div>

      {editable && liveValidation.state === 'invalid' && (
        <NoticeBanner tone="danger" title="Boundary geometry needs adjustment">
          {liveValidation.message}
        </NoticeBanner>
      )}

      {editable && (
        <p className="text-xs leading-relaxed text-ink-muted">
          Administrative ward outlines are reference context only and never activate rides.
          Default Tanke Urban Core viewport:{' '}
          <span className="font-mono">
            {INITIAL_PILOT_ZONE_PRESET.viewportCenter[0]},{' '}
            {INITIAL_PILOT_ZONE_PRESET.viewportCenter[1]}
          </span>
          . Save boundaries as standard GeoJSON Polygons (
          <span className="font-mono">[longitude, latitude]</span>).
        </p>
      )}
    </div>
  );
}
