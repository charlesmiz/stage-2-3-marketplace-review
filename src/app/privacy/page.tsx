import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { LEGAL_PLACEHOLDERS, PUBLIC_ROUTES } from '@/config/legal';
import {
  LegalPlaceholder,
  PublicSiteChrome,
} from '@/components/public/PublicSiteChrome';

export const metadata: Metadata = {
  title: `Privacy Policy — ${BRAND_CONFIG.name}`,
  description:
    'How ZOGBEM collects, stores, uses, and protects personal data for customers, okada riders, and administrators across its Ilorin pilot marketplace, including Supabase storage and Google Sign-In.',
  openGraph: {
    title: `Privacy Policy — ${BRAND_CONFIG.name}`,
    description:
      'Transparent data practices for ZOGBEM customers, okada riders, and administrators in Ilorin, Nigeria.',
    type: 'article',
  },
};

const PRIVACY_SECTIONS = [
  { id: 'overview', label: '1. Scope & Operator Details' },
  { id: 'data-collected', label: '2. Information We Collect' },
  { id: 'authentication', label: '3. Accounts, Google Sign-In & Guest Sessions' },
  { id: 'rides-location', label: '4. Ride Requests & Location Data' },
  { id: 'storage-security', label: '5. Supabase Storage & Access Controls' },
  { id: 'third-parties', label: '6. Third-Party Services Used' },
  { id: 'usage-sharing', label: '7. How We Use & Share Data' },
  { id: 'retention-rights', label: '8. Retention, Deletion & Privacy Rights' },
  { id: 'contact', label: '9. Privacy Contact & Policy Updates' },
] as const;

export default function PrivacyPolicyPage() {
  return (
    <PublicSiteChrome activePage="privacy">
      {/* Document Header */}
      <section className="border-b border-hairline bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="max-w-3xl space-y-4">
            <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
              Legal &amp; Data Protection
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-brand-navy text-balance sm:text-4xl">
              {BRAND_CONFIG.name} Privacy Policy
            </h1>
            <p className="text-sm leading-relaxed text-ink-muted sm:text-base">
              This Privacy Policy explains what information {BRAND_CONFIG.name} collects
              from customers, okada riders, and administrators in our{' '}
              {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state} pilot, how
              that data is stored and protected, and how you can contact us regarding
              your privacy rights.
            </p>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-2 text-xs text-ink-muted">
              <span>
                Effective date:{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.effectiveDate} />
              </span>
              <span>
                Last updated:{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.lastUpdatedDate} />
              </span>
              <span>
                Related:{' '}
                <Link
                  href={PUBLIC_ROUTES.terms}
                  className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
                >
                  Terms of Service
                </Link>
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Main Legal Document Grid */}
      <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 gap-10 lg:grid-cols-12 lg:items-start">
          {/* Table of Contents */}
          <aside className="lg:sticky lg:top-24 lg:col-span-4">
            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wider text-brand-navy uppercase">
                <ShieldCheck className="h-4 w-4 text-brand-amber" aria-hidden="true" />
                <span>Contents</span>
              </div>
              <nav aria-label="Privacy Policy sections" className="mt-4">
                <ol className="space-y-2 text-sm">
                  {PRIVACY_SECTIONS.map((section) => (
                    <li key={section.id}>
                      <a
                        href={`#${section.id}`}
                        className="block rounded-md px-2 py-1 text-ink-muted transition-colors hover:bg-canvas hover:text-brand-navy"
                      >
                        {section.label}
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>

              <div className="mt-6 border-t border-hairline pt-4 text-xs leading-relaxed text-ink-muted">
                <p>
                  Also review our{' '}
                  <Link
                    href={PUBLIC_ROUTES.terms}
                    className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4"
                  >
                    Terms of Service
                  </Link>{' '}
                  and{' '}
                  <Link
                    href={PUBLIC_ROUTES.about}
                    className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4"
                  >
                    About {BRAND_CONFIG.name}
                  </Link>
                  .
                </p>
              </div>
            </div>
          </aside>

          {/* Policy Body */}
          <article className="space-y-10 rounded-2xl border border-hairline bg-surface p-6 sm:p-8 lg:col-span-8">
            {/* 1. Scope & Operator Details */}
            <section id="overview" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                1. Scope &amp; Operator Details
              </h2>
              <p className="text-sm leading-relaxed text-ink">
                {BRAND_CONFIG.name} (&ldquo;we&rdquo;, &ldquo;our&rdquo;, or &ldquo;the
                platform&rdquo;) is operated by{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} />, reachable
                online at <LegalPlaceholder value={LEGAL_PLACEHOLDERS.websiteUrl} /> and
                at <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatingAddress} />.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                This policy applies to all public web pages, the Customer Ride Portal (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /
                </code>
                ), the Rider Portal (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /rider
                </code>
                ), and administrative operations supporting the{' '}
                {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state} okada pilot
                (pilot area code{' '}
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  {BRAND_CONFIG.pilotArea.code}
                </code>
                ). This Privacy Policy should be read alongside our{' '}
                <Link
                  href={PUBLIC_ROUTES.terms}
                  className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4"
                >
                  Terms of Service
                </Link>
                .
              </p>
            </section>

            {/* 2. Information We Collect */}
            <section id="data-collected" className="scroll-mt-24 space-y-4">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                2. Information We Collect
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                We collect only the information implemented and stored by the{' '}
                {BRAND_CONFIG.name} application for each user role:
              </p>

              <div className="space-y-4">
                <div className="rounded-xl border border-hairline bg-canvas p-4">
                  <h3 className="text-sm font-semibold text-brand-navy">
                    A. Customers (Commuters)
                  </h3>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                    <li>
                      <strong className="text-ink">Guest session identifier:</strong> A
                      unique anonymous user ID generated via Supabase Anonymous
                      Authentication and linked to a customer profile record.
                    </li>
                    <li>
                      <strong className="text-ink">Optional contact details:</strong> An
                      optional display name and optional contact phone number that you
                      choose to save in your customer profile. Customer phone numbers are
                      currently stored as unverified contact details (no SMS OTP
                      verification is performed on customer numbers).
                    </li>
                    <li>
                      <strong className="text-ink">Ride and feedback records:</strong>{' '}
                      Selected pickup and drop-off landmarks, optional pickup or drop-off
                      text notes, proposed and agreed Nigerian Naira (₦) fares, trip
                      status events, and any optional post-ride rating (1–5) or comment
                      you submit.
                    </li>
                  </ul>
                </div>

                <div className="rounded-xl border border-hairline bg-canvas p-4">
                  <h3 className="text-sm font-semibold text-brand-navy">
                    B. Riders (Okada Operators &amp; Applicants)
                  </h3>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                    <li>
                      <strong className="text-ink">Account credentials:</strong> Email
                      address and authentication identifiers managed by Supabase Auth
                      when you register with Email and Password or Google Sign-In.
                    </li>
                    <li>
                      <strong className="text-ink">Identity &amp; contact details:</strong>{' '}
                      Full name, Nigerian mobile phone number (stored in E.164 format),
                      account role, account status, and contact verification channel
                      (email or Google) with verification timestamps.
                    </li>
                    <li>
                      <strong className="text-ink">
                        Application &amp; motorcycle details:
                      </strong>{' '}
                      Operating pilot area code, vehicle type (okada), motorcycle
                      registration plate number, bike model, bike colour, application
                      submission timestamp, online/offline availability flag, and
                      last-seen timestamp.
                    </li>
                    <li>
                      <strong className="text-ink">
                        Manual verification &amp; approval records:
                      </strong>{' '}
                      Verification status, approval status, timestamps for manual
                      identity and motorcycle eligibility review, administrator
                      verification notes, rejection reasons (if applicable), and an
                      append-only verification history log.
                    </li>
                    <li>
                      <strong className="text-ink">What we do not collect:</strong>{' '}
                      {BRAND_CONFIG.name} does not collect payment card numbers, bank
                      account details, wallet balances, biometric templates, or
                      automated government KYC/NIN/BVN uploads through the application.
                    </li>
                  </ul>
                </div>

                <div className="rounded-xl border border-hairline bg-canvas p-4">
                  <h3 className="text-sm font-semibold text-brand-navy">
                    C. Administrators
                  </h3>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                    <li>
                      <strong className="text-ink">Admin account data:</strong>{' '}
                      Provisioned Supabase Auth credentials, full name, optional phone
                      number, and role status.
                    </li>
                    <li>
                      <strong className="text-ink">Governance audit logs:</strong>{' '}
                      Privileged administrative actions (such as rider verification,
                      approval, suspension, landmark updates, or fare guidance updates)
                      are logged in an append-only audit table capturing the admin user
                      ID, action type, affected table and record ID, before/after state
                      snapshots, written reason, timestamp, and—only where a server
                      HMAC secret is configured—a one-way HMAC-SHA256 hash of the
                      request IP address. Raw IP addresses are not stored in the audit
                      log table.
                    </li>
                  </ul>
                </div>
              </div>
            </section>

            {/* 3. Account Registration, Google Sign-In & Guest Sessions */}
            <section id="authentication" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                3. Account Registration, Google Sign-In &amp; Guest Sessions
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Customer guest sessions:</strong> Customers
                can access the Customer Ride Portal without creating a password. When you
                start a customer session, the application creates a Supabase anonymous
                authentication session stored via HTTP session cookies in your browser so
                you can continue your session across page reloads.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Rider email registration:</strong> Riders
                registering with Email and Password receive a confirmation email from
                Supabase Auth to verify email address ownership before completing
                verification checks.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Google Authentication (Google OAuth):</strong>{' '}
                Riders may alternatively choose &ldquo;Continue with Google&rdquo; on the
                Rider Portal. Authentication is handled via Supabase Auth&rsquo;s Google
                OAuth flow and returns to our application callback route (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /auth/callback
                </code>
                ). When you sign in with Google, we receive only the basic identity and
                email information Google provides to authenticate your account and
                confirm ownership of your email address. {BRAND_CONFIG.name} does not
                request access to your Gmail messages, Google Contacts, Google Drive,
                Google Calendar, or any other Google Workspace data.
              </p>
            </section>

            {/* 4. Ride Requests, Pickup/Destination Info & Location Data */}
            <section id="rides-location" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                4. Ride Requests, Pickup/Destination Info &amp; Location Data
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                Ride coordination in {BRAND_CONFIG.name} is anchored to
                administrator-verified Ilorin landmarks and service zones rather than
                continuous GPS surveillance:
              </p>
              <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  <strong className="text-ink">Optional browser GPS pin:</strong> On the
                  Customer Portal map, you may optionally tap &ldquo;Use GPS&rdquo;. With
                  your browser permission, the application reads your device&rsquo;s
                  current latitude and longitude locally via{' '}
                  <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                    navigator.geolocation
                  </code>{' '}
                  to place a temporary pickup pin on the map. You can deny location
                  permission and instead place a pin manually or type a pickup note.
                </li>
                <li>
                  <strong className="text-ink">No background tracking:</strong>{' '}
                  {BRAND_CONFIG.name} does not run background location tracking or store
                  continuous GPS movement trails for customers or riders.
                </li>
                <li>
                  <strong className="text-ink">Stored trip records:</strong> Database
                  ride request records store references to verified pickup and drop-off
                  landmarks and zones, optional user-written pickup/drop-off notes, fare
                  proposals, counteroffers (maximum one per negotiation), agreed cash
                  fare amounts, ride status timestamps, and feedback.
                </li>
              </ul>
            </section>

            {/* 5. Database Storage & Access Controls */}
            <section id="storage-security" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                5. Database Storage, Authentication &amp; Access Controls
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                Application data and user authentication are stored and managed through{' '}
                <strong className="text-ink">Supabase</strong> (hosted PostgreSQL
                database, Supabase Authentication, and Supabase Realtime). Our technical
                safeguards implemented in the codebase include:
              </p>
              <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  <strong className="text-ink">Row Level Security (RLS):</strong>{' '}
                  PostgreSQL Row Level Security policies restrict customers, riders, and
                  administrators to records permitted for their authenticated identity
                  and role.
                </li>
                <li>
                  <strong className="text-ink">Server-side authorization checks:</strong>{' '}
                  Administrative endpoints independently verify authenticated Supabase
                  sessions, administrator role status, and active account status on the
                  server, along with same-origin checks on state-changing requests.
                </li>
                <li>
                  <strong className="text-ink">Immutable accountability logs:</strong>{' '}
                  Database rules and triggers prevent modification or deletion of
                  administrator audit logs and rider verification history records.
                </li>
                <li>
                  <strong className="text-ink">Session cookies:</strong> Authentication
                  sessions are maintained through Supabase SSR session cookies strictly
                  for sign-in and portal authorization. We do not use advertising or
                  cross-site tracking cookies.
                </li>
              </ul>
              <p className="text-sm leading-relaxed text-ink-muted">
                No internet-connected system can guarantee absolute security. If you
                suspect unauthorized access to your account, contact us immediately using
                the contact details in Section 9.
              </p>
            </section>

            {/* 6. Third-Party Services Actually Used */}
            <section id="third-parties" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                6. Third-Party Services Actually Used
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                {BRAND_CONFIG.name} relies on a limited set of external infrastructure
                providers that are directly integrated into the application:
              </p>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-hairline text-xs font-semibold tracking-wider text-brand-navy uppercase">
                      <th className="py-3 pr-4">Service</th>
                      <th className="py-3 pr-4">Purpose in {BRAND_CONFIG.name}</th>
                      <th className="py-3">Data Involved</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-hairline text-ink-muted">
                    <tr>
                      <td className="py-3 pr-4 font-semibold text-ink">Supabase</td>
                      <td className="py-3 pr-4">
                        Authentication, PostgreSQL database storage, and Realtime
                        updates.
                      </td>
                      <td className="py-3">
                        Account credentials, profiles, rider applications, verified
                        landmarks/zones, ride requests, offers, feedback, and audit logs.
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-semibold text-ink">
                        Google Identity / OAuth
                      </td>
                      <td className="py-3 pr-4">
                        Optional rider sign-in and email ownership verification via
                        Supabase Auth.
                      </td>
                      <td className="py-3">
                        Google account identifier, email address, and basic profile name
                        provided during sign-in.
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-semibold text-ink">
                        OpenStreetMap Tile Servers
                      </td>
                      <td className="py-3 pr-4">
                        Map imagery rendered inside Leaflet maps on the Customer Portal
                        and admin map views.
                      </td>
                      <td className="py-3">
                        Standard browser HTTP tile requests (including IP address and
                        map viewport coordinates requested by your browser).
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-4 font-semibold text-ink">Google Fonts</td>
                      <td className="py-3 pr-4">
                        Loading the Inter typography stylesheet for web pages.
                      </td>
                      <td className="py-3">
                        Standard browser HTTP font requests sent directly from your
                        device.
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Services not used:</strong>{' '}
                {BRAND_CONFIG.name} does not integrate third-party payment processors,
                advertising networks, social media tracking pixels, third-party
                behavioural analytics SDKs, or automated external identity/KYC APIs.
              </p>
            </section>

            {/* 7. How We Use & Share Data */}
            <section id="usage-sharing" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                7. How We Use &amp; Share Data
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                We use collected information strictly to operate and safeguard the
                marketplace:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  To create guest customer sessions, authenticate riders and
                  administrators, and enforce role-based access to each portal.
                </li>
                <li>
                  To review, verify, approve, reject, suspend, or reinstate okada rider
                  applications in the Ilorin pilot.
                </li>
                <li>
                  To match ride requests with approved online riders, record mutual fare
                  agreements, and capture optional trip feedback.
                </li>
                <li>
                  To investigate operational disputes, prevent misuse, and preserve
                  administrator accountability logs.
                </li>
              </ul>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Sharing boundaries:</strong> We do not sell
                or rent personal data to third parties. Information is shared only (a)
                between a customer and an approved rider to the extent needed to
                coordinate a ride request and mutual fare agreement, (b) with authorized
                {BRAND_CONFIG.name} administrators reviewing rider applications or
                operational issues, (c) with the infrastructure providers listed in
                Section 6, or (d) when required to comply with applicable Nigerian law or
                a valid legal order.
              </p>
            </section>

            {/* 8. Data Retention, Deletion & User Privacy Rights */}
            <section id="retention-rights" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                8. Data Retention, Deletion &amp; Your Privacy Rights
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Current retention &amp; deletion reality:</strong>{' '}
                {BRAND_CONFIG.name} does not currently run automated time-based data
                purging schedules or offer an automated in-app self-service account
                deletion button. Account, application, and ride records remain in our
                Supabase database while needed to operate the pilot, handle rider
                verification, resolve disputes, or meet legal obligations. In addition,
                administrator audit logs and rider verification history logs are
                configured as append-only records for governance integrity.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Requesting access, correction, or deletion:</strong>{' '}
                Subject to applicable Nigerian data protection law (including the Nigeria
                Data Protection Act where applicable), you may contact us at{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.privacyEmail} /> to request:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  Confirmation of what personal data we hold about your account and a
                  copy of that data.
                </li>
                <li>
                  Correction of inaccurate profile, phone, or motorcycle application
                  details.
                </li>
                <li>
                  Manual deactivation or deletion of your account and eligible personal
                  data (subject to verifying your identity and retaining any records
                  required for legal compliance or immutable audit integrity).
                </li>
                <li>
                  Revocation of optional browser geolocation permission at any time
                  through your browser or device settings, or signing out to clear your
                  active session cookies.
                </li>
              </ul>
            </section>

            {/* 9. Privacy Contact & Policy Updates */}
            <section id="contact" className="scroll-mt-24 space-y-4">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                9. Privacy Contact &amp; Policy Updates
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                If we introduce new data collection practices, third-party integrations,
                or automated retention workflows as {BRAND_CONFIG.name} expands beyond
                the Phase 1 pilot, we will update this page and revise the &ldquo;Last
                updated&rdquo; date above.
              </p>

              <div className="rounded-xl border border-hairline bg-canvas p-5 text-sm leading-relaxed text-ink-muted">
                <p className="font-semibold text-brand-navy">Privacy Contact Channel</p>
                <dl className="mt-3 space-y-2">
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Operator:</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Data Protection Contact:</dt>
                    <dd>
                      <LegalPlaceholder
                        value={LEGAL_PLACEHOLDERS.dataProtectionContact}
                      />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Privacy Email:</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.privacyEmail} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Telephone (optional):</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.supportPhone} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Address:</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatingAddress} />
                    </dd>
                  </div>
                </dl>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-hairline pt-6">
                <Link
                  href={PUBLIC_ROUTES.about}
                  className="text-sm font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
                >
                  &larr; Back to About {BRAND_CONFIG.name}
                </Link>
                <Link
                  href={PUBLIC_ROUTES.terms}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
                >
                  <span>Read Terms of Service</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </div>
            </section>
          </article>
        </div>
      </div>
    </PublicSiteChrome>
  );
}
