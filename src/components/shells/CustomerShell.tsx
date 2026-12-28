'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Clock, HelpCircle, Home, User } from 'lucide-react';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { BottomNavBar, type BottomNavItem } from '@/components/ui/BottomNavBar';
import { Button } from '@/components/ui/Button';
import { CustomerDiscoveryFlow } from '@/components/customer/CustomerDiscoveryFlow';
import {
  CustomerActiveRideFlow,
  deriveCustomerActiveStage,
} from '@/components/customer/CustomerActiveRideFlow';
import { CustomerRidesHistory } from '@/components/customer/CustomerRidesHistory';
import {
  CustomerHelpView,
  CustomerProfileView,
} from '@/components/customer/CustomerProfileAndHelp';
import {
  subscribeToCustomerOffers,
  subscribeToCustomerRideRequests,
} from '@/lib/realtime/customer-subscriptions';
import type {
  CustomerActiveRideView,
  CustomerActiveStage,
  CustomerDestinationOption,
  CustomerDiscoveryStep,
  CustomerRideDraft,
  CustomerRideHistoryItem,
  CustomerTab,
} from '@/components/customer/types';
import type { TripProblemCategory } from '@/types/database';

export interface CustomerInitialSession {
  dbConfigured: boolean;
  authenticated: boolean;
  userId: string | null;
  customerId: string | null;
  isAnonymous: boolean;
  displayName: string | null;
  contactPhone: string | null;
  phoneVerified: boolean;
}

interface CustomerShellProps {
  initialSession: CustomerInitialSession;
  initialActiveRide?: CustomerActiveRideView | null;
  initialDestinations?: CustomerDestinationOption[];
  initialRideHistory?: CustomerRideHistoryItem[];
}

const CUSTOMER_NAV_ITEMS: BottomNavItem<CustomerTab>[] = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'rides', label: 'Rides', Icon: Clock },
  { id: 'help', label: 'Help', Icon: HelpCircle },
  { id: 'profile', label: 'Profile', Icon: User },
];

export function CustomerShell({
  initialSession,
  initialActiveRide = null,
  initialDestinations = [],
  initialRideHistory = [],
}: CustomerShellProps) {
  const [session, setSession] = useState<CustomerInitialSession>(initialSession);
  const [displayName, setDisplayName] = useState(initialSession.displayName ?? '');
  const [contactPhone, setContactPhone] = useState(initialSession.contactPhone ?? '');
  const [busy, setBusy] = useState(false);
  const [rideActionBusy, setRideActionBusy] = useState(false);
  const [rideActionError, setRideActionError] = useState<string | null>(null);
  const [rideActionSuccess, setRideActionSuccess] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    message: string;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<CustomerTab>('home');
  const [discoveryStep, setDiscoveryStep] = useState<CustomerDiscoveryStep>('C01');
  const [destinations, setDestinations] =
    useState<CustomerDestinationOption[]>(initialDestinations);
  const [activeRide, setActiveRide] = useState<CustomerActiveRideView | null>(
    initialActiveRide
  );
  const [rideHistory, setRideHistory] =
    useState<CustomerRideHistoryItem[]>(initialRideHistory);
  const [activeStageOverride, setActiveStageOverride] =
    useState<CustomerActiveStage | null>(null);

  const [draft, setDraft] = useState<CustomerRideDraft>({
    pickupCoords: null,
    pickupLandmarkId: null,
    pickupNote: '',
    pickupConfirmed: false,
    destination: null,
    guidance: null,
    proposedFareNgn: '',
  });

  // Load verified catalog on client if SSR returned empty (e.g. cold cache)
  useEffect(() => {
    if (!session.dbConfigured || destinations.length > 0) return;
    let cancelled = false;
    fetch('/api/customer/catalog')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.destinations) {
          setDestinations(data.destinations as CustomerDestinationOption[]);
        }
      })
      .catch(() => {
        // Non-fatal
      });
    return () => {
      cancelled = true;
    };
  }, [session.dbConfigured, destinations.length]);

  const refreshCustomerRides = useCallback(async () => {
    if (!session.authenticated) return;
    try {
      const res = await fetch('/api/customer/requests', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      setActiveRide((prev) => {
        // Preserve terminal C12/C13/C14 view briefly until user taps "Return home"
        if (!data.activeRide && prev) {
          const matchedHistory = (data.history as CustomerRideHistoryItem[] | undefined)?.find(
            (h) => h.id === prev.id
          );
          if (
            matchedHistory &&
            (matchedHistory.status === 'completed' ||
              matchedHistory.status === 'cancelled' ||
              matchedHistory.status === 'expired')
          ) {
            return {
              ...prev,
              status: matchedHistory.status,
              agreedFareNgn: matchedHistory.agreedFareNgn ?? prev.agreedFareNgn,
              hasSubmittedFeedback: matchedHistory.hasFeedback,
              feedbackSubmitted: matchedHistory.hasFeedback,
              cancellationReason:
                matchedHistory.cancellationSummary ?? prev.cancellationReason,
            };
          }
        }
        return (data.activeRide as CustomerActiveRideView | null) ?? null;
      });
      if (Array.isArray(data.history)) {
        setRideHistory(data.history as CustomerRideHistoryItem[]);
      }
    } catch {
      // Non-fatal background refresh
    }
  }, [session.authenticated]);

  // Realtime subscription + 10-second polling fallback while a customer session has an active ride
  useEffect(() => {
    if (!session.authenticated || !session.customerId) return;

    let unsubscribed = false;
    let rideChannel: { unsubscribe: () => Promise<unknown> } | null = null;
    let offersChannel: { unsubscribe: () => Promise<unknown> } | null = null;

    subscribeToCustomerRideRequests({
      verifiedCustomerId: session.customerId,
      onEvent: () => {
        if (!unsubscribed) void refreshCustomerRides();
      },
    })
      .then((ch) => {
        if (unsubscribed) {
          void ch?.unsubscribe();
        } else {
          rideChannel = ch;
        }
      })
      .catch(() => {
        // Polling fallback remains active
      });

    if (
      activeRide &&
      (activeRide.status === 'open' || activeRide.status === 'negotiating')
    ) {
      subscribeToCustomerOffers({
        verifiedCustomerId: session.customerId,
        rideRequestId: activeRide.id,
        onEvent: () => {
          if (!unsubscribed) void refreshCustomerRides();
        },
      })
        .then((ch) => {
          if (unsubscribed) {
            void ch?.unsubscribe();
          } else {
            offersChannel = ch;
          }
        })
        .catch(() => {
          // Polling fallback remains active
        });
    }

    const isLive =
      activeRide !== null &&
      activeRide.status !== 'completed' &&
      activeRide.status !== 'cancelled' &&
      activeRide.status !== 'expired';

    const pollInterval = isLive
      ? setInterval(() => {
          void refreshCustomerRides();
        }, 10_000)
      : null;

    return () => {
      unsubscribed = true;
      if (pollInterval) clearInterval(pollInterval);
      void rideChannel?.unsubscribe();
      void offersChannel?.unsubscribe();
    };
  }, [
    session.authenticated,
    session.customerId,
    activeRide?.id,
    activeRide?.status,
    refreshCustomerRides,
  ]);

  async function ensureCustomerSession(): Promise<boolean> {
    if (session.authenticated) return true;
    try {
      const payload: { displayName?: string; contactPhone?: string } = {};
      if (displayName.trim()) payload.displayName = displayName.trim();
      if (contactPhone.trim()) payload.contactPhone = contactPhone.trim();

      const response = await fetch('/api/customer/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) {
        return false;
      }

      const nextSession: CustomerInitialSession = {
        dbConfigured: true,
        authenticated: true,
        userId: data.session?.userId ?? null,
        customerId: data.session?.customerId ?? null,
        isAnonymous: Boolean(data.session?.isAnonymous),
        displayName: data.session?.displayName ?? null,
        contactPhone: data.session?.contactPhone ?? null,
        phoneVerified: Boolean(data.session?.phoneVerified),
      };
      setSession(nextSession);
      return true;
    } catch {
      return false;
    }
  }

  async function handleStartOrUpdateSession() {
    setBusy(true);
    setFeedback(null);
    try {
      const payload: { displayName?: string; contactPhone?: string } = {};
      if (displayName.trim()) {
        payload.displayName = displayName.trim();
      }
      if (contactPhone.trim()) {
        payload.contactPhone = contactPhone.trim();
      }

      const response = await fetch('/api/customer/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json();

      if (!response.ok) {
        const isWarning =
          response.status === 503 ||
          response.status === 429 ||
          data.code === 'captcha_required';
        setFeedback({
          tone: isWarning ? 'warning' : 'danger',
          message: data.error || 'Could not initialize guest session.',
        });
        return;
      }

      const nextSession: CustomerInitialSession = {
        dbConfigured: true,
        authenticated: true,
        userId: data.session?.userId ?? null,
        customerId: data.session?.customerId ?? null,
        isAnonymous: Boolean(data.session?.isAnonymous),
        displayName: data.session?.displayName ?? null,
        contactPhone: data.session?.contactPhone ?? null,
        phoneVerified: Boolean(data.session?.phoneVerified),
      };
      setSession(nextSession);
      if (nextSession.displayName !== null) {
        setDisplayName(nextSession.displayName);
      }
      if (nextSession.contactPhone !== null) {
        setContactPhone(nextSession.contactPhone);
      }
      setFeedback({
        tone: 'success',
        message: data.reused
          ? 'Existing anonymous customer session reused and synced.'
          : 'Anonymous customer session created and linked to your private customer profile.',
      });
      void refreshCustomerRides();
    } catch {
      setFeedback({
        tone: 'danger',
        message: 'Network error while contacting customer session service.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleEndSession() {
    setBusy(true);
    setFeedback(null);
    try {
      const response = await fetch('/api/customer/session', {
        method: 'DELETE',
        headers: { 'X-Requested-With': 'ZOGBEM' },
      });
      if (!response.ok) {
        setFeedback({
          tone: 'danger',
          message: 'Could not end the active guest session.',
        });
        return;
      }
      setSession((prev) => ({
        ...prev,
        authenticated: false,
        userId: null,
        customerId: null,
        isAnonymous: false,
        displayName: null,
        contactPhone: null,
        phoneVerified: false,
      }));
      setDisplayName('');
      setContactPhone('');
      setActiveRide(null);
      setRideHistory([]);
      setFeedback({
        tone: 'warning',
        message: 'Anonymous guest session signed out from this browser.',
      });
    } catch {
      setFeedback({
        tone: 'danger',
        message: 'Failed to sign out of guest session.',
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitRideRequest(
    nextDraft: CustomerRideDraft
  ): Promise<{ ok: boolean; error?: string }> {
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const hasSession = await ensureCustomerSession();
      if (!hasSession) {
        return {
          ok: false,
          error:
            'Could not start an anonymous customer session. Please try again in Profile.',
        };
      }

      const res = await fetch('/api/customer/requests', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({
          pickupLatitude: nextDraft.pickupCoords ? nextDraft.pickupCoords[0] : undefined,
          pickupLongitude: nextDraft.pickupCoords ? nextDraft.pickupCoords[1] : undefined,
          pickupLandmarkId: nextDraft.pickupLandmarkId ?? undefined,
          pickupNote: nextDraft.pickupNote.trim() || undefined,
          dropoffLandmarkId: nextDraft.destination?.id,
          proposedFareNgn: Number.parseInt(nextDraft.proposedFareNgn, 10),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        return {
          ok: false,
          error: data.error || 'Could not create ride request.',
        };
      }

      if (data.activeRide) {
        setActiveRide(data.activeRide as CustomerActiveRideView);
      }
      setActiveStageOverride(null);
      void refreshCustomerRides();
      return { ok: true };
    } catch {
      return {
        ok: false,
        error: 'Network error while sending ride request.',
      };
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleAcceptCounteroffer(offerId: string) {
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const res = await fetch(`/api/customer/offers/${offerId}/respond`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ action: 'accept' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not accept counteroffer.');
        return;
      }
      setActiveStageOverride(null);
      setRideActionSuccess('Fare agreement confirmed!');
      await refreshCustomerRides();
    } catch {
      setRideActionError('Network error while accepting counteroffer.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleDeclineCounteroffer(offerId: string) {
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const res = await fetch(`/api/customer/offers/${offerId}/respond`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ action: 'decline' }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not decline counteroffer.');
        return;
      }
      setRideActionSuccess(
        'Counteroffer declined. Your ride request remains open for other nearby riders.'
      );
      await refreshCustomerRides();
    } catch {
      setRideActionError('Network error while declining counteroffer.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleCancelRide(reason: string) {
    if (!activeRide) return;
    setRideActionBusy(true);
    setRideActionError(null);
    setRideActionSuccess(null);
    try {
      const res = await fetch(`/api/customer/requests/${activeRide.id}/cancel`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not cancel ride request.');
        return;
      }
      setActiveRide((prev) =>
        prev
          ? {
              ...prev,
              status: 'cancelled',
              cancelledByRole: 'customer',
              cancellationReason: reason,
            }
          : null
      );
      setActiveStageOverride('C14');
      await refreshCustomerRides();
    } catch {
      setRideActionError('Network error while cancelling ride request.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleSubmitFeedback(rating: number, comment: string) {
    if (!activeRide) return;
    setRideActionBusy(true);
    setRideActionError(null);
    try {
      const res = await fetch(`/api/rides/${activeRide.id}/feedback`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ rating, comment: comment || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not submit trip feedback.');
        return;
      }
      setActiveRide((prev) =>
        prev
          ? { ...prev, hasSubmittedFeedback: true, feedbackSubmitted: true }
          : null
      );
      setActiveStageOverride('C12');
      setRideActionSuccess('Thank you! Your immutable trip feedback has been recorded.');
      await refreshCustomerRides();
    } catch {
      setRideActionError('Network error while submitting feedback.');
    } finally {
      setRideActionBusy(false);
    }
  }

  async function handleReportProblem(
    category: TripProblemCategory,
    description: string
  ): Promise<boolean> {
    if (!activeRide) return false;
    setRideActionBusy(true);
    setRideActionError(null);
    try {
      const res = await fetch(`/api/rides/${activeRide.id}/reports`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ZOGBEM',
        },
        body: JSON.stringify({ category, description }),
      });
      const data = await res.json();
      if (!res.ok) {
        setRideActionError(data.error || 'Could not submit private problem report.');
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

  const activeStage = activeRide
    ? activeStageOverride ?? deriveCustomerActiveStage(activeRide)
    : null;

  return (
    <div className="min-h-screen bg-canvas pb-20 md:pb-12">
      {/* Top Bar: 3-zone contract; NEVER links to /admin */}
      <header className="sticky top-0 z-30 border-b border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-6 px-4 sm:h-16 sm:px-6 lg:px-8">
          <BrandWordmark href="/" />

          <nav
            aria-label="Customer navigation"
            className="hidden items-center gap-6 text-sm font-medium text-ink-muted md:flex"
          >
            {CUSTOMER_NAV_ITEMS.map(({ id, label }) => {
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
            })}
            <Link
              href="/rider"
              className="shrink-0 whitespace-nowrap border-b-2 border-transparent py-1 transition-colors hover:text-brand-navy"
            >
              Rider Portal
            </Link>
          </nav>

          <div className="shrink-0">
            {session.authenticated ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setActiveTab('profile')}
              >
                {session.displayName?.trim() || 'Guest Profile'}
              </Button>
            ) : (
              <Button
                variant="accent"
                size="sm"
                onClick={handleStartOrUpdateSession}
                disabled={busy}
              >
                {busy ? (
                  'Starting...'
                ) : (
                  <>
                    <span className="sm:hidden">Guest</span>
                    <span className="hidden sm:inline">Start Guest Session</span>
                  </>
                )}
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-5 sm:px-6 sm:py-7 lg:px-8">
        {activeTab === 'home' &&
          (activeRide && activeStage ? (
            <CustomerActiveRideFlow
              stage={activeStage}
              ride={activeRide}
              busy={rideActionBusy}
              actionError={rideActionError}
              actionSuccess={rideActionSuccess}
              onRefresh={() => void refreshCustomerRides()}
              onAcceptCounteroffer={handleAcceptCounteroffer}
              onDeclineCounteroffer={handleDeclineCounteroffer}
              onCancelRide={handleCancelRide}
              onProceedToTracking={() => setActiveStageOverride('C09')}
              onOpenFeedback={() => setActiveStageOverride('C13')}
              onSubmitFeedback={handleSubmitFeedback}
              onReportProblem={handleReportProblem}
              onReturnHome={() => {
                setActiveRide(null);
                setActiveStageOverride(null);
                setRideActionError(null);
                setRideActionSuccess(null);
                setDiscoveryStep('C01');
                setDraft({
                  pickupCoords: null,
                  pickupLandmarkId: null,
                  pickupNote: '',
                  pickupConfirmed: false,
                  destination: null,
                  guidance: null,
                  proposedFareNgn: '',
                });
              }}
            />
          ) : (
            <CustomerDiscoveryFlow
              step={discoveryStep}
              onStepChange={setDiscoveryStep}
              draft={draft}
              onDraftChange={setDraft}
              dbConfigured={session.dbConfigured}
              sessionAuthenticated={session.authenticated}
              verifiedDestinations={destinations}
              onStartSessionPrompt={() => setActiveTab('profile')}
              onSubmitRequest={handleSubmitRideRequest}
              submittingRequest={rideActionBusy}
            />
          ))}

        {activeTab === 'rides' && (
          <CustomerRidesHistory
            rides={rideHistory}
            sessionAuthenticated={session.authenticated}
            onStartRequest={() => {
              setActiveTab('home');
              setDiscoveryStep('C01');
            }}
          />
        )}

        {activeTab === 'help' && <CustomerHelpView />}

        {activeTab === 'profile' && (
          <CustomerProfileView
            session={session}
            displayName={displayName}
            contactPhone={contactPhone}
            busy={busy}
            feedback={feedback}
            onDisplayNameChange={setDisplayName}
            onContactPhoneChange={setContactPhone}
            onSaveSession={handleStartOrUpdateSession}
            onEndSession={handleEndSession}
          />
        )}
      </main>

      {/* Standardized 4-tab mobile bottom nav: Home / Rides / Help / Profile */}
      <BottomNavBar
        items={CUSTOMER_NAV_ITEMS}
        activeId={activeTab}
        onSelect={(tab) => setActiveTab(tab)}
        ariaLabel="Mobile customer navigation"
      />
    </div>
  );
}
