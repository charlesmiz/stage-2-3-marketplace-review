'use client';

import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { BRAND_CONFIG } from '@/config/brand';

export interface PilotMapCanvasProps {
  heightClass?: string;
  interactivePickup?: boolean;
  pinPosition?: [number, number] | null;
  onPinChange?: (coords: [number, number]) => void;
  pinLabel?: string;
}

function createPickupPinIcon(label: string): L.DivIcon {
  return L.divIcon({
    className: 'zogbem-pickup-pin-wrapper',
    html: `
      <div style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-100%);pointer-events:auto;">
        <div style="background:#0F2A43;color:#FFFFFF;font-size:11px;font-weight:600;padding:4px 10px;border-radius:8px;white-space:nowrap;box-shadow:0 4px 12px rgba(15,42,67,0.28);margin-bottom:6px;border:1px solid rgba(255,255,255,0.14);">
          ${label}
        </div>
        <div style="width:20px;height:20px;border-radius:9999px;background:#F5A524;border:3px solid #0F2A43;box-shadow:0 2px 8px rgba(15,42,67,0.35);"></div>
        <div style="width:2px;height:10px;background:#0F2A43;"></div>
      </div>
    `,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  });
}

export function PilotMapCanvas({
  heightClass = 'h-72 sm:h-80',
  interactivePickup = false,
  pinPosition = null,
  onPinChange,
  pinLabel = 'Pickup point',
}: PilotMapCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const onPinChangeRef = useRef(onPinChange);
  onPinChangeRef.current = onPinChange;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) {
      return;
    }

    const initialCenter =
      pinPosition ?? BRAND_CONFIG.pilotArea.defaultMapViewport.center;

    const map = L.map(containerRef.current, {
      center: initialCenter,
      zoom: BRAND_CONFIG.pilotArea.defaultMapViewport.zoom,
      zoomControl: true,
      scrollWheelZoom: false,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    mapRef.current = map;

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            map.invalidateSize({ animate: false });
          })
        : null;
    resizeObserver?.observe(containerRef.current);

    return () => {
      resizeObserver?.disconnect();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const handleMapClick = (event: L.LeafletMouseEvent) => {
      if (!interactivePickup) return;
      const next: [number, number] = [
        Number(event.latlng.lat.toFixed(5)),
        Number(event.latlng.lng.toFixed(5)),
      ];
      onPinChangeRef.current?.(next);
    };

    map.on('click', handleMapClick);
    return () => {
      map.off('click', handleMapClick);
    };
  }, [interactivePickup]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (!pinPosition) {
      if (markerRef.current) {
        markerRef.current.remove();
        markerRef.current = null;
      }
      return;
    }

    const icon = createPickupPinIcon(pinLabel);

    if (!markerRef.current) {
      const marker = L.marker(pinPosition, {
        draggable: interactivePickup,
        icon,
      }).addTo(map);

      marker.on('dragend', () => {
        const pos = marker.getLatLng();
        onPinChangeRef.current?.([
          Number(pos.lat.toFixed(5)),
          Number(pos.lng.toFixed(5)),
        ]);
      });

      markerRef.current = marker;
    } else {
      markerRef.current.setLatLng(pinPosition);
      markerRef.current.setIcon(icon);
      if (markerRef.current.dragging) {
        if (interactivePickup) {
          markerRef.current.dragging.enable();
        } else {
          markerRef.current.dragging.disable();
        }
      }
    }

    map.panTo(pinPosition, { animate: true });
  }, [pinPosition, interactivePickup, pinLabel]);

  return (
    <div
      ref={containerRef}
      aria-label={`${BRAND_CONFIG.pilotArea.city} pilot area Leaflet map`}
      className={`w-full overflow-hidden rounded-xl border border-hairline bg-canvas ${heightClass}`}
    />
  );
}
