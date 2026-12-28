'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Clock, LayoutDashboard, User } from 'lucide-react';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { BottomNavBar, type BottomNavItem } from '@/components/ui/BottomNavBar';
import { Button } from '@/components/ui/Button';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { subscribeToRiderMarketplaceUpdates } from '@/lib/realtime/rider-subscriptions';
import { RiderAuthScreens } from '@/components/rider/RiderAuthScreens';
import { RiderApplicationStatus } from '@/components/rider/RiderApplicationStatus';
import { RiderDashboard } from '@/components/rider/RiderDashboard';
import { RiderRequestNegotiation } from '@/components/rider/RiderRequestNegotiation';
import { RiderTripOperations } from '@/components/rider/RiderTripOperations';
import {
  RiderHistoryView,
  RiderProfileView,
} from '@/components/rider/RiderHistoryAndProfile';
import type {
  RiderActiveRideView,
  RiderAuthScreen,
  RiderHistoryItem,
  RiderRideStage,
  RiderTab,
} from '@/components/rider/types';
import type {
  RiderPostAgreementRideView,
  RiderPreAgreementRequestView,
} from '@/lib/marketplace/projections';
import { deriveRiderPortalAccessState } from '@/lib/rider/application';
import { parseRiderAvailabilityFromPayload } from '@/lib/marketplace/rider-availability';
import type {
  AccountStatus,
  AppRole,
  RiderApprovalStatus,
  RiderAvailabilityStatus,
  RiderContactVerificationChannel,
  RiderVerificationStatus,
  TripProblemCategory,
} from '@/types/database';

export interface RiderInitialState {
  dbConfigured: boolean;
  isAuthenticated: boolean;
  isAnonymous?: boolean;
  profileId?: string | null;
  email?: string | null;
  emailVerified?: boolean;
  authFullName?: string | null;
  role: AppRole | null;
  accountStatus: AccountStatus | null;
  fullName: string | null;
  approvalStatus: RiderApprovalStatus | null;
  verificationStatus?: RiderVerificationStatus | null;
  contactVerificationChannel?: RiderContactVerificationChannel | null;
  legacyVerificationReviewRequired?: boolean;
  operationallyVerified?: boolean;
  rejectionReason?: string | null;
  pilotAreaCode?: string | null;
  plateNumber: string | null;
  bikeModel?: string | null;
  bikeColor?: string | null;
  isOnline: boolean;
  availabilityStatus?: RiderAvailabilityStatus;
  freeExpiresAt?: string | null;
  locationUpdatedAt?: string | null;
  requiresFreshLocationForFree?: boolean;
  activePilotAreas?: string[];
  pilotAreaStatus?: 'unavailable' | 'single' | 'multiple';
  autoSelectedPilotAreaCode?: string | null;
  initialApplicationMode?: boolean;
  authCallbackError?: string | null;
}

interface RiderShellProps {
  initialState: RiderInitialState;
  initialActiveMatchedRide?: RiderPostAgreementRideView | null;
  initialIncomingRequests?: RiderPreAgreementRequestView[];
  initialRideHistory?: RiderHistoryItem[];
}

const RIDER_NAV_ITEMS: BottomNavItem<RiderTab>[] = [
  { id: 'dashboard', label: 'Dashboard', Icon: LayoutDashboard },
  { id: 'history', label: 'History', Icon: Clock },
  { id: 'profile', label: 'Profile', Icon: User },
];

function deriveRiderRideStage(ride: RiderActiveRideView): RiderRideStage {
  if (ride.status === 'completed') return 'R12';
  if (ride.status === 'in_progress') return 'R11';
  if (ride.status === 'rider_en_route') {
    return ride.pickupArrived ? 'R10' : 'R09';
  }
  if (ride.status === 'agreed') return 'R08';
  if (ride.riderCounterofferFareNgn !== null && ride.counterofferStatus === 'pending') {
    return 'R07';
  }
  return 'R05';
}

function mapPostAgreementToActiveRide(
  ride: RiderPostAgreementRideView
): RiderActiveRideView {
  return {
    id: ride.id,
    status: ride.status,
    pickupArrived: Boolean(ride.arrivedAt),
    pickupAreaLabel: ride.pickupAreaLabel,
    exactPickupNote: ride.pickupNote,
    pickupLatitude: ride.pickupLatitude,
    pickupLongitude: ride.pickupLongitude,
    destinationLabel: ride.dropoffLandmarkName,
    customerProposedFareNgn: ride.proposedFareNgn,
    riderCounterofferFareNgn: null,
    counterofferStatus: null,
    agreedFareNgn: ride.agreedFareNgn,
    matchedCustomerName: ride.customerDisplayName,
    matchedCustomerPhone: ride.customerPhone,
    expiresAt: null,
    hasSubmittedFeedback: ride.hasSubmittedFeedback,
  };
}

function mapPreAgreementToActiveRide(
  req: RiderPreAgreementRequestView
): RiderActiveRideView {
  return {
    id: req.id,
    status: req.status,
    pickupArrived: false,
    pickupAreaLabel: req.pickupAreaLabel,
    exactPickupNote: null,
    pickupLatitude: null,
    pickupLongitude: null,
    approxDistanceKm: req.approxDistanceKm,
    destinationLabel: req.dropoffLandmarkName,
    customerProposedFareNgn: req.proposedFareNgn,
    guidanceMinFareNgn: req.guidanceMinFareNgn,
    guidanceRecommendedFareNgn: req.guidanceRecommendedFareNgn,
    guidanceMaxFareNgn: req.guidanceMaxFareNgn,
    riderCounterofferFareNgn: req.myOffer?.proposedFareNgn ?? null,
    counterofferStatus: req.myOffer?.status ?? null,
    hasCounteroffered:
      !req.canCounteroffer && req.myOffer?.offerKind === 'counteroffer',
    agreedFareNgn: null,
    matchedCustomerName: null,
    matchedCustomerPhone: null,
    expiresAt: req.expiresAt,
  };
}

function captureBrowserPosition(): Promise<{
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
}> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      reject(new Error('Browser GPS geolocation is unavailable on this device.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyMeters: Number.isFinite(pos.coords.accuracy)
            ? Math.round(pos.coords.accuracy)
            : null,
        });
      },
      (err) => {
        reject(
          new Error(
            err.code === err.PERMISSION_DENIED
              ? 'Location permission denied. Enable foreground GPS permission to go Free.'
              : 'Unable to acquire a GPS fix right now. Move outdoors and try again.'
          )
        );
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 15_000 }
    );
  });
}

function generateIdempotencyKey(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function RiderShell({
  initialState,
  initialActiveMatchedRide = null,
  initialIncomingRequests = [],
  initialRideHistory = [],
}: RiderShellProps) {
  const router = useRouter();
  const [authScreen, setAuthScreen] = useState<RiderAuthScreen>(
    initialState.initialApplicationMode ? 'R02' : 'R04'
  );
  const [activeTab, setActiveTab] = useState<RiderTab>('dashboard');

  // Availability & GPS live state
  const [availabilityStatus, setAvailabilityStatus] =
    useState<RiderAvailabilityStatus>(
      initialState.availabilityStatus ??
        (initialState.isOnline ? 'free' : 'offline')
    );
  const [freeExpiresAt, setFreeExpiresAt] = useState<string | null>(
    initialState.freeExpiresAt ?? null
  );
  const [locationUpdatedAt, setLocationUpdatedAt] = useState<string | null>(
    initialState.locationUpdatedAt ?? null
  );
  const [requiresFreshLocationForFree, setRequiresFreshLocationForFree] =
    useState<boolean>(Boolean(initialState.requiresFreshLocationForFree));
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [locationBusy, setLocationBusy] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [availabilityNotice, setAvailabilityNotice] = useState<string | null>(null);

  // Marketplace live state
  const [matchedRide, setMatchedRide] =
    useState<RiderPostAgreementRideView | null>(initialActiveMatchedRide);
  const [completedRidePreview, setCompletedRidePreview] =
    useState<RiderActiveRideView | null>(null);
  const [incomingRequests, setIncomingRequests] = useState<
    RiderPreAgreementRequestView[]
  >(initialIncomingRequests);
  const [selectedIncomingId, setSelectedIncomingId] = useState<string | null>(null);
  const [rideHistory, setRideHistory] =
    useState<RiderHistoryItem[]>(initialRideHistory);
  const [rideStageOverride, setRideStageOverride] =
    useState<RiderRideStage | null>(null);
  const [rideActionBusy, setRideActionBusy] = useState(false);
  const [rideActionError, setRideActionError] = useState<string | null>(null);
  const [rideActionSuccess, setRideActionSuccess] = useState<string | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);

  const baseAccessState = deriveRiderPortalAccessState({
    isAuthenticated: initialState.isAuthenticated,
    isAnonymous: Boolean(initialState.isAnonymous),
    role: initialState.role,
    accountStatus: initialState.accountStatus,
    approvalStatus: initialState.approvalStatus,
  });

  const hasCompletedVerification =
    typeof initialState.operationallyVerified === 'boolean'
      ? initialState.operationallyVerified
      : initialState.approvalStatus === 'approved' &&
        initialState.verificationStatus === 'verified' &&
        !initialState.legacyVerificationReviewRequired;

  const accessState =
    baseAccessState === 'approved_rider' && !hasCompletedVerification
      ? 'rider_pending_review'
      : baseAccessState;

  const isApprovedRider = accessState === 'approved_rider';

  const applyAvailabilitySnapshot = useCallback(
    (payload: unknown): ReturnType<typeof parseRiderAvailabilityFromPayload> => {
      const snapshot = parseRiderAvailabilityFromPayload(payload);
      if (!snapshot) return null;
      setAvailabilityStatus(snapshot.availabilityStatus);
      setFreeExpiresAt(snapshot.freeExpiresAt);
      setLocationUpdatedAt(snapshot.locationUpdatedAt);
      setRequiresFreshLocationForFree(snapshot.requiresFreshLocationForFree);
      if (snapshot.expiredReason) {
        setAvailabilityNotice(snapshot.expiredReason);
      }
      return snapshot;
    },
    []
  );

  const refreshAvailability = useCallback(async () => {
    if (!isApprovedRider) return;
    try {
      const res = await fetch('/api/rider/availability', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      applyAvailabilitySnapshot(data);
    } catch {
      // Non-fatal
    }
  }, [isApprovedRider, applyAvailabilitySnapshot]);

  const refreshMarketplace = useCallback(async () => {
    if (!isApprovedRider) return;
    try {
      const res = await fetch('/api/rider/requests', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setMatchedRide((data.activeRide as RiderPostAgreementRideView | null) ?? null);
      if (Array.isArray(data.incomingRequests)) {
        setIncomingRequests(data.incomingRequests as RiderPreAgreementRequestView[]);
      }
      if (Array.isArray(data.history)) {
        setRideHistory(data.history as RiderHistoryItem[]);
      }
    } catch {
      // Non-fatal
    }
  }, [isApprovedRider]);

  // Realtime + 10s polling fallback for approved riders
  useEffect(() => {
    if (!isApprovedRider || !initialState.profileId) return;

    let unsubscribed = false;
    const supabase = getSupabaseBrowserClient();
    const cleanupRealtime = supabase
      ? subscribeToRiderMarketplaceUpdates(supabase, initialState.profileId, {
          onChange: () => {
            if (!unsubscribed) {
              void refreshMarketplace();
              void refreshAvailability();
            }
          },
        })
      : null;

    const pollInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refreshMarketplace();
        void refreshAvailability();
      }
    }, 10_000);

    return () => {
      unsubscribed = true;
      clearInterval(pollInterval);
      cleanupRealtime?.();
    };
  }, [isApprovedRider, initialState.profileId, refreshMarketplace, refreshAvailability]);

  // Foreground GPS heartbeat every 90 seconds while Free and tab is visible
  const pushForegroundLocation = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLocationBusy(true);
        setAvailabilityError(null);
      }
      try {
        const pos = await captureBrowserPosition();
        const res = await fetch('/api/rider/location', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ZOGBEM',
          },
          body: JSON.stringify(pos),
        });
        const data = await res.json();
        if (!res.ok) {
          if (!silent) {
            setAvailabilityError(
              data.error || 'Could not update GPS location.'
            );
          }
          return false;
        }

        const snapshot = applyAvailabilitySnapshot(data);
        if (!snapshot) {
          if (!silent) {
            setAvailabilityError(
              'Received an unexpected location response from the server.'
            );
          }
          return false;
        }

        if (snapshot.autoMarkedUnavailable) {
          setAvailabilityError(
            snapshot.expiredReason ||
              'Moved outside active ZOGBEM service coverage. Status changed to Offline.'
          );
        } else if (!silent) {
          setAvailabilityNotice(
            snapshot.zoneName
              ? `Foreground GPS location refreshed (${snapshot.zoneName}).`
              : snapshot.inServiceArea
                ? 'Foreground GPS location refreshed.'
                : 'GPS updated, but current coordinates are outside active service zones.'
          );
        }
        return true;
      } catch (err) {
        if (!silent) {
          setAvailabilityError(
            err instanceof Error
              ? err.message
              : 'Unable to capture GPS location.'
          );
        }
        return false;
      } finally {
        if (!silent) setLocationBusy(false);
      }
    },
    [applyAvailabilitySnapshot]
  );

  useEffect(() => {
    if (!isApprovedRider || availabilityStatus !== 'free') return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void pushForegroundLocation(true);
      }
    }, 90_000);
    return () => clearInterval(interval);
  }, [isApprovedRider, availabilityStatus, pushForegroundLocation]);

  async function handleChangeAvailability(
    next: RiderAvailabilityStatus,
    forceRenew = false
  ) {
    setAvailabilityBusy(true);
    setAvailabilityError(null);
    setAvailabilityNotice(null);
    try {
      let coords:
        | { latitude: number; longitude: number; accuracyMeters: number | null }
        | undefined;

      if (next === 'free') {
        coords = await captureBrowserPosition();
      }

      const res = await fetch('/api/rider/availability', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          status: next,
          ...(coords
            ? {
                latitude: coords.latitude,
                longitude: coords.longitude,
                accuracyMeters: coords.accuracyMeters,
              }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAvailabilityError(data.error || 'Could not update availability status.');
        void refreshAvailability();
        return;
      }

      const snapshot = applyAvailabilitySnapshot(data);
      if (!snapshot) {
        setAvailabilityError(
          'Received an unexpected availability response from the server.'
        );
        void refreshAvailability();
        return;
      }

      const freeMins = snapshot.freeDurationMinutes;
      setAvailabilityNotice(
        snapshot.availabilityStatus === 'free'
          ? forceRenew
            ? `Free mode renewed for another ${freeMins} minutes with fresh GPS.`
            : `You are now Free for ${freeMins} minutes and eligible for nearby ride requests.`
          : snapshot.availabilityStatus === 'busy'
            ? 'Status set to Busy. New ride notifications are paused.'
            : 'Status set to Offline.'
      );
      void refreshMarketplace();
    } catch (err) {
      setAvailabilityError(
        err instanceof Error
          ? err.message
          : 'Network error while updating rider availability.'
      );
    } finally {
      setAvailabilityBusy(false);
    }
  }

  async function handleRespondToRequest(
    requestId: string,
    payload:
      | { action: 'accept' }
      | { action: 'decline' }
      | { action: 'counteroffer'; proposedFareNgn: number; note?: string; idempotencyKey: string }
  ) {
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const res = await fetch(`/api/rider/requests/${requestId}/respond`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not submit response.');
        return;
      }

      if (payload.action === 'decline') {
        setSelectedIncomingId(null);
        setRideStageOverride(null);
      } else if (payload.action === 'accept') {
        setSelectedIncomingId(null);
        setRideStageOverride('R08');
      } else if (payload.action === 'counteroffer') {
        setRideStageOverride('R07');
      }

      await Promise.all([refreshMarketplace(), refreshAvailability()]);
    } catch {
      setRideActionError('Network error while responding to ride request.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleLifecycleAction(
    requestId: string,
    action: 'en_route' | 'arrived' | 'start_trip' | 'complete_trip' | 'cancel',
    reason?: string
  ) {
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const currentSnapshot = matchedRide
        ? mapPostAgreementToActiveRide(matchedRide)
        : null;

      const res = await fetch(`/api/rider/requests/${requestId}/lifecycle`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(reason ? { action, reason } : { action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not update trip state.');
        return;
      }

      if (action === 'complete_trip' && currentSnapshot) {
        setCompletedRidePreview({
          ...currentSnapshot,
          status: 'completed',
        });
        setRideStageOverride('R12');
      } else if (action === 'cancel') {
        setCompletedRidePreview(null);
        setRideStageOverride(null);
      } else {
        setRideStageOverride(null);
      }

      await Promise.all([refreshMarketplace(), refreshAvailability()]);
    } catch {
      setRideActionError('Network error while updating trip lifecycle.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleReportProblem(
    requestId: string,
    category: TripProblemCategory,
    description: string
  ): Promise<boolean> {
    setRideActionBusy(true);
    setRideActionError(null);
    try {
      const res = await fetch(`/api/rides/${requestId}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ category, description }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not submit problem report.');
        return false;
      }
      return true;
    } catch {
      setRideActionError('Network error while submitting problem report.');
      return false;
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleSubmitRiderFeedback(
    requestId: string,
    rating: number,
    comment: string
  ) {
    setRideActionBusy(true);
    setRideActionError(null);
    try {
      const res = await fetch(`/api/rides/${requestId}/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ rating, comment: comment || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not submit feedback.');
        return;
      }
      setCompletedRidePreview((prev) =>
        prev ? { ...prev, hasSubmittedFeedback: true } : null
      );
      setRideActionSuccess('Thank you! Your trip feedback has been saved.');
      await refreshMarketplace();
    } catch {
      setRideActionError('Network error while submitting feedback.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleLogin(email: string, password: string) {
    setBusy(true);
    setFeedback(null);
    try {
      const supabase = getSupabaseBrowserClient();
      let verifyExistingSession = false;

      if (supabase) {
        const { data: authData, error: authError } =
          await supabase.auth.signInWithPassword({
            email: email.trim(),
            password,
          });

        if (authError || !authData.user) {
          setFeedback({
            tone: 'danger',
            message:
              authError?.status === 0
                ? 'Unable to reach Supabase authentication right now. Please try again.'
                : 'Invalid credentials.',
          });
          return;
        }
        verifyExistingSession = true;
      }

      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(
          verifyExistingSession
            ? {
                verifyExistingSession: true,
                portal: 'rider',
              }
            : {
                email,
                password,
                portal: 'rider',
              }
        ),
      });

      const contentType = res.headers.get('content-type') ?? '';
      const rawText = await res.text();
      let data: { error?: string } | null = null;
      if (rawText && contentType.includes('application/json')) {
        try {
          data = JSON.parse(rawText) as { error?: string };
        } catch {
          data = null;
        }
      }

      if (!res.ok) {
        if (verifyExistingSession && supabase) {
          await supabase.auth.signOut().catch(() => undefined);
        }
        setFeedback({
          tone: res.status === 503 ? 'warning' : 'danger',
          message:
            data?.error ||
            `Authentication server returned HTTP ${res.status}. Please try again.`,
        });
        return;
      }
      router.refresh();
    } catch {
      setFeedback({
        tone: 'danger',
        message: 'Network error while signing in.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    try {
      const supabase = getSupabaseBrowserClient();
      if (supabase) {
        await supabase.auth.signOut().catch(() => undefined);
      }
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'X-Requested-With': 'ZOGBEM' },
      }).catch(() => undefined);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const activePilotAreas = initialState.activePilotAreas ?? [];
  const pilotAreaStatus = initialState.pilotAreaStatus ?? 'unavailable';
  const autoSelectedPilotAreaCode =
    initialState.autoSelectedPilotAreaCode ?? null;

  // Priority: active matched ride > post-completion preview > selected incoming pre-agreement request
  const selectedIncoming = selectedIncomingId
    ? incomingRequests.find((r) => r.id === selectedIncomingId) ?? null
    : null;

  const activeRide: RiderActiveRideView | null = matchedRide
    ? mapPostAgreementToActiveRide(matchedRide)
    : completedRidePreview
      ? completedRidePreview
      : selectedIncoming
        ? mapPreAgreementToActiveRide(selectedIncoming)
        : null;

  const currentRideStage = activeRide
    ? rideStageOverride ?? deriveRiderRideStage(activeRide)
    : null;

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const completedTodayCount = rideHistory.filter(
    (h) =>
      h.status === 'completed' &&
      (h.completedAt ?? '').startsWith(todayPrefix)
  ).length;

  return (
    <div
      className={`min-h-screen bg-canvas ${
        isApprovedRider ? 'pb-20 md:pb-12' : 'pb-12'
      }`}
    >
      {/* Top Bar: 3-zone contract; NEVER links to /admin */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-6 px-4 sm:h-16 sm:px-6 lg:px-8">
          <BrandWordmark href="/rider" />

          <nav
            aria-label="Rider navigation"
            className="hidden items-center gap-6 text-sm font-medium text-ink-muted md:flex"
          >
            {isApprovedRider ? (
              RIDER_NAV_ITEMS.map(({ id, label }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    aria-current={active ? 'page' : undefined}
                    className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                      active
                        ? 'border-brand-amber font-semibold text-brand-navy'
                        : 'border-transparent hover:text-brand-navy'
                    }`}
                  >
                    {label}
                  </button>
                );
              })
            ) : (
              <span className="shrink-0 whitespace-nowrap font-semibold text-brand-navy">
                Rider Portal
              </span>
            )}
            <Link
              href="/"
              className="shrink-0 whitespace-nowrap border-b-2 border-transparent py-1 transition-colors hover:text-brand-navy"
            >
              Customer App
            </Link>
          </nav>

          <div className="shrink-0">
            {initialState.isAuthenticated ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={handleSignOut}
                disabled={busy}
              >
                Sign Out
              </Button>
            ) : (
              <Button
                variant={authScreen === 'R04' ? 'accent' : 'secondary'}
                size="sm"
                onClick={() => {
                  setAuthScreen(authScreen === 'R04' ? 'R02' : 'R04');
                  setFeedback(null);
                }}
              >
                {authScreen === 'R04' ? 'Apply to Ride' : 'Rider Sign In'}
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
        {accessState === 'unauthenticated' && (
          <RiderAuthScreens
            screen={authScreen}
            onSwitchScreen={(next) => {
              setAuthScreen(next);
              setFeedback(null);
            }}
            dbConfigured={initialState.dbConfigured}
            busy={busy}
            feedback={feedback}
            onSignIn={handleLogin}
            activePilotAreas={activePilotAreas}
            pilotAreaStatus={pilotAreaStatus}
            autoSelectedPilotAreaCode={autoSelectedPilotAreaCode}
            authCallbackError={initialState.authCallbackError ?? null}
            onAuthSessionReady={() => router.refresh()}
          />
        )}

        {accessState === 'applicant_needs_completion' && (
          <RiderAuthScreens
            screen="R02"
            onSwitchScreen={() => {}}
            dbConfigured={initialState.dbConfigured}
            busy={busy}
            feedback={feedback}
            onSignIn={handleLogin}
            isAuthenticatedApplicant
            verifiedEmail={initialState.email ?? null}
            emailVerified={Boolean(initialState.emailVerified)}
            prefillFullName={initialState.authFullName ?? ''}
            activePilotAreas={activePilotAreas}
            pilotAreaStatus={pilotAreaStatus}
            autoSelectedPilotAreaCode={autoSelectedPilotAreaCode}
            authCallbackError={initialState.authCallbackError ?? null}
            onApplicationSubmitted={() => router.refresh()}
            onSignOut={handleSignOut}
          />
        )}

        {accessState === 'incompatible_role' && (
          <div className="mx-auto max-w-xl">
            <SurfaceCard
              kicker="Access Control"
              title="Rider Portal Access Restricted"
              description={
                initialState.isAnonymous
                  ? 'Guest customer sessions cannot apply as riders or access the rider portal.'
                  : initialState.accountStatus &&
                      initialState.accountStatus !== 'active'
                    ? 'Your account is not active and cannot access the rider portal.'
                    : 'Your signed-in account belongs to a different ZOGBEM role and cannot be converted into a rider account.'
              }
            >
              <div className="space-y-4">
                <StatusIndicator
                  tone="danger"
                  label="Role or account ineligible"
                  detail="Sign out and use a separate email or Google account to apply as a rider, or sign in with an existing rider account."
                />
                <Button
                  variant="secondary"
                  fullWidth
                  onClick={handleSignOut}
                  disabled={busy}
                >
                  Sign out
                </Button>
              </div>
            </SurfaceCard>
          </div>
        )}

        {accessState === 'rider_pending_review' && (
          <RiderApplicationStatus
            fullName={initialState.fullName}
            approvalStatus={initialState.approvalStatus}
            verificationStatus={initialState.verificationStatus ?? null}
            contactVerificationChannel={
              initialState.contactVerificationChannel ?? null
            }
            legacyVerificationReviewRequired={Boolean(
              initialState.legacyVerificationReviewRequired
            )}
            rejectionReason={initialState.rejectionReason ?? null}
            pilotAreaCode={initialState.pilotAreaCode ?? null}
            plateNumber={initialState.plateNumber}
            busy={busy}
            onSignOut={handleSignOut}
            onRefresh={() => router.refresh()}
          />
        )}

        {isApprovedRider && (
          <>
            {activeTab === 'dashboard' &&
              (activeRide && currentRideStage ? (
                currentRideStage === 'R05' ||
                currentRideStage === 'R06' ||
                currentRideStage === 'R07' ||
                currentRideStage === 'R08' ? (
                  <RiderRequestNegotiation
                    stage={currentRideStage}
                    ride={activeRide}
                    busy={rideActionBusy}
                    actionError={rideActionError}
                    onReviewOffer={() => {
                      setRideActionError(null);
                      setRideStageOverride('R06');
                    }}
                    onBackToRequest={() => setRideStageOverride('R05')}
                    onAcceptOriginal={() =>
                      handleRespondToRequest(activeRide.id, { action: 'accept' })
                    }
                    onDeclineRequest={() =>
                      handleRespondToRequest(activeRide.id, { action: 'decline' })
                    }
                    onSendCounteroffer={(amountNgn, note) =>
                      handleRespondToRequest(activeRide.id, {
                        action: 'counteroffer',
                        proposedFareNgn: amountNgn,
                        note,
                        idempotencyKey: generateIdempotencyKey('ctr'),
                      })
                    }
                    onMarkEnRoute={() =>
                      handleLifecycleAction(activeRide.id, 'en_route')
                    }
                    onCancelRide={(reason) =>
                      handleLifecycleAction(activeRide.id, 'cancel', reason)
                    }
                    onReturnDashboard={() => {
                      setSelectedIncomingId(null);
                      setRideStageOverride(null);
                      setRideActionError(null);
                    }}
                  />
                ) : (
                  <RiderTripOperations
                    stage={currentRideStage}
                    ride={activeRide}
                    busy={rideActionBusy}
                    actionError={rideActionError}
                    actionSuccess={rideActionSuccess}
                    onMarkArrived={() =>
                      handleLifecycleAction(activeRide.id, 'arrived')
                    }
                    onStartTrip={() =>
                      handleLifecycleAction(activeRide.id, 'start_trip')
                    }
                    onCompleteTrip={() =>
                      handleLifecycleAction(activeRide.id, 'complete_trip')
                    }
                    onCancelRide={(reason) =>
                      handleLifecycleAction(activeRide.id, 'cancel', reason)
                    }
                    onReportProblem={(category, description) =>
                      handleReportProblem(activeRide.id, category, description)
                    }
                    onSubmitFeedback={(rating, comment) =>
                      handleSubmitRiderFeedback(activeRide.id, rating, comment)
                    }
                    onReturnDashboard={() => {
                      setCompletedRidePreview(null);
                      setSelectedIncomingId(null);
                      setRideStageOverride(null);
                      setRideActionError(null);
                      setRideActionSuccess(null);
                    }}
                  />
                )
              ) : (
                <RiderDashboard
                  fullName={initialState.fullName}
                  plateNumber={initialState.plateNumber}
                  availabilityStatus={availabilityStatus}
                  freeExpiresAt={freeExpiresAt}
                  locationUpdatedAt={locationUpdatedAt}
                  requiresFreshLocationForFree={requiresFreshLocationForFree}
                  availabilityBusy={availabilityBusy}
                  locationBusy={locationBusy}
                  availabilityError={availabilityError}
                  availabilityNotice={availabilityNotice}
                  incomingRequests={incomingRequests}
                  completedTodayCount={completedTodayCount}
                  onChangeAvailability={(next) => handleChangeAvailability(next)}
                  onRenewFree={() => handleChangeAvailability('free', true)}
                  onRefreshLocation={async () => {
                    await pushForegroundLocation(false);
                  }}
                  onRefreshQueue={async () => {
                    await Promise.all([refreshMarketplace(), refreshAvailability()]);
                  }}
                  onSelectIncomingRequest={(id) => {
                    setSelectedIncomingId(id);
                    setRideStageOverride(null);
                    setRideActionError(null);
                  }}
                />
              ))}

            {activeTab === 'history' && <RiderHistoryView rides={rideHistory} />}

            {activeTab === 'profile' && (
              <RiderProfileView
                fullName={initialState.fullName}
                plateNumber={initialState.plateNumber}
                bikeModel={initialState.bikeModel}
                bikeColor={initialState.bikeColor}
                availabilityStatus={availabilityStatus}
                availabilityBusy={availabilityBusy}
                availabilityError={availabilityError}
                onChangeAvailability={(next) => handleChangeAvailability(next)}
                busy={busy}
                onSignOut={handleSignOut}
              />
            )}
          </>
        )}
      </main>

      {isApprovedRider && (
        <BottomNavBar
          items={RIDER_NAV_ITEMS}
          activeId={activeTab}
          onSelect={(tab) => setActiveTab(tab)}
          ariaLabel="Mobile rider navigation"
        />
      )}
    </div>
  );
}
