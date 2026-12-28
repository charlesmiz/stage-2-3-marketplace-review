import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import {
  isUnfilledPlaceholder,
  LEGAL_PLACEHOLDERS,
  PUBLIC_ROUTES,
} from '@/config/legal';
import { BrandWordmark } from '@/components/ui/BrandWordmark';

export type PublicNavKey = 'about' | 'privacy' | 'terms';

interface PublicSiteChromeProps {
  activePage: PublicNavKey;
  children: ReactNode;
}

const NAV_ITEMS: ReadonlyArray<{
  key: PublicNavKey | 'rider';
  label: string;
  href: string;
}> = [
  { key: 'about', label: 'About', href: PUBLIC_ROUTES.about },
  { key: 'rider', label: 'Rider Portal', href: PUBLIC_ROUTES.riderPortal },
  { key: 'privacy', label: 'Privacy', href: PUBLIC_ROUTES.privacy },
  { key: 'terms', label: 'Terms', href: PUBLIC_ROUTES.terms },
];

export function PublicSiteChrome({ activePage, children }: PublicSiteChromeProps) {
  return (
    <div className="flex min-h-screen flex-col bg-canvas text-ink">
      {/* Top Bar — 3-Zone Contract: Brand Wordmark | Single-Line Nav | Primary CTA */}
      <header className="sticky top-0 z-40 border-b border-hairline bg-surface/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <BrandWordmark href={PUBLIC_ROUTES.about} />

          <nav
            aria-label="Public site navigation"
            className="hidden items-center gap-6 md:flex"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = item.key === activePage;
              return (
                <Link
                  key={item.key}
                  href={item.href}
                  aria-current={isActive ? 'page' : undefined}
                  className={`whitespace-nowrap shrink-0 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-amber ${
                    isActive
                      ? 'text-brand-navy underline decoration-brand-amber decoration-2 underline-offset-8'
                      : 'text-ink-muted hover:text-brand-navy'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              href={PUBLIC_ROUTES.customerPortal}
              className="inline-flex min-h-[40px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-brand-navy px-4 text-sm font-semibold text-white transition-colors hover:bg-brand-navy-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
            >
              <span>Request a Ride</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </div>

        {/* Compact mobile navigation row */}
        <nav
          aria-label="Mobile public navigation"
          className="flex items-center gap-5 overflow-x-auto border-t border-hairline bg-surface px-4 py-2.5 md:hidden"
        >
          {NAV_ITEMS.map((item) => {
            const isActive = item.key === activePage;
            return (
              <Link
                key={item.key}
                href={item.href}
                aria-current={isActive ? 'page' : undefined}
                className={`whitespace-nowrap shrink-0 text-xs font-semibold transition-colors ${
                  isActive
                    ? 'text-brand-navy underline decoration-brand-amber decoration-2 underline-offset-4'
                    : 'text-ink-muted hover:text-brand-navy'
                }`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>

      <main className="flex-1">{children}</main>

      {/* Quiet Footer */}
      <footer className="border-t border-hairline bg-brand-navy text-white">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-10 md:grid-cols-12">
            <div className="space-y-3 md:col-span-5">
              <BrandWordmark href={PUBLIC_ROUTES.about} inverted />
              <p className="max-w-sm text-sm leading-relaxed text-white/80">
                Hyperlocal motorcycle (okada) ride-request marketplace built for{' '}
                {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state}, Nigeria.
                Verified landmarks, mutual fare agreement, and direct offline cash
                settlement.
              </p>
              <p className="text-xs text-white/65">
                Pilot area: {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state}{' '}
                ({BRAND_CONFIG.pilotArea.code})
              </p>
            </div>

            <div className="space-y-3 md:col-span-3">
              <h2 className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
                Platform
              </h2>
              <ul className="space-y-2.5 text-sm text-white/85">
                <li>
                  <Link
                    href={PUBLIC_ROUTES.about}
                    className="transition-colors hover:text-brand-amber"
                  >
                    About {BRAND_CONFIG.name}
                  </Link>
                </li>
                <li>
                  <Link
                    href={PUBLIC_ROUTES.customerPortal}
                    className="transition-colors hover:text-brand-amber"
                  >
                    Customer Ride Portal
                  </Link>
                </li>
                <li>
                  <Link
                    href={PUBLIC_ROUTES.riderPortal}
                    className="transition-colors hover:text-brand-amber"
                  >
                    Rider Portal &amp; Application
                  </Link>
                </li>
              </ul>
            </div>

            <div className="space-y-3 md:col-span-4">
              <h2 className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
                Legal &amp; Contact
              </h2>
              <ul className="space-y-2.5 text-sm text-white/85">
                <li>
                  <Link
                    href={PUBLIC_ROUTES.privacy}
                    className="transition-colors hover:text-brand-amber"
                  >
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link
                    href={PUBLIC_ROUTES.terms}
                    className="transition-colors hover:text-brand-amber"
                  >
                    Terms of Service
                  </Link>
                </li>
                <li className="pt-1 text-xs leading-relaxed text-white/70">
                  Privacy enquiries:{' '}
                  {isUnfilledPlaceholder(LEGAL_PLACEHOLDERS.privacyEmail) ? (
                    <span className="font-mono text-brand-amber">
                      {LEGAL_PLACEHOLDERS.privacyEmail}
                    </span>
                  ) : (
                    <a
                      href={`mailto:${LEGAL_PLACEHOLDERS.privacyEmail}`}
                      className="font-medium text-brand-amber underline decoration-brand-amber/40 underline-offset-2 hover:text-white"
                    >
                      {LEGAL_PLACEHOLDERS.privacyEmail}
                    </a>
                  )}
                </li>
                <li className="text-xs leading-relaxed text-white/70">
                  Support enquiries:{' '}
                  {isUnfilledPlaceholder(LEGAL_PLACEHOLDERS.supportEmail) ? (
                    <span className="font-mono text-brand-amber">
                      {LEGAL_PLACEHOLDERS.supportEmail}
                    </span>
                  ) : (
                    <a
                      href={`mailto:${LEGAL_PLACEHOLDERS.supportEmail}`}
                      className="font-medium text-brand-amber underline decoration-brand-amber/40 underline-offset-2 hover:text-white"
                    >
                      {LEGAL_PLACEHOLDERS.supportEmail}
                    </a>
                  )}
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-10 flex flex-col gap-2 border-t border-white/15 pt-6 text-xs text-white/65 sm:flex-row sm:items-center sm:justify-between">
            <p>
              Operated by{' '}
              <span
                className={
                  isUnfilledPlaceholder(LEGAL_PLACEHOLDERS.operatorName)
                    ? 'font-mono text-white/90'
                    : 'font-medium text-white/90'
                }
              >
                {LEGAL_PLACEHOLDERS.operatorName}
              </span>
              .
            </p>
            <p>
              {BRAND_CONFIG.pilotArea.serviceMode} · Offline Cash Settlement ·{' '}
              {BRAND_CONFIG.pilotArea.city}, Nigeria
            </p>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function LegalPlaceholder({ value }: { value: string }) {
  if (isUnfilledPlaceholder(value)) {
    return (
      <span className="inline rounded border border-status-warning-border bg-status-warning-soft px-1.5 py-0.5 font-mono text-[0.85em] font-semibold text-status-warning">
        {value}
      </span>
    );
  }

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return (
      <a
        href={`mailto:${value}`}
        className="font-medium text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
      >
        {value}
      </a>
    );
  }

  if (/^https?:\/\//i.test(value)) {
    return (
      <a
        href={value}
        className="font-medium text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
      >
        {value}
      </a>
    );
  }

  return <span className="font-medium text-ink">{value}</span>;
}
