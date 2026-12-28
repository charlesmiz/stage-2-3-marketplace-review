import type { RideRequestStatus, RiderApprovalStatus } from '@/types/database';
import type { GeoJsonPolygon, ZoneWardAssociation } from '@/lib/admin/zones';
import type { AdminGeographyCatalogueResponse } from '@/lib/admin/geography';
import type {
  AdminRiderApplicationDetail,
  AdminRiderApplicationItem,
  AdminRiderApplicationSummaryCounts,
  AdminRiderApplicationsListResponse,
  AdminRiderDirectoryListResponse,
  AdminRiderDirectorySummaryCounts,
  AdminRiderHistoryEntry,
  RiderReviewAction,
} from '@/lib/admin/rider-review-types';

export type AdminGeographyCatalogueState = AdminGeographyCatalogueResponse;

export type {
  AdminRiderApplicationDetail,
  AdminRiderApplicationItem,
  AdminRiderApplicationSummaryCounts,
  AdminRiderApplicationsListResponse,
  AdminRiderDirectoryListResponse,
  AdminRiderDirectorySummaryCounts,
  AdminRiderHistoryEntry,
  RiderReviewAction,
};

export type AdminSectionId =
  | 'overview'
  | 'riders'
  | 'applications'
  | 'landmarks'
  | 'zones'
  | 'route-fares'
  | 'zone-fares'
  | 'rides'
  | 'audit'
  | 'settings';

export type AdminRiderRow = AdminRiderApplicationItem;
export type AdminApplicationRow = AdminRiderApplicationItem;

export interface AdminLandmarkRow {
  id: string;
  zoneId?: string;
  slug?: string;
  name: string;
  zoneName: string;
  landmarkType: string;
  addressNote?: string | null;
  latitude: number;
  longitude: number;
  isVerified: boolean;
  isActive: boolean;
  verifiedAt?: string | null;
}

export interface AdminZoneRow {
  id: string;
  code: string;
  pilotAreaCode: string;
  name: string;
  description: string | null;
  boundaryGeojson: GeoJsonPolygon | null;
  hasValidBoundary: boolean;
  vertexCount: number;
  linkedLandmarksCount: number;
  wardLinks: ZoneWardAssociation[];
  isActive: boolean;
  createdByAdminId: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminFareRow {
  id: string;
  originId: string;
  destinationId: string;
  originLabel: string;
  destinationLabel: string;
  minFareNgn: number;
  recommendedFareNgn: number;
  maxFareNgn: number;
  isActive: boolean;
  updatedAt: string;
}

export interface AdminRouteFareRow {
  id: string;
  originId?: string;
  destinationId?: string;
  originLandmarkName: string;
  destinationLandmarkName: string;
  minFareNgn: number;
  recommendedFareNgn: number;
  maxFareNgn: number;
  isActive: boolean;
  updatedAt?: string;
}

export interface AdminZoneFareRow {
  id: string;
  originId?: string;
  destinationId?: string;
  originZoneName: string;
  destinationZoneName: string;
  minFareNgn: number;
  recommendedFareNgn: number;
  maxFareNgn: number;
  isActive: boolean;
  updatedAt?: string;
}

export interface AdminRideRow {
  id: string;
  referenceCode?: string;
  status: RideRequestStatus;
  pickupLabel: string;
  pickupAreaLabel?: string;
  destinationLabel: string;
  customerMaskedContact?: string;
  matchedRiderName: string | null;
  riderName?: string | null;
  proposedFareNgn: number;
  agreedFareNgn: number | null;
  searchRadiusMeters?: number;
  matchingStage?: number;
  notifiedCount?: number;
  offersCount?: number;
  createdAt: string;
  expiresAt?: string;
  arrivedAt?: string | null;
  tripStartedAt?: string | null;
  completedAt?: string | null;
  cancellationReason?: string | null;
}

export interface AdminProblemReportRow {
  id: string;
  rideRequestId: string;
  reporterRole: 'customer' | 'rider';
  category: string;
  description: string;
  status: 'open' | 'reviewing' | 'resolved';
  adminNotes: string | null;
  createdAt: string;
}

export interface AdminMonitoringBundle {
  rides: AdminRideRow[];
  problemReports: AdminProblemReportRow[];
  riderSupply: {
    approvedTotal: number;
    freeEligible: number;
    busy: number;
    offline: number;
    staleLocation: number;
  };
  metrics: {
    totalRequests: number;
    activeRequests: number;
    matchedCount: number;
    completedCount: number;
    cancelledCount: number;
    expiredCount: number;
    openReportsCount: number;
    avgSecondsToAgreement: number | null;
    agreementSampleSize: number;
  };
}

export interface AdminAuditRow {
  id: string;
  action: string;
  targetTable: string;
  targetId: string | null;
  adminLabel: string;
  reason: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  createdAt: string;
}

export function formatAdminNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG')}`;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const WAT_OFFSET_MS = 60 * 60 * 1000; // Africa/Lagos (UTC+1, no DST)

/**
 * Deterministic SSR-safe date formatter (Africa/Lagos, WAT) that avoids
 * server/browser timezone and ICU locale hydration mismatches.
 */
export function formatAdminDate(
  iso: string | null | undefined,
  fallback = '—'
): string {
  if (!iso) return fallback;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const wat = new Date(parsed.getTime() + WAT_OFFSET_MS);
  const day = String(wat.getUTCDate()).padStart(2, '0');
  const month = SHORT_MONTHS[wat.getUTCMonth()];
  const year = wat.getUTCFullYear();
  return `${day} ${month} ${year}`;
}

/**
 * Deterministic SSR-safe date+time formatter (Africa/Lagos, WAT) that avoids
 * server/browser timezone and ICU locale hydration mismatches.
 */
export function formatAdminDateTime(
  iso: string | null | undefined,
  fallback = '—',
  includeYear = true
): string {
  if (!iso) return fallback;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  const wat = new Date(parsed.getTime() + WAT_OFFSET_MS);
  const day = String(wat.getUTCDate()).padStart(2, '0');
  const month = SHORT_MONTHS[wat.getUTCMonth()];
  const year = wat.getUTCFullYear();
  const hours = String(wat.getUTCHours()).padStart(2, '0');
  const minutes = String(wat.getUTCMinutes()).padStart(2, '0');
  return includeYear
    ? `${day} ${month} ${year}, ${hours}:${minutes} WAT`
    : `${day} ${month}, ${hours}:${minutes} WAT`;
}
