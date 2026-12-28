/**
 * Canonical Rider Availability API response contract shared by:
 *   - GET /api/rider/availability
 *   - POST /api/rider/availability
 *   - POST /api/rider/location
 *   - src/components/shells/RiderShell.tsx
 *
 * Ensures the UI never desynchronizes from server-enforced availability,
 * Free-window expiry, GPS staleness, or out-of-coverage auto-Offline transitions.
 */
import type { RiderAvailabilityStatus } from '@/types/database';

export interface RiderAvailabilitySnapshot {
  availabilityStatus: RiderAvailabilityStatus;
  isOnline: boolean;
  freeExpiresAt: string | null;
  locationUpdatedAt: string | null;
  locationZoneId: string | null;
  zoneName: string | null;
  inServiceArea: boolean;
  locationStale: boolean;
  requiresFreshLocationForFree: boolean;
  expiredReason: string | null;
  autoMarkedUnavailable: boolean;
  freeDurationMinutes: number;
  locationStaleMinutes: number;
}

export interface RiderAvailabilityApiResponse {
  availability: RiderAvailabilitySnapshot;
  // Top-level compatibility aliases mirroring `availability`
  availabilityStatus: RiderAvailabilityStatus;
  isOnline: boolean;
  freeExpiresAt: string | null;
  locationUpdatedAt: string | null;
  locationZoneId: string | null;
  zoneName: string | null;
  inServiceArea: boolean;
  locationStale: boolean;
  requiresFreshLocationForFree: boolean;
  expiredReason: string | null;
  autoMarkedUnavailable: boolean;
  freeDurationMinutes: number;
  locationStaleMinutes: number;
  error?: string;
}

export function buildRiderAvailabilityResponse(
  snapshot: RiderAvailabilitySnapshot
): RiderAvailabilityApiResponse {
  return {
    availability: snapshot,
    availabilityStatus: snapshot.availabilityStatus,
    isOnline: snapshot.isOnline,
    freeExpiresAt: snapshot.freeExpiresAt,
    locationUpdatedAt: snapshot.locationUpdatedAt,
    locationZoneId: snapshot.locationZoneId,
    zoneName: snapshot.zoneName,
    inServiceArea: snapshot.inServiceArea,
    locationStale: snapshot.locationStale,
    requiresFreshLocationForFree: snapshot.requiresFreshLocationForFree,
    expiredReason: snapshot.expiredReason,
    autoMarkedUnavailable: snapshot.autoMarkedUnavailable,
    freeDurationMinutes: snapshot.freeDurationMinutes,
    locationStaleMinutes: snapshot.locationStaleMinutes,
  };
}

function isValidAvailabilityStatus(
  value: unknown
): value is RiderAvailabilityStatus {
  return value === 'offline' || value === 'free' || value === 'busy';
}

/**
 * Safely parses a RiderAvailabilitySnapshot from any of the rider availability
 * or location endpoints. Returns null if the payload is malformed.
 */
export function parseRiderAvailabilityFromPayload(
  payload: unknown
): RiderAvailabilitySnapshot | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const source =
    record.availability &&
    typeof record.availability === 'object' &&
    !Array.isArray(record.availability)
      ? (record.availability as Record<string, unknown>)
      : record;

  if (!isValidAvailabilityStatus(source.availabilityStatus)) {
    return null;
  }

  return {
    availabilityStatus: source.availabilityStatus,
    isOnline:
      typeof source.isOnline === 'boolean'
        ? source.isOnline
        : source.availabilityStatus === 'free',
    freeExpiresAt:
      typeof source.freeExpiresAt === 'string' ? source.freeExpiresAt : null,
    locationUpdatedAt:
      typeof source.locationUpdatedAt === 'string'
        ? source.locationUpdatedAt
        : null,
    locationZoneId:
      typeof source.locationZoneId === 'string' ? source.locationZoneId : null,
    zoneName: typeof source.zoneName === 'string' ? source.zoneName : null,
    inServiceArea: Boolean(source.inServiceArea),
    locationStale: Boolean(source.locationStale),
    requiresFreshLocationForFree: Boolean(source.requiresFreshLocationForFree),
    expiredReason:
      typeof source.expiredReason === 'string' ? source.expiredReason : null,
    autoMarkedUnavailable: Boolean(source.autoMarkedUnavailable),
    freeDurationMinutes:
      typeof source.freeDurationMinutes === 'number' &&
      Number.isFinite(source.freeDurationMinutes)
        ? source.freeDurationMinutes
        : 30,
    locationStaleMinutes:
      typeof source.locationStaleMinutes === 'number' &&
      Number.isFinite(source.locationStaleMinutes)
        ? source.locationStaleMinutes
        : 10,
  };
}
