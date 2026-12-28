'use client';

import { useRouter } from 'next/navigation';
import { useState, type ComponentType } from 'react';
import {
  Activity,
  ClipboardList,
  Compass,
  FileCheck2,
  LayoutDashboard,
  MapPin,
  Menu,
  Route,
  Settings,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { Button } from '@/components/ui/Button';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { SurfaceCard } from '@/components/ui/SurfaceCard';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';
import { AdminSignInScreen } from '@/components/admin/AdminSignInScreen';
import { AdminOverviewSection } from '@/components/admin/AdminOverviewSection';
import {
  AdminApplicationsSection,
  AdminRiderManagementSection,
} from '@/components/admin/AdminRiderSections';
import {
  AdminLandmarksSection,
  AdminZonesSection,
} from '@/components/admin/AdminGeographySections';
import {
  AdminRouteFaresSection,
  AdminZoneFaresSection,
} from '@/components/admin/AdminFareSections';
import {
  AdminAuditActivitySection,
  AdminRideMonitoringSection,
  AdminSettingsSection,
} from '@/components/admin/AdminMonitoringAndGovernance';
import type {
  AdminAuditRow,
  AdminGeographyCatalogueState,
  AdminLandmarkRow,
  AdminMonitoringBundle,
  AdminRiderApplicationsListResponse,
  AdminRiderDirectoryListResponse,
  AdminRouteFareRow,
  AdminSectionId,
  AdminZoneFareRow,
  AdminZoneRow,
} from '@/components/admin/types';

export interface AdminInitialCounts {
  zones: number;
  landmarks: number;
  invitations: number;
  riders: number;
  directionalRoutePrices: number;
  directionalZonePrices: number;
  adminAuditLogs: number;
  pendingApplications: number;
  readyForApproval: number;
  legacyReviewRequired: number;
  approvedRiders: number;
  suspendedRiders: number;
}

export interface AdminInitialState {
  dbConfigured: boolean;
  isAuthenticated: boolean;
  isAuthorizedAdmin: boolean;
  fullName: string | null;
  email: string | null;
  counts: AdminInitialCounts | null;
  zones?: AdminZoneRow[];
  landmarks?: AdminLandmarkRow[];
  routeFares?: AdminRouteFareRow[];
  zoneFares?: AdminZoneFareRow[];
  monitoring?: AdminMonitoringBundle | null;
  geographyCatalogue?: AdminGeographyCatalogueState;
  initialApplicationsQueue?: AdminRiderApplicationsListResponse | null;
  initialRiderDirectory?: AdminRiderDirectoryListResponse | null;
  auditLogs?: AdminAuditRow[];
}

interface AdminShellProps {
  initialState: AdminInitialState;
}

interface NavGroup {
  groupLabel: string;
  items: {
    id: AdminSectionId;
    label: string;
    Icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>;
  }[];
}

/**
 * Canonical Admin sidebar standardized onto corrected open-registration navigation
 * (replaces legacy "Invitations" with "Rider Applications").
 */
const ADMIN_NAV_GROUPS: NavGroup[] = [
  {
    groupLabel: 'Operations',
    items: [
      { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
      { id: 'rides', label: 'Ride Monitoring', Icon: Activity },
    ],
  },
  {
    groupLabel: 'Rider Onboarding',
    items: [
      { id: 'riders', label: 'Rider Management', Icon: Users },
      { id: 'applications', label: 'Rider Applications', Icon: FileCheck2 },
    ],
  },
  {
    groupLabel: 'Pilot Geography & Fares',
    items: [
      { id: 'landmarks', label: 'Landmarks', Icon: MapPin },
      { id: 'zones', label: 'Service Zones', Icon: Compass },
      { id: 'route-fares', label: 'Route Fares', Icon: Route },
      { id: 'zone-fares', label: 'Zone Fares', Icon: Compass },
    ],
  },
  {
    groupLabel: 'Governance',
    items: [
      { id: 'audit', label: 'Audit Activity', Icon: ClipboardList },
      { id: 'settings', label: 'Settings', Icon: Settings },
    ],
  },
];

const ALL_NAV_ITEMS = ADMIN_NAV_GROUPS.flatMap((g) => g.items);

export function AdminShell({ initialState }: AdminShellProps) {
  const router = useRouter();
  const [section, setSection] = useState<AdminSectionId>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleAdminSignIn(email: string, password: string) {
    setBusy(true);
    setErrorMessage(null);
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
          setErrorMessage(
            authError?.status === 0
              ? 'Unable to reach Supabase authentication right now. Please try again.'
              : 'Invalid credentials.'
          );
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
                portal: 'admin',
              }
            : {
                email,
                password,
                portal: 'admin',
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
        if (data?.error) {
          setErrorMessage(data.error);
          return;
        }
        setErrorMessage(
          `Authentication server returned HTTP ${res.status}${res.statusText ? ` (${res.statusText})` : ''}. Please reload the page and try again.`
        );
        return;
      }

      if (!data) {
        if (verifyExistingSession && supabase) {
          await supabase.auth.signOut().catch(() => undefined);
        }
        setErrorMessage(
          res.redirected
            ? 'The preview session redirected the login request. Please reload /admin or reopen it from the preview panel.'
            : `Unexpected non-JSON response (HTTP ${res.status}) from authentication server. Please reload and try again.`
        );
        return;
      }

      router.refresh();
    } catch (err) {
      const detail =
        err instanceof Error && err.message ? ` (${err.message})` : '';
      setErrorMessage(
        `Network error while contacting authentication server${detail}. If you opened /admin in a separate tab, refresh or reopen it from the preview panel.`
      );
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

  // Gate 1: Unauthenticated -> Isolated Admin Sign-In (A01)
  if (!initialState.isAuthenticated) {
    return (
      <AdminSignInScreen
        dbConfigured={initialState.dbConfigured}
        busy={busy}
        errorMessage={errorMessage}
        onSignIn={handleAdminSignIn}
      />
    );
  }

  // Gate 2: Authenticated non-admin -> Explicit 403 Deny Screen
  if (!initialState.isAuthorizedAdmin) {
    return (
      <div className="flex min-h-screen flex-col justify-center bg-canvas px-4 py-12">
        <div className="mx-auto w-full max-w-md space-y-6">
          <BrandWordmark href="/admin" />
          <SurfaceCard
            kicker="Authorization Blocked"
            title="403 — Administrator Authorization Required"
            description="Your account is authenticated but does not hold an active administrator role in PostgreSQL."
          >
            <div className="space-y-5">
              <div className="flex items-start gap-3 text-sm text-status-danger">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <p>
                  Server-side role verification blocked access to privileged records and administrative controls.
                </p>
              </div>
              <Button
                variant="secondary"
                size="lg"
                fullWidth
                onClick={handleSignOut}
                disabled={busy}
              >
                Sign Out
              </Button>
            </div>
          </SurfaceCard>
        </div>
      </div>
    );
  }

  // Gate 3: Verified Active Administrator Console (A02-A11)
  const counts: AdminInitialCounts = initialState.counts ?? {
    zones: 0,
    landmarks: 0,
    invitations: 0,
    riders: 0,
    directionalRoutePrices: 0,
    directionalZonePrices: 0,
    adminAuditLogs: 0,
    pendingApplications: 0,
    readyForApproval: 0,
    legacyReviewRequired: 0,
    approvedRiders: 0,
    suspendedRiders: 0,
  };

  const currentLabel =
    ALL_NAV_ITEMS.find((item) => item.id === section)?.label ?? 'Overview';

  function selectSection(next: AdminSectionId) {
    setSection(next);
    setMobileMenuOpen(false);
  }

  const sidebarContent = (inverted: boolean) => (
    <nav aria-label="Administrator console" className="space-y-5">
      {ADMIN_NAV_GROUPS.map((group) => (
        <div key={group.groupLabel} className="space-y-1">
          <p
            className={`px-3 text-[10px] font-semibold tracking-wider uppercase ${
              inverted ? 'text-white/50' : 'text-ink-muted'
            }`}
          >
            {group.groupLabel}
          </p>
          {group.items.map(({ id, label, Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectSection(id)}
                aria-current={active ? 'page' : undefined}
                className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 text-left text-sm font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand-amber ${
                  inverted
                    ? active
                      ? 'bg-white/15 text-white font-semibold'
                      : 'text-white/75 hover:bg-white/10 hover:text-white'
                    : active
                      ? 'bg-brand-navy text-white font-semibold'
                      : 'text-ink-muted hover:bg-canvas hover:text-ink'
                }`}
              >
                <span className="flex min-w-0 items-center gap-3">
                  <Icon className="h-4 w-4 shrink-0" aria-hidden={true} />
                  <span className="truncate">{label}</span>
                </span>
                {id === 'applications' && counts.pendingApplications > 0 && (
                  <span
                    className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                      inverted
                        ? 'bg-brand-amber text-brand-navy'
                        : active
                          ? 'bg-white/20 text-white'
                          : 'bg-brand-amber/20 text-brand-navy'
                    }`}
                  >
                    {counts.pendingApplications}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-canvas lg:flex">
      {/* Desktop Fixed 256px Navy Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-hairline bg-brand-navy text-white lg:flex">
        <div className="flex h-16 items-center justify-between border-b border-white/10 px-5">
          <BrandWordmark href="/admin" inverted />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-4">
          {sidebarContent(true)}
        </div>
        <div className="border-t border-white/10 p-4 text-xs text-white/75">
          <p className="truncate font-semibold text-white">
            {initialState.fullName ?? 'Administrator'}
          </p>
          <p className="mt-0.5 truncate">{initialState.email ?? 'Verified role'}</p>
          <button
            type="button"
            onClick={handleSignOut}
            disabled={busy}
            className="mt-3 min-h-[44px] w-full rounded-xl border border-white/20 px-3 text-xs font-semibold text-white transition-colors hover:bg-white/10"
          >
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 border-b border-hairline bg-surface">
          <div className="flex h-16 items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open administrator navigation"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl border border-hairline text-brand-navy hover:bg-canvas lg:hidden"
              >
                <Menu className="h-5 w-5" aria-hidden="true" />
              </button>
              <div className="lg:hidden">
                <BrandWordmark href="/admin" />
              </div>
              <p className="hidden truncate text-sm font-medium text-ink-muted lg:block">
                Admin Console /{' '}
                <span className="font-semibold text-ink">{currentLabel}</span>
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden sm:block">
                <StatusIndicator tone="success" label="Admin verified" />
              </div>
              <div className="lg:hidden">
                <Button variant="secondary" size="sm" onClick={handleSignOut} disabled={busy}>
                  Sign Out
                </Button>
              </div>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6 lg:p-8">
          {section === 'overview' && (
            <AdminOverviewSection
              counts={counts}
              recentRides={initialState.monitoring?.rides.slice(0, 8) ?? []}
              recentAudit={initialState.auditLogs ?? []}
              onNavigate={selectSection}
            />
          )}

          {section === 'riders' && (
            <AdminRiderManagementSection
              initialDirectory={initialState.initialRiderDirectory ?? null}
              totalRidersCount={counts.riders}
              onDataMutated={() => router.refresh()}
            />
          )}

          {section === 'applications' && (
            <AdminApplicationsSection
              initialQueue={initialState.initialApplicationsQueue ?? null}
              legacyInvitationsCount={counts.invitations}
              onDataMutated={() => router.refresh()}
            />
          )}

          {section === 'landmarks' && (
            <AdminLandmarksSection
              landmarksCount={counts.landmarks}
              zonesCount={counts.zones}
              landmarks={initialState.landmarks ?? []}
              zones={initialState.zones ?? []}
              onRefresh={() => router.refresh()}
            />
          )}

          {section === 'zones' && (
            <AdminZonesSection
              zonesCount={counts.zones}
              zones={initialState.zones ?? []}
              initialGeographyCatalogue={initialState.geographyCatalogue}
              onRefresh={() => router.refresh()}
            />
          )}

          {section === 'route-fares' && (
            <AdminRouteFaresSection
              routePricesCount={counts.directionalRoutePrices}
              routeFares={initialState.routeFares ?? []}
              landmarks={initialState.landmarks ?? []}
              onSwitchSection={selectSection}
              onRefresh={() => router.refresh()}
            />
          )}

          {section === 'zone-fares' && (
            <AdminZoneFaresSection
              zonePricesCount={counts.directionalZonePrices}
              zoneFares={initialState.zoneFares ?? []}
              zones={initialState.zones ?? []}
              onSwitchSection={selectSection}
              onRefresh={() => router.refresh()}
            />
          )}

          {section === 'rides' && (
            <AdminRideMonitoringSection
              initialMonitoring={initialState.monitoring ?? null}
              onRefresh={() => router.refresh()}
            />
          )}

          {section === 'audit' && (
            <AdminAuditActivitySection
              auditCount={counts.adminAuditLogs}
              entries={initialState.auditLogs ?? []}
            />
          )}

          {section === 'settings' && (
            <AdminSettingsSection onNavigate={selectSection} />
          )}
        </main>
      </div>

      {/* Mobile & Tablet Slide-Out Navigation Drawer (390px / 768px) */}
      <SlideOverDrawer
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        side="left"
        title="Admin Console"
        subtitle={initialState.email ?? 'Verified administrator'}
        widthClass="w-[290px] max-w-[85vw]"
        footer={
          <Button
            variant="secondary"
            fullWidth
            onClick={handleSignOut}
            disabled={busy}
          >
            Sign Out
          </Button>
        }
      >
        {sidebarContent(false)}
      </SlideOverDrawer>
    </div>
  );
}
