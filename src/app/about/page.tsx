import type { Metadata } from 'next';
import Link from 'next/link';
import {
  ArrowRight,
  Bike,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  Handshake,
  MapPin,
  ShieldCheck,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { LEGAL_PLACEHOLDERS, PUBLIC_ROUTES } from '@/config/legal';
import {
  LegalPlaceholder,
  PublicSiteChrome,
} from '@/components/public/PublicSiteChrome';

export const metadata: Metadata = {
  title: `About ${BRAND_CONFIG.name} — Ilorin Hyperlocal Okada Ride-Request Marketplace`,
  description:
    'Learn how ZOGBEM connects commuters and verified okada riders in Ilorin, Kwara State, Nigeria through verified landmarks, mutual fare agreement, manual rider approval, and offline cash settlement.',
  openGraph: {
    title: `About ${BRAND_CONFIG.name} — Ilorin Okada Ride-Request Marketplace`,
    description:
      'Hyperlocal motorcycle (okada) ride-request marketplace for Ilorin, Nigeria with verified landmarks, mutual fare agreement, and offline cash settlement.',
    type: 'website',
  },
};

const RIDE_STEPS = [
  {
    number: '01',
    title: 'Set pickup and choose a verified Ilorin landmark',
    body: 'Customers start directly in the browser without creating a password. Place an optional pickup pin on the Ilorin map, add a pickup note, and select from administrator-verified destinations inside active service zones.',
    icon: MapPin,
  },
  {
    number: '02',
    title: 'Propose your fare with directional guidance',
    body: 'Where directional route or zone fare guidance is configured for your trip, ZOGBEM shows an advisory Nigerian Naira (₦) range. You propose the fare you are willing to pay.',
    icon: Compass,
  },
  {
    number: '03',
    title: 'Agree on one fare before the ride begins',
    body: 'An approved online rider can accept your proposed fare or send at most one counteroffer. Both customer and rider must agree on the final fare before the trip moves into active pickup.',
    icon: Handshake,
  },
  {
    number: '04',
    title: 'Ride and settle directly in cash',
    body: 'ZOGBEM is a ride-coordination marketplace, not a payment processor. Fares are paid directly in cash between the customer and the rider after the ride—no in-app wallets, cards, or hidden platform fees.',
    icon: Wallet,
  },
] as const;

const RIDER_LIFECYCLE = [
  {
    stage: 'Stage 1',
    title: 'Open public sign-up',
    detail:
      'Prospective Ilorin okada riders register directly on the Rider Portal using Email and Password (with email verification) or Google Sign-In. No invitation code is required.',
  },
  {
    stage: 'Stage 2',
    title: 'Application and motorcycle details',
    detail:
      'Applicants submit their full name, Nigerian mobile number, motorcycle plate number, bike model, bike colour, and operating pilot area.',
  },
  {
    stage: 'Stage 3',
    title: 'Contact check and manual review',
    detail:
      'Email or Google account ownership is confirmed through authentication. ZOGBEM administrators then manually review rider identity and motorcycle operating eligibility—there are no automated government KYC lookups.',
  },
  {
    stage: 'Stage 4',
    title: 'Administrator approval to go online',
    detail:
      'New rider accounts start offline and cannot accept requests until explicitly approved by an administrator. Every verification and approval change is recorded in an immutable history log.',
  },
] as const;

export default function AboutPage() {
  return (
    <PublicSiteChrome activePage="about">
      {/* Hero Section — Editorial Asymmetric Split */}
      <section className="border-b border-hairline bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-center lg:gap-12">
            <div className="space-y-6 lg:col-span-7">
              <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
                Ilorin, Kwara State · Nigeria Pilot
              </p>

              <h1
                className="font-bold tracking-tight text-brand-navy text-balance"
                style={{ fontSize: 'clamp(2.25rem, 4.2vw, 3.35rem)', lineHeight: 1.08 }}
              >
                Clear okada ride requests built for Ilorin&rsquo;s streets and landmarks.
              </h1>

              <p className="max-w-2xl text-base leading-relaxed text-ink-muted sm:text-lg">
                {BRAND_CONFIG.name} is a hyperlocal motorcycle (okada) ride-request
                marketplace connecting commuters and administrator-approved riders across
                active pilot zones in {BRAND_CONFIG.pilotArea.city}. Both sides agree on
                the fare up front and settle directly in cash.
              </p>

              <div className="flex flex-col gap-3 pt-2 sm:flex-row sm:items-center">
                <Link
                  href={PUBLIC_ROUTES.customerPortal}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-brand-navy px-6 text-sm font-semibold text-white transition-colors hover:bg-brand-navy-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                >
                  <span>Open Customer Portal</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>

                <Link
                  href={PUBLIC_ROUTES.riderPortal}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-brand-navy-border bg-surface px-6 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-navy-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                >
                  <Bike className="h-4 w-4 text-brand-amber" aria-hidden="true" />
                  <span>Apply or Sign In as a Rider</span>
                </Link>
              </div>
            </div>

            {/* Structured Operating Rules Card */}
            <aside className="lg:col-span-5">
              <div className="overflow-hidden rounded-2xl border border-hairline bg-brand-navy text-white">
                <div className="border-b border-white/15 px-6 py-4">
                  <p className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
                    Pilot Operating Model
                  </p>
                  <p className="mt-1 text-base font-semibold text-white">
                    {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state}
                  </p>
                </div>

                <dl className="divide-y divide-white/10 px-6">
                  <div className="flex items-baseline justify-between gap-4 py-4">
                    <dt className="text-xs font-medium text-white/70">Vehicle category</dt>
                    <dd className="text-right text-sm font-semibold text-white">
                      Motorcycle (Okada) only
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-4">
                    <dt className="text-xs font-medium text-white/70">
                      Pickup &amp; destinations
                    </dt>
                    <dd className="text-right text-sm font-semibold text-white">
                      Verified Ilorin landmarks &amp; zones
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-4">
                    <dt className="text-xs font-medium text-white/70">Fare negotiation</dt>
                    <dd className="text-right text-sm font-semibold tabular-nums text-white">
                      Mutual agreement (max 1 counteroffer)
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-4">
                    <dt className="text-xs font-medium text-white/70">Payment method</dt>
                    <dd className="text-right text-sm font-semibold text-white">
                      Offline cash in Nigerian Naira (₦)
                    </dd>
                  </div>
                  <div className="flex items-baseline justify-between gap-4 py-4">
                    <dt className="text-xs font-medium text-white/70">Rider onboarding</dt>
                    <dd className="text-right text-sm font-semibold text-white">
                      Manual verification &amp; admin approval
                    </dd>
                  </div>
                </dl>
              </div>
            </aside>
          </div>
        </div>
      </section>

      {/* How ZOGBEM Works — Numbered Editorial Progression */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="max-w-2xl space-y-3">
          <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
            How It Works
          </p>
          <h2 className="text-2xl font-bold tracking-tight text-brand-navy text-balance sm:text-3xl">
            From landmark selection to agreed cash fare in four clear steps
          </h2>
          <p className="text-sm leading-relaxed text-ink-muted sm:text-base">
            Every ride request follows a transparent structure designed around how
            commuters and okada riders actually travel across Ilorin.
          </p>
        </div>

        <ol className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-2">
          {RIDE_STEPS.map((item) => {
            const Icon = item.icon;
            return (
              <li
                key={item.number}
                className="flex flex-col justify-between rounded-2xl border border-hairline bg-surface p-6"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between border-b border-hairline pb-4">
                    <span className="font-mono text-sm font-bold tabular-nums text-brand-amber">
                      {item.number}
                    </span>
                    <Icon className="h-5 w-5 text-brand-navy" aria-hidden="true" />
                  </div>
                  <h3 className="text-lg font-semibold tracking-tight text-brand-navy">
                    {item.title}
                  </h3>
                  <p className="text-sm leading-relaxed text-ink-muted">{item.body}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {/* Portals Section — Customers vs Riders */}
      <section className="border-y border-hairline bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="max-w-2xl space-y-3">
            <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
              Two Dedicated Portals
            </p>
            <h2 className="text-2xl font-bold tracking-tight text-brand-navy text-balance sm:text-3xl">
              Choose how you use {BRAND_CONFIG.name}
            </h2>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Customer Portal — Primary Weight */}
            <div className="flex flex-col justify-between rounded-2xl border border-brand-navy-border bg-brand-navy-soft/45 p-7 lg:col-span-7">
              <div className="space-y-4">
                <div className="flex items-center gap-2.5 text-brand-navy">
                  <MapPin className="h-5 w-5 text-brand-amber" aria-hidden="true" />
                  <h3 className="text-xl font-bold tracking-tight">For Customers</h3>
                </div>
                <p className="text-sm leading-relaxed text-ink-muted">
                  Request an okada ride across verified Ilorin landmarks using a
                  frictionless guest session—no mandatory email sign-up or payment card
                  required.
                </p>
                <ul className="space-y-2.5 pt-2 text-sm text-ink">
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      Start immediately with an anonymous browser session; optionally add
                      a display name or contact phone number.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      See advisory fare guidance where configured and propose your own
                      fare before committing to a ride.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      Pay the agreed fare directly in cash on completion—no in-app wallet
                      balances or card details stored.
                    </span>
                  </li>
                </ul>
              </div>

              <div className="mt-8">
                <Link
                  href={PUBLIC_ROUTES.customerPortal}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-lg bg-brand-navy px-5 text-sm font-semibold text-white transition-colors hover:bg-brand-navy-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                >
                  <span>Go to Customer Portal</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            </div>

            {/* Rider Portal */}
            <div className="flex flex-col justify-between rounded-2xl border border-hairline bg-surface p-7 lg:col-span-5">
              <div className="space-y-4">
                <div className="flex items-center gap-2.5 text-brand-navy">
                  <Bike className="h-5 w-5 text-brand-amber" aria-hidden="true" />
                  <h3 className="text-xl font-bold tracking-tight">For Okada Riders</h3>
                </div>
                <p className="text-sm leading-relaxed text-ink-muted">
                  Apply directly online to join the Ilorin pilot. Manage your application
                  status, availability, and ride responses from one rider workspace.
                </p>
                <ul className="space-y-2.5 pt-2 text-sm text-ink">
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      Sign up with Email + Password or Google Sign-In and submit your
                      motorcycle details.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      Once verified and approved by an administrator, toggle online on
                      your own schedule.
                    </span>
                  </li>
                  <li className="flex items-start gap-2.5">
                    <CheckCircle2
                      className="mt-0.5 h-4 w-4 shrink-0 text-status-success"
                      aria-hidden="true"
                    />
                    <span>
                      Accept customer fare proposals or send one counteroffer; keep 100%
                      of offline cash fares during the pilot.
                    </span>
                  </li>
                </ul>
              </div>

              <div className="mt-8">
                <Link
                  href={PUBLIC_ROUTES.riderPortal}
                  className="inline-flex min-h-[46px] items-center gap-2 rounded-lg border border-brand-navy-border bg-surface px-5 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-navy-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-amber"
                >
                  <span>Go to Rider Portal</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Rider Verification & Approval Process */}
      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-4">
            <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
              Rider Accountability
            </p>
            <h2 className="text-2xl font-bold tracking-tight text-brand-navy text-balance sm:text-3xl">
              How rider verification and approval work
            </h2>
            <p className="text-sm leading-relaxed text-ink-muted">
              Open rider registration makes applying straightforward, while mandatory
              administrator verification prevents unreviewed accounts from accepting
              rides.
            </p>
            <div className="rounded-xl border border-hairline bg-surface p-4 text-xs leading-relaxed text-ink-muted">
              <div className="flex items-center gap-2 font-semibold text-brand-navy">
                <ClipboardCheck className="h-4 w-4 text-brand-amber" aria-hidden="true" />
                <span>Honest verification boundary</span>
              </div>
              <p className="mt-1.5">
                Verification in the current pilot combines account contact verification
                (email link or Google sign-in) with manual administrative review of rider
                identity and motorcycle details. ZOGBEM does not run automated national
                ID or criminal background checks.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-8">
            {RIDER_LIFECYCLE.map((step) => (
              <div
                key={step.stage}
                className="rounded-2xl border border-hairline bg-surface p-6"
              >
                <p className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
                  {step.stage}
                </p>
                <h3 className="mt-2 text-base font-semibold text-brand-navy">
                  {step.title}
                </h3>
                <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                  {step.detail}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Governance, Pilot Boundaries & Legal Links */}
      <section className="border-t border-hairline bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
            <div className="space-y-4 lg:col-span-7">
              <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
                Pilot Scope &amp; Governance
              </p>
              <h2 className="text-2xl font-bold tracking-tight text-brand-navy text-balance">
                Built deliberately for an active Ilorin pilot
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                {BRAND_CONFIG.name} operates specifically within administrator-configured
                zones and verified landmarks in {BRAND_CONFIG.pilotArea.city},{' '}
                {BRAND_CONFIG.pilotArea.state}. Service coverage, verified landmarks, and
                directional fare guidance expand carefully as local operations grow.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                {BRAND_CONFIG.name} is operated by{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} />. Questions
                about data handling or service terms can be directed to{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.privacyEmail} /> or{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.supportEmail} />.
              </p>
            </div>

            <div className="space-y-4 lg:col-span-5">
              <div className="rounded-2xl border border-hairline bg-canvas p-6">
                <div className="flex items-center gap-2 text-brand-navy">
                  <ShieldCheck className="h-5 w-5 text-brand-amber" aria-hidden="true" />
                  <h3 className="text-base font-semibold">Legal &amp; Privacy Policies</h3>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-ink-muted">
                  Review exactly what data {BRAND_CONFIG.name} collects, how Google
                  Sign-In and Supabase storage are used, and the terms governing customer
                  and rider participation.
                </p>
                <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
                  <Link
                    href={PUBLIC_ROUTES.privacy}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-brand-navy-border bg-surface px-4 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-navy-soft"
                  >
                    <UserCheck className="h-4 w-4 text-brand-amber" aria-hidden="true" />
                    <span>Privacy Policy</span>
                  </Link>
                  <Link
                    href={PUBLIC_ROUTES.terms}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg border border-brand-navy-border bg-surface px-4 text-sm font-semibold text-brand-navy transition-colors hover:bg-brand-navy-soft"
                  >
                    <span>Terms of Service</span>
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>
    </PublicSiteChrome>
  );
}
