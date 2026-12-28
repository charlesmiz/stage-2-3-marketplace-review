import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, FileText } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { LEGAL_PLACEHOLDERS, PUBLIC_ROUTES } from '@/config/legal';
import {
  LegalPlaceholder,
  PublicSiteChrome,
} from '@/components/public/PublicSiteChrome';

export const metadata: Metadata = {
  title: `Terms of Service — ${BRAND_CONFIG.name}`,
  description:
    'Terms governing use of the ZOGBEM Ilorin okada ride-request marketplace, including mutual fare agreement, offline cash settlement, rider verification and approval, pilot limitations, and conduct standards.',
  openGraph: {
    title: `Terms of Service — ${BRAND_CONFIG.name}`,
    description:
      'Service rules and responsibilities for customers and okada riders using ZOGBEM in Ilorin, Kwara State, Nigeria.',
    type: 'article',
  },
};

const TERMS_SECTIONS = [
  { id: 'acceptance', label: '1. Acceptance & Operator Identity' },
  { id: 'service-model', label: '2. Marketplace Role & Service Model' },
  { id: 'pilot-scope', label: '3. Ilorin Pilot Area & Limitations' },
  { id: 'customers', label: '4. Customer Responsibilities & Guest Sessions' },
  { id: 'riders', label: '5. Rider Eligibility, Verification & Approval' },
  { id: 'fares-cash', label: '6. Fare Agreement & Offline Cash Settlement' },
  { id: 'prohibited', label: '7. Prohibited Conduct' },
  { id: 'suspension', label: '8. Account Review, Suspension & Enforcement' },
  { id: 'disputes-liability', label: '9. Disputes, Disclaimers & Liability' },
  { id: 'governing-contact', label: '10. Governing Law, Changes & Contact' },
] as const;

export default function TermsOfServicePage() {
  return (
    <PublicSiteChrome activePage="terms">
      {/* Document Header */}
      <section className="border-b border-hairline bg-surface">
        <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="max-w-3xl space-y-4">
            <p className="text-xs font-semibold tracking-widest text-brand-amber uppercase">
              Service Rules &amp; Operational Terms
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-brand-navy text-balance sm:text-4xl">
              {BRAND_CONFIG.name} Terms of Service
            </h1>
            <p className="text-sm leading-relaxed text-ink-muted sm:text-base">
              These Terms of Service govern your access to and use of the{' '}
              {BRAND_CONFIG.name} hyperlocal motorcycle (okada) ride-request marketplace
              in {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state}, Nigeria.
              Please read them carefully before requesting a ride or applying as a rider.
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
                  href={PUBLIC_ROUTES.privacy}
                  className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
                >
                  Privacy Policy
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
                <FileText className="h-4 w-4 text-brand-amber" aria-hidden="true" />
                <span>Contents</span>
              </div>
              <nav aria-label="Terms of Service sections" className="mt-4">
                <ol className="space-y-2 text-sm">
                  {TERMS_SECTIONS.map((section) => (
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
                    href={PUBLIC_ROUTES.privacy}
                    className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4"
                  >
                    Privacy Policy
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

          {/* Terms Body */}
          <article className="space-y-10 rounded-2xl border border-hairline bg-surface p-6 sm:p-8 lg:col-span-8">
            {/* 1. Acceptance & Operator Identity */}
            <section id="acceptance" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                1. Acceptance &amp; Operator Identity
              </h2>
              <p className="text-sm leading-relaxed text-ink">
                {BRAND_CONFIG.name} (accessible at{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.websiteUrl} />) is operated
                by <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} />, with
                correspondence address at{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatingAddress} />.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                By accessing the Customer Ride Portal (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /
                </code>
                ), applying or signing in through the Rider Portal (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /rider
                </code>
                ), or otherwise using {BRAND_CONFIG.name}, you agree to these Terms of
                Service and acknowledge our{' '}
                <Link
                  href={PUBLIC_ROUTES.privacy}
                  className="font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4"
                >
                  Privacy Policy
                </Link>
                . If you do not agree, do not use the platform.
              </p>
            </section>

            {/* 2. Marketplace Role & Service Model */}
            <section id="service-model" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                2. Marketplace Role &amp; Service Model
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                {BRAND_CONFIG.name} is a technology coordination platform that allows
                commuters (&ldquo;Customers&rdquo;) to submit motorcycle (okada) ride
                requests and negotiate fares with independent, administrator-approved
                motorcycle operators (&ldquo;Riders&rdquo;).
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  <strong className="text-ink">Not a transport carrier:</strong>{' '}
                  {BRAND_CONFIG.name} does not own or operate motorcycles, does not
                  provide transportation services itself, and does not employ Riders as
                  staff or agents. Each Rider operates as an independent provider.
                </li>
                <li>
                  <strong className="text-ink">Not a payment intermediary:</strong>{' '}
                  {BRAND_CONFIG.name} does not process electronic payments, hold user
                  funds, operate in-app wallets, or collect cash on behalf of Riders or
                  Customers.
                </li>
                <li>
                  <strong className="text-ink">Okada-only scope:</strong> The platform
                  supports motorcycle (okada) passenger requests only and does not list
                  cars, tricycles (keke), or freight trucks.
                </li>
              </ul>
            </section>

            {/* 3. Pilot Area & Limitations */}
            <section id="pilot-scope" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                3. Ilorin Pilot Area &amp; Operational Limitations
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                {BRAND_CONFIG.name} is operating as a focused local pilot in{' '}
                <strong className="text-ink">
                  {BRAND_CONFIG.pilotArea.city}, {BRAND_CONFIG.pilotArea.state}, Nigeria
                </strong>{' '}
                (pilot area{' '}
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  {BRAND_CONFIG.pilotArea.code}
                </code>
                ):
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  Requests are restricted to active service zones and
                  administrator-verified landmarks configured within the Ilorin pilot
                  area.
                </li>
                <li>
                  Because this is an active pilot rollout, verified landmark coverage,
                  directional fare guidance, rider availability, and live ride-matching
                  capabilities may be expanded, adjusted, or temporarily paused without
                  prior guarantee of continuous availability.
                </li>
                <li>
                  Both Customers and Riders must comply with applicable Kwara State and
                  Nigerian road traffic rules, including any local restrictions on
                  commercial motorcycle operating hours or restricted corridors.
                </li>
              </ul>
            </section>

            {/* 4. Customer Responsibilities & Guest Sessions */}
            <section id="customers" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                4. Customer Responsibilities &amp; Guest Sessions
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                Customers may access the Customer Portal using an anonymous browser
                guest session without registering an email or password. When using the
                platform as a Customer, you agree to:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  Provide accurate pickup notes, verified destination selections, and
                  truthful optional contact information if you choose to add a display
                  name or phone number.
                </li>
                <li>
                  Understand that guest sessions depend on your browser session cookies;
                  clearing cookies or switching browsers may start a new guest session.
                </li>
                <li>
                  Confirm the Rider&rsquo;s identity, motorcycle plate number, bike
                  colour, and agreed cash fare before boarding, and exercise personal
                  road safety judgement (including protective gear where available).
                </li>
                <li>
                  Pay the mutually agreed Nigerian Naira (₦) fare directly in cash upon
                  completion of the ride, and treat Riders with respect.
                </li>
                <li>
                  Cancel promptly if you no longer need a ride rather than abandoning an
                  agreed pickup.
                </li>
              </ul>
            </section>

            {/* 5. Rider Eligibility, Verification & Approval */}
            <section id="riders" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                5. Rider Eligibility, Verification &amp; Administrator Approval
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                Okada riders may apply openly through the Rider Portal (
                <code className="rounded bg-canvas px-1.5 py-0.5 text-xs text-brand-navy">
                  /rider
                </code>
                ) using Email and Password or Google Sign-In. Submitting an application
                does not guarantee approval. As a Rider applicant or approved Rider, you
                agree that:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  <strong className="text-ink">Legal eligibility:</strong> You are at
                  least 18 years old, legally permitted to operate a commercial
                  motorcycle in Kwara State, Nigeria, and personally responsible for
                  maintaining a valid rider&rsquo;s licence, vehicle registration,
                  roadworthiness, and any required local permits or insurance.
                </li>
                <li>
                  <strong className="text-ink">Accurate application details:</strong>{' '}
                  Your full name, Nigerian mobile phone number, motorcycle plate number,
                  bike model, and bike colour must be genuine, up to date, and match the
                  motorcycle you actually ride.
                </li>
                <li>
                  <strong className="text-ink">
                    Contact verification &amp; manual review:
                  </strong>{' '}
                  You must verify ownership of your email or Google sign-in account and
                  cooperate with manual administrative identity and motorcycle
                  eligibility checks.
                </li>
                <li>
                  <strong className="text-ink">Approval required before operating:</strong>{' '}
                  New rider accounts start offline and remain locked from operational
                  dispatch until explicitly approved by a {BRAND_CONFIG.name}{' '}
                  administrator.
                </li>
                <li>
                  <strong className="text-ink">Safe, independent operation:</strong>{' '}
                  Once approved, you choose when to go online or offline, which requests
                  to accept or counter, and how to ride safely in compliance with
                  Nigerian traffic laws.
                </li>
              </ul>
            </section>

            {/* 6. Fare Proposals, Mutual Agreement & Offline Cash Settlement */}
            <section id="fares-cash" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                6. Fare Proposals, Mutual Agreement &amp; Offline Cash Settlement
              </h2>
              <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  <strong className="text-ink">Advisory fare guidance:</strong> Where
                  directional route or zone fare guidance (minimum, recommended, and
                  maximum amounts in Nigerian Naira) is configured by administrators, it
                  is provided solely as a local reference—not a fixed tariff.
                </li>
                <li>
                  <strong className="text-ink">Mutual agreement rule:</strong> A Customer
                  proposes a fare in NGN (₦). An approved Rider may accept the proposed
                  fare or send at most one counteroffer. A ride cannot proceed to active
                  pickup until both Customer and Rider explicitly agree on the same final
                  fare.
                </li>
                <li>
                  <strong className="text-ink">Offline cash settlement:</strong> All
                  agreed fares are paid directly in cash between Customer and Rider.
                  {BRAND_CONFIG.name} does not guarantee cash collection, make change,
                  issue refunds for offline cash transfers, or charge in-app commission
                  deductions during the Phase 1 pilot.
                </li>
                <li>
                  <strong className="text-ink">Honouring agreed fares:</strong> Neither
                  party should demand a higher fare or refuse payment of the agreed fare
                  after the trip begins, unless both parties mutually agree to change the
                  destination during the ride.
                </li>
              </ul>
            </section>

            {/* 7. Prohibited Conduct */}
            <section id="prohibited" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                7. Prohibited Conduct
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                Customers and Riders must not:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  Submit false identity details, forged or mismatched motorcycle plate
                  numbers, or another person&rsquo;s credentials on a rider application.
                </li>
                <li>
                  Share or lend an approved rider account to an unapproved rider, or
                  attempt to accept rides while pending approval, rejected, or suspended.
                </li>
                <li>
                  Engage in harassment, threats, discrimination, unsafe or intoxicated
                  riding, theft, fraud, or unlawful activity before, during, or after a
                  trip.
                </li>
                <li>
                  Submit spam or fake ride requests, manipulate ratings/feedback, or
                  interfere with normal fare negotiation.
                </li>
                <li>
                  Attempt to bypass authentication, Row Level Security rules, or rate
                  limits, or scrape, reverse-engineer, or disrupt the platform.
                </li>
              </ul>
            </section>

            {/* 8. Account Review, Suspension & Enforcement */}
            <section id="suspension" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                8. Account Review, Suspension &amp; Enforcement
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                To protect marketplace integrity during the Ilorin pilot, authorized{' '}
                {BRAND_CONFIG.name} administrators may:
              </p>
              <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-muted">
                <li>
                  Reject a rider application with a recorded reason, or reopen a rejected
                  application for review if corrected information is provided.
                </li>
                <li>
                  Suspend or deactivate any Rider or Customer account—immediately
                  disabling online availability for a Rider—where we detect safety
                  concerns, inaccurate motorcycle details, fare abuse, repeated
                  no-shows, or breaches of these Terms.
                </li>
                <li>
                  Reinstate a previously suspended Rider account after administrative
                  review, with all status transitions recorded in our verification
                  history and audit logs.
                </li>
              </ul>
            </section>

            {/* 9. Disputes, Disclaimers & Limitation of Liability */}
            <section id="disputes-liability" className="scroll-mt-24 space-y-3">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                9. Dispute Handling, Disclaimers &amp; Limitation of Liability
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Dispute reporting:</strong> Because ride
                services and cash payments take place directly between Customers and
                Riders offline, disputes regarding cash payment, property, or conduct
                should first be resolved safely between the parties—or reported to local
                law enforcement in the event of an emergency or crime. You may also
                report ride issues or rider misconduct to{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.supportEmail} /> so
                administrators can review account standing and take platform enforcement
                action where appropriate.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Pilot &ldquo;as is&rdquo; disclaimer:</strong>{' '}
                {BRAND_CONFIG.name} is provided on an &ldquo;as is&rdquo; and &ldquo;as
                available&rdquo; basis. While we manually review rider applications
                before approval, we do not conduct automated national identity or
                criminal background checks and cannot guarantee the conduct,
                roadworthiness, or availability of any independent Rider or Customer.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Limitation of liability:</strong> To the
                fullest extent permitted by applicable Nigerian law,{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} /> is not
                liable for indirect, incidental, or consequential losses, offline cash
                payment disputes, or acts or omissions of independent Riders or Customers
                outside our direct control. Nothing in these Terms excludes liability
                that cannot lawfully be excluded under Nigerian law.
              </p>
            </section>

            {/* 10. Governing Law, Changes & Contact */}
            <section id="governing-contact" className="scroll-mt-24 space-y-4">
              <h2 className="text-xl font-bold tracking-tight text-brand-navy">
                10. Governing Law, Changes &amp; Contact Information
              </h2>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Governing law:</strong> These Terms are
                governed by the laws of the Federal Republic of Nigeria. Any formal legal
                dispute arising from these Terms shall be subject to the jurisdiction of{' '}
                <LegalPlaceholder value={LEGAL_PLACEHOLDERS.governingCourts} />.
              </p>
              <p className="text-sm leading-relaxed text-ink-muted">
                <strong className="text-ink">Updates to these Terms:</strong> We may
                revise these Terms as the Ilorin pilot evolves. Updated Terms will be
                published on this page with a revised &ldquo;Last updated&rdquo; date.
                Continued use of {BRAND_CONFIG.name} after updates take effect
                constitutes acceptance of the revised Terms.
              </p>

              <div className="rounded-xl border border-hairline bg-canvas p-5 text-sm leading-relaxed text-ink-muted">
                <p className="font-semibold text-brand-navy">
                  Support &amp; Legal Contact
                </p>
                <dl className="mt-3 space-y-2">
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Operator:</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.operatorName} />
                    </dd>
                  </div>
                  <div className="flex flex-col gap-1 sm:flex-row sm:gap-2">
                    <dt className="font-medium text-ink">Support Email:</dt>
                    <dd>
                      <LegalPlaceholder value={LEGAL_PLACEHOLDERS.supportEmail} />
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
                  href={PUBLIC_ROUTES.privacy}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-navy underline decoration-brand-amber underline-offset-4 hover:text-brand-navy-hover"
                >
                  <span>Read Privacy Policy</span>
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
