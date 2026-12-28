'use client';

import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import { Crosshair } from 'lucide-react';
import type { PilotMapCanvasProps } from '@/components/map/PilotMapCanvas';

const PilotMapCanvas = dynamic(
  () => import('@/components/map/PilotMapCanvas').then((mod) => mod.PilotMapCanvas),
  { ssr: false }
);

interface PilotMapShellProps extends PilotMapCanvasProps {
  caption?: string;
  showLocateControl?: boolean;
  onLocateError?: (message: string) => void;
}

export function PilotMapShell({
  heightClass = 'h-72 sm:h-80',
  caption,
  interactivePickup = false,
  pinPosition = null,
  onPinChange,
  pinLabel = 'Pickup point',
  showLocateControl = false,
  onLocateError,
}: PilotMapShellProps) {
  const [mounted, setMounted] = useState(false);
  const [locating, setLocating] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  function handleLocateMe() {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) {
      onLocateError?.(
        'Browser GPS is unavailable on this device. Drag the pin or enter a manual pickup note.'
      );
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLocating(false);
        const coords: [number, number] = [
          Number(position.coords.latitude.toFixed(5)),
          Number(position.coords.longitude.toFixed(5)),
        ];
        onPinChange?.(coords);
      },
      () => {
        setLocating(false);
        onLocateError?.(
          'Location permission was not granted. Tap the map to place a pickup pin or enter a pickup description.'
        );
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        {mounted ? (
          <PilotMapCanvas
            heightClass={heightClass}
            interactivePickup={interactivePickup}
            pinPosition={pinPosition}
            onPinChange={onPinChange}
            pinLabel={pinLabel}
          />
        ) : (
          <div
            className={`flex w-full items-center justify-center rounded-xl border border-hairline bg-canvas text-sm text-ink-muted ${heightClass}`}
          >
            Loading Ilorin map viewport...
          </div>
        )}

        {mounted && showLocateControl && interactivePickup && (
          <button
            type="button"
            onClick={handleLocateMe}
            disabled={locating}
            aria-label="Use current GPS location"
            className="absolute right-3 bottom-3 z-[400] inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-hairline bg-surface/95 px-3 text-xs font-semibold text-brand-navy shadow-md backdrop-blur-sm transition-colors hover:bg-canvas focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber disabled:opacity-60"
          >
            <Crosshair className="h-4 w-4 text-brand-amber" aria-hidden="true" />
            <span>{locating ? 'Locating...' : 'Use GPS'}</span>
          </button>
        )}
      </div>

      {caption && <p className="text-xs leading-relaxed text-ink-muted">{caption}</p>}
    </div>
  );
}
