'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import {
  INITIAL_PILOT_ZONE_PRESET,
  MAX_POLYGON_VERTICES,
} from '@/lib/admin/zones';

export interface ReferenceZoneOverlay {
  id: string;
  vertices: Array<[number, number]>;
  isActive: boolean;
}

export interface ReferenceWardOverlay {
  id: string;
  name: string;
  code: string;
  polygons: Array<Array<[number, number]>>;
  selected: boolean;
}

export interface ZoneBoundaryEditorCanvasProps {
  vertices: Array<[number, number]>;
  editable?: boolean;
  drawingEnabled?: boolean;
  radiusMode?: boolean;
  radiusCenter?: [number, number] | null;
  radiusMeters?: number;
  isActiveZone?: boolean;
  hasGeometryError?: boolean;
  selectedVertexIndex?: number | null;
  referenceZones?: ReferenceZoneOverlay[];
  wardOverlays?: ReferenceWardOverlay[];
  heightClass?: string;
  fitSignal?: number;
  centerOnTankeSignal?: number;
  focusBounds?: [[number, number], [number, number]] | null;
  focusSignal?: number;
  onAddVertex?: (latLng: [number, number]) => void;
  onMoveVertex?: (index: number, latLng: [number, number]) => void;
  onSelectVertex?: (index: number | null) => void;
  onCompletePolygon?: () => void;
  onPickRadiusCenter?: (latLng: [number, number]) => void;
  onSelectWard?: (wardId: string) => void;
}

function createVertexHandleIcon(
  displayNumber: number,
  options: {
    selected: boolean;
    isFirst: boolean;
    isActiveZone: boolean;
    hasGeometryError: boolean;
  }
): L.DivIcon {
  const safeNum = Math.max(1, Math.floor(displayNumber));
  const bg = options.hasGeometryError
    ? '#C93C3C'
    : options.selected
      ? '#F5A524'
      : options.isActiveZone
        ? '#1E9E5A'
        : '#0F2A43';
  const ring = options.selected
    ? '0 0 0 4px rgba(245,165,36,0.35)'
    : options.isFirst
      ? '0 0 0 3px rgba(245,165,36,0.45)'
      : '0 2px 6px rgba(15,42,67,0.35)';

  return L.divIcon({
    className: 'zogbem-zone-vertex-handle',
    html: `<div style="width:26px;height:26px;margin:-13px 0 0 -13px;border-radius:9999px;background:${bg};color:#FFFFFF;border:2px solid #FFFFFF;display:flex;align-items:center;justify-content:center;font-size:11px;font-weight:700;box-shadow:${ring};cursor:grab;user-select:none;">${safeNum}</div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

function createRadiusCenterIcon(): L.DivIcon {
  return L.divIcon({
    className: 'zogbem-radius-center-handle',
    html: `<div style="width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:9999px;background:#0F2A43;border:3px solid #F5A524;box-shadow:0 2px 8px rgba(15,42,67,0.4);"></div>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export function ZoneBoundaryEditorCanvas({
  vertices,
  editable = true,
  drawingEnabled = true,
  radiusMode = false,
  radiusCenter = null,
  radiusMeters = 1000,
  isActiveZone = false,
  hasGeometryError = false,
  selectedVertexIndex = null,
  referenceZones = [],
  wardOverlays = [],
  heightClass = 'h-80 sm:h-96',
  fitSignal = 0,
  centerOnTankeSignal = 0,
  focusBounds = null,
  focusSignal = 0,
  onAddVertex,
  onMoveVertex,
  onSelectVertex,
  onCompletePolygon,
  onPickRadiusCenter,
  onSelectWard,
}: ZoneBoundaryEditorCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const wardLayerRef = useRef<L.LayerGroup | null>(null);
  const referenceLayerRef = useRef<L.LayerGroup | null>(null);
  const radiusLayerRef = useRef<L.LayerGroup | null>(null);
  const shapeLayerRef = useRef<L.LayerGroup | null>(null);
  const vertexLayerRef = useRef<L.LayerGroup | null>(null);

  const callbacksRef = useRef({
    onAddVertex,
    onMoveVertex,
    onSelectVertex,
    onCompletePolygon,
    onPickRadiusCenter,
    onSelectWard,
  });
  callbacksRef.current = {
    onAddVertex,
    onMoveVertex,
    onSelectVertex,
    onCompletePolygon,
    onPickRadiusCenter,
    onSelectWard,
  };

  const stateRef = useRef({
    editable,
    drawingEnabled,
    radiusMode,
    vertexCount: vertices.length,
  });
  stateRef.current = {
    editable,
    drawingEnabled,
    radiusMode,
    vertexCount: vertices.length,
  };

  // Initialize Leaflet map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const map = L.map(containerRef.current, {
      center: [
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[0],
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[1],
      ],
      zoom: INITIAL_PILOT_ZONE_PRESET.viewportZoom,
      zoomControl: true,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    wardLayerRef.current = L.layerGroup().addTo(map);
    referenceLayerRef.current = L.layerGroup().addTo(map);
    radiusLayerRef.current = L.layerGroup().addTo(map);
    shapeLayerRef.current = L.layerGroup().addTo(map);
    vertexLayerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    const handleMapClick = (event: L.LeafletMouseEvent) => {
      if (!stateRef.current.editable) {
        return;
      }
      const nextPoint: [number, number] = [
        Number(event.latlng.lat.toFixed(6)),
        Number(event.latlng.lng.toFixed(6)),
      ];
      if (stateRef.current.radiusMode) {
        callbacksRef.current.onPickRadiusCenter?.(nextPoint);
        return;
      }
      if (!stateRef.current.drawingEnabled) {
        callbacksRef.current.onSelectVertex?.(null);
        return;
      }
      if (stateRef.current.vertexCount >= MAX_POLYGON_VERTICES) {
        return;
      }
      callbacksRef.current.onAddVertex?.(nextPoint);
    };

    map.on('click', handleMapClick);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      map.off('click', handleMapClick);
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      wardLayerRef.current = null;
      referenceLayerRef.current = null;
      radiusLayerRef.current = null;
      shapeLayerRef.current = null;
      vertexLayerRef.current = null;
    };
  }, []);

  // Update cursor hint when drawing or radius pick mode toggles
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (editable && (drawingEnabled || radiusMode)) {
      el.style.cursor = 'crosshair';
    } else {
      el.style.cursor = '';
    }
  }, [editable, drawingEnabled, radiusMode]);

  // Render administrative reference ward overlays (strictly distinct from operational zones)
  useEffect(() => {
    const layer = wardLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    const wardsInteractive = Boolean(onSelectWard) && (!editable || (!drawingEnabled && !radiusMode));

    for (const ward of wardOverlays) {
      for (const ring of ward.polygons) {
        if (ring.length < 3) continue;
        const poly = L.polygon(ring, {
          color: ward.selected ? '#1D4ED8' : '#475569',
          weight: ward.selected ? 2.5 : 1.5,
          dashArray: ward.selected ? '5 4' : '3 5',
          fillColor: ward.selected ? '#3B82F6' : '#64748B',
          fillOpacity: ward.selected ? 0.14 : 0.04,
          interactive: wardsInteractive,
        }).addTo(layer);

        if (wardsInteractive) {
          poly.bindTooltip(`${ward.name} (${ward.code})`, {
            sticky: true,
            direction: 'top',
          });
          poly.on('click', (event) => {
            L.DomEvent.stopPropagation(event);
            callbacksRef.current.onSelectWard?.(ward.id);
          });
        }
      }
    }
  }, [wardOverlays, editable, drawingEnabled, radiusMode, onSelectWard]);

  // Render background ZOGBEM operational service zones (solid green active / dashed slate draft)
  useEffect(() => {
    const layer = referenceLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const refZone of referenceZones) {
      if (refZone.vertices.length < 3) continue;
      L.polygon(refZone.vertices, {
        color: refZone.isActive ? '#1E9E5A' : '#B26A00',
        weight: refZone.isActive ? 2.5 : 2,
        dashArray: refZone.isActive ? undefined : '7 5',
        fillColor: refZone.isActive ? '#1E9E5A' : '#F5A524',
        fillOpacity: refZone.isActive ? 0.18 : 0.1,
        interactive: false,
      }).addTo(layer);
    }
  }, [referenceZones]);

  // Render Centre & Radius preview circle when in Option C radius mode
  useEffect(() => {
    const layer = radiusLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    if (!editable || !radiusMode || !radiusCenter) {
      return;
    }

    L.circle(radiusCenter, {
      radius: Math.max(100, Math.min(25000, radiusMeters)),
      color: '#B26A00',
      weight: 2.5,
      dashArray: '6 5',
      fillColor: '#F5A524',
      fillOpacity: 0.15,
      interactive: false,
    }).addTo(layer);

    const centerMarker = L.marker(radiusCenter, {
      draggable: true,
      icon: createRadiusCenterIcon(),
    }).addTo(layer);

    centerMarker.on('dragend', () => {
      const next = centerMarker.getLatLng();
      callbacksRef.current.onPickRadiusCenter?.([
        Number(next.lat.toFixed(6)),
        Number(next.lng.toFixed(6)),
      ]);
    });
  }, [editable, radiusMode, radiusCenter, radiusMeters]);

  // Render active/draft editable polygon, connecting edges, and draggable vertex markers
  useEffect(() => {
    const shapeLayer = shapeLayerRef.current;
    const vertexLayer = vertexLayerRef.current;
    if (!shapeLayer || !vertexLayer) return;

    shapeLayer.clearLayers();
    vertexLayer.clearLayers();

    const strokeColor = hasGeometryError
      ? '#C93C3C'
      : isActiveZone
        ? '#1E9E5A'
        : '#B26A00';
    const fillColor = hasGeometryError
      ? '#C93C3C'
      : isActiveZone
        ? '#1E9E5A'
        : '#F5A524';
    const dashArray = hasGeometryError
      ? '6 6'
      : isActiveZone
        ? undefined
        : '8 6';

    if (vertices.length === 2) {
      L.polyline(vertices, {
        color: strokeColor,
        weight: 3,
        dashArray,
        interactive: false,
      }).addTo(shapeLayer);
    } else if (vertices.length >= 3) {
      L.polygon(vertices, {
        color: strokeColor,
        weight: 3,
        dashArray,
        fillColor,
        fillOpacity: isActiveZone ? 0.24 : 0.18,
        interactive: false,
      }).addTo(shapeLayer);
    }

    if (editable && !radiusMode) {
      vertices.forEach((point, index) => {
        const marker = L.marker(point, {
          draggable: true,
          icon: createVertexHandleIcon(index + 1, {
            selected: selectedVertexIndex === index,
            isFirst: index === 0,
            isActiveZone,
            hasGeometryError,
          }),
          keyboard: true,
        }).addTo(vertexLayer);

        marker.on('click', (event) => {
          L.DomEvent.stopPropagation(event);
          if (
            index === 0 &&
            drawingEnabled &&
            vertices.length >= 3 &&
            selectedVertexIndex !== 0
          ) {
            callbacksRef.current.onCompletePolygon?.();
            return;
          }
          callbacksRef.current.onSelectVertex?.(
            selectedVertexIndex === index ? null : index
          );
        });

        marker.on('dragend', () => {
          const nextPos = marker.getLatLng();
          callbacksRef.current.onMoveVertex?.(index, [
            Number(nextPos.lat.toFixed(6)),
            Number(nextPos.lng.toFixed(6)),
          ]);
        });
      });
    }
  }, [
    vertices,
    editable,
    drawingEnabled,
    radiusMode,
    isActiveZone,
    hasGeometryError,
    selectedVertexIndex,
  ]);

  // Fit map bounds to polygon / reference zones / ward overlays when requested
  useEffect(() => {
    const map = mapRef.current;
    if (!map || fitSignal === 0) return;

    const selectedWardPoints = wardOverlays
      .filter((w) => w.selected)
      .flatMap((w) => w.polygons.flat());

    const allPoints: Array<[number, number]> =
      vertices.length >= 2
        ? vertices
        : selectedWardPoints.length >= 2
          ? selectedWardPoints
          : referenceZones.flatMap((z) => z.vertices);

    if (allPoints.length >= 2) {
      const bounds = L.latLngBounds(allPoints);
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
        return;
      }
    }

    map.setView(
      [
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[0],
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[1],
      ],
      INITIAL_PILOT_ZONE_PRESET.viewportZoom
    );
  }, [fitSignal, vertices, referenceZones, wardOverlays]);

  // Fit map to explicit bounding box (e.g. when selecting a ward or LGA in the catalogue)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || focusSignal === 0 || !focusBounds) return;
    const bounds = L.latLngBounds(focusBounds[0], focusBounds[1]);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [32, 32], maxZoom: 15, animate: true });
    }
  }, [focusSignal, focusBounds]);

  // Recenter explicitly on Tanke Urban Core viewport
  useEffect(() => {
    const map = mapRef.current;
    if (!map || centerOnTankeSignal === 0) return;
    map.setView(
      [
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[0],
        INITIAL_PILOT_ZONE_PRESET.viewportCenter[1],
      ],
      INITIAL_PILOT_ZONE_PRESET.viewportZoom,
      { animate: true }
    );
  }, [centerOnTankeSignal]);

  return (
    <div
      ref={containerRef}
      aria-label="Interactive service zone boundary polygon map"
      className={`w-full overflow-hidden rounded-xl border border-hairline bg-canvas ${heightClass}`}
    />
  );
}
